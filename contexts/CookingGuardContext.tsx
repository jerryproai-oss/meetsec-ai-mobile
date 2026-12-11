import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GoogleGenAI, LiveServerMessage, Modality } from '@google/genai';
import { useApp } from './AppContext';
import { useWakeLock } from '../hooks/useWakeLock';
import { base64ToBytes, decodeAudioData } from '../utils/audioUtils';
import { loadFamilyMemory } from '../utils/familyMemory';
import { getLiveModelCandidates, parseApiKeys } from '../utils/liveHelpers';
import { getActiveMicOwners, setBackgroundMicHold, subscribeMicLeases } from '../utils/micCoordinator';
import { getCachedVoicePcm, setCachedVoicePcm } from '../utils/voiceAudioCache';
import { findVoiceOption, loadCookingGuardVoice, loadXiaoJiaRenVoiceConfig, saveCookingGuardVoice, XIAOJIAREN_PERSONAS } from '../utils/voices';
import { playThsrDepartureChime } from '../utils/thsrChime';
import RecordingDimOverlay from '../components/RecordingDimOverlay';

const COOKING_DEFAULT_MINS_KEY = 'meetsec_cooking_default_mins_v1';
const COOKING_MIDWAY_ENABLED_KEY = 'meetsec_cooking_midway_enabled_v1';
const COOKING_MIDWAY_MINS_KEY = 'meetsec_cooking_midway_mins_v2';
const COOKING_DISTANCE_METERS_KEY = 'meetsec_cooking_distance_m_v1';
const COOKING_VOICE_DISMISS_KEY = 'meetsec_cooking_voice_dismiss_v1';
const COOKING_CALLER_NAME_KEY = 'meetsec_cooking_caller_name_v1';
const MAX_INITIAL_ACCURACY_METERS = 85;

export type CookTaskPreset = {
    id: string;
    label: string;
    icon: string;
    defaultMinutes: number;
    loopCheckInMinutes?: number;
};

export const COOK_TASK_PRESETS: CookTaskPreset[] = [
    { id: 'soup', label: '煮湯 / 熱菜', icon: '🍲', defaultMinutes: 10 },
    { id: 'stew', label: '燉煮 / 滷味', icon: '🥘', defaultMinutes: 15, loopCheckInMinutes: 10 },
    { id: 'boil', label: '燒開水', icon: '🫖', defaultMinutes: 5 },
    { id: 'fry', label: '煎煮 / 炒菜', icon: '🍳', defaultMinutes: 8 },
];

export type MovementSensitivityMeters = 50 | 80 | 150;

export const MOVEMENT_DISTANCE_OPTIONS: Array<{
    meters: MovementSensitivityMeters;
    label: string;
    desc: string;
}> = [
    { meters: 50, label: '🎯 50m 高靈敏', desc: '透天 / 出門即警示' },
    { meters: 80, label: '🏠 80m 標準 (預設)', desc: '公寓大樓防飄移' },
    { meters: 150, label: '🛡️ 150m 抗干擾', desc: '訊號差環境防誤報' },
];

export type AlarmReason = 'timeout' | 'moved' | null;

type VoiceScriptKey = 'timeout' | 'moved' | 'midway' | 'dismiss' | 'preview';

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

const loadPreferredMidwayEnabled = (): boolean => {
    try {
        const raw = localStorage.getItem(COOKING_MIDWAY_ENABLED_KEY);
        if (raw === 'false') return false;
    } catch {
        // Ignore storage error
    }
    return true;
};

const loadCookingCallerName = (): string | null => {
    try {
        const raw = localStorage.getItem(COOKING_CALLER_NAME_KEY);
        return raw === null ? null : raw;
    } catch {
        return null;
    }
};

const saveCookingCallerNameStorage = (name: string | null): void => {
    try {
        if (name === null) {
            localStorage.removeItem(COOKING_CALLER_NAME_KEY);
        } else {
            localStorage.setItem(COOKING_CALLER_NAME_KEY, name);
        }
    } catch {
        // Ignore storage error
    }
};

const isAiAlarmEcho = (rawTranscript: string): boolean => {
    const text = rawTranscript.replace(/\s+/g, '');
    return /(?:提醒您|緊急提醒|偵測到手機移動|到達預設時間|確認爐台火源|檢查家中爐火|溫馨提醒|小家人發現你|拿著手機離開廚房|端鍋時?記得小心燙)/.test(
        text
    );
};

/**
 * Matches affirmative stove-off / alarm-dismiss voice commands while rejecting negative contexts
 * and AI self-broadcast echoes.
 */
