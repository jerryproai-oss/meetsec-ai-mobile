import { AppSettings, KnowledgeProfile } from "../types";
import { runWithGeminiFallback, extractGeminiText } from "../utils/geminiRetry";

/**
 * Extracts concise domain context & proper nouns from active knowledge profile and temporary files
 * so audio transcription recognizes company terms, materials, product codes, and names accurately.
 */
export const buildTranscriptionContextHint = (
  activeProfile?: KnowledgeProfile | null,
  temporaryFiles?: { name: string; content: string }[]
): string => {
  const sections: string[] = [];

  if (activeProfile) {
    const profileHeader = [activeProfile.name, activeProfile.description].filter(Boolean).join(' — ');
    if (profileHeader) {
      sections.push(`知識庫背景：${profileHeader}`);
    }
    if (activeProfile.documents && activeProfile.documents.length > 0) {
      const docSnippet = activeProfile.documents
        .map((d) => `[${d.name}]\n${d.content.slice(0, 700)}`)
        .join('\n')
        .slice(0, 1600);
      if (docSnippet.trim()) {
        sections.push(`知識庫參考詞彙與內容：\n${docSnippet}`);
      }
    }
  }

  if (temporaryFiles && temporaryFiles.length > 0) {
    const tempSnippet = temporaryFiles
      .map((f) => `[${f.name}]\n${f.content.slice(0, 500)}`)
      .join('\n')
      .slice(0, 1000);
    if (tempSnippet.trim()) {
      sections.push(`補充參考資料：\n${tempSnippet}`);
    }
  }

  return sections.join('\n\n').trim();
};

/**
 * Universal Transcription Service
 * Supports:
 * 1. Google Gemini (via Native Audio API)
 * 2. OpenAI Whisper (via API)
 * 3. Local LLMs (LM Studio/Ollama) if they support OpenAI-compatible /v1/audio/transcriptions
 */

