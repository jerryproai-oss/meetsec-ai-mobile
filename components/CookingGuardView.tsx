import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GoogleGenAI, LiveServerMessage, Modality } from '@google/genai';
import { useApp } from '../contexts/AppContext';
import { useWakeLock } from '../hooks/useWakeLock';
import { base64ToBytes, decodeAudioData } from '../utils/audioUtils';
import { loadFamilyMemory } from '../utils/familyMemory';
import { getLiveModelCandidates, parseApiKeys } from '../utils/liveHelpers';
import { findVoiceOption, loadXiaoJiaRenVoiceConfig, XIAOJIAREN_PERSONAS } from '../utils/voices';
import RecordingDimOverlay from './RecordingDimOverlay';

const COOKING_DEFAULT_MINS_KEY = 'meetsec_cooking_default_mins_v1';
const COOKING_MIDWAY_MINS_KEY = 'meetsec_cooking_midway_mins_v1';
const COOKING_DISTANCE_METERS_KEY = 'meetsec_cooking_distance_m_v1';
const COOKING_VOICE_DISMISS_KEY = 'meetsec_cooking_voice_dismiss_v1';
const MAX_INITIAL_ACCURACY_METERS = 85;

type MovementSensitivityMeters = 50 | 80 | 150;

const MOVEMENT_DISTANCE_OPTIONS: Array<{
    meters: MovementSensitivityMeters;
    label: string;
    desc: string;
}> = [
    { meters: 50, label: '🎯 50m 高靈敏', desc: '透天 / 出門即警示' },
    { meters: 80, label: '🏠 80m 標準 (預設)', desc: '公寓大樓防飄移' },
    { meters: 150, label: '🛡️ 150m 抗干擾', desc: '訊號差環境防誤報' },
];

type CookTaskPreset = {
    id: string;
    label: string;
    icon: string;
    defaultMinutes: number;
    loopCheckInMinutes?: number;
};

const COOK_TASK_PRESETS: CookTaskPreset[] = [
    { id: 'soup', label: '煮湯 / 熱菜', icon: '🍲', defaultMinutes: 10 },
    { id: 'stew', label: '燉煮 / 滷味', icon: '🥘', defaultMinutes: 15, loopCheckInMinutes: 10 },
    { id: 'boil', label: '燒開水', icon: '🫖', defaultMinutes: 5 },
    { id: 'fry', label: '煎煮 / 炒菜', icon: '🍳', defaultMinutes: 8 },
];

const loadClampedNumber = (key: string, fallback: number, min: number, max: number): number => {
    try {
        const raw = localStorage.getItem(key);
        const parsed = raw ? Number(raw) : NaN;
        if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
            return Math.round(parsed);
        }
    } catch {
        // Ignore storage error
    }
    return fallback;
};

const saveClampedNumber = (key: string, value: number, min: number, max: number): number => {
    const clamped = Math.max(min, Math.min(max, Math.round(value)));
    try {
        localStorage.setItem(key, String(clamped));
    } catch {
        // Ignore storage error
    }
    return clamped;
};

const loadPreferredDistance = (): MovementSensitivityMeters => {
    try {
        const raw = Number(localStorage.getItem(COOKING_DISTANCE_METERS_KEY));
        if (raw === 50 || raw === 80 || raw === 150) return raw;
    } catch {
        // Ignore storage error
    }
    return 80;
};

const getSpeechRecognitionConstructor = (): (new () => any) | null => {
    if (typeof window === 'undefined') return null;
    return (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null;
};

const loadPreferredVoiceDismiss = (): boolean => {
    try {
        const raw = localStorage.getItem(COOKING_VOICE_DISMISS_KEY);
        if (raw === 'false') return false;
    } catch {
        // Ignore storage error
    }
    return true;
};

/**
 * Matches affirmative stove-off / alarm-dismiss voice commands while rejecting negative contexts
 * (e.g. "還沒關火") or self-echo phrases.
 */
const isVoiceDismissCommand = (rawTranscript: string): boolean => {
    const text = rawTranscript.replace(/\s+/g, '');
    if (!text) return false;
    if (/還沒|沒關|未關|不要關|別關|忘記關|沒辦法關/.test(text)) {
        return false;
    }
    return (
        /(?:已經|我|都)?(?:關火|關掉瓦斯|關閉瓦斯|瓦斯關|火關|關爐|關瓦斯)/.test(text) ||
        /(?:^解除$|解除(?:看火|守護|警報|提醒|吧|了|囉))/.test(text) ||
        /(?:關閉|停止|取消)(?:看火|守護|警報|提醒)/.test(text) ||
        /(?:我|已經)?(?:煮好了|煮完了)/.test(text)
    );
};

type VoiceScriptKey = 'timeout' | 'moved' | 'midway' | 'dismiss' | 'preview';

const xiaoJiaRenLivePcmCache = new Map<string, Uint8Array>();

const concatUint8Chunks = (chunks: Uint8Array[]): Uint8Array => {
    const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
    const evenTotal = total - (total % 2);
    const merged = new Uint8Array(evenTotal);
    let offset = 0;
    for (const chunk of chunks) {
        const remaining = evenTotal - offset;
        if (remaining <= 0) break;
        const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
        merged.set(slice, offset);
        offset += slice.byteLength;
    }
    return merged;
};

/**
 * Generates XiaoJiaRen natural human voice clips via the exact same Gemini Live Native Audio API
 * used by ChatView, using one short-lived session sequentially across all requested phrases.
 */
const synthesizeBatchWithXiaoJiaRenLive = (params: {
    apiKey: string;
    modelName: string;
    voiceName: string;
    personaHint?: string;
    items: Array<{ key: VoiceScriptKey; text: string }>;
    isCancelled: () => boolean;
}): Promise<{ pcmByKey: Map<VoiceScriptKey, Uint8Array>; errorReason?: string }> => {
    const { apiKey, modelName, voiceName, personaHint, items, isCancelled } = params;
    return new Promise((resolve) => {
        const pcmByKey = new Map<VoiceScriptKey, Uint8Array>();
        if (items.length === 0 || isCancelled()) {
            resolve({ pcmByKey });
            return;
        }

        let settled = false;
        let startedSending = false;
        let currentIndex = 0;
        let currentChunks: Uint8Array[] = [];
        let sessionObj: any = null;
        let turnTimer: number | null = null;
        let setupTimer: number | null = null;

        const finish = (errorReason?: string) => {
            if (settled) return;
            settled = true;
            if (turnTimer !== null) {
                window.clearTimeout(turnTimer);
                turnTimer = null;
            }
            if (setupTimer !== null) {
                window.clearTimeout(setupTimer);
                setupTimer = null;
            }
            try {
                sessionObj?.close?.();
            } catch {
                // Ignore
            }
            sessionObj = null;
            resolve({ pcmByKey, errorReason });
        };

        const sendTurnAt = async (idx: number) => {
            if (settled || isCancelled() || !sessionObj) {
                finish();
                return;
            }
            if (idx >= items.length) {
                finish();
                return;
            }
            currentIndex = idx;
            currentChunks = [];
            if (turnTimer !== null) window.clearTimeout(turnTimer);
            turnTimer = window.setTimeout(() => {
                finish(`模型 ${modelName} 回應逾時`);
            }, 11000);

            try {
                await sessionObj.sendClientContent({
                    turns: [
                        {
                            role: 'user',
                            parts: [
                                {
                                    text: `請用小家人親切自然、像真人在廚房旁叮嚀的台灣國語口吻，原原本本唸出以下這句話（勿加開場白或回答）：\n「${items[idx].text}」`,
                                },
                            ],
                        },
                    ],
                    turnComplete: true,
                });
            } catch (err: any) {
                finish(err?.message || '發送語音合成指令失敗');
            }
        };

        try {
            const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
            const sessionPromise = ai.live.connect({
                model: modelName,
                config: {
                    responseModalities: [Modality.AUDIO],
                    speechConfig: {
                        voiceConfig: { prebuiltVoiceConfig: { voiceName } },
                    },
                    systemInstruction: `你是溫柔體貼的居家 AI 夥伴「小家人」。當使用者請你唸出提醒台詞時，請直接用自然、溫暖、富有人情味的台灣國語（zh-TW）真人語氣唸出引號內的內容即可，絕對不要多說「好的」、「沒問題」或任何多餘字句。${personaHint ? `\n語氣風格：${personaHint}` : ''}`,
                },
                callbacks: {
                    onopen: async () => {
                        try {
                            sessionObj = await sessionPromise;
                        } catch (err: any) {
                            finish(err?.message || 'Live Session 建立失敗');
                            return;
                        }
                        if (settled || isCancelled()) {
                            finish();
                            return;
                        }
                        setupTimer = window.setTimeout(() => {
                            if (!startedSending && !settled) {
                                startedSending = true;
                                void sendTurnAt(0);
                            }
                        }, 1000);
                    },
                    onmessage: (message: LiveServerMessage) => {
                        if (settled) return;
                        if (isCancelled()) {
                            finish();
                            return;
                        }
                        if (message.setupComplete && !startedSending) {
                            if (setupTimer !== null) {
                                window.clearTimeout(setupTimer);
                                setupTimer = null;
                            }
                            startedSending = true;
                            void sendTurnAt(0);
                        }

                        const parts = message.serverContent?.modelTurn?.parts;
                        if (parts && parts.length > 0) {
                            for (const part of parts) {
                                if (part.inlineData?.data) {
                                    currentChunks.push(base64ToBytes(part.inlineData.data));
                                }
                            }
                        }

                        if (message.serverContent?.turnComplete) {
                            if (turnTimer !== null) {
                                window.clearTimeout(turnTimer);
                                turnTimer = null;
                            }
                            const merged = concatUint8Chunks(currentChunks);
                            const currentItem = items[currentIndex];
                            if (currentItem && merged.byteLength >= 3200) {
                                pcmByKey.set(currentItem.key, merged);
                                xiaoJiaRenLivePcmCache.set(`${voiceName}::${currentItem.text}`, merged);
                            }
                            if (currentIndex + 1 < items.length) {
                                void sendTurnAt(currentIndex + 1);
                            } else {
                                finish();
                            }
                        }
                    },
                    onerror: (e: any) => {
                        finish(e?.message || 'WebSocket 連線異常');
                    },
                    onclose: (e: CloseEvent) => {
                        if (settled) return;
                        if (pcmByKey.size >= items.length) {
                            finish();
                        } else {
                            finish(e?.reason || `連線關閉 (Code ${e?.code || 0})`);
                        }
                    },
                },
            });
        } catch (err: any) {
            finish(err?.message || 'Live 初始化失敗');
        }
    });
};


/**
 * Computes Haversine distance in meters between two WGS84 coordinates.
 */
const getDistanceMeters = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
    const R = 6371000;
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
};

