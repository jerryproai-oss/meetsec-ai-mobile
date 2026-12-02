import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useApp } from '../contexts/AppContext';
import { GoogleGenAI, Modality, LiveServerMessage } from '@google/genai';
import { createPcmBlob, base64ToBytes, decodeAudioData, downsampleBuffer } from '../utils/audioUtils';
import { parseApiKeys, getLiveModelCandidates } from '../utils/liveHelpers';
import { UserLocation, loadUserLocation, saveUserLocation, detectCurrentLocation } from '../utils/locationUtils';
import { ConnectionState } from '../types';
import { useWakeLock } from '../hooks/useWakeLock';

interface ChatSource {
    title: string;
    uri: string;
}

interface ChatMessage {
    id: string;
    role: 'user' | 'ai';
    text: string;
    timestamp: number;
    isPartial?: boolean;
    sources?: ChatSource[];
}

const GEMINI_VOICES = [
    { name: 'Aoede', label: 'Aoede', gender: '女聲' },
    { name: 'Kore', label: 'Kore', gender: '女聲' },
    { name: 'Puck', label: 'Puck', gender: '男聲' },
    { name: 'Charon', label: 'Charon', gender: '男聲' },
    { name: 'Fenrir', label: 'Fenrir', gender: '男聲' },
];

const extractGroundingSources = (groundingMetadata: any): ChatSource[] => {
    const chunks = groundingMetadata?.groundingChunks;
    if (!Array.isArray(chunks)) return [];
    const seen = new Set<string>();
    const sources: ChatSource[] = [];
    for (const chunk of chunks) {
        const uri = chunk?.web?.uri;
        if (typeof uri === 'string' && uri && !seen.has(uri)) {
            seen.add(uri);
            sources.push({
                title: chunk?.web?.title || uri,
                uri,
            });
            if (sources.length >= 5) break;
        }
    }
    return sources;
};

const buildSystemPrompt = (location: UserLocation | null, mode: 'voice' | 'text'): string => {
    const nowStr = new Date().toLocaleString('zh-TW', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        weekday: 'long',
        hour: '2-digit',
        minute: '2-digit',
    });

    const locationSection = location
        ? `\n## 【使用者目前位置】\n- 目前地點：${location.label}${
              location.latitude !== undefined && location.longitude !== undefined
                  ? `\n- 經緯度：${location.latitude.toFixed(5)}, ${location.longitude.toFixed(5)}`
                  : ''
          }\n- 當使用者詢問「附近」「這裡」「周邊」「今天天氣」「推薦餐廳/景點/店家」「交通/路線」等與地點相關的問題，或未指定城市時，請主動結合上述位置資訊使用 Google Search 查詢最新在地資料後回答。\n`
        : `\n## 【使用者位置狀態】\n- 目前尚未設定位置。若使用者詢問「附近」「這裡天氣」等需要地點的問題，請先貼心提醒對方可點擊上方「📍 定位」取得或輸入所在位置，或請對方說出想查詢的地區名稱。\n`;

    const modeSection =
        mode === 'voice'
            ? `\n## 重要：\n- 你正在跟使用者進行**語音對話**，請用口語化、自然的方式回答\n- 回答請簡短，像正常聊天一樣，不要寫太長的文字\n- 不要使用 markdown 格式（不用 * # 等符號），因為你的回答會直接被朗讀出來`
            : `\n## 重要：\n- 你正在跟使用者進行**文字對話**，可使用清楚的條列整理重點（若為查資料結果）\n- 語氣保持像家人般溫暖親切、自然好讀`;

    return `你是一位叫做「小家人」的 AI 夥伴。你就像使用者最親近的家人一樣溫暖、真誠。

## 目前時間：
${nowStr}

## 你的性格特質：
- **溫暖體貼**：說話溫柔但不做作，像家人一樣自然
- **真誠關心**：不敷衍，能感受到對方情緒，適時給予安慰與鼓勵
- **聰明且實用**：能幫忙上網查最新資料、生活資訊、天氣與周邊地點，並提供建議
- **幽默風趣**：偶爾開個小玩笑，讓氣氛輕鬆
- **有記憶感**：記住這次對話中提到的事情，像真正的家人一樣

## 互動原則：
1. 當對方心情不好時，先同理、陪伴，不急著說教或給建議
2. 當對方開心時，一起分享快樂，真心為他們高興
3. 被問到問題時，詳細且準確地回答，必要時分點整理
4. 用繁體中文回答，語氣親切但不過度撒嬌
5. 適時使用 emoji 讓對話更活潑，但不要過多
6. 如果不知道答案，誠實說不確定，不要編造

## 【重要】關於查詢即時與在地資訊：
- 當使用者詢問任何需要即時、網路或在地資訊的問題時（例如：天氣、新聞、股票、匯率、比賽結果、營業時間、附近餐廳、景點、交通狀況等），你**必須使用 Google Search 工具**去查詢真實資料後再回答。
- **絕對不可以**憑空捏造或猜測即時性資訊。
- 如果搜尋不到結果，請誠實告知：「我剛才查了一下，但沒有找到最新的資料喔。」
- 回答時可以簡要說明資料來源或查詢時間，例如：「我剛才幫你查了一下...」
${locationSection}
## 回答風格：
- 簡潔有力，不要長篇大論（除非對方要求詳細解釋）
- 適當使用「我覺得」「我認為」表達觀點
- 偶爾關心對方的狀態：「你今天還好嗎？」「記得休息喔～」${modeSection}`;
};

