import { GoogleGenAI } from "@google/genai";

export const GEMINI_FALLBACK_ORDER = [
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-4-hydrogen',
] as const;

export function parseGeminiKeys(rawKeys: string): string[] {
  if (!rawKeys) return [];
  return rawKeys
    .split(/[,;\n]+/)
    .map((k) => k.trim())
    .filter((k) => k.length > 0);
}

export function buildGeminiFallbackChain(primaryModel?: string): string[] {
  const ordered: string[] = [];
  if (primaryModel && primaryModel.trim()) {
    ordered.push(primaryModel.trim());
  }
  for (const candidate of GEMINI_FALLBACK_ORDER) {
    if (!ordered.includes(candidate)) {
      ordered.push(candidate);
    }
  }
  return ordered;
}

function extractRawMessage(err: unknown): string {
  if (!err) return '';
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message || '';
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function isTransientLoadError(err: unknown): boolean {
  const msg = extractRawMessage(err).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('500') ||
    msg.includes('504') ||
    msg.includes('internal') ||
    msg.includes('deadline_exceeded')
  );
}

export function isQuotaOrRateError(err: unknown): boolean {
  const msg = extractRawMessage(err).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('quota') ||
    msg.includes('resource_exhausted') ||
    msg.includes('rate limit')
  );
}

export function isModelFallbackError(err: unknown): boolean {
  const msg = extractRawMessage(err).toLowerCase();
  return (
    isTransientLoadError(err) ||
    isQuotaOrRateError(err) ||
    msg.includes('404') ||
    msg.includes('not_found') ||
    msg.includes('not found') ||
    msg.includes('is not supported')
  );
}

export function formatGeminiErrorMessage(err: unknown, actionLabel = 'Gemini 處理失敗'): string {
  const raw = extractRawMessage(err);
  const lower = raw.toLowerCase();

  if (isTransientLoadError(err)) {
    return `${actionLabel}：Gemini 伺服器目前流量尖峰壅塞（503），已自動重試並切換多組備援模型仍暫時無法連線，請稍候 10～30 秒後再試一次。`;
  }

  if (isQuotaOrRateError(err)) {
    return `${actionLabel}：Gemini API 配額或呼叫頻率已達上限（429），請稍候再試、於設定新增備援 API Key，或切換其他模型。`;
  }

  if (lower.includes('api_key_invalid') || lower.includes('401') || lower.includes('403') || lower.includes('permission_denied')) {
    return `${actionLabel}：Gemini API Key 無效或權限不足，請檢查「功能設定」中的 API Key。`;
  }

  // Try extracting clean message field from JSON error strings
  try {
    const jsonStart = raw.indexOf('{');
    if (jsonStart >= 0) {
      const parsed = JSON.parse(raw.slice(jsonStart));
      const innerMsg = parsed?.error?.message || parsed?.message;
      if (innerMsg) return `${actionLabel}：${innerMsg}`;
    }
  } catch {
    // Ignore parse error and fall back to raw message
  }

  return raw ? `${actionLabel}：${raw}` : `${actionLabel}：發生未知錯誤，請稍後再試。`;
}

export interface GeminiFallbackOptions<T> {
  rawKeys: string;
  primaryModel?: string;
  actionLabel: string;
  task: (ai: GoogleGenAI, key: string, model: string) => Promise<T>;
}

/**
 * Executes a Gemini request across API keys and fallback models with brief backoff retry on 503/500 spikes.
 */
export async function runWithGeminiFallback<T>({
  rawKeys,
  primaryModel,
  actionLabel,
  task,
}: GeminiFallbackOptions<T>): Promise<T> {
  const keys = parseGeminiKeys(rawKeys);
  if (keys.length === 0) {
    throw new Error('請先設定 Gemini API Key');
  }

  const models = buildGeminiFallbackChain(primaryModel);
  let lastError: unknown = null;

  for (const model of models) {
    for (const key of keys) {
      const ai = new GoogleGenAI({ apiKey: key });

      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await task(ai, key, model);
        } catch (err) {
          lastError = err;
          const msg = extractRawMessage(err);
          console.warn(`[Gemini] ${model} (...${key.slice(-4)}) attempt ${attempt + 1} failed:`, msg);

          // Brief wait + 1 retry for temporary 503/500 spikes before failing over
          if (attempt === 0 && isTransientLoadError(err)) {
            await new Promise((r) => setTimeout(r, 1200));
            continue;
          }

          if (isModelFallbackError(err)) {
            break; // Try next key / next fallback model
          }

          // Auth or malformed request shouldn't loop through every model if key itself is rejected unless another key exists
          const lower = msg.toLowerCase();
          if (lower.includes('api_key_invalid') || lower.includes('401') || lower.includes('403')) {
            break; // Try next key
          }

          throw new Error(formatGeminiErrorMessage(err, actionLabel));
        }
      }
    }
  }

  throw new Error(formatGeminiErrorMessage(lastError, actionLabel));
}
