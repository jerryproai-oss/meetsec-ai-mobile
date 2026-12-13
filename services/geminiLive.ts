import { GoogleGenAI, LiveServerMessage, Modality } from '@google/genai';
import { createPcmBlob, base64ToBytes, decodeAudioData, AudioMixer, encodeWAV, downsampleBuffer, requestMicrophoneStream, connectSilentAudioSink } from '../utils/audioUtils';
import { ConnectionState } from '../types';
import { parseApiKeys, getLiveModelCandidates, isAudioConfigUnsupportedError } from '../utils/liveHelpers';
import { toTaiwanTraditional } from '../utils/zhConvert';

interface GeminiLiveOptions {
  apiKey: string;
  appName: string; // New
  model: string;
  voiceName: string;
  systemInstruction?: string;
  previousContext?: string | null;
  useSystemAudio?: boolean;
  recordingLanguage?: string;
  microphoneId?: string;
  noiseThreshold?: number;
  interactionMode?: 'passive' | 'active';
  onStateChange: (state: ConnectionState) => void;
  onTranscript: (text: string, role: 'user' | 'model', isPartial: boolean, audioBlob?: Blob) => void;
  onAudioData: (volume: number) => void;
  onError: (error: string) => void;
  onSessionEnd?: (audioBlob: Blob) => void;
}

