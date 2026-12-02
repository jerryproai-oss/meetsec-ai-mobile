import { GoogleGenAI, Modality, LiveServerMessage } from '@google/genai';

export const LIVE_MODEL_FALLBACKS = [
  'gemini-3.8-live',
  'gemini-3.1-flash-live-preview',
  'gemini-2.5-flash-native-audio-preview-12-2025',
];

export const parseApiKeys = (raw?: string): string[] => {
  if (!raw) return [];
  return raw
    .split(/[,;\n]+/)
    .map((k) => k.trim())
    .filter((k) => k.length > 0);
};

export const getLiveModelCandidates = (preferredModel?: string): string[] => {
  const first = preferredModel || 'gemini-3.8-live';
  return [first, ...LIVE_MODEL_FALLBACKS.filter((m) => m !== first)];
};

const probeSingleLiveConnection = (
  apiKey: string,
  model: string,
  timeoutMs = 8000
): Promise<{ ok: true } | { ok: false; reason: string; code?: number }> => {
  return new Promise((resolve) => {
    let settled = false;
    let sessionRef: any = null;

    const finish = (res: { ok: true } | { ok: false; reason: string; code?: number }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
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
      ai.live
        .connect({
          model,
          config: {
            responseModalities: [Modality.AUDIO],
          },
          callbacks: {
            onopen: () => {
              // Wait briefly for setupComplete or early 1007/1008 server rejection
            },
            onmessage: (msg: LiveServerMessage) => {
              if (msg.setupComplete) {
                finish({ ok: true });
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
        })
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

  const firstKey = keys[0];
  const primaryResult = await probeSingleLiveConnection(firstKey, preferredModel);
  if (primaryResult.ok) {
    return {
      success: true,
      workingModel: preferredModel,
      message: `Live API 連線成功！(${preferredModel})`,
    };
  }

  const failureReason = 'reason' in primaryResult ? primaryResult.reason : '連線失敗';

  // Probe fallback Live models to inform the user if an alternative is available
  for (const fallback of LIVE_MODEL_FALLBACKS) {
    if (fallback === preferredModel) continue;
    const res = await probeSingleLiveConnection(firstKey, fallback);
    if (res.ok) {
      return {
        success: false,
        workingModel: fallback,
        message: `${preferredModel} 無法使用 (${failureReason})；但備援模型 ${fallback} 可正常連線，建議切換使用。`,
      };
    }
  }

  return {
    success: false,
    message: `Live API (${preferredModel}) 連線失敗：${failureReason}`,
  };
};
