import { GoogleGenAI, Modality, LiveServerMessage } from '@google/genai';
import { parseGeminiKeys } from './geminiRetry';

export const LIVE_MODEL_FALLBACKS = [
  'gemini-3.8-live',
  'gemini-3.1-flash-live-preview',
  'gemini-2.5-flash-native-audio-preview-12-2025',
];

export const parseApiKeys = (raw?: string): string[] => parseGeminiKeys(raw);

export const getLiveModelCandidates = (preferredModel?: string): string[] => {
  const first = preferredModel || 'gemini-3.8-live';
  return [first, ...LIVE_MODEL_FALLBACKS.filter((m) => m !== first)];
};

export const isAudioConfigUnsupportedError = (code?: number, reason?: string): boolean => {
  if (code === 1007) return true;
  if (!reason) return false;
  return /CONTENT_TYPE_AUDIO|not supported for this model configuration|invalid frame payload|invalid argument|not found|not supported for bidiGenerateContent/i.test(
    reason
  );
};

const createSilentPcmProbeChunk = () => {
  // 160 samples (10ms) of 16kHz 16-bit mono silence (320 zero bytes)
  const binary = '\0'.repeat(320);
  return {
    data: btoa(binary),
    mimeType: 'audio/pcm;rate=16000',
  };
};

const probeSingleLiveConnection = (
  apiKey: string,
  model: string,
  timeoutMs = 8000
): Promise<{ ok: true } | { ok: false; reason: string; code?: number }> => {
  return new Promise((resolve) => {
    let settled = false;
    let sessionRef: any = null;
    let postSetupTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = (res: { ok: true } | { ok: false; reason: string; code?: number }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (postSetupTimer) clearTimeout(postSetupTimer);
      try {
        sessionRef?.close?.();
      } catch {
        // ignore close errors
      }
      resolve(res);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, reason: '連線逾時 (Timeout)' });
    }, timeoutMs);

    try {
      const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
      const sessionPromise = ai.live.connect({
        model,
        config: {
          responseModalities: [Modality.AUDIO],
        },
        callbacks: {
          onopen: () => {
            // Wait for setupComplete before sending audio probe
          },
          onmessage: (msg: LiveServerMessage) => {
            if (msg.setupComplete && !settled && !postSetupTimer) {
              // Send one silent 10ms PCM frame to verify server accepts CONTENT_TYPE_AUDIO (catch delayed 1007)
              sessionPromise
                .then((session) => {
                  sessionRef = session;
                  if (settled) return;
                  try {
                    session.sendRealtimeInput({ audio: createSilentPcmProbeChunk() });
                  } catch {
                    // ignore send error; onclose/onerror will handle
                  }
                })
                .catch(() => {});
              postSetupTimer = setTimeout(() => {
                finish({ ok: true });
              }, 600);
            }
          },
          onerror: (err: any) => {
            const msg = err?.message || err?.toString() || 'WebSocket 錯誤';
            finish({ ok: false, reason: msg });
          },
          onclose: (e: CloseEvent) => {
            if (!settled) {
              const detail = e.reason ? `${e.reason} (Code ${e.code})` : `WebSocket 關閉 (Code ${e.code})`;
              finish({ ok: false, reason: detail, code: e.code });
            }
          },
        },
      });
      sessionPromise
        .then((session) => {
          sessionRef = session;
          if (settled) {
            try {
              session?.close?.();
            } catch {
              // ignore
            }
          }
        })
        .catch((err: any) => {
          finish({ ok: false, reason: err?.message || 'Live API 連線失敗' });
        });
    } catch (err: any) {
      finish({ ok: false, reason: err?.message || '初始化失敗' });
    }
  });
};

export const testGeminiLiveConnection = async (
  rawApiKey: string,
  preferredModel: string
): Promise<{ success: boolean; workingModel?: string; message: string }> => {
  const keys = parseApiKeys(rawApiKey);
  if (keys.length === 0) {
    return { success: false, message: '請先輸入 Gemini API Key' };
  }

  let lastFailureReason = '連線失敗';

  for (let kIdx = 0; kIdx < keys.length; kIdx++) {
    const key = keys[kIdx];
    const keyTag = keys.length > 1 ? `Key #${kIdx + 1} (...${key.slice(-4)}) ` : '';
    const primaryResult = await probeSingleLiveConnection(key, preferredModel);
    if (primaryResult.ok) {
      return {
        success: true,
        workingModel: preferredModel,
        message: `Live API 連線成功！${keyTag}(${preferredModel})`,
      };
    }
    lastFailureReason = 'reason' in primaryResult ? primaryResult.reason : '連線失敗';
  }

  // Probe fallback Live models across keys to inform the user if an alternative is available
  for (let kIdx = 0; kIdx < keys.length; kIdx++) {
    const key = keys[kIdx];
    const keyTag = keys.length > 1 ? `Key #${kIdx + 1} (...${key.slice(-4)}) ` : '';
    for (const fallback of LIVE_MODEL_FALLBACKS) {
      if (fallback === preferredModel) continue;
      const res = await probeSingleLiveConnection(key, fallback);
      if (res.ok) {
        return {
          success: false,
          workingModel: fallback,
          message: `${preferredModel} 無法使用 (${lastFailureReason})；但備援 ${keyTag}${fallback} 可正常連線，建議切換使用。`,
        };
      }
    }
  }

  return {
    success: false,
    message: `Live API (${preferredModel}) 在 ${keys.length} 組 Key 上皆連線失敗：${lastFailureReason}`,
  };
};