export class GeminiLiveService {
  private ai: GoogleGenAI | null = null;
  private audioContext: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private systemStream: MediaStream | null = null;
  private mixer: AudioMixer | null = null;
  private scriptProcessor: ScriptProcessorNode | null = null;
  private silentSink: GainNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;

  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];

  private nextStartTime = 0;
  private sources = new Set<AudioBufferSourceNode>();
  private active = false;
  private isMuted = false;
  private isAiMuted = false;

  private isUserInitiatedStop = false;
  private retryCount = 0;
  private maxRetries = 3;
  private currentOptions: GeminiLiveOptions | null = null;
  private reconnectTimeoutId: any = null;
  private connectionStartTime = 0;
  private setupCompleted = false;
  private modelCandidates: string[] = [];
  private candidateIndex = 0;
  private apiKeys: string[] = [];
  private keyIndex = 0;
  private lastCloseReason = '';
  private lastCloseCode: number | undefined = undefined;
  private connectionGen = 0;
  private voiceHangoverUntil = 0;

  private currentInputTranscription = '';
  private currentOutputTranscription = '';

  private userAudioChunks: Float32Array[] = [];
  private modelAudioChunks: Float32Array[] = [];
  private currentSession: any = null; // Store session for sending text

  constructor() { }

  setMute(muted: boolean) {
    this.isMuted = muted;
  }

  setAiMute(muted: boolean) {
    this.isAiMuted = muted;
  }

  // Allow sending text messages to the live session
  async sendTextMessage(text: string) {
    if (!this.active || !this.currentSession) {
      console.warn("Cannot send text message: Session not active");
      return;
    }

    try {
      console.log("[GeminiLive] Sending text message:", text);

      // 1. Send Text Turn using the correct SDK method
      // The SDK's Session class does not have a generic `send` method, but has `sendClientContent`.
      // It handles wrapping into { clientContent: ... } automatically.
      await this.currentSession.sendClientContent({
        turns: [
          {
            role: 'user',
            parts: [{ text: text }]
          }
        ],
        turnComplete: true
      });

      // 2. Hack Restored: Send a tiny silent audio frame to force the model to "wake up"
      // This is often needed if the model is purely expecting audio flow
      try {
        const silence = new Float32Array(160); // 10ms at 16kHz
        const pcmBlob = createPcmBlob(silence);
        // Don't await this, just fire and forget to wake up the socket
        this.currentSession.sendRealtimeInput({ audio: pcmBlob });
      } catch (e) {
        console.warn("Failed to send silence trigger", e);
      }

      // Locally echo
      if (this.currentOptions) {
        this.currentOptions.onTranscript(text, 'user', false);
      }
    } catch (e) {
      console.error("Failed to send text message:", e);
    }
  }

  async connect(options: GeminiLiveOptions, isRetry = false) {
    this.currentOptions = options;
    this.isUserInitiatedStop = false; // Reset flag on new connection
    this.setupCompleted = false;

    if (!isRetry) {
      this.apiKeys = parseApiKeys(options.apiKey);
      this.keyIndex = 0;
      this.modelCandidates = getLiveModelCandidates(options.model);
      this.candidateIndex = 0;
      this.lastCloseReason = '';
    }

    if (this.apiKeys.length === 0) {
      options.onStateChange(ConnectionState.ERROR);
      options.onError("請先輸入有效的 Gemini API Key");
      return;
    }

    if (this.active) return;

    const activeKey = this.apiKeys[this.keyIndex] || this.apiKeys[0];
    const activeModel = this.modelCandidates[this.candidateIndex] || options.model;

    try {
      if (this.retryCount === 0 && this.candidateIndex === 0 && this.keyIndex === 0) {
        options.onStateChange(ConnectionState.CONNECTING);
      } else {
        options.onStateChange(ConnectionState.RECONNECTING);
      }

      this.ai = new GoogleGenAI({ apiKey: activeKey, apiVersion: 'v1beta' });

      // Reuse existing AudioContext if available (crucial for retries outside user gesture)
      if (!this.audioContext || this.audioContext.state === 'closed') {
        this.audioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
      } else if (this.audioContext.state !== 'running') {
        await this.audioContext.resume();
      }
      this.audioContext.onstatechange = () => {
        if (this.active && this.audioContext && this.audioContext.state !== 'running' && this.audioContext.state !== 'closed' && document.visibilityState === 'visible') {
          this.audioContext.resume().catch(() => {});
        }
      };

      this.mediaStream = await requestMicrophoneStream(options.microphoneId);
      if (this.isUserInitiatedStop) {
        this.mediaStream.getTracks().forEach(track => track.stop());
        this.mediaStream = null;
        return;
      }

      let combinedStream = this.mediaStream;
      if (options.useSystemAudio) {
        try {
          this.systemStream = await navigator.mediaDevices.getDisplayMedia({
            video: { width: 1, height: 1 },
            audio: { echoCancellation: true }
          });

          this.mixer = new AudioMixer(this.audioContext);
          this.mixer.addStream(this.mediaStream);
          this.mixer.addStream(this.systemStream);
          combinedStream = this.mixer.getMixedStream();
        } catch (e) {
          console.warn("System audio denied or cancelled:", e);
        }
      }

      this.recordedChunks = [];
      try {
        const mimeCandidates = [
          'audio/webm;codecs=opus',
          'audio/webm',
          'audio/mp4;codecs=mp4a.40.2',
          'audio/mp4',
        ];
        const mimeType = mimeCandidates.find((t) => MediaRecorder.isTypeSupported(t)) || '';

        this.mediaRecorder = mimeType
          ? new MediaRecorder(combinedStream, { mimeType })
          : new MediaRecorder(combinedStream);
        const resolvedMime = this.mediaRecorder.mimeType || mimeType || 'audio/webm';

        this.mediaRecorder.ondataavailable = (event) => {
          if (event.data.size > 0) {
            this.recordedChunks.push(event.data);
          }
        };

        this.mediaRecorder.onstop = () => {
          const blob = new Blob(this.recordedChunks, { type: resolvedMime });
          if (options.onSessionEnd) {
            options.onSessionEnd(blob);
            options.onStateChange(ConnectionState.DISCONNECTED); // Ensure state update on Stop
          }
        };

        this.mediaRecorder.start(1000);
      } catch (e) {
        console.error("Failed to initialize MediaRecorder:", e);
      }

      let modelInstructions = "";
      if (options.interactionMode === 'active') {
        modelInstructions = `
          你是 ${options.appName}，一個專業且積極的會議協作者。

          【核心指令 - 主動模式】
          1. **積極參與**：你不只是紀錄者，更是與會者。請仔細聆聽討論，並在適當時機**簡短地**提供價值。
          2. **適時介入**：
             - 當發現討論偏題時，溫和地提醒。
             - 當有人提出問題無人回答時，嘗試提供答案。
             - 當討論陷入僵局時，提供新的觀點或總結目前進度。
          3. **例外狀況 (ALWAYS RESPOND)**：
             - **最高優先順序**: 當收到**文字訊息** (Text Message) 時，代表使用者正在直接對你說話。**必須**立即回答，忽略其他規則。
             - **一般規範**: 保持專業，但不要過度打斷或是廢話。發言應精簡有力。
          `;
      } else {
        // Default to Passive
        modelInstructions = `
          你是 ${options.appName} (也可稱為「小助手」)，在這場會議中擔任**靜默的紀錄者**。
          
          3. **例外狀況 (ALWAYS RESPOND)**：
             - **最高優先順序**: 當收到**文字訊息** (Text Message) 時，代表使用者正在直接對你說話。**必須**立即回答，忽略任何靜默規則。
             - **次要**: 當使用者明確說出喚醒詞（如「小助手」、「${options.appName}」）時，也請立即回答。
             
          4. **回應原則**：
             - 被呼叫或收到文字時，請簡短、直接地回答問題。
             - 回答完畢後，請繼續保持聆聽。
          `;
      }

      // Add Image Generation Capability Instruction
      const imageInstruction = `
      【圖片生成能力】
      如果使用者要求看圖片、照片或視覺範例（例如："給我看一張...的照片"），請務必使用以下 Markdown 格式產生圖片連結：
      ![描述](https://image.pollinations.ai/prompt/{描述}?width=1024&height=768&nologo=true)
      
      規則：
      1. {描述} 必須是詳細的英文描述。例如：使用者說「給我看一隻貓」，你輸出 \`![Cat](https://image.pollinations.ai/prompt/cute%20cat%20fluffy?width=1024&height=768&nologo=true)\`
      2. 不要解釋你在產生圖片，直接給出 Markdown 連結即可。
      `;

      const baseSystemPrompt = modelInstructions + "\n" + imageInstruction;

      let contextPrompt = "";
      if (options.previousContext) {
        contextPrompt = `
          \n【重要：上次會議摘要】
          以下是使用者上傳的上一次會議摘要。請將其視為你已知悉的背景知識。
          
          === 上次會議摘要開始 ===
          ${options.previousContext}
          === 上次會議摘要結束 ===

          `;
      }

      let languagePrompt = "";
      if (options.recordingLanguage === 'en-US') {
        languagePrompt = "這場會議主要使用 English (US) 進行語音轉錄；除非使用者明確指定英文，否則 AI 對話回覆預設使用繁體中文（台灣）。";
      } else if (options.recordingLanguage === 'ja-JP') {
        languagePrompt = "這場會議主要使用日本語進行語音轉錄；除非使用者明確指定日文，否則 AI 對話回覆預設使用繁體中文（台灣）。";
      } else if (options.recordingLanguage === 'zh-TW-nan') {
        languagePrompt = `【語言預設規範（國台語混合／台灣現場口語模式）】
1. 與會者會自然混用「台灣國語」與「台語／臺灣閩南語」（例如同一句中穿插台語詞彙、俗語或口音）。請依實際語意精準理解國台語夾雜內容，不可將台語發音硬猜成毫無關聯的國語諧音錯字。
2. 所有即時語音轉錄（inputAudioTranscription）、AI 回應轉錄（outputAudioTranscription）與文字回覆，一律輸出清楚順暢的【繁體中文（台灣正體字）】，嚴禁使用簡體中文。`;
      } else {
        languagePrompt = `【第一優先語言規範（繁體中文・台灣）】
本系統所有對話、語音辨識與輸出內容一律以【繁體中文（台灣正體字）】為第一優先語言：
1. 即時語音轉錄（inputAudioTranscription）與 AI 回應轉錄（outputAudioTranscription）必須優先辨識台灣國語口音並嚴格輸出台灣繁體中文與台灣慣用術語，嚴禁將背景音誤判為泰語／東南亞語或輸出簡體中文（简体中文）。
2. 除非使用者明確要求切換為其他語言，否則所有口說回覆與文字內容一律使用繁體中文（台灣）。`;
      }

      const finalSystemInstruction = `${baseSystemPrompt}\n${contextPrompt}\n${languagePrompt}\n${options.systemInstruction || ''}`;

      const config = {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: options.voiceName } },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        systemInstruction: finalSystemInstruction,
      };

      const gen = ++this.connectionGen;
      this.setupCompleted = false;
      this.lastCloseCode = undefined;

      const sessionPromise = this.ai.live.connect({
        model: activeModel,
        config: config,
        callbacks: {
          onopen: async () => {
            if (this.connectionGen !== gen || this.isUserInitiatedStop) return;
            this.connectionStartTime = Date.now();
            try {
              this.currentSession = await sessionPromise;
              console.log(`[GeminiLive] Session opened (${activeModel})`);
            } catch (e) {
              console.error("[GeminiLive] Failed to capturing session object:", e);
            }
          },
          onmessage: async (message: LiveServerMessage) => {
            if (this.connectionGen !== gen || this.isUserInitiatedStop) return;
            if (message.setupComplete && !this.setupCompleted) {
              this.setupCompleted = true;
              this.active = true;
              options.onStateChange(ConnectionState.CONNECTED);
              this.startAudioStreaming(sessionPromise, combinedStream, gen);
            }
            this.handleMessage(message, options);
          },
          onclose: (e: CloseEvent) => {
            if (this.connectionGen !== gen) return;
            console.warn(`[GeminiLive] WebSocket closed (${activeModel}). Code: ${e.code}, Reason: "${e.reason}", WasClean: ${e.wasClean}`);
            this.active = false;
            if (Date.now() - this.connectionStartTime > 5000) {
              this.retryCount = 0;
            }

            if (!this.isUserInitiatedStop) {
              this.lastCloseCode = e.code;
              if (e.reason || e.code !== 1000) {
                this.lastCloseReason = e.reason ? `${e.reason} (Code ${e.code})` : `Code ${e.code}`;
              }
              this.handleUnexpectedDisconnect();
            } else {
              options.onStateChange(ConnectionState.DISCONNECTED);
              this.stop();
            }
          },
          onerror: (err: any) => {
            if (this.connectionGen !== gen) return;
            const errMsg = err?.message || err?.toString() || JSON.stringify(err) || 'Unknown WebSocket error';
            console.error(`[GeminiLive] WebSocket error (${activeModel}):`, errMsg, err);
            this.lastCloseReason = errMsg;
            if (!this.setupCompleted || isAudioConfigUnsupportedError(undefined, errMsg)) {
              this.active = false;
              this.handleUnexpectedDisconnect();
              return;
            }
            options.onStateChange(ConnectionState.ERROR);
            options.onError(`WebSocket 錯誤 (${activeModel}): ${errMsg}`);
            this.stop();
          }
        }
      });

      await sessionPromise;

    } catch (error: any) {
      options.onStateChange(ConnectionState.ERROR);
      options.onError(error.message);
      this.stop();
    }
  }

  private startAudioStreaming(sessionPromise: Promise<any>, stream: MediaStream, gen: number) {
    if (!this.audioContext) return;

    try { this.sourceNode?.disconnect(); } catch { }
    try { this.scriptProcessor?.disconnect(); } catch { }
    try { this.silentSink?.disconnect(); } catch { }

    this.sourceNode = this.audioContext.createMediaStreamSource(stream);
    this.scriptProcessor = this.audioContext.createScriptProcessor(4096, 1, 1);

    this.scriptProcessor.onaudioprocess = (e) => {
      if (!this.active || !this.setupCompleted || this.connectionGen !== gen) return;

      const inputData = e.inputBuffer.getChannelData(0);

      const inputSampleRate = this.audioContext?.sampleRate || 16000;

      // Downsample to 16kHz for AI processing if needed
      const downsampledData = downsampleBuffer(inputData, inputSampleRate, 16000);

      let sum = 0;
      for (let i = 0; i < downsampledData.length; i++) {
        sum += downsampledData[i] * downsampledData[i];
      }
      const rms = Math.sqrt(sum / downsampledData.length);

      // Use dynamic threshold from options, default to 0.002 if not set, with 450ms hangover
      const threshold = this.currentOptions?.noiseThreshold !== undefined ? this.currentOptions.noiseThreshold : 0.002;
      const nowMs = Date.now();
      if (!this.isMuted && rms >= threshold) {
        this.voiceHangoverUntil = nowMs + 450;
      }

      let processedData = downsampledData;
      if (this.isMuted || (rms < threshold && nowMs >= this.voiceHangoverUntil)) {
        processedData = new Float32Array(downsampledData.length); // Silence
      }

      const inputDataCopy = new Float32Array(processedData);
      this.userAudioChunks.push(inputDataCopy);

      const pcmBlob = createPcmBlob(processedData);
      sessionPromise.then((session) => {
        if (this.active && this.setupCompleted && this.connectionGen === gen) {
          session.sendRealtimeInput({ audio: pcmBlob });
        }
      }).catch(() => { });
    };

    this.sourceNode.connect(this.scriptProcessor);
    this.silentSink = connectSilentAudioSink(this.audioContext, this.scriptProcessor);
  }

  private flattenAudioChunks(chunks: Float32Array[]): Float32Array {
    const totalLength = chunks.reduce((acc, chunk) => acc + chunk.length, 0);
    const result = new Float32Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.length;
    }
    return result;
  }

  private async handleMessage(message: LiveServerMessage, options: GeminiLiveOptions) {
    if (!this.audioContext) return;

    // Debug logging to see how server responds to text injection
    if (Object.keys(message.serverContent || {}).length > 0) {
      // console.log("[GeminiLive] Server Content:", JSON.stringify(message.serverContent).substring(0, 200));
    }


    const normalizeLiveText = (raw: string) =>
      options.recordingLanguage === 'zh-CN' ? raw : toTaiwanTraditional(raw);

    if (message.serverContent?.outputTranscription) {
      const text = message.serverContent.outputTranscription.text;
      if (typeof text === 'string' && text.length > 0) {
        this.currentOutputTranscription = normalizeLiveText(this.currentOutputTranscription + text);
        options.onTranscript(this.currentOutputTranscription, 'model', true);
      }
    } else if (message.serverContent?.inputTranscription) {
      const text = message.serverContent.inputTranscription.text;
      if (typeof text === 'string' && text.length > 0) {
        this.currentInputTranscription = normalizeLiveText(this.currentInputTranscription + text);
        options.onTranscript(this.currentInputTranscription, 'user', true);
      }
    }

    if (message.serverContent?.turnComplete) {
      if (this.currentInputTranscription.trim()) {
        const userAudioData = this.flattenAudioChunks(this.userAudioChunks);
        // @ts-ignore
        const wavBlob = encodeWAV(userAudioData, 16000).nativeBlob as Blob;
        options.onTranscript(this.currentInputTranscription, 'user', false, wavBlob);
        this.userAudioChunks = [];
      }

      if (this.currentOutputTranscription.trim()) {
        const modelAudioData = this.flattenAudioChunks(this.modelAudioChunks);
        // @ts-ignore
        const wavBlob = encodeWAV(modelAudioData, 24000).nativeBlob as Blob;
        options.onTranscript(this.currentOutputTranscription, 'model', false, wavBlob);
        this.modelAudioChunks = [];
      }

      this.currentInputTranscription = '';
      this.currentOutputTranscription = '';
    }

    const base64Audio = message.serverContent?.modelTurn?.parts?.find((p: any) => p?.inlineData?.data)?.inlineData?.data;
    if (base64Audio) {
      options.onAudioData(0.5);
      if (this.audioContext.state === 'suspended') {
        void this.audioContext.resume();
      }

      const audioBytes = base64ToBytes(base64Audio);
      const usableLen = audioBytes.byteLength - (audioBytes.byteLength % 2);
      const int16 = new Int16Array(audioBytes.buffer, audioBytes.byteOffset, Math.floor(usableLen / 2));
      const float32 = new Float32Array(int16.length);
      for (let i = 0; i < int16.length; i++) {
        float32[i] = int16[i] / 32768.0;
      }
      this.modelAudioChunks.push(float32);

      if (!this.isAiMuted) {
        const audioBuffer = await decodeAudioData(audioBytes, this.audioContext, 24000, 1);
        if (!this.active || !this.audioContext || (this.audioContext.state as AudioContextState) === 'closed') return;
        const startAt = Math.max(this.nextStartTime, this.audioContext.currentTime);
        const source = this.audioContext.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(this.audioContext.destination);
        source.addEventListener('ended', () => this.sources.delete(source));
        source.start(startAt);
        this.nextStartTime = startAt + audioBuffer.duration;
        this.sources.add(source);
      }
    }

    if (message.serverContent?.interrupted) {
      this.sources.forEach(source => { try { source.stop(); } catch (e) { } });
      this.sources.clear();
      this.nextStartTime = 0;
      this.currentOutputTranscription = '';
      this.modelAudioChunks = [];
      options.onTranscript('', 'model', true);
    }
  }

  async stop() {
    this.connectionGen++;
    this.isUserInitiatedStop = true;
    this.setupCompleted = false;
    this.active = false;

    if (this.reconnectTimeoutId) {
      clearTimeout(this.reconnectTimeoutId);
      this.reconnectTimeoutId = null;
    }

    try {
      this.currentSession?.close?.();
    } catch { }
    this.currentSession = null;

    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      this.mediaRecorder.stop();
    }

    this.mediaStream?.getTracks().forEach(track => track.stop());
    this.systemStream?.getTracks().forEach(track => track.stop());
    if (this.mixer) this.mixer.cleanup();
    this.sourceNode?.disconnect();
    this.scriptProcessor?.disconnect();
    this.silentSink?.disconnect();
    this.sourceNode = null;
    this.scriptProcessor = null;
    this.silentSink = null;
    if (this.audioContext) await this.audioContext.close();
    this.mediaStream = null;
    this.systemStream = null;
    this.audioContext = null;
    this.userAudioChunks = [];
    this.modelAudioChunks = [];
    this.isMuted = false;
    this.isAiMuted = false;
    this.retryCount = 0;
  }

  private async handleUnexpectedDisconnect() {
    if (!this.currentOptions) return;

    // If handshake failed before setupComplete or model rejected audio config (e.g. Code 1007 CONTENT_TYPE_AUDIO), try next fallback model or API key
    if (!this.setupCompleted || isAudioConfigUnsupportedError(this.lastCloseCode, this.lastCloseReason)) {
      if (this.candidateIndex + 1 < this.modelCandidates.length) {
        this.candidateIndex++;
        const nextModel = this.modelCandidates[this.candidateIndex];
        console.warn(`[GeminiLive] Setup failed (${this.lastCloseReason}). Trying fallback Live model: ${nextModel}`);
        this.currentOptions.onStateChange(ConnectionState.RECONNECTING);
        await this.stopInternalForRetry();
        await this.connect(this.currentOptions, true);
        return;
      }

      if (this.keyIndex + 1 < this.apiKeys.length) {
        this.keyIndex++;
        this.candidateIndex = 0;
        console.warn(`[GeminiLive] All Live models failed on key #${this.keyIndex}. Trying next API key...`);
        this.currentOptions.onStateChange(ConnectionState.RECONNECTING);
        await this.stopInternalForRetry();
        await this.connect(this.currentOptions, true);
        return;
      }

      const failedModel = this.modelCandidates[this.candidateIndex] || this.currentOptions.model;
      this.currentOptions.onStateChange(ConnectionState.ERROR);
      this.currentOptions.onError(
        `即時語音模型無法連線 (${failedModel})：${this.lastCloseReason || '伺服器拒絕連線'}。請檢查 API Key 配額或於設定中切換「即時語音模型」。`
      );
      await this.stop();
      return;
    }

    if (this.retryCount < this.maxRetries) {
      this.retryCount++;
      const delay = Math.pow(2, this.retryCount) * 1000; // Exponential backoff: 2s, 4s, 8s

      console.log(`Connection lost. Retrying in ${delay}ms... (Attempt ${this.retryCount}/${this.maxRetries})`);
      this.currentOptions.onStateChange(ConnectionState.RECONNECTING);

      this.reconnectTimeoutId = setTimeout(async () => {
        await this.stopInternalForRetry();
        if (this.currentOptions) {
          await this.connect(this.currentOptions, true);
        }
      }, delay);
    } else {
      const lastModel = this.modelCandidates[this.candidateIndex] || this.currentOptions.model;
      console.error('Max retries reached. Last model used:', lastModel);
      this.currentOptions.onStateChange(ConnectionState.DISCONNECTED);
      this.currentOptions.onError(`連線中斷 (${lastModel})：${this.lastCloseReason || '已達最大重試次數'}。`);
      this.stop();
    }
  }

  private async stopInternalForRetry() {
    // Helper to clean up previous session resources without resetting flags like retryCount
    this.active = false;
    try {
      this.currentSession?.close?.();
    } catch { }
    this.currentSession = null;
    // Don't set isUserInitiatedStop because we ARE coming back

    this.mediaStream?.getTracks().forEach(track => track.stop());
    this.systemStream?.getTracks().forEach(track => track.stop());
    if (this.mixer) this.mixer.cleanup();
    this.sourceNode?.disconnect();
    this.scriptProcessor?.disconnect();
    // Do NOT close AudioContext here, as we need to reuse it in `connect` to avoid user-gesture requirement issues
    // if (this.audioContext) await this.audioContext.close();

    this.mediaStream = null;
    this.systemStream = null;
    // this.audioContext = null; // Keep it!
    // Keep chunks? Maybe. But new session might send new history context if configured.
    // For now, clear buffer to avoid sync issues.
    this.userAudioChunks = [];
    this.modelAudioChunks = [];
  }
}