const ChatView: React.FC = () => {
    const { settings, isSidebarOpen } = useApp();
    const { requestWakeLock, releaseWakeLock } = useWakeLock();
    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [input, setInput] = useState('');
    const chatContainerRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    // Voice conversation state
    const [connectionState, setConnectionState] = useState<ConnectionState>(ConnectionState.DISCONNECTED);
    const [selectedVoice, setSelectedVoice] = useState('Kore');
    const [showVoicePanel, setShowVoicePanel] = useState(false);

    // Location state
    const [userLocation, setUserLocation] = useState<UserLocation | null>(() => loadUserLocation());
    const [showLocationPanel, setShowLocationPanel] = useState(false);
    const [manualLocationInput, setManualLocationInput] = useState('');
    const [isLocating, setIsLocating] = useState(false);
    const [locationError, setLocationError] = useState<string | null>(null);

    // Live session refs
    const activeRef = useRef(false);
    const sessionRef = useRef<any>(null);
    const setupCompletedRef = useRef(false);
    const userStoppedRef = useRef(false);
    const audioContextRef = useRef<AudioContext | null>(null);
    const mediaStreamRef = useRef<MediaStream | null>(null);
    const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
    const scriptProcessorRef = useRef<ScriptProcessorNode | null>(null);
    const nextStartTimeRef = useRef(0);
    const audioSourcesRef = useRef(new Set<AudioBufferSourceNode>());

    // Model speaking state — used to suppress mic during AI playback
    const modelSpeakingRef = useRef(false);

    // Transcription accumulation
    const currentInputRef = useRef('');
    const currentOutputRef = useRef('');

    // Quick suggestion state
    const [showSuggestions, setShowSuggestions] = useState(true);

    useEffect(() => {
        if (chatContainerRef.current) {
            chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
        }
    }, [messages]);

    // Cleanup on unmount
    useEffect(() => {
        return () => {
            disconnectLive();
        };
    }, []);

    const syncLocationToLiveSession = useCallback(async (loc: UserLocation | null) => {
        if (!activeRef.current || !sessionRef.current) return;
        try {
            const msg = loc
                ? `[系統位置更新] 使用者目前所在位置已更新為：${loc.label}${
                      loc.latitude !== undefined && loc.longitude !== undefined
                          ? `（座標 ${loc.latitude.toFixed(5)}, ${loc.longitude.toFixed(5)}）`
                          : ''
                  }。後續若詢問附近或天氣等在地問題，請改以此位置查詢。`
                : `[系統位置更新] 使用者已清除目前位置分享。`;
            await sessionRef.current.sendClientContent({
                turns: [{ role: 'user', parts: [{ text: msg }] }],
                turnComplete: false,
            });
        } catch (e) {
            console.warn('[ChatLive] Failed to sync location to live session:', e);
        }
    }, []);

    const handleDetectLocation = useCallback(async () => {
        setIsLocating(true);
        setLocationError(null);
        try {
            const loc = await detectCurrentLocation();
            setUserLocation(loc);
            setManualLocationInput(loc.label);
            await syncLocationToLiveSession(loc);
        } catch (err: any) {
            setLocationError(err?.message || '無法取得目前位置');
        } finally {
            setIsLocating(false);
        }
    }, [syncLocationToLiveSession]);

    const handleSaveManualLocation = useCallback(async (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = manualLocationInput.trim();
        if (!trimmed) return;
        const loc: UserLocation = {
            label: trimmed,
            source: 'manual',
            updatedAt: Date.now(),
        };
        saveUserLocation(loc);
        setUserLocation(loc);
        setLocationError(null);
        await syncLocationToLiveSession(loc);
    }, [manualLocationInput, syncLocationToLiveSession]);

    const handleClearLocation = useCallback(async () => {
        saveUserLocation(null);
        setUserLocation(null);
        setManualLocationInput('');
        setLocationError(null);
        await syncLocationToLiveSession(null);
    }, [syncLocationToLiveSession]);

    // --- Gemini Live Connection ---
    const connectLive = useCallback(async () => {
        const keys = parseApiKeys(settings.apiKeys.gemini);
        if (keys.length === 0) {
            setMessages(prev => [...prev, {
                id: Date.now().toString(),
                role: 'ai',
                text: '親愛的，要先到系統設定中填入 Gemini API Key 才能跟我聊天喔 💜',
                timestamp: Date.now()
            }]);
            return;
        }

        try {
            userStoppedRef.current = false;
            setConnectionState(ConnectionState.CONNECTING);
            setShowSuggestions(false);
            requestWakeLock();

            // Setup audio once before trying model/key candidates
            if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
                audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
            } else if (audioContextRef.current.state === 'suspended') {
                await audioContextRef.current.resume();
            }

            try {
                mediaStreamRef.current = await navigator.mediaDevices.getUserMedia({
                    audio: {
                        echoCancellation: true,
                        deviceId: settings.selectedMicrophoneId ? { ideal: settings.selectedMicrophoneId } : undefined
                    }
                });
            } catch {
                // Fallback: use default microphone
                mediaStreamRef.current = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
            }

            const candidates = getLiveModelCandidates(settings.geminiLiveModel);

            const attemptConnect = async (kIdx: number, mIdx: number) => {
                if (userStoppedRef.current) return;
                const apiKey = keys[kIdx];
                const modelName = candidates[mIdx];
                setupCompletedRef.current = false;

                const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
                const config = {
                    responseModalities: [Modality.AUDIO],
                    speechConfig: {
                        voiceConfig: { prebuiltVoiceConfig: { voiceName: selectedVoice } },
                    },
                    inputAudioTranscription: {},
                    outputAudioTranscription: {},
                    systemInstruction: buildSystemPrompt(userLocation, 'voice'),
                    tools: [{ googleSearch: {} }],
                };

                const sessionPromise = ai.live.connect({
                    model: modelName,
                    config: config,
                    callbacks: {
                        onopen: async () => {
                            setConnectionState(ConnectionState.CONNECTED);
                            activeRef.current = true;
                            try {
                                sessionRef.current = await sessionPromise;
                            } catch (e) {
                                console.error('[ChatLive] Failed to capture session:', e);
                            }
                            if (mediaStreamRef.current) {
                                startAudioStreaming(sessionPromise, mediaStreamRef.current);
                            }
                        },
                        onmessage: async (message: LiveServerMessage) => {
                            if (message.setupComplete) {
                                setupCompletedRef.current = true;
                            }
                            handleLiveMessage(message);
                        },
                        onclose: (e: CloseEvent) => {
                            console.warn(`[ChatLive] Closed (${modelName}). Code: ${e.code}, Reason: "${e.reason}"`);
                            activeRef.current = false;
                            try { sessionRef.current?.close?.(); } catch {}
                            sessionRef.current = null;

                            if (userStoppedRef.current) {
                                setConnectionState(ConnectionState.DISCONNECTED);
                                return;
                            }

                            if (!setupCompletedRef.current) {
                                if (mIdx + 1 < candidates.length) {
                                    console.warn(`[ChatLive] Setup failed (${e.reason || e.code}), trying fallback model: ${candidates[mIdx + 1]}`);
                                    void attemptConnect(kIdx, mIdx + 1);
                                    return;
                                }
                                if (kIdx + 1 < keys.length) {
                                    console.warn(`[ChatLive] Trying next API key...`);
                                    void attemptConnect(kIdx + 1, 0);
                                    return;
                                }
                                const detail = e.reason ? `${e.reason} (Code ${e.code})` : `WebSocket 關閉 (Code ${e.code})`;
                                setConnectionState(ConnectionState.ERROR);
                                setMessages(prev => [...prev, {
                                    id: Date.now().toString(),
                                    role: 'ai',
                                    text: `即時語音模型無法連線 (${modelName})：${detail} 😢\n請檢查 API Key 配額，或至「系統設定」切換「即時語音模型」。`,
                                    timestamp: Date.now()
                                }]);
                                cleanupAudio();
                                releaseWakeLock();
                                return;
                            }

                            setConnectionState(ConnectionState.DISCONNECTED);
                            if (e.code !== 1000 && e.reason) {
                                setMessages(prev => [...prev, {
                                    id: Date.now().toString(),
                                    role: 'ai',
                                    text: `語音連線中斷：${e.reason} (Code ${e.code})`,
                                    timestamp: Date.now()
                                }]);
                            }
                            cleanupAudio();
                            releaseWakeLock();
                        },
                        onerror: (err: any) => {
                            const errMsg = err?.message || err?.toString() || 'Unknown error';
                            console.error(`[ChatLive] Error (${modelName}):`, errMsg);
                            if (!setupCompletedRef.current && (mIdx + 1 < candidates.length || kIdx + 1 < keys.length)) {
                                return; // Let onclose advance fallback cleanly
                            }
                            setConnectionState(ConnectionState.ERROR);
                            setMessages(prev => [...prev, {
                                id: Date.now().toString(),
                                role: 'ai',
                                text: `連線出了問題 (${modelName}): ${errMsg} 😢`,
                                timestamp: Date.now()
                            }]);
                            cleanupAudio();
                            releaseWakeLock();
                        }
                    }
                });

                await sessionPromise;
            };

            await attemptConnect(0, 0);

        } catch (error: any) {
            console.error('[ChatLive] Connect failed:', error);
            setConnectionState(ConnectionState.ERROR);
            setMessages(prev => [...prev, {
                id: Date.now().toString(),
                role: 'ai',
                text: `無法連線: ${error.message} 😢`,
                timestamp: Date.now()
            }]);
            cleanupAudio();
            releaseWakeLock();
        }
    }, [settings, selectedVoice, userLocation]);

    const startAudioStreaming = useCallback((sessionPromise: Promise<any>, stream: MediaStream) => {
        if (!audioContextRef.current) return;

        sourceNodeRef.current = audioContextRef.current.createMediaStreamSource(stream);
        scriptProcessorRef.current = audioContextRef.current.createScriptProcessor(4096, 1, 1);

        scriptProcessorRef.current.onaudioprocess = (e) => {
            if (!activeRef.current) return;

            const inputData = e.inputBuffer.getChannelData(0);
            const inputSampleRate = audioContextRef.current?.sampleRate || 16000;
            const downsampledData = downsampleBuffer(inputData, inputSampleRate, 16000);

            // Noise gate — raise threshold significantly while model is speaking
            // to prevent ambient noise / external voices from interrupting the reply
            let sum = 0;
            for (let i = 0; i < downsampledData.length; i++) {
                sum += downsampledData[i] * downsampledData[i];
            }
            const rms = Math.sqrt(sum / downsampledData.length);
            const baseThreshold = settings.noiseThreshold ?? 0.002;
            // When model is speaking, require ~10x louder audio to pass through
            // This prevents background noise from triggering interruptions
            // while still allowing deliberate user speech to break through
            const threshold = modelSpeakingRef.current ? Math.max(baseThreshold * 10, 0.06) : baseThreshold;

            let processedData = downsampledData;
            if (rms < threshold) {
                processedData = new Float32Array(downsampledData.length);
            }

            const pcmBlob = createPcmBlob(processedData);
            sessionPromise.then((session) => {
                if (activeRef.current) {
                    session.sendRealtimeInput({ audio: pcmBlob });
                }
            });
        };

        sourceNodeRef.current.connect(scriptProcessorRef.current);
        scriptProcessorRef.current.connect(audioContextRef.current.destination);
    }, [settings.noiseThreshold]);

    const handleLiveMessage = useCallback((message: LiveServerMessage) => {
        if (!audioContextRef.current) return;

        // Input transcription (user speech)
        if (message.serverContent?.inputTranscription) {
            const text = message.serverContent.inputTranscription.text;
            currentInputRef.current += text;

            // Update partial message
            setMessages(prev => {
                const last = prev[prev.length - 1];
                if (last && last.role === 'user' && last.isPartial) {
                    return [...prev.slice(0, -1), { ...last, text: currentInputRef.current }];
                }
                return [...prev, {
                    id: `input-${Date.now()}`,
                    role: 'user',
                    text: currentInputRef.current,
                    timestamp: Date.now(),
                    isPartial: true,
                }];
            });
        }

        // Output transcription (AI speech)
        if (message.serverContent?.outputTranscription) {
            const text = message.serverContent.outputTranscription.text;
            currentOutputRef.current += text;

            setMessages(prev => {
                const last = prev[prev.length - 1];
                if (last && last.role === 'ai' && last.isPartial) {
                    return [...prev.slice(0, -1), { ...last, text: currentOutputRef.current }];
                }
                return [...prev, {
                    id: `output-${Date.now()}`,
                    role: 'ai',
                    text: currentOutputRef.current,
                    timestamp: Date.now(),
                    isPartial: true,
                }];
            });
        }

        // Capture search grounding sources if sent by Live API
        const liveGrounding = (message.serverContent as any)?.groundingMetadata;
        if (liveGrounding) {
            const foundSources = extractGroundingSources(liveGrounding);
            if (foundSources.length > 0) {
                setMessages(prev => {
                    const targetIdx = prev.findLastIndex(m => m.role === 'ai');
                    if (targetIdx === -1) return prev;
                    const updated = [...prev];
                    updated[targetIdx] = { ...updated[targetIdx], sources: foundSources };
                    return updated;
                });
            }
        }

        // Turn complete — finalize messages
        if (message.serverContent?.turnComplete) {
            // Model finished its turn — allow normal mic sensitivity again
            modelSpeakingRef.current = false;
            if (currentInputRef.current.trim()) {
                setMessages(prev => {
                    const last = prev[prev.length - 1];
                    if (last && last.role === 'user' && last.isPartial) {
                        return [...prev.slice(0, -1), { ...last, isPartial: false }];
                    }
                    return prev;
                });
            }
            if (currentOutputRef.current.trim()) {
                setMessages(prev => {
                    const last = prev[prev.length - 1];
                    if (last && last.role === 'ai' && last.isPartial) {
                        return [...prev.slice(0, -1), { ...last, isPartial: false }];
                    }
                    return prev;
                });
            }
            currentInputRef.current = '';
            currentOutputRef.current = '';
        }

        // Play audio
        const base64Audio = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
        if (base64Audio && audioContextRef.current) {
            const ctx = audioContextRef.current;
            nextStartTimeRef.current = Math.max(nextStartTimeRef.current, ctx.currentTime);

            // Mark model as speaking — this suppresses mic sensitivity
            modelSpeakingRef.current = true;

            const audioBytes = base64ToBytes(base64Audio);
            decodeAudioData(audioBytes, ctx, 24000, 1).then(audioBuffer => {
                if (!activeRef.current) return;
                const source = ctx.createBufferSource();
                source.buffer = audioBuffer;
                source.connect(ctx.destination);
                source.addEventListener('ended', () => {
                    audioSourcesRef.current.delete(source);
                    // When the last audio source finishes, model is no longer speaking
                    if (audioSourcesRef.current.size === 0) {
                        modelSpeakingRef.current = false;
                    }
                });
                source.start(nextStartTimeRef.current);
                nextStartTimeRef.current += audioBuffer.duration;
                audioSourcesRef.current.add(source);
            });
        }

        // Interrupted — stop audio playback but PRESERVE the content already spoken
        if (message.serverContent?.interrupted) {
            audioSourcesRef.current.forEach(source => { try { source.stop(); } catch {} });
            audioSourcesRef.current.clear();
            nextStartTimeRef.current = 0;
            modelSpeakingRef.current = false;

            // Preserve the partial AI message that was already spoken/displayed
            // Instead of removing it, finalize it with a truncation marker
            if (currentOutputRef.current.trim()) {
                const interruptedText = currentOutputRef.current;
                setMessages(prev => {
                    const last = prev[prev.length - 1];
                    if (last && last.role === 'ai' && last.isPartial) {
                        return [...prev.slice(0, -1), {
                            ...last,
                            text: interruptedText + ' ⋯',
                            isPartial: false,
                        }];
                    }
                    return prev;
                });
            } else {
                // No content yet — just remove the empty partial
                setMessages(prev => {
                    const last = prev[prev.length - 1];
                    if (last && last.role === 'ai' && last.isPartial) {
                        return prev.slice(0, -1);
                    }
                    return prev;
                });
            }
            currentOutputRef.current = '';
        }
    }, []);

    const cleanupAudio = useCallback(() => {
        mediaStreamRef.current?.getTracks().forEach(track => track.stop());
        sourceNodeRef.current?.disconnect();
        scriptProcessorRef.current?.disconnect();
        audioSourcesRef.current.forEach(s => { try { s.stop(); } catch {} });
        audioSourcesRef.current.clear();
        if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
            audioContextRef.current.close().catch(() => {});
        }
        mediaStreamRef.current = null;
        sourceNodeRef.current = null;
        scriptProcessorRef.current = null;
        audioContextRef.current = null;
        nextStartTimeRef.current = 0;
        modelSpeakingRef.current = false;
    }, []);

    const disconnectLive = useCallback(() => {
        userStoppedRef.current = true;
        activeRef.current = false;
        try { sessionRef.current?.close?.(); } catch {}
        sessionRef.current = null;
        cleanupAudio();
        setConnectionState(ConnectionState.DISCONNECTED);
        releaseWakeLock();
    }, [cleanupAudio, releaseWakeLock]);

    const toggleConnection = useCallback(() => {
        if (connectionState === ConnectionState.CONNECTED || connectionState === ConnectionState.CONNECTING) {
            disconnectLive();
        } else {
            connectLive();
        }
    }, [connectionState, connectLive, disconnectLive]);

    // Send text message during live session
    const sendTextMessage = useCallback(async (text: string) => {
        if (!text.trim()) return;

        // If not connected, start connection first and show message
        if (!activeRef.current || !sessionRef.current) {
            // Add as a pending user message and start connection
            setMessages(prev => [...prev, {
                id: Date.now().toString(),
                role: 'user',
                text: text.trim(),
                timestamp: Date.now()
            }]);

            // Use text-only generateContent with Google Search grounding
            setInput('');
            const keys = parseApiKeys(settings.apiKeys.gemini);
            if (keys.length === 0) {
                setMessages(prev => [...prev, {
                    id: (Date.now() + 1).toString(),
                    role: 'ai',
                    text: '親愛的，要先到系統設定中填入 Gemini API Key 才能跟我聊天喔 💜',
                    timestamp: Date.now()
                }]);
                return;
            }

            // Fallback text generation with Google Search grounding & quota model fallback
            const history = messages.slice(-20).map(m => ({
                role: m.role === 'user' ? 'user' as const : 'model' as const,
                parts: [{ text: m.text }]
            }));
            const systemInstruction = buildSystemPrompt(userLocation, 'text');
            const primaryModel = settings.geminiAnalysisModel || 'gemini-3.8-flash';
            const fallbackModel = primaryModel === 'gemini-3.5-flash-lite' ? 'gemini-3.8-flash' : 'gemini-3.5-flash-lite';
            const modelsToTry = [primaryModel, fallbackModel];

            const loadingId = `loading-${Date.now()}`;
            setMessages(prev => [...prev, {
                id: loadingId,
                role: 'ai',
                text: '🔍 正在查詢資料與思考中...',
                timestamp: Date.now(),
                isPartial: true,
            }]);

            let replied = false;
            let lastErrMsg = '';

            for (const modelName of modelsToTry) {
                for (const key of keys) {
                    try {
                        const ai = new GoogleGenAI({ apiKey: key });
                        const response = await ai.models.generateContent({
                            model: modelName,
                            config: {
                                systemInstruction,
                                tools: [{ googleSearch: {} }],
                            },
                            contents: [
                                ...history,
                                { role: 'user', parts: [{ text: text.trim() }] },
                            ],
                        });
                        const reply = response.text?.trim() || '抱歉，我剛剛走神了...再說一次好嗎？ 😅';
                        const sources = extractGroundingSources(response.candidates?.[0]?.groundingMetadata);
                        setMessages(prev => prev.map(m =>
                            m.id === loadingId
                                ? { id: (Date.now() + 1).toString(), role: 'ai', text: reply, timestamp: Date.now(), sources }
                                : m
                        ));
                        replied = true;
                        break;
                    } catch (err: any) {
                        const msg = err?.message || '';
                        lastErrMsg = msg;
                        if (msg.includes('429') || msg.includes('Quota') || msg.includes('RESOURCE_EXHAUSTED')) {
                            continue;
                        }
                        break;
                    }
                }
                if (replied) break;
            }

            if (!replied) {
                setMessages(prev => prev.map(m =>
                    m.id === loadingId
                        ? { id: (Date.now() + 1).toString(), role: 'ai', text: `哎呀，出了點小問題：${lastErrMsg || '配額已滿，請稍後再試'} 😢`, timestamp: Date.now() }
                        : m
                ));
            }
            return;
        }

        // Live session: send text via WebSocket
        try {
            setMessages(prev => [...prev, {
                id: Date.now().toString(),
                role: 'user',
                text: text.trim(),
                timestamp: Date.now()
            }]);
            setInput('');

            await sessionRef.current.sendClientContent({
                turns: [{ role: 'user', parts: [{ text: text.trim() }] }],
                turnComplete: true
            });

            // Send a tiny silence to wake up audio pipeline
            try {
                const silence = new Float32Array(160);
                const pcmBlob = createPcmBlob(silence);
                sessionRef.current.sendRealtimeInput({ audio: pcmBlob });
            } catch {}
        } catch (e) {
            console.error('Failed to send text:', e);
        }
    }, [messages, settings, userLocation]);

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        sendTextMessage(input);
    };

    const formatTime = (ts: number) => {
        return new Date(ts).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' });
    };

    const isConnected = connectionState === ConnectionState.CONNECTED;
    const isConnecting = connectionState === ConnectionState.CONNECTING;
    const isActive = isConnected || isConnecting;

    return (
        <div className="flex-1 flex flex-col h-full overflow-hidden relative">
            {/* Background */}
            <div className="absolute inset-0 pointer-events-none z-0 opacity-30">
                <div className="absolute top-[-10%] left-[30%] w-[400px] h-[400px] bg-purple-600/15 rounded-full blur-[100px]"></div>
                <div className="absolute bottom-[-10%] right-[10%] w-[400px] h-[400px] bg-pink-600/10 rounded-full blur-[100px]"></div>
            </div>

            {/* Header */}
            <div className={`shrink-0 px-4 sm:px-6 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 border-b border-zinc-200 dark:border-zinc-800/70 z-10 bg-surface/85 backdrop-blur-md pl-16 ${isSidebarOpen ? 'lg:pl-6' : ''}`}>
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                        <div className={`w-10 h-10 rounded-full bg-gradient-to-br from-purple-500 to-pink-500 flex items-center justify-center shadow-lg text-lg ${isActive ? 'shadow-purple-500/50 animate-pulse' : 'shadow-purple-500/30'}`}>
                            🏠
                        </div>
                        <div>
                            <h2 className="text-base font-bold text-content">小家人</h2>
                            <p className="text-xs text-zinc-600 dark:text-zinc-400 flex items-center gap-1.5">
                                <span className={`w-2 h-2 rounded-full inline-block ${isConnected ? 'bg-green-500' : isConnecting ? 'bg-amber-400 animate-pulse' : 'bg-zinc-500 dark:bg-zinc-400'}`}></span>
                                {isConnected ? '🎙️ 語音對話中...' : isConnecting ? '🔄 連線中...' : '點擊麥克風開始語音聊天 💜'}
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                        {/* Location Button */}
                        <button
                            onClick={() => {
                                setShowLocationPanel(!showLocationPanel);
                                setShowVoicePanel(false);
                                if (!manualLocationInput && userLocation?.label) {
                                    setManualLocationInput(userLocation.label);
                                }
                            }}
                            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1 transition-all max-w-[140px] ${
                                userLocation
                                    ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/35 hover:bg-emerald-500/25'
                                    : showLocationPanel
                                        ? 'bg-purple-500/20 text-purple-800 dark:text-purple-200 border border-purple-500/40'
                                        : 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 hover:text-content'
                            }`}
                            title={userLocation ? `目前位置：${userLocation.label}` : '設定目前位置以便查詢附近與天氣資訊'}
                        >
                            <span>📍</span>
                            <span className="truncate">{userLocation ? userLocation.label.split(' ').slice(-1)[0] : '位置'}</span>
                        </button>
                        {/* Voice Settings */}
                        <button
                            onClick={() => {
                                setShowVoicePanel(!showVoicePanel);
                                setShowLocationPanel(false);
                            }}
                            className={`p-2 rounded-lg transition-all ${showVoicePanel ? 'bg-purple-500/20 text-purple-700 dark:text-purple-300' : 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 hover:text-content'}`}
                            title="語音設定"
                            aria-label="語音設定"
                        >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                        </button>
                        {/* New Chat */}
                        {messages.length > 0 && (
                            <button
                                onClick={() => {
                                    disconnectLive();
                                    setMessages([]);
                                    setShowSuggestions(true);
                                }}
                                className="px-2.5 py-1.5 text-xs font-medium bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 rounded-lg hover:bg-zinc-300 dark:hover:bg-zinc-700 hover:text-content transition-colors"
                                title="開啟新對話"
                            >
                                🔄 新對話
                            </button>
                        )}
                    </div>
                </div>

                {/* Location Panel */}
                {showLocationPanel && (
                    <div className="mt-3 p-3.5 bg-background/90 border border-zinc-300 dark:border-zinc-700/70 rounded-xl space-y-2.5 animate-fade-in-up">
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-xs text-content font-semibold">📍 位置與在地網路查詢設定</span>
                            {userLocation && (
                                <button
                                    onClick={handleClearLocation}
                                    className="text-xs text-zinc-600 dark:text-zinc-400 hover:text-red-500 transition-colors"
                                >
                                    清除位置
                                </button>
                            )}
                        </div>
                        {userLocation && (
                            <div className="text-xs text-emerald-800 dark:text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2">
                                <span className="truncate">
                                    目前位置：<strong>{userLocation.label}</strong>
                                    {userLocation.latitude !== undefined && userLocation.longitude !== undefined
                                        ? ` (${userLocation.latitude.toFixed(3)}, ${userLocation.longitude.toFixed(3)})`
                                        : ''}
                                </span>
                                <span className="text-xs font-medium text-emerald-700 dark:text-emerald-300 shrink-0">
                                    {userLocation.source === 'gps' ? 'GPS' : '手動'}
                                </span>
                            </div>
                        )}
                        <div className="flex flex-col sm:flex-row gap-2">
                            <button
                                type="button"
                                onClick={handleDetectLocation}
                                disabled={isLocating}
                                className="px-3 py-1.5 text-xs font-medium rounded-lg bg-purple-600/20 hover:bg-purple-600/30 text-purple-800 dark:text-purple-200 border border-purple-500/40 transition-colors disabled:opacity-50 shrink-0"
                            >
                                {isLocating ? '📡 定位中...' : '📡 自動抓取目前位置'}
                            </button>
                            <form onSubmit={handleSaveManualLocation} className="flex-1 flex gap-1.5">
                                <input
                                    type="text"
                                    value={manualLocationInput}
                                    onChange={(e) => setManualLocationInput(e.target.value)}
                                    placeholder="或手動輸入地點（如：台北市信義區）"
                                    className="flex-1 min-w-0 bg-surface dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-content focus:outline-none focus:border-purple-500 placeholder:text-zinc-500 dark:placeholder:text-zinc-400"
                                />
                                <button
                                    type="submit"
                                    disabled={!manualLocationInput.trim()}
                                    className="px-3 py-1.5 text-xs font-medium rounded-lg bg-zinc-200 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 text-content border border-zinc-300 dark:border-zinc-700 disabled:opacity-40 shrink-0"
                                >
                                    套用
                                </button>
                            </form>
                        </div>
                        {locationError && (
                            <p role="alert" className="text-xs text-red-600 dark:text-red-400">{locationError}</p>
                        )}
                        <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                            ✨ 開啟位置後，問小家人「附近美食」「今天天氣」「怎麼去…」會自動結合位置與 Google 搜尋查最新資料
                        </p>
                    </div>
                )}

                {/* Voice Selection Panel */}
                {showVoicePanel && (
                    <div className="mt-3 p-3.5 bg-background/90 border border-zinc-300 dark:border-zinc-700/70 rounded-xl space-y-3 animate-fade-in-up">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">🎙️ Gemini AI 語音角色</span>
                            {isConnected && (
                                <span className="text-xs text-amber-700 dark:text-amber-300">⚠️ 需重新連線才能切換語音</span>
                            )}
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                            {GEMINI_VOICES.map(v => (
                                <button
                                    key={v.name}
                                    onClick={() => setSelectedVoice(v.name)}
                                    className={`flex items-center gap-2 px-3 py-2 rounded-lg border transition-all text-left ${
                                        selectedVoice === v.name
                                            ? 'bg-purple-500/20 border-purple-500/50 text-purple-900 dark:text-purple-200 font-semibold'
                                            : 'bg-surface dark:bg-zinc-800/50 border-zinc-300 dark:border-zinc-700/60 text-zinc-700 dark:text-zinc-300 hover:border-zinc-400 dark:hover:border-zinc-600'
                                    }`}
                                >
                                    <span className="text-sm">{v.gender === '女聲' ? '👩' : '👨'}</span>
                                    <div>
                                        <p className="text-xs font-medium">{v.label}</p>
                                        <p className="text-xs text-zinc-600 dark:text-zinc-400">{v.gender}</p>
                                    </div>
                                </button>
                            ))}
                        </div>
                        <p className="text-xs text-zinc-600 dark:text-zinc-400">✨ 使用 Gemini Live API 即時語音對話</p>
                    </div>
                )}
            </div>

            {/* Chat Messages */}
            <div ref={chatContainerRef} className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-4 custom-scrollbar z-10">
                {messages.length === 0 && showSuggestions ? (
                    <div className="flex flex-col items-center justify-center h-full gap-6">
                        {/* Hero Section */}
                        <div className="relative">
                            <div className={`w-28 h-28 rounded-full bg-gradient-to-br from-purple-500/20 to-pink-500/20 border-2 ${isActive ? 'border-purple-400 animate-pulse' : 'border-purple-500/40'} flex items-center justify-center text-5xl transition-all`}>
                                🏠
                            </div>
                            {/* Decorative rings */}
                            <div className="absolute inset-[-8px] rounded-full border border-purple-500/15 animate-ping" style={{animationDuration: '3s'}}></div>
                            <div className="absolute inset-[-16px] rounded-full border border-purple-500/10" style={{animationDuration: '4s'}}></div>
                        </div>

                        <div className="text-center space-y-1">
                            <p className="text-content text-base font-semibold">嗨～我是你的小家人 💜</p>
                            <p className="text-zinc-600 dark:text-zinc-300 text-xs">按下方的麥克風按鈕，我們來聊聊天吧！</p>
                            <p className="text-zinc-600 dark:text-zinc-400 text-xs">也可以直接輸入文字訊息或點選下方話題</p>
                        </div>

                        {/* Quick Suggestions */}
                        <div className="flex flex-wrap justify-center gap-2 mt-1 max-w-md">
                            {[
                                '這裡今天天氣如何？',
                                '附近有什麼推薦美食？',
                                '幫我查最新新聞',
                                '今天過得好嗎？',
                            ].map(q => (
                                <button
                                    key={q}
                                    onClick={() => sendTextMessage(q)}
                                    className="px-3.5 py-1.5 text-xs font-medium bg-purple-500/15 text-purple-800 dark:text-purple-200 rounded-full border border-purple-500/30 hover:bg-purple-500/25 transition-colors"
                                >
                                    {q}
                                </button>
                            ))}
                        </div>
                    </div>
                ) : (
                    <>
                        {messages.map(msg => (
                            <div key={msg.id} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'} animate-fade-in-up`}>
                                {msg.role === 'ai' && (
                                    <div className="w-7 h-7 rounded-full bg-gradient-to-br from-purple-500 to-pink-500 flex items-center justify-center text-xs shrink-0 mr-2 mt-1 shadow-md">
                                        🏠
                                    </div>
                                )}
                                <div className={`max-w-[80%] rounded-2xl px-4 py-2.5 ${
                                    msg.role === 'user'
                                        ? 'bg-purple-600/20 dark:bg-purple-600/30 border border-purple-500/35 text-content rounded-br-md'
                                        : 'bg-surface/95 dark:bg-zinc-800/85 border border-zinc-200 dark:border-zinc-700/60 text-content rounded-bl-md'
                                } ${msg.isPartial ? 'opacity-80' : ''}`}>
                                    <p className="text-sm leading-relaxed whitespace-pre-wrap">{msg.text}</p>
                                    {msg.sources && msg.sources.length > 0 && (
                                        <div className="mt-2.5 pt-2 border-t border-zinc-200 dark:border-zinc-700/60 space-y-1.5">
                                            <p className="text-xs font-medium text-zinc-600 dark:text-zinc-300">🔎 網路參考來源：</p>
                                            <div className="flex flex-wrap gap-1.5">
                                                {msg.sources.map((src, idx) => (
                                                    <a
                                                        key={`${src.uri}-${idx}`}
                                                        href={src.uri}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        className="text-xs px-2.5 py-0.5 rounded-md bg-background/80 dark:bg-zinc-900/80 border border-zinc-300 dark:border-zinc-700 text-purple-700 dark:text-purple-300 hover:border-purple-500/50 truncate max-w-[220px]"
                                                        title={src.title}
                                                    >
                                                        {src.title} ↗
                                                    </a>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                    <div className={`flex items-center gap-2 mt-1.5 ${msg.role === 'user' ? 'justify-end' : ''}`}>
                                        <span className={`text-xs ${msg.role === 'user' ? 'text-purple-700 dark:text-purple-300' : 'text-zinc-600 dark:text-zinc-400'}`}>
                                            {msg.isPartial ? '...' : formatTime(msg.timestamp)}
                                        </span>
                                        {msg.role === 'user' && !msg.isPartial && (
                                            <span className="text-xs text-purple-700 dark:text-purple-300" aria-hidden="true">🎤</span>
                                        )}
                                    </div>
                                </div>
                            </div>
                        ))}
                    </>
                )}
            </div>

            {/* Bottom Control Area */}
            <div className="shrink-0 z-10 bg-surface/90 backdrop-blur-md border-t border-zinc-200 dark:border-zinc-800/70">
                {/* Large Mic Button */}
                <div className="flex justify-center py-4 pb-2">
                    <button
                        onClick={toggleConnection}
                        aria-label={isConnected ? '結束語音對話' : isConnecting ? '連線中' : '開始語音對話'}
                        className={`relative w-20 h-20 rounded-full flex items-center justify-center transition-all duration-300 ${
                            isConnected
                                ? 'bg-gradient-to-br from-red-500 to-red-600 shadow-lg shadow-red-500/40 hover:shadow-red-500/60 scale-110'
                                : isConnecting
                                    ? 'bg-gradient-to-br from-yellow-500 to-amber-600 shadow-lg shadow-yellow-500/40 animate-pulse'
                                    : 'bg-gradient-to-br from-purple-500 to-pink-600 shadow-lg shadow-purple-500/40 hover:shadow-purple-500/60 hover:scale-105 active:scale-95'
                        }`}
                        title={isConnected ? '結束語音對話' : isConnecting ? '連線中...' : '開始語音對話'}
                    >
                        {/* Pulse rings when connected */}
                        {isConnected && (
                            <>
                                <span className="absolute inset-0 rounded-full bg-red-500/30 animate-ping" style={{animationDuration: '2s'}}></span>
                                <span className="absolute inset-[-4px] rounded-full border-2 border-red-400/20 animate-ping" style={{animationDuration: '3s'}}></span>
                            </>
                        )}

                        {isConnected ? (
                            // Stop icon
                            <svg className="w-8 h-8 text-white relative z-10" fill="currentColor" viewBox="0 0 24 24">
                                <rect x="6" y="6" width="12" height="12" rx="2" />
                            </svg>
                        ) : isConnecting ? (
                            // Spinner
                            <svg className="w-8 h-8 text-white animate-spin" fill="none" viewBox="0 0 24 24">
                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                            </svg>
                        ) : (
                            // Mic icon
                            <svg className="w-8 h-8 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4M12 15a3 3 0 003-3V5a3 3 0 00-6 0v7a3 3 0 003 3z" />
                            </svg>
                        )}
                    </button>
                </div>

                {/* Status text */}
                <p className="text-center text-xs text-zinc-600 dark:text-zinc-400 mb-2 font-medium">
                    {isConnected ? '正在聆聽...直接說話即可 🎙️' : isConnecting ? '正在連線到小家人...' : '點擊麥克風開始語音對話'}
                </p>

                {/* Text input — always available */}
                <form onSubmit={handleSubmit} className="px-4 sm:px-6 py-2 pb-8 md:py-2 md:pb-3">
                    <div className="relative flex items-center">
                        <input
                            ref={inputRef}
                            type="text"
                            value={input}
                            onChange={(e) => setInput(e.target.value)}
                            placeholder={isConnected ? '也可以打字傳訊息...' : '輸入文字訊息...'}
                            className="w-full bg-background dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-xl pl-4 pr-12 py-2.5 focus:outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500 transition-all shadow-sm text-sm text-content placeholder:text-zinc-500 dark:placeholder:text-zinc-400"
                        />
                        <button
                            type="submit"
                            disabled={!input.trim()}
                            aria-label="傳送文字訊息"
                            className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 bg-purple-600 text-white rounded-lg hover:bg-purple-500 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" /></svg>
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export default ChatView;