export const transcribeAudioFile = async (
  file: File,
  settings: AppSettings,
  contextHint?: string
): Promise<string> => {

  if (settings.provider === 'gemini') {
    return await transcribeWithGemini(file, settings, contextHint);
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

// Cache uploaded File API URIs across retries / manual re-transcribe clicks (Gemini keeps uploaded files 48h)
const uploadedFileCache = new Map<string, { fileUri: string; fileName?: string; cachedAt: number }>();
const FILE_CACHE_TTL_MS = 40 * 60 * 60 * 1000;

/**
 * Google Gemini Implementation (Multimodal) with Key Rotation & Fallback
 */
const transcribeWithGemini = async (
  file: File,
  settings: AppSettings,
  contextHint?: string
): Promise<string> => {
  const rawKeys = settings.apiKeys.gemini;
  if (!rawKeys) {
    throw new Error("請先設定 Gemini API Key");
  }

  // Normalize MimeType reliably from extension (Windows/Safari often give audio/x-m4a, video/mp4, or empty type)
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const extMimeMap: Record<string, string> = {
    'mp3': 'audio/mp3',
    'wav': 'audio/wav',
    'm4a': 'audio/mp4',
    'mp4': 'audio/mp4',
    'aac': 'audio/aac',
    'flac': 'audio/flac',
    'ogg': 'audio/ogg',
    'webm': 'audio/webm',
  };
  let mimeType = extMimeMap[ext] || file.type || 'audio/mp3';
  if (mimeType === 'audio/x-m4a' || mimeType === 'audio/m4a' || mimeType === 'video/mp4') {
    mimeType = 'audio/mp4';
  }

  const languageInstruction = settings.recordingLanguage === 'ja-JP'
    ? "The audio is in Japanese. Transcribe in Japanese."
    : settings.recordingLanguage === 'en-US'
      ? "The audio is in English. Transcribe in English."
      : settings.recordingLanguage === 'zh-TW-nan'
        ? "The audio is spoken in Taiwan with MIXED Taiwanese Mandarin and Taiwanese Hokkien (國台語夾雜／台灣現場口語). Understand both Mandarin Chinese and Taiwanese Hokkien (Taigi / 閩南語) segments accurately by actual semantic meaning, and transcribe ALL content cleanly into Traditional Chinese (繁體中文 / 台灣正體字). Do NOT force Taiwanese Hokkien syllables into nonsensical Mandarin homophones; NEVER output Simplified Chinese."
        : "The default language is Traditional Chinese (Taiwan / 繁體中文). ALL transcribed speech, speaker labels, and notes MUST strictly use Traditional Chinese (台灣正體字); NEVER output Simplified Chinese (简体中文).";

  const contextSection = contextHint && contextHint.trim()
    ? `\n**Domain Context & Proper Nouns (Use these exact spellings/terms when heard in the audio; do NOT invent facts not spoken in the audio):**\n${contextHint}\n`
    : '';

  const systemPrompt = `
      You are an expert audio transcriber specializing in **Speaker Diarization** and verbatim speech-to-text.
      **Context**: ${languageInstruction}
      ${contextSection}
      **CRITICAL RULES**:
      1. Transcribe the ENTIRE audio from 00:00 to the very end chronologically. Do NOT summarize, skip segments, or stop early.
      2. Distinguish speakers (e.g., Speaker 1, Speaker 2, or real names if mentioned) clearly.
      3. Format each turn strictly as: "[MM:SS] Speaker Name: Content".
      4. **MANDATORY**: Insert a double newline (\n\n) after every speaker's turn so each turn gets its own paragraph.
      5. Be strictly faithful to the spoken words: if a short portion is obscured by heavy noise or unintelligible, write [聽不清楚] instead of guessing or fabricating words.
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
        const cacheKey = `${file.name}:${file.size}:${file.lastModified}:${key.slice(-8)}`;
        const cached = uploadedFileCache.get(cacheKey);
        let fileUri: string | undefined;

        if (cached && Date.now() - cached.cachedAt < FILE_CACHE_TTL_MS) {
          if (cached.fileName) {
            try {
              const status = await ai.files.get({ name: cached.fileName });
              if (status.state === 'ACTIVE') {
                fileUri = cached.fileUri;
                console.log(`[Gemini File API] Reusing uploaded file URI (skip re-upload): ${fileUri}`);
              } else {
                uploadedFileCache.delete(cacheKey);
              }
            } catch {
              uploadedFileCache.delete(cacheKey);
            }
          } else {
            fileUri = cached.fileUri;
          }
        }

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
          const MAX_WAIT = 120; // Up to 4 minutes for large audio files

          while (fileState === 'PROCESSING' && waitAttempts < MAX_WAIT) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            waitAttempts++;
            if (fileName) {
              const status = await ai.files.get({ name: fileName });
              fileState = status.state;
              console.log(`[Gemini File API] Processing... (${waitAttempts}/${MAX_WAIT}) State: ${fileState}`);
              if (fileState === 'FAILED') {
                const failMsg = (status as any).error?.message || 'Unknown processing failure';
                throw new Error(`Gemini File API 無法解析此音檔 (${failMsg})，建議轉為 MP3 格式後重試。`);
              }
            }
          }

          if (fileState !== 'ACTIVE') {
            throw new Error(`Gemini File API 檔案處理逾時或失敗 (State: ${fileState})。請稍後重試。`);
          }

          uploadedFileCache.set(cacheKey, { fileUri, fileName, cachedAt: Date.now() });
          console.log(`[Gemini File API] File ready & cached: ${fileUri}`);
        }

        contentParts = [
          { fileData: { mimeType, fileUri } },
          { text: systemPrompt }
        ];
      }

      const response = await ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts: contentParts }],
        config: {
          temperature: 0.1,
        },
      });
      return extractGeminiText(response, model);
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

  // Language hint (ISO-639-1) & Traditional Chinese (Taiwan) priority prompt for Whisper
  if (settings.recordingLanguage === 'zh-TW' || settings.recordingLanguage === 'zh-TW-nan') {
    formData.append("language", "zh");
    formData.append("prompt", "以下音訊為台灣現場對話，第一優先使用繁體中文（台灣正體字）與台灣慣用語轉錄，嚴禁輸出簡體中文。");
  }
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