const formatCountdown = (totalSeconds: number): string => {
    const safe = Math.max(0, Math.floor(totalSeconds));
    const h = Math.floor(safe / 3600);
    const m = Math.floor((safe % 3600) / 60);
    const s = safe % 60;
    return h > 0
        ? `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
        : `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
};

type AlarmReason = 'timeout' | 'moved' | null;

const CookingGuardView: React.FC = () => {
    const { settings, updateSettings } = useApp();
    const { requestWakeLock, releaseWakeLock } = useWakeLock();

    const [selectedTaskId, setSelectedTaskId] = useState<string>('soup');
    const [targetMinutes, setTargetMinutes] = useState<number>(() =>
        loadClampedNumber(COOKING_DEFAULT_MINS_KEY, 10, 1, 180)
    );
    const [enableMovementGuard, setEnableMovementGuard] = useState<boolean>(true);
    const [movementDistanceMeters, setMovementDistanceMeters] = useState<MovementSensitivityMeters>(() => loadPreferredDistance());
    const [enableMidwayCheckIn, setEnableMidwayCheckIn] = useState<boolean>(false);
    const [midwayIntervalMinutes, setMidwayIntervalMinutes] = useState<number>(() =>
        loadClampedNumber(COOKING_MIDWAY_MINS_KEY, 10, 1, 60)
    );
    const [voiceSupported] = useState<boolean>(() => getSpeechRecognitionConstructor() !== null);
    const [enableVoiceDismiss, setEnableVoiceDismiss] = useState<boolean>(
        () => loadPreferredVoiceDismiss() && getSpeechRecognitionConstructor() !== null
    );

    // Active guard state
    const [isRunning, setIsRunning] = useState(false);
    const [remainingSeconds, setRemainingSeconds] = useState(0);
    const [elapsedSeconds, setElapsedSeconds] = useState(0);
    const [manualDimSignal, setManualDimSignal] = useState(0);
    const [alarmReason, setAlarmReason] = useState<AlarmReason>(null);
    const [movedDistanceMeters, setMovedDistanceMeters] = useState<number | null>(null);
    const [gpsStatusText, setGpsStatusText] = useState<string>('');
    const [voiceStatusText, setVoiceStatusText] = useState<string>('');
    const [voiceListenStatusText, setVoiceListenStatusText] = useState<string>('');
    const [previewVoiceNotice, setPreviewVoiceNotice] = useState<string>('');
    const [isTestingVoice, setIsTestingVoice] = useState<boolean>(false);
    const [completionMessage, setCompletionMessage] = useState<string | null>(null);

    // Timing & hardware refs
    const startedAtRef = useRef<number>(0);
    const endAtRef = useRef<number>(0);
    const lastMidwayAtRef = useRef<number>(0);
    const timerIntervalRef = useRef<number | null>(null);
    const alarmLoopRef = useRef<number | null>(null);
    const voiceDelayTimeoutRef = useRef<number | null>(null);
    const geoWatchIdRef = useRef<number | null>(null);
    const driftVerifyTimeoutRef = useRef<number | null>(null);
    const homeCoordsRef = useRef<{ lat: number; lon: number; accuracy: number } | null>(null);

    // SpeechRecognition refs & speaker-echo suppression window
    const recognitionRef = useRef<any>(null);
    const recognitionRestartTimerRef = useRef<number | null>(null);
    const shouldKeepListeningRef = useRef<boolean>(false);
    const suppressVoiceUntilRef = useRef<number>(0);
    const confirmDismissRef = useRef<(source?: 'button' | 'voice', spokenText?: string) => void>(() => {});

    // AudioContext keep-alive + siren generator + preloaded XiaoJiaRen voice buffers
    const audioCtxRef = useRef<AudioContext | null>(null);
    const silentGainRef = useRef<GainNode | null>(null);
    const silentOscRef = useRef<OscillatorNode | null>(null);
    const activeVoiceSourceRef = useRef<AudioBufferSourceNode | null>(null);
    const preloadEpochRef = useRef<number>(0);
    const voiceBuffersRef = useRef<{
        timeout: AudioBuffer | null;
        moved: AudioBuffer | null;
        midway: AudioBuffer | null;
        dismiss: AudioBuffer | null;
    }>({ timeout: null, moved: null, midway: null, dismiss: null });

    const activeTask = COOK_TASK_PRESETS.find((t) => t.id === selectedTaskId) || COOK_TASK_PRESETS[0];

    const savePreferredMinutes = (mins: number) => {
        setTargetMinutes(saveClampedNumber(COOKING_DEFAULT_MINS_KEY, mins, 1, 180));
    };

    const savePreferredMidwayMinutes = (mins: number) => {
        setMidwayIntervalMinutes(saveClampedNumber(COOKING_MIDWAY_MINS_KEY, mins, 1, 60));
    };

    const savePreferredDistance = (meters: MovementSensitivityMeters) => {
        setMovementDistanceMeters(meters);
        try {
            localStorage.setItem(COOKING_DISTANCE_METERS_KEY, String(meters));
        } catch {
            // Ignore
        }
    };

    const savePreferredVoiceDismiss = (enabled: boolean) => {
        setEnableVoiceDismiss(enabled);
        try {
            localStorage.setItem(COOKING_VOICE_DISMISS_KEY, String(enabled));
        } catch {
            // Ignore
        }
    };

    const stopVoiceDismissListener = useCallback(() => {
        shouldKeepListeningRef.current = false;
        if (recognitionRestartTimerRef.current !== null) {
            window.clearTimeout(recognitionRestartTimerRef.current);
            recognitionRestartTimerRef.current = null;
        }
        const rec = recognitionRef.current;
        if (rec) {
            recognitionRef.current = null;
            rec.onstart = null;
            rec.onresult = null;
            rec.onerror = null;
            rec.onend = null;
            try {
                rec.abort();
            } catch {
                // Ignore
            }
        }
    }, []);

    const startVoiceDismissListener = useCallback(() => {
        const RecognitionCtor = getSpeechRecognitionConstructor();
        if (!RecognitionCtor) {
            setVoiceListenStatusText('🔇 此瀏覽器不支援語音辨識，請改用綠色按鈕解除');
            return;
        }

        stopVoiceDismissListener();
        shouldKeepListeningRef.current = true;

        const launch = () => {
            if (!shouldKeepListeningRef.current) return;
            try {
                const rec = new RecognitionCtor();
                rec.lang = 'zh-TW';
                rec.continuous = true;
                rec.interimResults = true;
                rec.maxAlternatives = 3;

                rec.onstart = () => {
                    if (shouldKeepListeningRef.current) {
                        setVoiceListenStatusText('🎙️ 語音解除待命中：可隨時說「我關火了」或「解除警報」');
                    }
                };

                rec.onresult = (event: any) => {
                    if (!shouldKeepListeningRef.current) return;
                    // Ignore microphone transcripts while siren/TTS output is echoing from device speaker
                    if (Date.now() < suppressVoiceUntilRef.current) return;

                    const results = event.results;
                    if (!results) return;
                    for (let i = event.resultIndex || 0; i < results.length; i += 1) {
                        const result = results[i];
                        for (let j = 0; j < result.length; j += 1) {
                            const transcript = String(result[j]?.transcript || '').trim();
                            if (transcript && isVoiceDismissCommand(transcript)) {
                                confirmDismissRef.current('voice', transcript);
                                return;
                            }
                        }
                    }
                };

                rec.onerror = (event: any) => {
                    const errCode = event?.error;
                    if (errCode === 'not-allowed' || errCode === 'service-not-allowed' || errCode === 'audio-capture') {
                        shouldKeepListeningRef.current = false;
                        setVoiceListenStatusText('🎙️ 麥克風未授權或被佔用，目前僅使用按鈕解除');
                    }
                };

                rec.onend = () => {
                    if (recognitionRef.current === rec) {
                        recognitionRef.current = null;
                    }
                    if (shouldKeepListeningRef.current) {
                        recognitionRestartTimerRef.current = window.setTimeout(() => {
                            recognitionRestartTimerRef.current = null;
                            launch();
                        }, 450);
                    }
                };

                recognitionRef.current = rec;
                rec.start();
            } catch {
                shouldKeepListeningRef.current = false;
                setVoiceListenStatusText('🎙️ 目前環境無法啟用語音辨識，請改用按鈕解除');
            }
        };

        launch();
    }, [stopVoiceDismissListener]);

    const stopVoicePlayback = useCallback(() => {
        if (voiceDelayTimeoutRef.current !== null) {
            window.clearTimeout(voiceDelayTimeoutRef.current);
            voiceDelayTimeoutRef.current = null;
        }
        try {
            activeVoiceSourceRef.current?.stop();
            activeVoiceSourceRef.current?.disconnect();
        } catch {
            // Ignore already stopped source
        }
        activeVoiceSourceRef.current = null;
        try {
            window.speechSynthesis?.cancel();
        } catch {
            // Ignore speech synthesis errors
        }
    }, []);

    const speakSystemFallback = useCallback((text: string, suppressEcho = true) => {
        try {
            if (typeof window === 'undefined' || !window.speechSynthesis) return;
            window.speechSynthesis.cancel();
            const utter = new SpeechSynthesisUtterance(text);
            utter.lang = 'zh-TW';
            utter.rate = 0.96;
            utter.pitch = 1.05;
            if (suppressEcho) {
                suppressVoiceUntilRef.current = Math.max(suppressVoiceUntilRef.current, Date.now() + 6500);
                const clearTail = () => {
                    suppressVoiceUntilRef.current = Math.max(Date.now() + 900, suppressVoiceUntilRef.current - 4500);
                };
                utter.onend = clearTail;
                utter.onerror = clearTail;
            }
            window.speechSynthesis.speak(utter);
        } catch {
            // Ignore speech synthesis errors
        }
    }, []);

    const playVoiceAlert = useCallback((
        kind: 'timeout' | 'moved' | 'midway',
        fallbackText: string,
        delayAfterSirenMs = 0,
    ) => {
        stopVoicePlayback();
        suppressVoiceUntilRef.current = Math.max(
            suppressVoiceUntilRef.current,
            Date.now() + delayAfterSirenMs + 5500
        );

        const runPlayback = () => {
            const cachedBuffer = voiceBuffersRef.current[kind];
            const ctx = audioCtxRef.current;
            if (cachedBuffer && ctx && ctx.state !== 'closed') {
                try {
                    if (ctx.state === 'suspended') {
                        void ctx.resume();
                    }
                    const source = ctx.createBufferSource();
                    const gain = ctx.createGain();
                    source.buffer = cachedBuffer;
                    gain.gain.value = 1.25;
                    source.connect(gain);
                    gain.connect(ctx.destination);
                    suppressVoiceUntilRef.current = Math.max(
                        suppressVoiceUntilRef.current,
                        Date.now() + Math.ceil(cachedBuffer.duration * 1000) + 900
                    );
                    source.onended = () => {
                        if (activeVoiceSourceRef.current === source) {
                            activeVoiceSourceRef.current = null;
                        }
                        suppressVoiceUntilRef.current = Date.now() + 850;
                    };
                    activeVoiceSourceRef.current = source;
                    source.start();
                    return;
                } catch {
                    // Fall through to system speech synthesis if Web Audio playback fails
                }
            }
            speakSystemFallback(fallbackText, true);
        };

        if (delayAfterSirenMs > 0) {
            voiceDelayTimeoutRef.current = window.setTimeout(() => {
                voiceDelayTimeoutRef.current = null;
                runPlayback();
            }, delayAfterSirenMs);
        } else {
            runPlayback();
        }
    }, [speakSystemFallback, stopVoicePlayback]);

    const fetchXiaoJiaRenVoicePcm = useCallback(async (
        items: Array<{ key: VoiceScriptKey; text: string }>,
        isCancelled: () => boolean,
    ): Promise<{
        pcmByKey: Map<VoiceScriptKey, Uint8Array>;
        voiceLabel: string;
        lastError?: string;
        hasApiKey: boolean;
    }> => {
        const voiceCfg = loadXiaoJiaRenVoiceConfig();
        const voiceOption = findVoiceOption(voiceCfg.voiceName);
        const voiceLabel = voiceOption ? `${voiceOption.label}・${voiceOption.style}` : voiceCfg.voiceName;
        const personaPreset = XIAOJIAREN_PERSONAS.find((p) => p.id === voiceCfg.personaId);
        const personaHint = [personaPreset?.promptDirective, voiceCfg.customStyleNote].filter(Boolean).join(' ');

        const pcmByKey = new Map<VoiceScriptKey, Uint8Array>();
        const missingItems: Array<{ key: VoiceScriptKey; text: string }> = [];
        for (const item of items) {
            const cached = xiaoJiaRenLivePcmCache.get(`${voiceCfg.voiceName}::${item.text}`);
            if (cached) {
                pcmByKey.set(item.key, cached);
            } else {
                missingItems.push(item);
            }
        }

        const apiKeys = parseApiKeys(settings.apiKeys?.gemini);
        if (missingItems.length === 0) {
            return { pcmByKey, voiceLabel, hasApiKey: apiKeys.length > 0 };
        }
        if (apiKeys.length === 0) {
            return { pcmByKey, voiceLabel, hasApiKey: false };
        }

        const liveCandidates = getLiveModelCandidates(settings.geminiLiveModel);
        let lastError = '';

        // 1. Primary: Exact same Gemini Live Native Audio engine used by 小家人 (ChatView)
        for (const key of apiKeys) {
            for (const modelName of liveCandidates) {
                if (isCancelled() || missingItems.length === 0) break;
                const batchRes = await synthesizeBatchWithXiaoJiaRenLive({
                    apiKey: key,
                    modelName,
                    voiceName: voiceCfg.voiceName,
                    personaHint,
                    items: [...missingItems],
                    isCancelled,
                });
                batchRes.pcmByKey.forEach((pcm, k) => {
                    pcmByKey.set(k, pcm);
                });
                // Remove resolved items from remaining queue
                for (let idx = missingItems.length - 1; idx >= 0; idx -= 1) {
                    if (pcmByKey.has(missingItems[idx].key)) {
                        missingItems.splice(idx, 1);
                    }
                }
                if (missingItems.length === 0) {
                    return { pcmByKey, voiceLabel, hasApiKey: true };
                }
                if (batchRes.errorReason) {
                    lastError = `${modelName}: ${batchRes.errorReason}`;
                    console.warn(`[CookingGuardLiveVoice] ${lastError}`);
                }
            }
            if (isCancelled() || missingItems.length === 0) break;
        }

        // 2. Secondary sequential backup: gemini-2.5-flash-preview-tts (avoids 429 burst vs Promise.all)
        if (!isCancelled() && missingItems.length > 0) {
            for (const item of [...missingItems]) {
                for (const key of apiKeys) {
                    if (isCancelled()) break;
                    try {
                        const ai = new GoogleGenAI({ apiKey: key });
                        const response = await ai.models.generateContent({
                            model: 'gemini-2.5-flash-preview-tts',
                            contents: [
                                {
                                    role: 'user',
                                    parts: [
                                        {
                                            text: `請用溫暖自然、像家人在客廳提醒的台灣國語口吻唸出：\n${item.text}`,
                                        },
                                    ],
                                },
                            ],
                            config: {
                                responseModalities: [Modality.AUDIO],
                                temperature: 0.4,
                                speechConfig: {
                                    voiceConfig: {
                                        prebuiltVoiceConfig: { voiceName: voiceCfg.voiceName },
                                    },
                                },
                            },
                        });
                        const inlinePart = response.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
                        if (inlinePart?.data) {
                            const bytes = base64ToBytes(inlinePart.data);
                            const pcm = bytes.byteLength >= 44 && bytes[0] === 0x52 && bytes[1] === 0x49 ? bytes.subarray(44) : bytes;
                            pcmByKey.set(item.key, pcm);
                            xiaoJiaRenLivePcmCache.set(`${voiceCfg.voiceName}::${item.text}`, pcm);
                            break;
                        }
                    } catch (err: any) {
                        lastError = err?.message || lastError;
                    }
                }
            }
        }

        return { pcmByKey, voiceLabel, lastError, hasApiKey: true };
    }, [settings.apiKeys?.gemini, settings.geminiLiveModel]);

    const preloadXiaoJiaRenVoices = useCallback(async (
        ctx: AudioContext,
        taskLabel: string,
        withMovementGuard: boolean,
        withMidway: boolean,
        withVoiceDismiss: boolean,
    ) => {
        const epoch = ++preloadEpochRef.current;
        const voiceCfg = loadXiaoJiaRenVoiceConfig();
        const voiceOption = findVoiceOption(voiceCfg.voiceName);
        const voiceLabel = voiceOption ? `${voiceOption.label}・${voiceOption.style}` : voiceCfg.voiceName;
        const nickname = loadFamilyMemory().userNickname?.trim();
        const greeting = nickname ? `${nickname}，` : '';

        setVoiceStatusText(`⏳ 正在連接「小家人 (${voiceLabel})」真人語音中...`);

        const scriptMap: Array<{ key: VoiceScriptKey; text: string }> = [
            {
                key: 'timeout',
                text: `${greeting}提醒你喔！廚房的${taskLabel}已經到達預定時間了，快點過去檢查爐台火源並確認安全喔！`,
            },
        ];

        if (withMovementGuard) {
            scriptMap.push({
                key: 'moved',
                text: `${greeting}緊急提醒！小家人發現你已經拿著手機離開廚房一段距離了，請立刻檢查家中爐火狀況或馬上折返！`,
            });
        }

        if (withMidway) {
            scriptMap.push({
                key: 'midway',
                text: `${greeting}小家人溫馨提醒你，廚房的${taskLabel}還在加熱中，記得偶爾看一眼火候跟水量喔！`,
            });
        }

        if (withVoiceDismiss) {
            scriptMap.push({
                key: 'dismiss',
                text: `${greeting}好的，小家人已經幫你解除看火守護囉，端鍋子的時候記得小心燙喔！`,
            });
        }

        const isCancelled = () => preloadEpochRef.current !== epoch || (ctx.state as AudioContextState) === 'closed';

        try {
            const res = await fetchXiaoJiaRenVoicePcm(scriptMap, isCancelled);
            if (isCancelled()) return;
            if (!res.hasApiKey) {
                setVoiceStatusText('🔊 未設定 Gemini Key，目前啟用「警示音＋系統語音」提醒');
                return;
            }

            let loadedCount = 0;
            for (const item of scriptMap) {
                const pcm = res.pcmByKey.get(item.key);
                if (!pcm) continue;
                try {
                    const buffer = await decodeAudioData(pcm, ctx, 24000, 1);
                    if (isCancelled()) return;
                    if (item.key === 'timeout' || item.key === 'moved' || item.key === 'midway' || item.key === 'dismiss') {
                        voiceBuffersRef.current[item.key] = buffer;
                        loadedCount += 1;
                    }
                } catch {
                    // Ignore decode failure
                }
            }

            if (loadedCount === scriptMap.length) {
                setVoiceStatusText(`🎙️ 已載入「小家人 (${res.voiceLabel})」同款真人語音`);
            } else if (loadedCount > 0) {
                setVoiceStatusText(`🎙️ 已載入部分「小家人 (${res.voiceLabel})」真人語音`);
            } else {
                const shortErr = res.lastError ? `（${res.lastError.slice(0, 48)}）` : '';
                setVoiceStatusText(`⚠️ 小家人真人語音載入失敗${shortErr}，暫以系統語音備援`);
            }
        } catch {
            if (preloadEpochRef.current === epoch) {
                setVoiceStatusText('⚠️ 小家人真人語音載入失敗，已自動切換系統語音備援');
            }
        }
    }, [fetchXiaoJiaRenVoicePcm]);

    const handlePreviewXiaoJiaRenVoice = async () => {
        if (isTestingVoice) return;
        setIsTestingVoice(true);
        setPreviewVoiceNotice('⏳ 正在連線「小家人」真人語音試聽...');

        // Unlock audio context synchronously inside button tap (required for iOS Safari)
        let previewCtx: AudioContext | null = null;
        try {
            const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
            previewCtx = new AudioCtx();
            if (previewCtx.state === 'suspended') {
                await previewCtx.resume();
            }
        } catch {
            setPreviewVoiceNotice('⚠️ 瀏覽器阻擋音效播放，請檢查靜音鍵或音量');
            setIsTestingVoice(false);
            return;
        }

        const nickname = loadFamilyMemory().userNickname?.trim();
        const greeting = nickname ? `${nickname}，` : '';
        const previewText = `${greeting}哈囉！我是小家人，廚房看火交給我幫你一起留意，時間到我會用這個聲音溫柔叫你喔！`;

        try {
            const res = await fetchXiaoJiaRenVoicePcm(
                [{ key: 'preview', text: previewText }],
                () => !previewCtx || (previewCtx.state as AudioContextState) === 'closed'
            );

            if (!res.hasApiKey) {
                setPreviewVoiceNotice('⚠️ 尚未設定 Gemini API Key，請先於左側設定填入後方可啟用小家人真人語音');
                void previewCtx.close().catch(() => {});
                setIsTestingVoice(false);
                return;
            }

            const pcm = res.pcmByKey.get('preview');
            if (!pcm) {
                const errHint = res.lastError ? `（${res.lastError.slice(0, 48)}）` : '';
                setPreviewVoiceNotice(`⚠️ 小家人連線失敗${errHint}，改播系統預設備援語音`);
                void previewCtx.close().catch(() => {});
                speakSystemFallback(previewText, false);
                setIsTestingVoice(false);
                return;
            }

            const buf = await decodeAudioData(pcm, previewCtx, 24000, 1);
            const source = previewCtx.createBufferSource();
            const gain = previewCtx.createGain();
            source.buffer = buf;
            gain.gain.value = 1.25;
            source.connect(gain);
            gain.connect(previewCtx.destination);
            source.onended = () => {
                if (previewCtx && previewCtx.state !== 'closed') {
                    void previewCtx.close().catch(() => {});
                }
            };
            source.start();
            setPreviewVoiceNotice(`🎙️ 正在試聽「小家人 (${res.voiceLabel})」真人語音！`);
        } catch {
            if (previewCtx && (previewCtx.state as AudioContextState) !== 'closed') {
                void previewCtx.close().catch(() => {});
            }
            setPreviewVoiceNotice('⚠️ 試聽過程發生錯誤，請檢查網路後重試');
        } finally {
            setIsTestingVoice(false);
        }
    };

    const playSirenBurst = useCallback(() => {
        try {
            suppressVoiceUntilRef.current = Math.max(suppressVoiceUntilRef.current, Date.now() + 1400);
            const ctx = audioCtxRef.current || new (window.AudioContext || (window as any).webkitAudioContext)();
            audioCtxRef.current = ctx;
            if (ctx.state === 'suspended') {
                void ctx.resume();
            }

            const now = ctx.currentTime;
            // Distinct 3-pulse alert pattern (880Hz -> 1175Hz -> 880Hz)
            [0, 0.24, 0.48].forEach((offset, idx) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(idx % 2 === 0 ? 880 : 1175, now + offset);
                gain.gain.setValueAtTime(0.001, now + offset);
                gain.gain.exponentialRampToValueAtTime(0.28, now + offset + 0.03);
                gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.2);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(now + offset);
                osc.stop(now + offset + 0.21);
            });

            if (typeof navigator !== 'undefined' && navigator.vibrate) {
                navigator.vibrate([350, 120, 350, 120, 500]);
            }
        } catch {
            // Fallback silently if audio hardware blocked
        }
    }, []);

    const stopAlarmLoop = useCallback(() => {
        if (alarmLoopRef.current !== null) {
            window.clearInterval(alarmLoopRef.current);
            alarmLoopRef.current = null;
        }
        stopVoicePlayback();
    }, [stopVoicePlayback]);

    const triggerEmergencyAlarm = useCallback((reason: 'timeout' | 'moved', distanceM?: number) => {
        setAlarmReason((prev) => (prev === 'moved' ? prev : reason));
        if (typeof distanceM === 'number') {
            setMovedDistanceMeters(Math.round(distanceM));
        }

        stopAlarmLoop();

        const voiceText =
            reason === 'moved'
                ? `緊急提醒！偵測到手機移動約 ${Math.round(distanceM || movementDistanceMeters)} 公尺，請立刻檢查家中爐火狀況或折返！`
                : `提醒您！廚房${activeTask.label}已經到達預設時間，請立刻確認爐台火源是否安全！`;

        const fireOnce = () => {
            playSirenBurst();
            playVoiceAlert(reason, voiceText, 680);
        };

        fireOnce();
        alarmLoopRef.current = window.setInterval(fireOnce, 9500);
    }, [activeTask.label, movementDistanceMeters, playSirenBurst, playVoiceAlert, stopAlarmLoop]);

    const teardownHardware = useCallback((preserveAudioContext = false) => {
        preloadEpochRef.current += 1;

        if (timerIntervalRef.current !== null) {
            window.clearInterval(timerIntervalRef.current);
            timerIntervalRef.current = null;
        }
        if (driftVerifyTimeoutRef.current !== null) {
            window.clearTimeout(driftVerifyTimeoutRef.current);
            driftVerifyTimeoutRef.current = null;
        }
        stopVoiceDismissListener();
        stopAlarmLoop();

        if (geoWatchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
            navigator.geolocation.clearWatch(geoWatchIdRef.current);
            geoWatchIdRef.current = null;
        }
        homeCoordsRef.current = null;
        voiceBuffersRef.current = { timeout: null, moved: null, midway: null, dismiss: null };

        try {
            silentOscRef.current?.stop();
            silentOscRef.current?.disconnect();
            silentGainRef.current?.disconnect();
        } catch {
            // Ignore
        }
        silentOscRef.current = null;
        silentGainRef.current = null;

        if (!preserveAudioContext && audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
            void audioCtxRef.current.close().catch(() => {});
            audioCtxRef.current = null;
        }
        releaseWakeLock();
    }, [releaseWakeLock, stopAlarmLoop, stopVoiceDismissListener]);

    useEffect(() => {
        return () => {
            teardownHardware();
        };
    }, [teardownHardware]);

    const evaluateGpsReading = useCallback((pos: GeolocationPosition) => {
        const { latitude, longitude, accuracy } = pos.coords;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;

        const maxAcceptAcc = movementDistanceMeters <= 80 ? 70 : 120;

        if (!homeCoordsRef.current) {
            if (accuracy <= MAX_INITIAL_ACCURACY_METERS) {
                homeCoordsRef.current = { lat: latitude, lon: longitude, accuracy };
                setGpsStatusText(`已鎖定基準座標（誤差 ±${Math.round(accuracy)}m · 移動 ≥ ${movementDistanceMeters}m 二次確認後急響）`);
            } else {
                setGpsStatusText(`目前定位精度較粗（±${Math.round(accuracy)}m），持續偵測高精 GPS 中；計時守護運作中`);
            }
            return;
        }

        if (accuracy > maxAcceptAcc) return;

        const dist = getDistanceMeters(homeCoordsRef.current.lat, homeCoordsRef.current.lon, latitude, longitude);

        // Refine home anchor quietly if device settles to higher precision while still right at home
        if (dist < Math.min(35, movementDistanceMeters * 0.5) && accuracy < homeCoordsRef.current.accuracy) {
            homeCoordsRef.current = { lat: latitude, lon: longitude, accuracy };
        }

        const safeThreshold = Math.max(
            movementDistanceMeters,
            (accuracy + homeCoordsRef.current.accuracy) * 0.75
        );

        if (dist >= safeThreshold && driftVerifyTimeoutRef.current === null && navigator.geolocation) {
            setGpsStatusText(`🔍 偵測疑似移動約 ${Math.round(dist)}m，2.5 秒後進行防飄移複測...`);
            driftVerifyTimeoutRef.current = window.setTimeout(() => {
                driftVerifyTimeoutRef.current = null;
                if (!homeCoordsRef.current || !navigator.geolocation) return;

                navigator.geolocation.getCurrentPosition(
                    (verifyPos) => {
                        if (!homeCoordsRef.current) return;
                        const { latitude: lat2, longitude: lon2, accuracy: acc2 } = verifyPos.coords;
                        if (acc2 > maxAcceptAcc) {
                            setGpsStatusText(`已鎖定基準座標（移動 ≥ ${movementDistanceMeters}m 急響，剛才複測訊號較弱略過）`);
                            return;
                        }
                        const dist2 = getDistanceMeters(homeCoordsRef.current.lat, homeCoordsRef.current.lon, lat2, lon2);
                        const safeThreshold2 = Math.max(
                            movementDistanceMeters,
                            (acc2 + homeCoordsRef.current.accuracy) * 0.75
                        );
                        if (dist2 >= safeThreshold2) {
                            triggerEmergencyAlarm('moved', dist2);
                        } else {
                            setGpsStatusText(`✅ 複測仍在住處範圍內（距基準約 ${Math.round(dist2)}m），持續守護中`);
                        }
                    },
                    () => {
                        setGpsStatusText(`已鎖定基準座標（誤差 ±${Math.round(homeCoordsRef.current?.accuracy || 0)}m · 移動 ≥ ${movementDistanceMeters}m 急響）`);
                    },
                    { enableHighAccuracy: true, maximumAge: 0, timeout: 6000 }
                );
            }, 2500);
        }
    }, [movementDistanceMeters, triggerEmergencyAlarm]);

    const startMovementWatch = useCallback(() => {
        if (!enableMovementGuard || typeof navigator === 'undefined' || !navigator.geolocation) {
            setGpsStatusText(enableMovementGuard ? '此裝置不支援 GPS，僅使用計時提醒' : '已關閉離家移動偵測');
            return;
        }

        setGpsStatusText(`正在定位廚房基準座標（高精 GPS · 靈敏度 ${movementDistanceMeters}m）...`);

        geoWatchIdRef.current = navigator.geolocation.watchPosition(
            evaluateGpsReading,
            () => {
                setGpsStatusText('無法取得高精 GPS（如桌機或室內遮蔽），維持計時守護運作中');
            },
            {
                enableHighAccuracy: true,
                maximumAge: 4000,
                timeout: 12000,
            }
        );
    }, [enableMovementGuard, evaluateGpsReading, movementDistanceMeters]);

    const startCountdownTick = useCallback((taskLabel: string, intervalMins: number, withMidway: boolean) => {
        if (timerIntervalRef.current !== null) {
            window.clearInterval(timerIntervalRef.current);
        }
        timerIntervalRef.current = window.setInterval(() => {
            const cur = Date.now();
            const remSec = Math.ceil((endAtRef.current - cur) / 1000);
            const elSec = Math.floor((cur - startedAtRef.current) / 1000);
            setElapsedSeconds(elSec);

            if (remSec <= 0) {
                setRemainingSeconds(0);
                if (timerIntervalRef.current !== null) {
                    window.clearInterval(timerIntervalRef.current);
                    timerIntervalRef.current = null;
                }
                triggerEmergencyAlarm('timeout');
                return;
            }

            setRemainingSeconds(remSec);

            if (withMidway && cur - lastMidwayAtRef.current >= intervalMins * 60 * 1000) {
                lastMidwayAtRef.current = cur;
                playVoiceAlert(
                    'midway',
                    `小家人溫馨提醒，目前${taskLabel}已經煮 ${Math.round(elSec / 60)} 分鐘了，記得偶爾看一眼火候喔。`
                );
            }
        }, 1000);
    }, [playVoiceAlert, triggerEmergencyAlarm]);

    const handleStartGuard = () => {
        teardownHardware();
        setCompletionMessage(null);
        setAlarmReason(null);
        setMovedDistanceMeters(null);
        setVoiceStatusText('');

        // Unlock Web Audio synchronously inside user gesture & maintain silent keep-alive
        let createdCtx: AudioContext | null = null;
        try {
            const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
            const ctx = new AudioCtx();
            audioCtxRef.current = ctx;
            createdCtx = ctx;
            if (ctx.state === 'suspended') {
                void ctx.resume();
            }
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            gain.gain.value = 0.0001;
            osc.frequency.value = 440;
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start();
            silentOscRef.current = osc;
            silentGainRef.current = gain;
        } catch {
            // Audio fallback handled in playSirenBurst / speakSystemFallback
        }

        requestWakeLock();

        const now = Date.now();
        const totalMs = targetMinutes * 60 * 1000;
        startedAtRef.current = now;
        endAtRef.current = now + totalMs;
        lastMidwayAtRef.current = now;

        setIsRunning(true);
        setRemainingSeconds(targetMinutes * 60);
        setElapsedSeconds(0);
        setVoiceListenStatusText('');

        if (createdCtx) {
            void preloadXiaoJiaRenVoices(
                createdCtx,
                activeTask.label,
                enableMovementGuard,
                enableMidwayCheckIn,
                enableVoiceDismiss
            );
        } else {
            setVoiceStatusText('🔊 啟用「警示音＋系統語音」雙重提醒');
        }

        if (enableVoiceDismiss) {
            startVoiceDismissListener();
        }

        startMovementWatch();

        startCountdownTick(activeTask.label, midwayIntervalMinutes, enableMidwayCheckIn);
    };

    // Immediate catch-up check if mobile tab resumes from sleep/switch
    useEffect(() => {
        if (!isRunning) return;
        const onVisibility = () => {
            if (document.visibilityState !== 'visible') return;
            const cur = Date.now();
            const remSec = Math.ceil((endAtRef.current - cur) / 1000);
            setElapsedSeconds(Math.floor((cur - startedAtRef.current) / 1000));
            if (remSec <= 0) {
                setRemainingSeconds(0);
                triggerEmergencyAlarm('timeout');
            } else {
                setRemainingSeconds(remSec);
            }
            if (enableMovementGuard && homeCoordsRef.current && navigator.geolocation) {
                navigator.geolocation.getCurrentPosition(
                    evaluateGpsReading,
                    () => {},
                    { enableHighAccuracy: true, maximumAge: 0, timeout: 6000 }
                );
            }
            if (enableVoiceDismiss && shouldKeepListeningRef.current && !recognitionRef.current) {
                startVoiceDismissListener();
            }
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, [enableMovementGuard, enableVoiceDismiss, evaluateGpsReading, isRunning, startVoiceDismissListener, triggerEmergencyAlarm]);

    const handleConfirmStoveOff = useCallback((source: 'button' | 'voice' = 'button', spokenText?: string) => {
        const dismissBuffer = source === 'voice' ? voiceBuffersRef.current.dismiss : null;
        const activeCtx = audioCtxRef.current;
        const canPlayXiaoJiaRenGoodbye = Boolean(
            dismissBuffer && activeCtx && (activeCtx.state as AudioContextState) !== 'closed'
        );

        teardownHardware(canPlayXiaoJiaRenGoodbye);
        setIsRunning(false);
        setAlarmReason(null);
        setMovedDistanceMeters(null);
        setRemainingSeconds(0);
        setGpsStatusText('');
        setVoiceStatusText('');
        setVoiceListenStatusText('');

        if (source === 'voice') {
            setCompletionMessage(
                `✅ 已聽見「${spokenText || '關火指令'}」，透過語音確認關閉瓦斯爐並解除守護～端鍋時記得小心燙！`
            );
            if (canPlayXiaoJiaRenGoodbye && dismissBuffer && activeCtx) {
                try {
                    if (activeCtx.state === 'suspended') {
                        void activeCtx.resume();
                    }
                    const src = activeCtx.createBufferSource();
                    const gain = activeCtx.createGain();
                    src.buffer = dismissBuffer;
                    gain.gain.value = 1.25;
                    src.connect(gain);
                    gain.connect(activeCtx.destination);
                    audioCtxRef.current = null;
                    src.onended = () => {
                        if ((activeCtx.state as AudioContextState) !== 'closed') {
                            void activeCtx.close().catch(() => {});
                        }
                    };
                    src.start();
                    return;
                } catch {
                    if ((activeCtx.state as AudioContextState) !== 'closed') {
                        void activeCtx.close().catch(() => {});
                    }
                    audioCtxRef.current = null;
                }
            }
            speakSystemFallback('好的，已透過語音幫您解除看火守護，端鍋記得小心燙喔！', false);
        } else {
            setCompletionMessage('✅ 已確認關閉瓦斯爐，小家人安心了～端鍋時記得小心燙喔！');
        }
    }, [speakSystemFallback, teardownHardware]);

    useEffect(() => {
        confirmDismissRef.current = handleConfirmStoveOff;
    }, [handleConfirmStoveOff]);

    const handleToggleVoiceWhileRunning = () => {
        const next = !enableVoiceDismiss;
        savePreferredVoiceDismiss(next);
        if (next) {
            startVoiceDismissListener();
        } else {
            stopVoiceDismissListener();
            setVoiceListenStatusText('🔇 已暫停語音聲控，請改用綠色按鈕解除');
        }
    };

    const handleExtendMinutes = (extraMinutes: number) => {
        stopAlarmLoop();
        const wasTimedOut = alarmReason === 'timeout' || remainingSeconds <= 0;
        setAlarmReason(null);
        setMovedDistanceMeters(null);

        const base = wasTimedOut ? Date.now() : endAtRef.current;
        endAtRef.current = base + extraMinutes * 60 * 1000;
        const newRem = Math.ceil((endAtRef.current - Date.now()) / 1000);
        setRemainingSeconds(Math.max(1, newRem));

        if (timerIntervalRef.current === null) {
            startCountdownTick(activeTask.label, midwayIntervalMinutes, enableMidwayCheckIn);
        }
    };

    const dimDelay = settings.autoDimDelay ?? 10;
    const totalPlannedSeconds = Math.max(60, targetMinutes * 60);
    const progressPercent = isRunning
        ? Math.min(100, Math.max(0, Math.round((remainingSeconds / totalPlannedSeconds) * 100)))
        : 100;

    return (
        <div className="flex flex-col items-center justify-start pt-6 sm:pt-10 h-full w-full max-w-3xl px-4 sm:px-6 mx-auto animate-fade-in pb-10 overflow-y-auto custom-scrollbar">
            {/* Title */}
            <div className="text-center mb-5 space-y-1.5">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-700 dark:text-amber-300 text-xs font-semibold">
                    <span>🔥</span>
                    <span>獨立安全輔助工具</span>
                </div>
                <h2 className="text-xl sm:text-2xl font-bold text-content tracking-tight">煮食看火守護</h2>
                <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-400">
                    啟動後如「獨立錄音」般自動省電暗屏並維持螢幕喚醒，倒數歸零或離家移動即發警報
                </p>
            </div>

            {completionMessage && !isRunning && (
                <div className="w-full mb-4 p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-800 dark:text-emerald-200 text-sm text-center animate-fade-in-up">
                    {completionMessage}
                </div>
            )}

            {/* Main Card */}
            {!isRunning ? (
                <div className="w-full bg-surface/90 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-4 sm:p-6 shadow-xl space-y-5">
                    {/* Task Type */}
                    <div className="space-y-2">
                        <label className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 block">料理情境（可選）</label>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            {COOK_TASK_PRESETS.map((task) => {
                                const active = selectedTaskId === task.id;
                                return (
                                    <button
                                        key={task.id}
                                        type="button"
                                        onClick={() => {
                                            setSelectedTaskId(task.id);
                                            savePreferredMinutes(task.defaultMinutes);
                                            if (task.loopCheckInMinutes) setEnableMidwayCheckIn(true);
                                        }}
                                        className={`p-2.5 rounded-xl border text-left transition-all flex items-center gap-2 ${
                                            active
                                                ? 'bg-amber-500/15 border-amber-500/60 text-content font-semibold'
                                                : 'bg-background/70 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:border-amber-500/40'
                                        }`}
                                    >
                                        <span className="text-lg">{task.icon}</span>
                                        <div className="min-w-0">
                                            <p className="text-xs truncate">{task.label}</p>
                                            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">預設 {task.defaultMinutes} 分</p>
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Time Picker */}
                    <div className="space-y-2">
                        <div className="flex items-center justify-between">
                            <label className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">看火提醒時間（未特別指定即採預設值）</label>
                            <span className="text-sm font-mono font-bold text-amber-600 dark:text-amber-400">{targetMinutes} 分鐘</span>
                        </div>
                        <div className="grid grid-cols-5 gap-2">
                            {[5, 10, 15, 20, 30].map((mins) => (
                                <button
                                    key={mins}
                                    type="button"
                                    onClick={() => savePreferredMinutes(mins)}
                                    className={`py-2 rounded-xl border text-xs font-semibold transition-all ${
                                        targetMinutes === mins
                                            ? 'bg-amber-600 text-white border-amber-600 shadow-sm'
                                            : 'bg-background/70 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:border-amber-500/50'
                                    }`}
                                >
                                    {mins} 分{mins === 10 ? '(預設)' : ''}
                                </button>
                            ))}
                        </div>
                        <div className="flex items-center gap-2 pt-1">
                            <span className="text-xs text-zinc-600 dark:text-zinc-400">自訂分鐘：</span>
                            <input
                                type="number"
                                min={1}
                                max={180}
                                value={targetMinutes}
                                onChange={(e) => savePreferredMinutes(Number(e.target.value) || 1)}
                                className="w-24 bg-background dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-lg px-2.5 py-1 text-sm font-mono text-content focus:outline-none focus:border-amber-500"
                            />
                            <span className="text-xs text-zinc-500">分鐘（1～180）</span>
                        </div>
                    </div>

                    {/* Safety Options */}
                    <div className="space-y-2.5 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                        <div className="p-3 rounded-xl bg-background/70 border border-zinc-200 dark:border-zinc-800 space-y-2.5">
                            <label className="flex items-start justify-between gap-3 cursor-pointer">
                                <div>
                                    <p className="text-xs font-semibold text-content">
                                        📍 離家移動警示（&ge; {movementDistanceMeters} 公尺二次複測急響）
                                    </p>
                                    <p className="text-[11px] text-zinc-600 dark:text-zinc-400 mt-0.5 leading-relaxed">
                                        記錄開火時高精 GPS 座標；超出設定距離且經 2.5 秒複測確認未誤飄移即響警報
                                    </p>
                                </div>
                                <input
                                    type="checkbox"
                                    checked={enableMovementGuard}
                                    onChange={(e) => setEnableMovementGuard(e.target.checked)}
                                    className="w-4 h-4 mt-0.5 accent-amber-600 cursor-pointer shrink-0"
                                />
                            </label>

                            {enableMovementGuard && (
                                <div className="grid grid-cols-3 gap-1.5 pt-1">
                                    {MOVEMENT_DISTANCE_OPTIONS.map((opt) => {
                                        const selected = movementDistanceMeters === opt.meters;
                                        return (
                                            <button
                                                key={opt.meters}
                                                type="button"
                                                onClick={() => savePreferredDistance(opt.meters)}
                                                className={`px-2 py-1.5 rounded-lg border text-left transition-all ${
                                                    selected
                                                        ? 'bg-amber-500/15 border-amber-500/70 text-content font-semibold'
                                                        : 'bg-background border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:border-amber-500/40'
                                                }`}
                                            >
                                                <p className="text-[11px] truncate">{opt.label}</p>
                                                <p className="text-[10px] opacity-75 truncate">{opt.desc}</p>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        <div className="p-3 rounded-xl bg-background/70 border border-zinc-200 dark:border-zinc-800 space-y-2.5">
                            <label className="flex items-start justify-between gap-3 cursor-pointer">
                                <div>
                                    <p className="text-xs font-semibold text-content">
                                        🔁 中途溫馨關切（每 {midwayIntervalMinutes} 分鐘口頭提示）
                                    </p>
                                    <p className="text-[11px] text-zinc-600 dark:text-zinc-400 mt-0.5">
                                        適合燉湯／滷味，每隔設定分鐘數輕聲提醒看一下火候水量
                                    </p>
                                </div>
                                <input
                                    type="checkbox"
                                    checked={enableMidwayCheckIn}
                                    onChange={(e) => setEnableMidwayCheckIn(e.target.checked)}
                                    className="w-4 h-4 mt-0.5 accent-amber-600 cursor-pointer shrink-0"
                                />
                            </label>

                            <div className={`space-y-2 pt-1 transition-opacity ${enableMidwayCheckIn ? 'opacity-100' : 'opacity-65'}`}>
                                <div className="grid grid-cols-5 gap-1.5">
                                    {[2, 3, 5, 10, 15].map((mins) => (
                                        <button
                                            key={mins}
                                            type="button"
                                            onClick={() => {
                                                savePreferredMidwayMinutes(mins);
                                                setEnableMidwayCheckIn(true);
                                            }}
                                            className={`py-1.5 rounded-lg border text-[11px] font-semibold transition-all ${
                                                midwayIntervalMinutes === mins && enableMidwayCheckIn
                                                    ? 'bg-amber-500/15 border-amber-500/70 text-content'
                                                    : midwayIntervalMinutes === mins
                                                        ? 'bg-amber-500/10 border-amber-500/40 text-content'
                                                        : 'bg-background border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:border-amber-500/40'
                                            }`}
                                        >
                                            每 {mins} 分
                                        </button>
                                    ))}
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-[11px] text-zinc-600 dark:text-zinc-400">自訂關切間隔：</span>
                                    <input
                                        type="number"
                                        min={1}
                                        max={60}
                                        value={midwayIntervalMinutes}
                                        onChange={(e) => {
                                            savePreferredMidwayMinutes(Number(e.target.value) || 1);
                                            setEnableMidwayCheckIn(true);
                                        }}
                                        className="w-20 bg-background dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-lg px-2 py-0.5 text-xs font-mono text-content focus:outline-none focus:border-amber-500"
                                    />
                                    <span className="text-[11px] text-zinc-500">分鐘（1～60）</span>
                                </div>
                                {enableMidwayCheckIn && midwayIntervalMinutes >= targetMinutes && (
                                    <p className="text-[11px] text-amber-700 dark:text-amber-300 leading-snug">
                                        💡 目前關切間隔（{midwayIntervalMinutes} 分）已大於或等於總看火時間（{targetMinutes} 分），建議調小於 {targetMinutes} 分才會中途提前提醒喔
                                    </p>
                                )}
                            </div>
                        </div>

                        <label className={`flex items-start justify-between gap-3 p-3 rounded-xl bg-background/70 border border-zinc-200 dark:border-zinc-800 ${voiceSupported ? 'cursor-pointer' : 'opacity-65 cursor-not-allowed'}`}>
                            <div>
                                <p className="text-xs font-semibold text-content">
                                    🎙️ 語音聲控解除（說「我關火了 / 解除警報」）
                                </p>
                                <p className="text-[11px] text-zinc-600 dark:text-zinc-400 mt-0.5 leading-relaxed">
                                    {voiceSupported
                                        ? '雙手忙碌或濕手時，直接說出「我關火了」、「已關火」、「煮好了」或「解除警報」即可解除（含揚聲器回音防誤觸）'
                                        : '此瀏覽器不支援背景語音辨識（建議使用 Chrome / Safari），請改以按鈕解除'}
                                </p>
                            </div>
                            <input
                                type="checkbox"
                                checked={enableVoiceDismiss}
                                disabled={!voiceSupported}
                                onChange={(e) => savePreferredVoiceDismiss(e.target.checked)}
                                className="w-4 h-4 mt-0.5 accent-amber-600 cursor-pointer shrink-0 disabled:cursor-not-allowed"
                            />
                        </label>

                        {/* Auto-dim quick selector & XiaoJiaRen Voice Preview */}
                        <div className="flex flex-wrap items-center justify-between gap-2 px-1 pt-1">
                            <span className="text-xs text-zinc-600 dark:text-zinc-400">🌙 自動省電暗屏：</span>
                            <div className="flex items-center gap-1">
                                {([5, 10, 30, 0] as const).map((sec) => (
                                    <button
                                        key={sec}
                                        type="button"
                                        onClick={() => updateSettings({ autoDimDelay: sec })}
                                        className={`px-2 py-1 rounded-md text-xs border transition-colors ${
                                            dimDelay === sec
                                                ? 'bg-primary/20 border-primary text-content font-semibold'
                                                : 'bg-background border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400'
                                        }`}
                                    >
                                        {sec === 0 ? '關閉' : `${sec}秒`}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {previewVoiceNotice && (
                            <div className="text-xs px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 leading-relaxed">
                                {previewVoiceNotice}
                            </div>
                        )}
                    </div>

                    {/* Action Row: Preview Voice + Start CTA */}
                    <div className="flex flex-col sm:flex-row gap-2.5">
                        <button
                            type="button"
                            onClick={handlePreviewXiaoJiaRenVoice}
                            disabled={isTestingVoice}
                            className="sm:w-44 py-3.5 px-4 rounded-2xl bg-background/80 hover:bg-amber-500/10 border border-zinc-300 dark:border-zinc-700 hover:border-amber-500/50 text-content font-semibold text-sm transition-colors flex items-center justify-center gap-1.5 disabled:opacity-60"
                        >
                            <span>{isTestingVoice ? '⏳' : '🔊'}</span>
                            <span>{isTestingVoice ? '連線試聽中...' : '試聽小家人聲音'}</span>
                        </button>
                        <button
                            type="button"
                            onClick={handleStartGuard}
                            className="flex-1 py-3.5 rounded-2xl bg-gradient-to-r from-amber-600 to-red-600 hover:from-amber-500 hover:to-red-500 text-white font-bold text-base shadow-lg shadow-amber-900/25 transition-all active:scale-[0.99] flex items-center justify-center gap-2"
                        >
                            <span>🔥</span>
                            <span>開始看火守護（{targetMinutes} 分鐘）</span>
                        </button>
                    </div>
                </div>
            ) : (
                /* Running Guard Panel */
                <div className="w-full bg-surface/95 border border-amber-500/45 rounded-2xl p-5 sm:p-6 shadow-2xl space-y-5 animate-fade-in-up">
                    <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-red-500/15 border border-red-500/40 text-red-700 dark:text-red-300 text-xs font-semibold">
                            <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                            {activeTask.icon} {activeTask.label} 看火中
                        </span>
                        <span className="text-xs font-mono text-zinc-600 dark:text-zinc-400">
                            已開火 {formatCountdown(elapsedSeconds)}
                        </span>
                    </div>

                    {/* Giant Countdown */}
                    <div className="text-center py-4 space-y-2">
                        <p className="text-xs text-zinc-500 dark:text-zinc-400">距離提醒倒數</p>
                        <div className="text-5xl sm:text-6xl font-mono font-bold text-amber-600 dark:text-amber-400 tabular-nums tracking-wider">
                            {formatCountdown(remainingSeconds)}
                        </div>
                        {/* Progress bar */}
                        <div className="w-full h-2 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden mt-3">
                            <div
                                className="h-full bg-gradient-to-r from-amber-500 to-red-500 transition-all duration-1000"
                                style={{ width: `${progressPercent}%` }}
                            />
                        </div>
                    </div>

                    {(gpsStatusText || voiceStatusText || voiceListenStatusText) && (
                        <div className="space-y-1.5">
                            {voiceStatusText && (
                                <div className="text-xs px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 leading-relaxed">
                                    {voiceStatusText}
                                </div>
                            )}
                            {voiceListenStatusText && (
                                <div className="flex items-center justify-between gap-2 text-xs px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-800 dark:text-emerald-200 leading-relaxed">
                                    <span>{voiceListenStatusText}</span>
                                    {voiceSupported && (
                                        <button
                                            type="button"
                                            onClick={handleToggleVoiceWhileRunning}
                                            className="px-2 py-0.5 rounded-md bg-background/80 border border-emerald-500/40 text-[11px] font-medium shrink-0 hover:bg-emerald-500/20 transition-colors"
                                        >
                                            {enableVoiceDismiss ? '暫停語音' : '開啟語音'}
                                        </button>
                                    )}
                                </div>
                            )}
                            {gpsStatusText && (
                                <div className="text-xs px-3 py-2 rounded-xl bg-background/80 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 leading-relaxed">
                                    {gpsStatusText}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Active Action Controls */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <button
                            type="button"
                            onClick={() => handleConfirmStoveOff('button')}
                            className="sm:col-span-2 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm shadow-lg shadow-emerald-900/20 transition-colors"
                        >
                            ✅ 我已關閉瓦斯爐（解除）
                        </button>
                        <div className="flex gap-2">
                            <button
                                type="button"
                                onClick={() => handleExtendMinutes(5)}
                                className="flex-1 py-3 px-3 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-800 dark:text-amber-200 text-xs font-semibold transition-colors whitespace-nowrap"
                            >
                                +5 分
                            </button>
                            <button
                                type="button"
                                onClick={() => setManualDimSignal((s) => s + 1)}
                                className="flex-1 py-3 px-3 rounded-xl bg-surface dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 text-xs font-medium text-content hover:border-primary transition-colors whitespace-nowrap"
                                title="立即切換為 OLED 低耗電暗屏"
                            >
                                🌙 變暗
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Honest Safety Notice */}
            <div className="w-full mt-5 p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-900 dark:text-amber-200/90 leading-relaxed space-y-1">
                <p className="font-semibold">⚠️ 居家安全重要提醒（僅作輔助第二道防線）</p>
                <p>
                    1. 瀏覽器網頁若手動按手機電源鍵鎖屏或切換至其他 App，系統可能會休眠暫停計時與 GPS 追蹤；使用本功能時請<strong>維持本頁面開啟</strong>（畫面會自動調至 OLED 最低亮度省電）。
                </p>
                <p>
                    2. 瓦斯爐安全務必以<strong>爐具自動熄火裝置／實體定時器或手機系統內建「時鐘計時器」</strong>為主，切勿僅依賴單一網頁工具。
                </p>
            </div>

            {/* Emergency Full-Screen Bright Alert Modal (rendered at document.body so it covers all panels cleanly) */}
            {alarmReason && typeof document !== 'undefined' && createPortal(
                <div
                    role="alertdialog"
                    aria-modal="true"
                    aria-label="緊急關火提醒"
                    className="fixed inset-0 z-[1000] bg-red-950/95 backdrop-blur-md flex items-center justify-center p-5 animate-fade-in"
                >
                    <div className="w-full max-w-md bg-zinc-950 border-2 border-red-500 rounded-3xl p-6 text-center space-y-5 shadow-[0_0_50px_rgba(239,68,68,0.55)]">
                        <div className="w-20 h-20 mx-auto rounded-full bg-red-500/20 border-2 border-red-500 flex items-center justify-center text-4xl animate-bounce">
                            🚨
                        </div>
                        <div className="space-y-2">
                            <h3 className="text-xl sm:text-2xl font-bold text-red-400">
                                {alarmReason === 'moved'
                                    ? `偵測到離家移動（約 ${movedDistanceMeters ?? movementDistanceMeters} 公尺）！`
                                    : '煮食時間到！請立刻去關火！'}
                            </h3>
                            <p className="text-sm text-zinc-200 leading-relaxed">
                                {alarmReason === 'moved'
                                    ? `您的「${activeTask.label}」看火守護尚未按下「已關火」，請馬上檢查瓦斯爐是否關閉或盡速折返！`
                                    : `廚房的「${activeTask.label}」已經煮了 ${formatCountdown(elapsedSeconds)}，還沒確認關火前提醒會持續響聲！`}
                            </p>
                        </div>
                        <div className="space-y-2.5 pt-2">
                            <button
                                type="button"
                                onClick={() => handleConfirmStoveOff('button')}
                                className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-base shadow-lg transition-colors"
                            >
                                ✅ 我已關閉瓦斯爐（解除警報）
                            </button>
                            {enableVoiceDismiss && voiceSupported && (
                                <p className="text-xs text-emerald-300/95 bg-emerald-500/10 border border-emerald-500/30 rounded-xl py-1.5 px-3">
                                    🎙️ 或於警報間隔直接說出「我關火了」、「解除警報」也可解除
                                </p>
                            )}
                            <button
                                type="button"
                                onClick={() => handleExtendMinutes(5)}
                                className="w-full py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 text-sm font-medium transition-colors"
                            >
                                ⏱️ 人還在現場顧火，延長 5 分鐘
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* Auto OLED Dim Overlay while Guard is Running (auto-lifts immediately if alarm fires) */}
            <RecordingDimOverlay
                isActive={isRunning && !alarmReason}
                delaySeconds={dimDelay}
                durationText={formatCountdown(remainingSeconds)}
                statusLabel={`🔥 ${activeTask.label} 看火倒數中`}
                subtitle="🔥 螢幕省電暗屏中（持續倒數與偵測移動，勿按電源鍵鎖屏）"
                autoDimOnDesktop={true}
                manualDimSignal={manualDimSignal}
            />
        </div>
    );
};

export default CookingGuardView;
