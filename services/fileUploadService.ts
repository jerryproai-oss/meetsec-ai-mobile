import { AppSettings } from "../types";
import { runWithGeminiFallback } from "../utils/geminiRetry";

/**
 * Universal Transcription Service
 * Supports:
 * 1. Google Gemini (via Native Audio API)
 * 2. OpenAI Whisper (via API)
 * 3. Local LLMs (LM Studio/Ollama) if they support OpenAI-compatible /v1/audio/transcriptions
 */

export const transcribeAudioFile = async (
  file: File,
  settings: AppSettings
): Promise<string> => {

  if (settings.provider === 'gemini') {
    return await transcribeWithGemini(file, settings);
  }

  if (settings.provider === 'openai') {
    return await transcribeWithOpenAI(file, settings);
  }

  if (settings.provider === 'custom') {
    // Current Local LLM implementations (Ollama) often don't support /v1/audio/transcriptions
    // We can either fallback to Gemini or throw an error asking user to use Cloud for transcription.
    throw new Error("本地端模型 (Local LLM) 目前僅支援「會議分析」與「問答」，不支援語音轉錄。\n請切換回 Gemini 或 OpenAI 進行錄音轉錄。");
  }

  throw new Error(`未知的供應商 (Unknown Provider): ${settings.provider}`);
};


// --- Provider Implementations ---

/**
 * Google Gemini Implementation (Multimodal) with Key Rotation & Fallback
 */
const transcribeWithGemini = async (file: File, settings: AppSettings): Promise<string> => {
  const rawKeys = settings.apiKeys.gemini;
  if (!rawKeys) {
    throw new Error("請先設定 Gemini API Key");
  }

  // MimeType Fallback
  let mimeType = file.type;
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (!mimeType || mimeType === 'audio/x-m4a' || mimeType === '') {
    const map: Record<string, string> = {
      'mp3': 'audio/mp3', 'wav': 'audio/wav', 'm4a': 'audio/mp4', 'aac': 'audio/aac',
      'flac': 'audio/flac', 'ogg': 'audio/ogg', 'webm': 'audio/webm'
    };
    mimeType = map[ext || ''] || 'audio/mp3';
  }

  const languageInstruction = settings.recordingLanguage === 'ja-JP'
    ? "The audio is in Japanese. Transcribe in Japanese."
    : settings.recordingLanguage === 'en-US'
      ? "The audio is in English. Transcribe in English."
      : "The audio is in Traditional Chinese (Taiwan). Transcribe in Traditional Chinese.";

  const systemPrompt = `
      You are an expert audio transcriber specializing in **Speaker Diarization**.
      **Context**: ${languageInstruction}
      **CRITICAL RULES**: 
      1. Distinguish speakers (e.g., Speaker 1, Speaker 2) clearly.
      2. Format each turn exactly as: "[MM:SS] Speaker Name: Content".
      3. **MANDATORY**: You MUST insert a double newline (\n\n) after every speaker's block of text so that each speaker gets their own distinct paragraph. 
      DO NOT output a single massive block of text.
    `;

  const INLINE_THRESHOLD = 15 * 1024 * 1024; // 15MB - safe for Base64 inline
  const isInline = file.size <= INLINE_THRESHOLD;

  // Read small audio once; reuse across retries & fallback models
  const cachedBase64 = isInline
    ? await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve((reader.result as string).split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      })
    : null;

  // Cache uploaded File API URI per API key across fallback models
  const uploadedFileUriByKey = new Map<string, string>();

  const primaryModel = settings.geminiTranscriptionModel || 'gemini-3.8-flash';

  return await runWithGeminiFallback({
    rawKeys,
    primaryModel,
    actionLabel: 'Gemini 轉錄失敗',
    task: async (ai, key, model) => {
      console.log(`[Gemini Transcribe] ${file.name} (${mimeType}, ${(file.size / 1024 / 1024).toFixed(1)}MB) Model: ${model} Key: ...${key.slice(-4)} Mode: ${isInline ? 'Inline' : 'File API'}`);

      let contentParts: any[];
      if (isInline && cachedBase64) {
        contentParts = [
          { inlineData: { mimeType, data: cachedBase64 } },
          { text: systemPrompt }
        ];
      } else {
        let fileUri = uploadedFileUriByKey.get(key);
        if (!fileUri) {
          console.log(`[Gemini File API] Uploading ${file.name} (${(file.size / 1024 / 1024).toFixed(1)}MB)...`);
          const uploadResult = await ai.files.upload({
            file,
            config: { mimeType }
          });
          fileUri = uploadResult.uri;
          if (!fileUri) {
            throw new Error("Gemini File API 上傳失敗：未取得 file URI");
          }

          let fileState = uploadResult.state;
          const fileName = uploadResult.name;
          let waitAttempts = 0;
          const MAX_WAIT = 60;

          while (fileState === 'PROCESSING' && waitAttempts < MAX_WAIT) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            waitAttempts++;
            if (fileName) {
              const status = await ai.files.get({ name: fileName });
              fileState = status.state;
              console.log(`[Gemini File API] Processing... (${waitAttempts}/${MAX_WAIT}) State: ${fileState}`);
            }
          }

          if (fileState !== 'ACTIVE') {
            throw new Error(`Gemini File API 檔案處理逾時或失敗 (State: ${fileState})。請稍後重試。`);
          }

          uploadedFileUriByKey.set(key, fileUri);
          console.log(`[Gemini File API] File ready: ${fileUri}`);
        }

        contentParts = [
          { fileData: { mimeType, fileUri } },
          { text: systemPrompt }
        ];
      }

      const response = await ai.models.generateContent({
        model,
        contents: { parts: contentParts }
      });
      return response.text || "無法識別音訊內容 (Gemini returned empty).";
    }
  });
};

/**
 * OpenAI Whisper Implementation
 */
const transcribeWithOpenAI = async (file: File, settings: AppSettings): Promise<string> => {
  if (!settings.apiKeys.openai) {
    throw new Error("請先設定 OpenAI API Key (用於 Whisper 轉錄)");
  }

  console.log(`[OpenAI Whisper] Uploading ${file.name}...`);

  const formData = new FormData();
  formData.append("file", file);
  formData.append("model", "whisper-1");

  // Language hint (ISO-639-1)
  if (settings.recordingLanguage === 'zh-TW') formData.append("language", "zh");
  else if (settings.recordingLanguage === 'ja-JP') formData.append("language", "ja");
  else if (settings.recordingLanguage === 'en-US') formData.append("language", "en");

  try {
    const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${settings.apiKeys.openai}`
      },
      body: formData
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(`OpenAI Error: ${errorData.error?.message || response.statusText}`);
    }

    const data = await response.json();
    return data.text || "OpenAI 未回傳轉錄文字。";

  } catch (error: any) {

    if (error.message?.includes('exceeded your current quota') || error.message?.includes('429')) {
      throw new Error("OpenAI 額度不足或已過期 (Quota Exceeded)。請檢查您的 Billing 設定或餘額。");
    }
    throw new Error(`OpenAI 轉錄失敗: ${error.message}`, { cause: error });
  }
};