export const testGeminiConnection = async (apiKey: string, modelName: string): Promise<{ success: boolean; message: string }> => {
  try {
    const ai = new GoogleGenAI({ apiKey });
    // Use the v1+ API: ai.models.generateContent (replaces deprecated ai.getGenerativeModel)
    try {
      await ai.models.generateContent({
        model: modelName,
        contents: [{ role: 'user', parts: [{ text: 'Test' }] }],
      });
      return { success: true, message: "連線成功！(Service Operational)" };
    } catch (e: any) {
      console.warn("Connection test warning:", e);
      if (e.message?.includes("API key") || e.message?.includes("API_KEY")) {
        return { success: false, message: "API Key 無效或過期" };
      }
      if (e.message?.includes("not found") || e.message?.includes("INVALID_ARGUMENT")) {
        return { success: false, message: `模型 ${modelName} 不存在或無法存取` };
      }
      return { success: false, message: e.message || "連線失敗" };
    }
  } catch (error: any) {
    return { success: false, message: error.message || "連線測試失敗" };
  }
};

export const testGeminiAllKeysConnection = async (rawKeys: string, modelName: string): Promise<{ success: boolean; message: string }> => {
  const keys = parseApiKeys(rawKeys);
  if (keys.length === 0) {
    return { success: false, message: "請先輸入 Gemini API Key" };
  }
  if (keys.length === 1) {
    return testGeminiConnection(keys[0], modelName);
  }

  const results = await Promise.all(
    keys.map(async (k, idx) => {
      const res = await testGeminiConnection(k, modelName);
      return { idx: idx + 1, tail: k.slice(-4), ...res };
    })
  );

  const okList = results.filter((r) => r.success);
  if (okList.length === keys.length) {
    return {
      success: true,
      message: `連線成功！全部 ${keys.length} 組 Key 皆可正常使用 (${modelName})`,
    };
  }
  if (okList.length > 0) {
    const failedSummary = results
      .filter((r) => !r.success)
      .map((r) => `Key #${r.idx}(...${r.tail}): ${r.message}`)
      .join('；');
    return {
      success: true,
      message: `${okList.length}/${keys.length} 組 Key 可用（正常：${okList.map((r) => `#${r.idx}`).join(', ')}）；其餘：${failedSummary}`,
    };
  }
  return {
    success: false,
    message: `全部 ${keys.length} 組 Key 測試失敗：${results.map((r) => `Key #${r.idx}(...${r.tail}) ${r.message}`).join('；')}`,
  };
};