const isVoiceDismissCommand = (rawTranscript: string, isAlarmActive = false): boolean => {
    const text = rawTranscript.replace(/\s+/g, '');
    if (!text) return false;
    if (isAiAlarmEcho(text)) return false;
    if (/還沒|還未|沒關|未關|不要關|別關|忘記關|沒辦法關|尚未關|先不要|等一下|还没|没关|不要关|别关/.test(text)) {
        return false;
    }
    if (
        /(?:已經|我|都|剛|剛剛|剛才|已经|刚)?(?:關火|關瓦斯|瓦斯關|火關|關爐|關好了|關掉了|解除了|煮好了|煮完了|关火|关瓦斯|关好了|关掉了|解除了|煮好了)/.test(text) ||
        /解除/.test(text) ||
        /(?:關閉|停止|取消|關掉|关闭|关掉)(?:看火|守護|警報|提醒|倒數|計時)/.test(text)
    ) {
        return true;
    }
    if (isAlarmActive) {
        return /(?:^|，|。)(?:我)?(?:關了|關掉|好了|停止|關閉|收到|知道了|可以了|停|安靜|关了|好了|关闭)(?:了|啦|囉|喔)?$/.test(
            text
        );
    }
    return false;
};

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

const synthesizeBatchWithXiaoJiaRenLive = (params: {
    apiKey: string;
    modelName: string;
    voiceName: string;
    personaHint?: string;
    items: Array<{ key: VoiceScriptKey; text: string }>;
    isCancelled: () => boolean;
    onClipReady?: (key: VoiceScriptKey, pcm: Uint8Array) => void;
}): Promise<{ pcmByKey: Map<VoiceScriptKey, Uint8Array>; errorReason?: string }> => {
    const { apiKey, modelName, voiceName, personaHint, items, isCancelled, onClipReady } = params;
    return new Promise((resolve) => {
        const pcmByKey = new Map<VoiceScriptKey, Uint8Array>();
        if (items.length === 0 || isCancelled()) {
            resolve({ pcmByKey });
            return;
        }

        let settled = false;
        let startedSending = false;
        let currentIndex = 0;
        let completedTurnIndex = -1;
        let currentChunks: Uint8Array[] = [];
        let sessionObj: any = null;
        let sessionPromiseRef: Promise<any> | null = null;
        let connectTimer: number | null = null;
        let turnTimer: number | null = null;
        let setupTimer: number | null = null;
        let flushTimer: number | null = null;

        const clearAllTimers = () => {
            if (connectTimer !== null) {
                window.clearTimeout(connectTimer);
                connectTimer = null;
            }
            if (turnTimer !== null) {
                window.clearTimeout(turnTimer);
                turnTimer = null;
            }
            if (setupTimer !== null) {
                window.clearTimeout(setupTimer);
                setupTimer = null;
            }
            if (flushTimer !== null) {
                window.clearTimeout(flushTimer);
                flushTimer = null;
            }
        };

        const finish = (errorReason?: string) => {
            if (settled) return;
            settled = true;
            clearAllTimers();
            try {
                sessionObj?.close?.();
            } catch {
                // Ignore
            }
            sessionObj = null;
            resolve({ pcmByKey, errorReason });
        };

        const completeCurrentTurn = () => {
            if (settled || completedTurnIndex === currentIndex) return;
            completedTurnIndex = currentIndex;
            if (turnTimer !== null) {
                window.clearTimeout(turnTimer);
                turnTimer = null;
            }
            if (flushTimer !== null) {
                window.clearTimeout(flushTimer);
                flushTimer = null;
            }

            const merged = concatUint8Chunks(currentChunks);
            const currentItem = items[currentIndex];
            if (currentItem && merged.byteLength >= 3200) {
                pcmByKey.set(currentItem.key, merged);
                onClipReady?.(currentItem.key, merged);
            }
            if (currentIndex + 1 < items.length) {
                void sendTurnAt(currentIndex + 1);
            } else {
                finish();
            }
        };

        const sendTurnAt = async (idx: number) => {
            if (settled || isCancelled()) {
                finish();
                return;
            }
            if (idx >= items.length) {
                finish();
                return;
            }
            if (!sessionObj && sessionPromiseRef) {
                try {
                    sessionObj = await sessionPromiseRef;
                } catch (err: any) {
                    finish(err?.message || 'Live Session 等待逾時');
                    return;
                }
            }
            if (settled || isCancelled() || !sessionObj) {
                finish('Live Session 尚未就緒');
                return;
            }

            currentIndex = idx;
            currentChunks = [];
            if (turnTimer !== null) window.clearTimeout(turnTimer);
            turnTimer = window.setTimeout(() => {
                finish(`模型 ${modelName} 語音生成逾時`);
            }, 9000);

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

        connectTimer = window.setTimeout(() => {
            if (!startedSending && !settled) {
                finish(`模型 ${modelName} 握手逾時`);
            }
        }, 4500);

        try {
            const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
            sessionPromiseRef = ai.live.connect({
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
                            if (sessionPromiseRef) {
                                sessionObj = await sessionPromiseRef;
                            }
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
                                if (connectTimer !== null) {
                                    window.clearTimeout(connectTimer);
                                    connectTimer = null;
                                }
                                void sendTurnAt(0);
                            }
                        }, 600);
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
                            if (connectTimer !== null) {
                                window.clearTimeout(connectTimer);
                                connectTimer = null;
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
                            completeCurrentTurn();
                        } else if (message.serverContent?.generationComplete && currentChunks.length > 0 && flushTimer === null) {
                            flushTimer = window.setTimeout(() => {
                                completeCurrentTurn();
                            }, 200);
                        }
                    },
                    onerror: (e: any) => {
                        finish(e?.message || 'WebSocket 連線異常');
                    },
                    onclose: (e: CloseEvent) => {
                        if (settled) return;
                        // Save partial final turn audio if connection closed cleanly after sending audio
                        if (currentChunks.length > 0 && completedTurnIndex !== currentIndex) {
                            const merged = concatUint8Chunks(currentChunks);
                            const currentItem = items[currentIndex];
                            if (currentItem && merged.byteLength >= 3200) {
                                pcmByKey.set(currentItem.key, merged);
                                onClipReady?.(currentItem.key, merged);
                            }
                        }
                        if (pcmByKey.size >= items.length) {
                            finish();
                        } else {
                            finish(e?.reason || `連線關閉 (Code ${e?.code || 0})`);
                        }
                    },
                },
            });
            sessionPromiseRef
                .then((sess) => {
                    sessionObj = sess;
                    if (settled) {
                        try {
                            sess?.close?.();
                        } catch {
                            // Ignore
                        }
                    }
                })
                .catch((err: any) => {
                    if (!settled) {
                        finish(err?.message || 'Live API 連線被拒');
                    }
                });
        } catch (err: any) {
            finish(err?.message || 'Live 初始化失敗');
        }
    });
};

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

export const formatCountdown = (totalSeconds: number): string => {
    const safe = Math.max(0, Math.floor(totalSeconds));
    const h = Math.floor(safe / 3600);
    const m = Math.floor((safe % 3600) / 60);
    const s = safe % 60;
    return h > 0
        ? `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
        : `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
};

interface CookingGuardContextValue {
    selectedTaskId: string;
    setSelectedTaskId: (id: string) => void;
    activeTask: CookTaskPreset;
    targetMinutes: number;
    savePreferredMinutes: (mins: number) => void;
    enableMovementGuard: boolean;
    setEnableMovementGuard: (enabled: boolean) => void;
    movementDistanceMeters: MovementSensitivityMeters;
    savePreferredDistance: (meters: MovementSensitivityMeters) => void;
    enableMidwayCheckIn: boolean;
    setEnableMidwayCheckIn: (enabled: boolean) => void;
    midwayIntervalMinutes: number;
    savePreferredMidwayMinutes: (mins: number) => void;
    voiceSupported: boolean;
    enableVoiceDismiss: boolean;
    savePreferredVoiceDismiss: (enabled: boolean) => void;
    selectedVoiceName: string;
    effectiveVoiceName: string;
    saveSelectedVoiceName: (voiceName: string) => void;
    callerName: string | null;
    effectiveCallerName: string;
    saveCallerName: (name: string | null) => void;
    isRunning: boolean;
    remainingSeconds: number;
    elapsedSeconds: number;
    alarmReason: AlarmReason;
    movedDistanceMeters: number | null;
    gpsStatusText: string;
    voiceStatusText: string;
    voiceListenStatusText: string;
    isExternalMicBusy: boolean;
    previewVoiceNotice: string;
    isTestingVoice: boolean;
    completionMessage: string | null;
    triggerManualDim: () => void;
    handlePreviewXiaoJiaRenVoice: () => Promise<void>;
    handleStartGuard: () => void;
    handleConfirmStoveOff: (source?: 'button' | 'voice', spokenText?: string) => void;
    handleExtendMinutes: (extraMinutes: number) => void;
    handleToggleVoiceWhileRunning: () => void;
}

const CookingGuardContext = createContext<CookingGuardContextValue | undefined>(undefined);

export const useCookingGuard = (): CookingGuardContextValue => {
    const ctx = useContext(CookingGuardContext);
    if (!ctx) {
        throw new Error('useCookingGuard must be used within CookingGuardProvider');
    }
    return ctx;
};

export const CookingGuardProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { settings, viewMode } = useApp();
    const { requestWakeLock, releaseWakeLock } = useWakeLock();

    const [selectedTaskId, setSelectedTaskId] = useState<string>('soup');
    const [targetMinutes, setTargetMinutes] = useState<number>(() =>
        loadClampedNumber(COOKING_DEFAULT_MINS_KEY, 10, 1, 180)
    );
    const [enableMovementGuard, setEnableMovementGuard] = useState<boolean>(true);
    const [movementDistanceMeters, setMovementDistanceMeters] = useState<MovementSensitivityMeters>(() => loadPreferredDistance());
    const [enableMidwayCheckIn, setEnableMidwayCheckInState] = useState<boolean>(() => loadPreferredMidwayEnabled());
    const [midwayIntervalMinutes, setMidwayIntervalMinutes] = useState<number>(() =>
        loadClampedNumber(COOKING_MIDWAY_MINS_KEY, 1, 1, 60)
    );
    const [voiceSupported] = useState<boolean>(() => getSpeechRecognitionConstructor() !== null);
    const [enableVoiceDismiss, setEnableVoiceDismiss] = useState<boolean>(
        () => loadPreferredVoiceDismiss() && getSpeechRecognitionConstructor() !== null
    );
    const [selectedVoiceName, setSelectedVoiceName] = useState<string>(() => loadCookingGuardVoice());
    const [callerName, setCallerName] = useState<string | null>(() => loadCookingCallerName());

    const [isRunning, setIsRunning] = useState(false);
    const [remainingSeconds, setRemainingSeconds] = useState(0);
    const [elapsedSeconds, setElapsedSeconds] = useState(0);
    const [manualDimSignal, setManualDimSignal] = useState(0);
    const [alarmReason, setAlarmReason] = useState<AlarmReason>(null);
    const [movedDistanceMeters, setMovedDistanceMeters] = useState<number | null>(null);
    const [gpsStatusText, setGpsStatusText] = useState<string>('');
    const [voiceStatusText, setVoiceStatusText] = useState<string>('');
    const [voiceListenStatusText, setVoiceListenStatusText] = useState<string>('');
    const [isExternalMicBusy, setIsExternalMicBusy] = useState<boolean>(() => getActiveMicOwners().length > 0);
    const [previewVoiceNotice, setPreviewVoiceNotice] = useState<string>('');
    const [isTestingVoice, setIsTestingVoice] = useState<boolean>(false);
    const [completionMessage, setCompletionMessage] = useState<string | null>(null);

    const isRunningRef = useRef(false);
    const enableVoiceDismissRef = useRef(enableVoiceDismiss);
    const isExternalMicBusyRef = useRef(isExternalMicBusy);
    const alarmReasonRef = useRef<AlarmReason>(null);
    const selectedVoiceNameRef = useRef(selectedVoiceName);
    const callerNameRef = useRef<string | null>(callerName);
    isRunningRef.current = isRunning;
    enableVoiceDismissRef.current = enableVoiceDismiss;
    alarmReasonRef.current = alarmReason;
    selectedVoiceNameRef.current = selectedVoiceName;
    callerNameRef.current = callerName;

    const startedAtRef = useRef<number>(0);
    const endAtRef = useRef<number>(0);
    const lastMidwayAtRef = useRef<number>(0);
    const timerIntervalRef = useRef<number | null>(null);
    const alarmLoopRef = useRef<number | null>(null);
    const voiceDelayTimeoutRef = useRef<number | null>(null);
    const geoWatchIdRef = useRef<number | null>(null);
    const driftVerifyTimeoutRef = useRef<number | null>(null);
    const homeCoordsRef = useRef<{ lat: number; lon: number; accuracy: number } | null>(null);

    const recognitionRef = useRef<any>(null);
    const recognitionRestartTimerRef = useRef<number | null>(null);
    const micYieldResumeTimerRef = useRef<number | null>(null);
    const shouldKeepListeningRef = useRef<boolean>(false);
    const suppressVoiceUntilRef = useRef<number>(0);
    const confirmDismissRef = useRef<(source?: 'button' | 'voice', spokenText?: string) => void>(() => {});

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

    const setEnableMidwayCheckIn = useCallback((enabled: boolean) => {
        setEnableMidwayCheckInState(enabled);
        try {
            localStorage.setItem(COOKING_MIDWAY_ENABLED_KEY, String(enabled));
        } catch {
            // Ignore
        }
    }, []);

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

    const saveSelectedVoiceName = (voiceName: string) => {
        setSelectedVoiceName(voiceName);
        saveCookingGuardVoice(voiceName);
        setPreviewVoiceNotice('');
    };

    const effectiveVoiceName = selectedVoiceName || loadXiaoJiaRenVoiceConfig().voiceName;
    const effectiveCallerName = (
        callerName === null ? (loadFamilyMemory().userNickname || '') : callerName
    ).trim();

    const saveCallerName = (name: string | null) => {
        setCallerName(name);
        saveCookingCallerNameStorage(name);
        setPreviewVoiceNotice('');
    };

    const resolveGreetingPrefix = (): string => {
        const activeName = callerNameRef.current === null
            ? (loadFamilyMemory().userNickname?.trim() || '')
            : callerNameRef.current.trim();
        return activeName ? `${activeName}，` : '';
    };

    const savePreferredVoiceDismiss = (enabled: boolean) => {
        setEnableVoiceDismiss(enabled);
        try {
            localStorage.setItem(COOKING_VOICE_DISMISS_KEY, String(enabled));
        } catch {
            // Ignore
        }
    };

    const triggerManualDim = () => {
        setManualDimSignal((s) => s + 1);
    };

    const stopVoiceDismissListener = useCallback(() => {
        shouldKeepListeningRef.current = false;
        setBackgroundMicHold(false);
        if (recognitionRestartTimerRef.current !== null) {
            window.clearTimeout(recognitionRestartTimerRef.current);
            recognitionRestartTimerRef.current = null;
        }
        if (micYieldResumeTimerRef.current !== null) {
            window.clearTimeout(micYieldResumeTimerRef.current);
            micYieldResumeTimerRef.current = null;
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
        if (isExternalMicBusyRef.current) {
            stopVoiceDismissListener();
            setVoiceListenStatusText('🎙️ 麥克風正由其他錄音／語音功能使用，計時與 GPS 持續守護（請暫用按鈕解除）');
            return;
        }

        stopVoiceDismissListener();
        shouldKeepListeningRef.current = true;

        const launch = () => {
            if (!shouldKeepListeningRef.current || isExternalMicBusyRef.current) return;
            try {
                const rec = new RecognitionCtor();
                rec.lang = 'zh-TW';
                rec.continuous = true;
                rec.interimResults = true;
                rec.maxAlternatives = 3;

                rec.onstart = () => {
                    if (shouldKeepListeningRef.current && !isExternalMicBusyRef.current) {
                        setBackgroundMicHold(true);
                        setVoiceListenStatusText('🎙️ 語音解除待命中：可隨時說「我關火了」或「解除警報」');
                    }
                };

                rec.onresult = (event: any) => {
                    if (!shouldKeepListeningRef.current || isExternalMicBusyRef.current) return;
                    if (Date.now() < suppressVoiceUntilRef.current) return;

                    const results = event.results;
                    if (!results) return;
                    let latestSnippet = '';
                    for (let i = event.resultIndex || 0; i < results.length; i += 1) {
                        const result = results[i];
                        for (let j = 0; j < result.length; j += 1) {
                            const transcript = String(result[j]?.transcript || '').trim();
                            if (!transcript) continue;
                            if (!latestSnippet) latestSnippet = transcript;
                            if (isVoiceDismissCommand(transcript, alarmReasonRef.current !== null)) {
                                confirmDismissRef.current('voice', transcript);
                                return;
                            }
                        }
                    }
                    if (latestSnippet && !isAiAlarmEcho(latestSnippet)) {
                        setVoiceListenStatusText(
                            `🎙️ 已聽到：「${latestSnippet.slice(0, 18)}」（請說「我關火了」或「解除」）`
                        );
                    }
                };

                rec.onerror = (event: any) => {
                    const errCode = event?.error;
                    if (errCode === 'not-allowed' || errCode === 'service-not-allowed' || errCode === 'audio-capture') {
                        shouldKeepListeningRef.current = false;
                        setBackgroundMicHold(false);
                        setVoiceListenStatusText('🎙️ 麥克風未授權或被佔用，目前僅使用按鈕解除');
                    }
                };

                rec.onend = () => {
                    if (recognitionRef.current === rec) {
                        recognitionRef.current = null;
                    }
                    setBackgroundMicHold(false);
                    if (shouldKeepListeningRef.current && !isExternalMicBusyRef.current) {
                        recognitionRestartTimerRef.current = window.setTimeout(() => {
                            recognitionRestartTimerRef.current = null;
                            launch();
                        }, 280);
                    }
                };

                recognitionRef.current = rec;
                setBackgroundMicHold(true);
                rec.start();
            } catch {
                shouldKeepListeningRef.current = false;
                setBackgroundMicHold(false);
                setVoiceListenStatusText('🎙️ 目前環境無法啟用語音辨識，請改用按鈕解除');
            }
        };

        launch();
    }, [stopVoiceDismissListener]);

    // Intelligent Mic-Yielding Coordinator: automatically yields mic when user starts Meeting/Recording/Translator/Chat voice
    useEffect(() => {
        return subscribeMicLeases((owners) => {
            const busy = owners.length > 0;
            isExternalMicBusyRef.current = busy;
            setIsExternalMicBusy(busy);

            if (!isRunningRef.current) return;

            if (busy) {
                stopVoiceDismissListener();
                setVoiceListenStatusText('🎙️ 麥克風正由其他錄音／語音功能使用，看火計時與 GPS 持續守護（暫請使用按鈕解除）');
            } else if (enableVoiceDismissRef.current && voiceSupported) {
                if (micYieldResumeTimerRef.current !== null) {
                    window.clearTimeout(micYieldResumeTimerRef.current);
                }
                micYieldResumeTimerRef.current = window.setTimeout(() => {
                    micYieldResumeTimerRef.current = null;
                    if (isRunningRef.current && enableVoiceDismissRef.current && !isExternalMicBusyRef.current) {
                        startVoiceDismissListener();
                    }
                }, 400);
            }
        });
    }, [startVoiceDismissListener, stopVoiceDismissListener, voiceSupported]);

    const stopVoicePlayback = useCallback(() => {
        if (voiceDelayTimeoutRef.current !== null) {
            window.clearTimeout(voiceDelayTimeoutRef.current);
            voiceDelayTimeoutRef.current = null;
        }
        try {
            activeVoiceSourceRef.current?.stop();
            activeVoiceSourceRef.current?.disconnect();
        } catch {
            // Ignore
        }
        activeVoiceSourceRef.current = null;
        try {
            window.speechSynthesis?.cancel();
        } catch {
            // Ignore
        }
    }, []);

    const speakSystemFallback = useCallback((text: string, suppressEcho = true) => {
        try {
            if (typeof window === 'undefined' || !window.speechSynthesis) return;
            window.speechSynthesis.cancel();
            const utter = new SpeechSynthesisUtterance(text);
            utter.lang = 'zh-TW';
            const voices = window.speechSynthesis.getVoices?.() || [];
            const twVoice =
                voices.find((v) => /zh[-_]tw/i.test(v.lang)) ||
                voices.find((v) => /zh[-_]hant/i.test(v.lang));
            if (twVoice) {
                utter.voice = twVoice;
            }
            utter.rate = 0.96;
            utter.pitch = 1.05;
            if (suppressEcho) {
                // Brief 350ms guard only; content-based echo filter handles self-speech without blocking real voice commands
                suppressVoiceUntilRef.current = Math.max(suppressVoiceUntilRef.current, Date.now() + 350);
            }
            window.speechSynthesis.speak(utter);
        } catch {
            // Ignore
        }
    }, []);

    const playVoiceAlert = useCallback((
        kind: 'timeout' | 'moved' | 'midway',
        fallbackText: string,
        delayAfterSirenMs = 0,
    ) => {
        stopVoicePlayback();
        suppressVoiceUntilRef.current = Math.max(suppressVoiceUntilRef.current, Date.now() + 300);

        const runPlayback = () => {
            const cachedBuffer = voiceBuffersRef.current[kind];
            const ctx = audioCtxRef.current;
            if (cachedBuffer && ctx && (ctx.state as AudioContextState) !== 'closed') {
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
                    source.onended = () => {
                        if (activeVoiceSourceRef.current === source) {
                            activeVoiceSourceRef.current = null;
                        }
                    };
                    activeVoiceSourceRef.current = source;
                    source.start();
                    return;
                } catch {
                    // Fall through to system speech synthesis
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
        onClipReady?: (key: VoiceScriptKey, pcm: Uint8Array) => void,
    ): Promise<{
        pcmByKey: Map<VoiceScriptKey, Uint8Array>;
        voiceLabel: string;
        lastError?: string;
        hasApiKey: boolean;
        fromCacheOnly: boolean;
    }> => {
        const voiceCfg = loadXiaoJiaRenVoiceConfig();
        const activeVoiceName = selectedVoiceNameRef.current || voiceCfg.voiceName;
        const voiceOption = findVoiceOption(activeVoiceName);
        const voiceLabel = voiceOption ? `${voiceOption.label}・${voiceOption.style}` : activeVoiceName;
        const personaPreset = XIAOJIAREN_PERSONAS.find((p) => p.id === voiceCfg.personaId);
        const personaHint = [personaPreset?.promptDirective, voiceCfg.customStyleNote].filter(Boolean).join(' ');

        const itemTextByKey = new Map<VoiceScriptKey, string>();
        items.forEach((item) => itemTextByKey.set(item.key, item.text));

        const pcmByKey = new Map<VoiceScriptKey, Uint8Array>();
        const missingItems: Array<{ key: VoiceScriptKey; text: string }> = [];

        const cachedEntries = await Promise.all(
            items.map(async (item) => ({
                item,
                cached: await getCachedVoicePcm(`${activeVoiceName}::${item.text}`),
            }))
        );
        if (isCancelled()) {
            return { pcmByKey, voiceLabel, hasApiKey: true, fromCacheOnly: false };
        }

        for (const { item, cached } of cachedEntries) {
            if (cached) {
                pcmByKey.set(item.key, cached);
                onClipReady?.(item.key, cached);
            } else {
                missingItems.push(item);
            }
        }

        const persistAndEmit = (key: VoiceScriptKey, pcm: Uint8Array) => {
            pcmByKey.set(key, pcm);
            const text = itemTextByKey.get(key);
            if (text) {
                void setCachedVoicePcm(`${activeVoiceName}::${text}`, pcm);
            }
            onClipReady?.(key, pcm);
        };

        const apiKeys = parseApiKeys(settings.apiKeys?.gemini);
        if (missingItems.length === 0) {
            return { pcmByKey, voiceLabel, hasApiKey: true, fromCacheOnly: true };
        }
        if (apiKeys.length === 0) {
            return { pcmByKey, voiceLabel, hasApiKey: false, fromCacheOnly: false };
        }

        const liveCandidates = getLiveModelCandidates(settings.geminiLiveModel);
        let lastError = '';

        for (const key of apiKeys) {
            for (const modelName of liveCandidates) {
                if (isCancelled() || missingItems.length === 0) break;
                const batchRes = await synthesizeBatchWithXiaoJiaRenLive({
                    apiKey: key,
                    modelName,
                    voiceName: activeVoiceName,
                    personaHint,
                    items: [...missingItems],
                    isCancelled,
                    onClipReady: persistAndEmit,
                });
                batchRes.pcmByKey.forEach((pcm, k) => {
                    if (!pcmByKey.has(k)) {
                        persistAndEmit(k, pcm);
                    }
                });
                for (let idx = missingItems.length - 1; idx >= 0; idx -= 1) {
                    if (pcmByKey.has(missingItems[idx].key)) {
                        missingItems.splice(idx, 1);
                    }
                }
                if (missingItems.length === 0) {
                    return { pcmByKey, voiceLabel, hasApiKey: true, fromCacheOnly: false };
                }
                if (batchRes.errorReason) {
                    lastError = `${modelName}: ${batchRes.errorReason}`;
                    console.warn(`[CookingGuardLiveVoice] ${lastError}`);
                }
            }
            if (isCancelled() || missingItems.length === 0) break;
        }

        const ttsBackupModels = ['gemini-2.5-flash-preview-tts', 'gemini-3.1-flash-tts-preview'];
        if (!isCancelled() && missingItems.length > 0) {
            for (const item of [...missingItems]) {
                let done = false;
                for (const key of apiKeys) {
                    for (const ttsModel of ttsBackupModels) {
                        if (isCancelled()) break;
                        try {
                            const ai = new GoogleGenAI({ apiKey: key });
                            const response = await ai.models.generateContent({
                                model: ttsModel,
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
                                            prebuiltVoiceConfig: { voiceName: activeVoiceName },
                                        },
                                    },
                                },
                            });
                            const inlinePart = response.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
                            if (inlinePart?.data) {
                                const bytes = base64ToBytes(inlinePart.data);
                                const pcm = bytes.byteLength >= 44 && bytes[0] === 0x52 && bytes[1] === 0x49 ? bytes.subarray(44) : bytes;
                                persistAndEmit(item.key, pcm);
                                done = true;
                                break;
                            }
                        } catch (err: any) {
                            lastError = err?.message || lastError;
                        }
                    }
                    if (done) break;
                }
            }
        }

        return { pcmByKey, voiceLabel, lastError, hasApiKey: true, fromCacheOnly: false };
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
        const activeVoiceName = selectedVoiceNameRef.current || voiceCfg.voiceName;
        const voiceOption = findVoiceOption(activeVoiceName);
        const voiceLabel = voiceOption ? `${voiceOption.label}・${voiceOption.style}` : activeVoiceName;
        const greeting = resolveGreetingPrefix();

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
        let loadedCount = 0;

        const handleClipReady = (key: VoiceScriptKey, pcm: Uint8Array) => {
            if (key !== 'timeout' && key !== 'moved' && key !== 'midway' && key !== 'dismiss') return;
            void decodeAudioData(pcm, ctx, 24000, 1)
                .then((buffer) => {
                    if (isCancelled()) return;
                    if (!voiceBuffersRef.current[key]) {
                        loadedCount += 1;
                    }
                    voiceBuffersRef.current[key] = buffer;
                    if (loadedCount === scriptMap.length) {
                        setVoiceStatusText(`🎙️ 已載入「小家人 (${voiceLabel})」同款真人語音`);
                    } else {
                        setVoiceStatusText(`🎙️ 正在載入「小家人 (${voiceLabel})」真人語音 (${loadedCount}/${scriptMap.length})...`);
                    }
                })
                .catch(() => {});
        };

        try {
            const res = await fetchXiaoJiaRenVoicePcm(scriptMap, isCancelled, handleClipReady);
            if (isCancelled()) return;
            if (!res.hasApiKey) {
                setVoiceStatusText('🚄 未設定 Gemini Key，目前啟用「高鐵啟程警示音＋系統語音」提醒');
                return;
            }

            if (res.pcmByKey.size === scriptMap.length) {
                setVoiceStatusText(
                    res.fromCacheOnly
                        ? `🎙️ 已從本機永久快取秒載「小家人 (${res.voiceLabel})」真人語音（免耗額度）`
                        : `🎙️ 已載入並永久快取「小家人 (${res.voiceLabel})」同款真人語音`
                );
            } else if (res.pcmByKey.size > 0) {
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

        const greeting = resolveGreetingPrefix();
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
            const chimeDelayMs = playThsrDepartureChime(previewCtx, { gentle: true, repeats: 3 });
            const source = previewCtx.createBufferSource();
            const gain = previewCtx.createGain();
            source.buffer = buf;
            gain.gain.value = 1.25;
            source.connect(gain);
            gain.connect(previewCtx.destination);
            source.onended = () => {
                if (previewCtx && (previewCtx.state as AudioContextState) !== 'closed') {
                    void previewCtx.close().catch(() => {});
                }
            };
            source.start(previewCtx.currentTime + chimeDelayMs / 1000);
            setPreviewVoiceNotice(
                res.fromCacheOnly
                    ? `🚄🎙️ 已播高鐵啟程音＋本機快取「小家人 (${res.voiceLabel})」真人語音！`
                    : `🚄🎙️ 正在試聽高鐵啟程音＋「小家人 (${res.voiceLabel})」真人語音！`
            );
        } catch {
            if (previewCtx && (previewCtx.state as AudioContextState) !== 'closed') {
                void previewCtx.close().catch(() => {});
            }
            setPreviewVoiceNotice('⚠️ 試聽過程發生錯誤，請檢查網路後重試');
        } finally {
            setIsTestingVoice(false);
        }
    };

    const playSirenBurst = useCallback((gentle = false): number => {
        try {
            const ctx = audioCtxRef.current || new (window.AudioContext || (window as any).webkitAudioContext)();
            audioCtxRef.current = ctx;
            if (ctx.state === 'suspended') {
                void ctx.resume();
            }

            const chimeMs = playThsrDepartureChime(ctx, { gentle, repeats: 3 });
            suppressVoiceUntilRef.current = Math.max(suppressVoiceUntilRef.current, Date.now() + 300);

            if (!gentle && typeof navigator !== 'undefined' && navigator.vibrate) {
                navigator.vibrate([350, 120, 350, 120, 500]);
            }
            return chimeMs;
        } catch {
            return 2650;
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
            const chimeDelayMs = playSirenBurst(false);
            playVoiceAlert(reason, voiceText, chimeDelayMs);
        };

        fireOnce();
        alarmLoopRef.current = window.setInterval(fireOnce, 11500);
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
                const chimeDelayMs = playSirenBurst(true);
                playVoiceAlert(
                    'midway',
                    `小家人溫馨提醒，目前${taskLabel}已經煮 ${Math.round(elSec / 60)} 分鐘了，記得偶爾看一眼火候喔。`,
                    chimeDelayMs
                );
            }
        }, 1000);
    }, [playSirenBurst, playVoiceAlert, triggerEmergencyAlarm]);

    const handleStartGuard = () => {
        teardownHardware();
        setCompletionMessage(null);
        setAlarmReason(null);
        setMovedDistanceMeters(null);
        setVoiceStatusText('');
        setPreviewVoiceNotice('');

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
            setVoiceStatusText('🚄 啟用「高鐵啟程警示音＋系統語音」雙重提醒');
        }

        if (enableVoiceDismiss) {
            startVoiceDismissListener();
        }

        startMovementWatch();

        startCountdownTick(activeTask.label, midwayIntervalMinutes, enableMidwayCheckIn);
    };

    useEffect(() => {
        if (!isRunning) return;
        const onVisibility = () => {
            if (document.visibilityState !== 'visible') return;
            requestWakeLock();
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
            if (enableVoiceDismiss && shouldKeepListeningRef.current && !recognitionRef.current && !isExternalMicBusyRef.current) {
                startVoiceDismissListener();
            }
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, [enableMovementGuard, enableVoiceDismiss, evaluateGpsReading, isRunning, requestWakeLock, startVoiceDismissListener, triggerEmergencyAlarm]);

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

    return (
        <CookingGuardContext.Provider
            value={{
                selectedTaskId,
                setSelectedTaskId,
                activeTask,
                targetMinutes,
                savePreferredMinutes,
                enableMovementGuard,
                setEnableMovementGuard,
                movementDistanceMeters,
                savePreferredDistance,
                enableMidwayCheckIn,
                setEnableMidwayCheckIn,
                midwayIntervalMinutes,
                savePreferredMidwayMinutes,
                voiceSupported,
                enableVoiceDismiss,
                savePreferredVoiceDismiss,
                selectedVoiceName,
                effectiveVoiceName,
                saveSelectedVoiceName,
                callerName,
                effectiveCallerName,
                saveCallerName,
                isRunning,
                remainingSeconds,
                elapsedSeconds,
                alarmReason,
                movedDistanceMeters,
                gpsStatusText,
                voiceStatusText,
                voiceListenStatusText,
                isExternalMicBusy,
                previewVoiceNotice,
                isTestingVoice,
                completionMessage,
                triggerManualDim,
                handlePreviewXiaoJiaRenVoice,
                handleStartGuard,
                handleConfirmStoveOff,
                handleExtendMinutes,
                handleToggleVoiceWhileRunning,
            }}
        >
            {children}

            {/* Global Emergency Full-Screen Bright Alert Modal (fires regardless of active viewMode) */}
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
                            {enableVoiceDismiss && voiceSupported && !isExternalMicBusy && (
                                <p className="text-xs text-emerald-300/95 bg-emerald-500/10 border border-emerald-500/30 rounded-xl py-1.5 px-3">
                                    {voiceListenStatusText || '🎙️ 語音待命中：隨時直接說「我關火了」、「關好了」或「解除」即可取消警報'}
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

            {/* OLED Auto-Dim Overlay (only activates while user stays on 'cooking' tab) */}
            <RecordingDimOverlay
                isActive={isRunning && viewMode === 'cooking' && !alarmReason}
                delaySeconds={dimDelay}
                durationText={formatCountdown(remainingSeconds)}
                statusLabel={`🔥 ${activeTask.label} 看火倒數中`}
                subtitle="🔥 螢幕省電暗屏中（持續倒數與偵測移動，勿按電源鍵鎖屏）"
                autoDimOnDesktop={true}
                manualDimSignal={manualDimSignal}
                variant="cooking"
            />
        </CookingGuardContext.Provider>
    );
};
