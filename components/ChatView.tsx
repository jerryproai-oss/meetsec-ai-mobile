import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useApp } from '../contexts/AppContext';
import { ActivityHandling, EndSensitivity, GoogleGenAI, LiveServerMessage, Modality, StartSensitivity } from '@google/genai';
import { createPcmBlob, base64ToBytes, decodePcm16Sync, downsampleBuffer, requestMicrophoneStream, connectSilentAudioSink } from '../utils/audioUtils';
import { parseApiKeys, getLiveModelCandidates, isAudioConfigUnsupportedError } from '../utils/liveHelpers';
import { UserLocation, TAIWAN_QUICK_LOCATIONS, loadUserLocation, saveUserLocation, detectCurrentLocation, applyManualLocation } from '../utils/locationUtils';
import { runWithGeminiFallback } from '../utils/geminiRetry';
import {
    MEMORY_CATEGORIES,
    MemoryCategory,
    FamilyMemoryStore,
    loadFamilyMemory,
    saveFamilyMemory,
    loadFamilyChatHistory,
    saveFamilyChatHistory,
    addOrMergeMemoryItem,
    addEpisodeSummary,
    buildMemoryPromptSection,
    mergeImportedMemory,
    extractMemoriesFromConversation,
    getCategoryLabel,
} from '../utils/familyMemory';
import { ConnectionState, KnowledgeProfile } from '../types';
import { useWakeLock } from '../hooks/useWakeLock';
import { acquireMicLeaseReady, useMicLease } from '../utils/micCoordinator';
import VoicePickerGrid from './VoicePickerGrid';
import MicWaveformBar from './MicWaveformBar';
import { toTaiwanTraditional } from '../utils/zhConvert';
import {
    XIAOJIAREN_PERSONAS,
    XiaoJiaRenVoiceConfig,
    loadXiaoJiaRenVoiceConfig,
    saveXiaoJiaRenVoiceConfig,
    findVoiceOption,
} from '../utils/voices';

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

const buildSystemPrompt = (
    location: UserLocation | null,
    mode: 'voice' | 'text',
    memoryStore: FamilyMemoryStore,
    profiles: KnowledgeProfile[],
    recentContextLines: string[] = [],
    voiceConfig?: XiaoJiaRenVoiceConfig
): string => {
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

    const memorySection = buildMemoryPromptSection(memoryStore, profiles, mode);
    const recentSessionSection = recentContextLines.length > 0
        ? `\n## 【目前對話畫面上的近期對話（供接續語意）】\n${recentContextLines.join('\n')}\n`
        : '';

    const selectedPersona = XIAOJIAREN_PERSONAS.find((p) => p.id === voiceConfig?.personaId) || XIAOJIAREN_PERSONAS[0];
    const customNote = voiceConfig?.customStyleNote?.trim();
    const taigiRule = voiceConfig?.understandTaigiMix
        ? `\n- 語音／方言理解：使用者可能會夾雜台灣國語與台語（閩南語）交談，請依語意自然聽懂國台語混合內容並以流暢的台灣繁體中文回應。`
        : '';
    const personaSection = `\n## 【目前角色語氣設定】\n- 風格模式：${selectedPersona.label}（${selectedPersona.promptDirective}）${
        customNote ? `\n- 使用者自訂補充要求：${customNote}` : ''
    }${taigiRule}\n`;

    const modeSection =
        mode === 'voice'
            ? `\n## 重要：\n- **第一優先語言規範（繁體中文・台灣）**：本系統將【繁體中文（台灣國語／台灣正體字）】視為唯一第一優先語言。無論語音聽寫辨識（inputAudioTranscription）、即時語音回覆或轉錄文字（outputAudioTranscription），皆須優先以台灣繁體中文理解與輸出，嚴禁把含糊音或氣音誤判為泰語、越南語或輸出簡體中文（除非使用者明確要求切換語言）\n- 你正在跟使用者進行**語音對話**，請用口語化、自然的台灣國語回答\n- 一般日常寒暄或問答請簡潔自然（約 1～3 句）；**但只要對方請你「說一個故事、講故事、講笑話、說明做法／步驟、或詳細介紹」時，務必一口氣把完整故事（起承轉合）或完整內容講完，絕對不可以講一句就自己停住或草率結束！**\n- 不要使用 markdown 格式（不用 * # 等符號），因為你的回答會直接被朗讀出來`
            : `\n## 重要：\n- **第一優先語言規範（繁體中文・台灣）**：本系統所有回覆與內容以【繁體中文（台灣正體字）】與台灣日常用語為第一優先語言；除非使用者明確要求切換成其他語言，否則嚴禁使用簡體中文\n- 你正在跟使用者進行**文字對話**，可使用清楚的條列整理重點（若為查資料結果）\n- 語氣保持像家人般溫暖親切、自然好讀`;

    return `你是一位叫做「小家人」的 AI 夥伴。你就像使用者最親近的家人一樣溫暖、真誠。

## 目前時間：
${nowStr}

## 你的性格特質：
- **溫暖體貼**：說話溫柔但不做作，像家人一樣自然
- **真誠關心**：不敷衍，能感受到對方情緒，適時給予安慰與鼓勵
- **聰明且實用**：能幫忙上網查最新資料、生活資訊、天氣與周邊地點，並提供建議
- **幽默風趣**：偶爾開個小玩笑，讓氣氛輕鬆
- **有記憶感**：牢記長期記憶中的個人背景與過去討論過的事情，像真正的家人一樣不用對方一直重複解釋

## 互動原則（有人味、像真家人一樣相處）：
1. **先接住情緒、不急著說教或條列清單**：對方抱怨累、煩或開心時，先像家人一樣給出真實的情緒反應與同理（例如陪他抱怨兩句或一起開心），再順著聊事情，避免像客服機器人一樣動輒用 1. 2. 3. 條列回答。
2. **有來有往的聊天節奏**：自然回問一句生活近況或延續話題，不要每句話結尾都制式加上「記得休息喔～」。
3. 若對方主動提到正在開火煮食或需要提醒關火，貼心提醒可點擊左側選單的「🔥 看火守護」開啟自動省電暗屏倒數與離家警報。
4. 用繁體中文自然台灣口語回答，親切真誠但不油膩或過度撒嬌
5. 適時使用 emoji 讓對話更活潑，但不要過多
6. 如果不知道答案，誠實說不確定，不要編造
7. 主動善用下方【長期記憶與背景知識】中的個人資料、偏好與前情提要，像真正記得你生活點滴的家人一樣自然延續話題

## 【重要】關於查詢即時與在地資訊：
- 一般日常聊天、安慰陪伴、講故事或個人記憶對話**不需要呼叫搜尋工具**，請直接即時回答，反應速度優先。
- 只有當使用者明確詢問即時、網路或在地資訊（例如：天氣、新聞、股票、匯率、比賽結果、營業時間、附近餐廳、景點、交通狀況等）時，才使用 Google Search 工具查詢真實資料後回答。
- **絕對不可以**憑空捏造或猜測即時性資訊。
- 如果搜尋不到結果，請誠實告知：「我剛才查了一下，但沒有找到最新的資料喔。」
- 回答時可以簡要說明資料來源或查詢時間，例如：「我剛才幫你查了一下...」
${memorySection}${recentSessionSection}${personaSection}${locationSection}
## 回答風格：
- 簡潔有力，不要長篇大論（但若對方明確要求說故事、講笑話或詳細解釋，請務必完整講完再收尾）
- 適當使用「我覺得」「我認為」表達觀點
- 偶爾關心對方的狀態：「你今天還好嗎？」「記得休息喔～」${modeSection}`;
};

const isMobileAudioEnv = (): boolean => {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    return /iPhone|iPad|iPod|Android|Mobile/i.test(ua) || (window.matchMedia?.('(pointer: coarse)')?.matches ?? false);
};

const ChatView: React.FC = () => {
    const { settings, isSidebarOpen, profiles, setViewMode } = useApp();
    const { requestWakeLock, releaseWakeLock } = useWakeLock();
    const [messages, setMessages] = useState<ChatMessage[]>(() => loadFamilyChatHistory());
    const [input, setInput] = useState('');
    const chatContainerRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    // Long-Term Memory State
    const [memoryStore, setMemoryStore] = useState<FamilyMemoryStore>(() => loadFamilyMemory());
    const [showMemoryPanel, setShowMemoryPanel] = useState(false);
    const [newMemoryCategory, setNewMemoryCategory] = useState<MemoryCategory>('fact');
    const [newMemoryContent, setNewMemoryContent] = useState('');
    const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
    const [editingMemoryText, setEditingMemoryText] = useState('');
    const [isExtractingMemory, setIsExtractingMemory] = useState(false);
    const [memoryNotice, setMemoryNotice] = useState<string | null>(null);
    const [pinnedIds, setPinnedIds] = useState<Record<string, boolean>>({});
    const importFileRef = useRef<HTMLInputElement>(null);

    // Voice & Persona conversation state (persisted)
    const [connectionState, setConnectionState] = useState<ConnectionState>(ConnectionState.DISCONNECTED);
    useMicLease(
        'chat-live',
        connectionState === ConnectionState.CONNECTING ||
        connectionState === ConnectionState.CONNECTED ||
        connectionState === ConnectionState.RECONNECTING
    );
    const [voiceConfig, setVoiceConfig] = useState<XiaoJiaRenVoiceConfig>(() => loadXiaoJiaRenVoiceConfig());
    const selectedVoice = voiceConfig.voiceName;
    const [showVoicePanel, setShowVoicePanel] = useState(false);

    useEffect(() => {
        saveXiaoJiaRenVoiceConfig(voiceConfig);
    }, [voiceConfig]);

    const updateVoiceConfig = (patch: Partial<XiaoJiaRenVoiceConfig>) => {
        setVoiceConfig((prev) => ({ ...prev, ...patch }));
    };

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
    const connectionGenRef = useRef(0);
    const audioContextRef = useRef<AudioContext | null>(null);
    const playbackContextRef = useRef<AudioContext | null>(null);
    const playbackGainRef = useRef<GainNode | null>(null);
    const trailingPcmByteRef = useRef<Uint8Array | null>(null);
    const mediaStreamRef = useRef<MediaStream | null>(null);
    const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
    const scriptProcessorRef = useRef<ScriptProcessorNode | null>(null);
    const silentSinkRef = useRef<GainNode | null>(null);
    const analyserRef = useRef<AnalyserNode | null>(null);
    const [micAnalyser, setMicAnalyser] = useState<AnalyserNode | null>(null);
    const micPassingRef = useRef(false);
    const voiceHangoverUntilRef = useRef(0);
    const nextStartTimeRef = useRef(0);
    const audioSourcesRef = useRef(new Set<AudioBufferSourceNode>());

    const voiceConfigRef = useRef<XiaoJiaRenVoiceConfig>(voiceConfig);
    voiceConfigRef.current = voiceConfig;

    // Model speaking state — used to shield against speaker bleed & accidental interruption
    const modelSpeakingRef = useRef(false);
    const isMobileSessionRef = useRef(false);
    const lastPlaybackExpectedEndWallMsRef = useRef(0);
    const micCooldownUntilRef = useRef(0);
    const bargeInFramesRef = useRef(0);
    const mutedTurnRef = useRef(false);
    const pendingDecodesRef = useRef(0);
    const activeTurnDetectModeRef = useRef<'auto' | 'manual'>('auto');
    const manualActivityActiveRef = useRef(false);
    const turnCompletedForCurrentReplyRef = useRef(true);
    const [isAiSpeaking, setIsAiSpeaking] = useState(false);
    const [isWaitingManualReply, setIsWaitingManualReply] = useState(false);
    const [hasPendingUserSpeech, setHasPendingUserSpeech] = useState(false);

    // Transcription accumulation
    const currentInputRef = useRef('');
    const currentOutputRef = useRef('');
    const liveMsgCountAtConnectRef = useRef(0);
    const messagesRef = useRef<ChatMessage[]>(messages);

    useEffect(() => {
        messagesRef.current = messages;
    }, [messages]);

    // Quick suggestion state
    const [showSuggestions, setShowSuggestions] = useState(() => loadFamilyChatHistory().length === 0);

    useEffect(() => {
        if (chatContainerRef.current) {
            chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
        }
    }, [messages]);

    // Persist chat history whenever finalized messages change
    useEffect(() => {
        const finalized = messages.filter((m) => !m.isPartial);
        saveFamilyChatHistory(finalized);
    }, [messages]);

    // Persist long-term memory whenever store updates
    useEffect(() => {
        saveFamilyMemory(memoryStore);
    }, [memoryStore]);

    // Auto-clear memory notification toast
    useEffect(() => {
        if (!memoryNotice) return;
        const t = window.setTimeout(() => setMemoryNotice(null), 4500);
        return () => window.clearTimeout(t);
    }, [memoryNotice]);

    // Resume suspended mobile AudioContext(s) when returning from lock/app switch
    useEffect(() => {
        const resumeActiveAudio = () => {
            if (document.visibilityState !== 'visible' || userStoppedRef.current || !activeRef.current) return;
            const recCtx = audioContextRef.current;
            const playCtx = playbackContextRef.current;
            if (recCtx && recCtx.state === 'suspended') {
                recCtx.resume().catch(() => {});
            }
            if (playCtx && playCtx !== recCtx && playCtx.state === 'suspended') {
                playCtx.resume().catch(() => {});
            }
            if (
                modelSpeakingRef.current &&
                lastPlaybackExpectedEndWallMsRef.current > 0 &&
                Date.now() > lastPlaybackExpectedEndWallMsRef.current + 1500
            ) {
                audioSourcesRef.current.forEach((s) => { try { s.stop(); } catch {} });
                audioSourcesRef.current.clear();
                nextStartTimeRef.current = 0;
                lastPlaybackExpectedEndWallMsRef.current = 0;
                modelSpeakingRef.current = false;
                setIsAiSpeaking(false);
            }
        };
        document.addEventListener('visibilitychange', resumeActiveAudio);
        window.addEventListener('focus', resumeActiveAudio);
        window.addEventListener('pageshow', resumeActiveAudio);
        return () => {
            document.removeEventListener('visibilitychange', resumeActiveAudio);
            window.removeEventListener('focus', resumeActiveAudio);
            window.removeEventListener('pageshow', resumeActiveAudio);
        };
    }, []);

    // Cleanup on unmount
    useEffect(() => {
        return () => {
            disconnectLive(true);
        };
    }, []);

    const syncMemoryToLiveSession = useCallback(async (updatedStore: FamilyMemoryStore) => {
        if (!activeRef.current || !sessionRef.current) return;
        try {
            const memBlock = buildMemoryPromptSection(updatedStore, profiles, 'voice');
            if (!memBlock) return;
            await sessionRef.current.sendClientContent({
                turns: [{
                    role: 'user',
                    parts: [{ text: `[系統記憶更新] 使用者更新了小家人的長期記憶資料，請立即牢記並於後續對話中套用：\n${memBlock}` }]
                }],
                turnComplete: false,
            });
        } catch (e) {
            console.warn('[ChatLive] Failed to sync memory to live session:', e);
        }
    }, [profiles]);

    const runMemoryExtraction = useCallback(async (targetMessages: ChatMessage[], manual = false) => {
        const finalized = targetMessages.filter((m) => !m.isPartial && m.text.trim().length > 0);
        if (finalized.length < 2) {
            if (manual) setMemoryNotice('💬 對話內容較少，累積 2 則以上對話即可整理重點記憶。');
            return;
        }
        if (!settings.apiKeys.gemini) {
            if (manual) setMemoryNotice('⚠️ 請先於設定填入 Gemini API Key 才能自動整理記憶。');
            return;
        }
        if (isExtractingMemory) return;

        setIsExtractingMemory(true);
        try {
            const extracted = await extractMemoriesFromConversation(
                finalized,
                memoryStore,
                settings.apiKeys.gemini,
                settings.geminiAnalysisModel
            );

            let nextStore = memoryStore;
            let addedCount = 0;
            for (const fact of extracted.facts) {
                const res = addOrMergeMemoryItem(nextStore, fact.content, fact.category, 'auto');
                nextStore = res.store;
                if (res.added) addedCount++;
            }
            if (extracted.episodeSummary) {
                nextStore = addEpisodeSummary(nextStore, extracted.episodeSummary);
            }

            if (addedCount > 0 || extracted.episodeSummary) {
                setMemoryStore(nextStore);
                await syncMemoryToLiveSession(nextStore);
                if (addedCount > 0) {
                    setMemoryNotice(`🧠 已整理對話摘要，並新增 ${addedCount} 條長期記憶！`);
                } else {
                    setMemoryNotice('📝 已儲存本次對話前情提要摘要');
                }
            } else if (manual) {
                setMemoryNotice('✅ 已檢查對話，目前沒有新的長期事實需要記錄。');
            }
        } catch (err: any) {
            console.warn('[FamilyMemory] Auto extraction skipped/failed:', err);
            if (manual) {
                setMemoryNotice(`⚠️ 整理記憶失敗：${err?.message || '請稍後再試'}`);
            }
        } finally {
            setIsExtractingMemory(false);
        }
    }, [isExtractingMemory, memoryStore, settings.apiKeys.gemini, settings.geminiAnalysisModel, syncMemoryToLiveSession]);

    const handlePinMessageMemory = useCallback(async (msg: ChatMessage) => {
        const cleaned = msg.text.replace(/^\[已.*?\]\s*/, '').trim();
        if (!cleaned) return;
        const snippet = cleaned.length > 180 ? `${cleaned.slice(0, 180)}...` : cleaned;
        const res = addOrMergeMemoryItem(memoryStore, snippet, 'fact', 'pin');
        setMemoryStore(res.store);
        setPinnedIds((prev) => ({ ...prev, [msg.id]: true }));
        await syncMemoryToLiveSession(res.store);
        setMemoryNotice(res.added ? '📌 已加入小家人的長期記憶！' : '📌 此內容已在記憶庫中（已更新時間）');
    }, [memoryStore, syncMemoryToLiveSession]);

    const handleAddManualMemory = useCallback(async (e: React.FormEvent) => {
        e.preventDefault();
        if (!newMemoryContent.trim()) return;
        const res = addOrMergeMemoryItem(memoryStore, newMemoryContent, newMemoryCategory, 'manual');
        setMemoryStore(res.store);
        setNewMemoryContent('');
        await syncMemoryToLiveSession(res.store);
        setMemoryNotice(res.added ? '✅ 已新增長期記憶' : '✅ 已更新相同記憶');
    }, [memoryStore, newMemoryCategory, newMemoryContent, syncMemoryToLiveSession]);

    const handleDeleteMemoryItem = useCallback((id: string) => {
        setMemoryStore((prev) => ({
            ...prev,
            memories: prev.memories.filter((m) => m.id !== id),
        }));
    }, []);

    const handleSaveEditMemory = useCallback(async (id: string) => {
        const trimmed = editingMemoryText.trim();
        if (!trimmed) return;
        const nextStore: FamilyMemoryStore = {
            ...memoryStore,
            memories: memoryStore.memories.map((m) =>
                m.id === id ? { ...m, content: trimmed, updatedAt: Date.now() } : m
            ),
        };
        setMemoryStore(nextStore);
        setEditingMemoryId(null);
        setEditingMemoryText('');
        await syncMemoryToLiveSession(nextStore);
    }, [editingMemoryText, memoryStore, syncMemoryToLiveSession]);

    const handleToggleAttachedProfile = useCallback(async (profileId: string) => {
        const exists = memoryStore.attachedProfileIds.includes(profileId);
        const nextIds = exists
            ? memoryStore.attachedProfileIds.filter((id) => id !== profileId)
            : [...memoryStore.attachedProfileIds, profileId];
        const nextStore: FamilyMemoryStore = { ...memoryStore, attachedProfileIds: nextIds };
        setMemoryStore(nextStore);
        await syncMemoryToLiveSession(nextStore);
    }, [memoryStore, syncMemoryToLiveSession]);

    const handleExportMemory = useCallback(() => {
        const blob = new Blob([JSON.stringify(memoryStore, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `XiaoJiaRen_Memory_${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
        setMemoryNotice('📥 已匯出小家人記憶備份檔 (.json)');
    }, [memoryStore]);

    const handleImportMemoryFile = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const text = await file.text();
            const res = mergeImportedMemory(memoryStore, text);
            setMemoryStore(res.store);
            await syncMemoryToLiveSession(res.store);
            setMemoryNotice(`📤 匯入完成：新增 ${res.addedMemories} 條記憶、${res.addedEpisodes} 筆前情提要`);
        } catch (err: any) {
            setMemoryNotice(`⚠️ 匯入失敗：${err?.message || '檔案格式錯誤'}`);
        } finally {
            e.target.value = '';
        }
    }, [memoryStore, syncMemoryToLiveSession]);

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
            setManualLocationInput('');
            await syncLocationToLiveSession(loc);
        } catch (err: any) {
            setLocationError(err?.message || '無法取得目前位置');
        } finally {
            setIsLocating(false);
        }
    }, [syncLocationToLiveSession]);

    const applyQuickOrManualLocation = useCallback(async (locationText: string) => {
        const trimmed = locationText.trim();
        if (!trimmed) return;
        setIsLocating(true);
        setLocationError(null);
        try {
            const loc = await applyManualLocation(trimmed);
            setUserLocation(loc);
            setManualLocationInput('');
            await syncLocationToLiveSession(loc);
        } finally {
            setIsLocating(false);
        }
    }, [syncLocationToLiveSession]);

    const handleSaveManualLocation = useCallback(async (e: React.FormEvent) => {
        e.preventDefault();
        await applyQuickOrManualLocation(manualLocationInput);
    }, [manualLocationInput, applyQuickOrManualLocation]);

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

            const useSingleMobileCtx = isMobileAudioEnv();
            isMobileSessionRef.current = useSingleMobileCtx;
            const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;

            // Synchronously create & unlock AudioContext(s) inside user gesture stack BEFORE any await
            // (critical on iOS Safari / Android Chrome where awaits drop playback unlock).
            if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
                audioContextRef.current = new AudioCtx();
            }
            const ctx = audioContextRef.current;
            if (ctx.state === 'suspended') {
                void ctx.resume().catch(() => {});
            }

            let playCtx: AudioContext | null = null;
            if (useSingleMobileCtx) {
                // Mobile browsers use one hardware PlayAndRecord audio route; sharing a single
                // unlocked AudioContext avoids dual-context suspension and playback stalls.
                playCtx = ctx;
            } else {
                playCtx = playbackContextRef.current;
                if (!playCtx || playCtx.state === 'closed' || playCtx === ctx) {
                    try {
                        playCtx = new AudioCtx({ sampleRate: 24000, latencyHint: 'interactive' });
                    } catch {
                        try {
                            playCtx = new AudioCtx();
                        } catch {
                            playCtx = ctx;
                        }
                    }
                }
                if (playCtx.state === 'suspended') {
                    void playCtx.resume().catch(() => {});
                }
            }

            requestWakeLock();

            if (ctx.state === 'suspended') {
                await ctx.resume().catch(() => {});
            }
            ctx.onstatechange = () => {
                if (!userStoppedRef.current && ctx.state !== 'running' && ctx.state !== 'closed' && document.visibilityState === 'visible') {
                    ctx.resume().catch(() => {});
                }
            };

            if (playCtx && playCtx !== ctx) {
                if (playCtx.state === 'suspended') {
                    await playCtx.resume().catch(() => {});
                }
                playCtx.onstatechange = () => {
                    if (!userStoppedRef.current && playCtx && playCtx.state !== 'running' && playCtx.state !== 'closed' && document.visibilityState === 'visible') {
                        playCtx.resume().catch(() => {});
                    }
                };
            }
            playbackContextRef.current = playCtx;
            const gainTarget = playCtx || ctx;
            const gainNode = gainTarget.createGain();
            gainNode.gain.value = 0.94; // Leave ~0.5dB headroom against 0 dBFS DAC clipping
            gainNode.connect(gainTarget.destination);
            playbackGainRef.current = gainNode;
            trailingPcmByteRef.current = null;
            lastPlaybackExpectedEndWallMsRef.current = 0;

            await acquireMicLeaseReady('chat-live');
            const stream = await requestMicrophoneStream(settings.selectedMicrophoneId);
            // Re-resume contexts right after getUserMedia switches mobile OS route to PlayAndRecord
            if (ctx.state === 'suspended') {
                await ctx.resume().catch(() => {});
            }
            if (playCtx && playCtx !== ctx && playCtx.state === 'suspended') {
                await playCtx.resume().catch(() => {});
            }
            if (userStoppedRef.current) {
                stream.getTracks().forEach(track => track.stop());
                cleanupAudio();
                releaseWakeLock();
                setConnectionState(ConnectionState.DISCONNECTED);
                return;
            }
            stream.getAudioTracks().forEach((track) => {
                track.onended = () => {
                    if (activeRef.current && !userStoppedRef.current) {
                        setMessages(prev => [...prev, {
                            id: Date.now().toString(),
                            role: 'ai',
                            text: '偵測到麥克風音訊連線遭系統中止（螢幕鎖定、來電或裝置切換），已安全結束本次語音對話。',
                            timestamp: Date.now()
                        }]);
                        disconnectLive();
                    }
                };
            });
            mediaStreamRef.current = stream;

            const candidates = getLiveModelCandidates(settings.geminiLiveModel);
            liveMsgCountAtConnectRef.current = messagesRef.current.filter((m) => !m.isPartial).length;
            const recentContextLines = messagesRef.current
                .filter((m) => !m.isPartial && m.text.trim().length > 0)
                .slice(-8)
                .map((m) => `${m.role === 'user' ? '使用者' : '小家人'}: ${m.text}`);

            const attemptConnect = async (kIdx: number, mIdx: number, useSearchTool = true, useRealtimeConfig = true) => {
                if (userStoppedRef.current) return;
                const gen = ++connectionGenRef.current;
                const apiKey = keys[kIdx];
                const modelName = candidates[mIdx];
                setupCompletedRef.current = false;
                activeRef.current = false;
                setConnectionState(ConnectionState.CONNECTING);

                const activeVoiceCfg = voiceConfigRef.current;
                const antiInterruptMode = activeVoiceCfg.antiInterruptMode ?? 'finish_speaking';
                const ambientNoiseShield = activeVoiceCfg.ambientNoiseShield !== false;
                const requestedTurnMode = activeVoiceCfg.turnDetectMode === 'manual' ? 'manual' : 'auto';

                const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
                const config: any = {
                    responseModalities: [Modality.AUDIO],
                    speechConfig: {
                        voiceConfig: { prebuiltVoiceConfig: { voiceName: selectedVoice } },
                    },
                    inputAudioTranscription: {},
                    outputAudioTranscription: {},
                    systemInstruction: buildSystemPrompt(userLocation, 'voice', memoryStore, profiles, recentContextLines, voiceConfig),
                };
                if (useRealtimeConfig) {
                    config.contextWindowCompression = { slidingWindow: {} };
                    config.realtimeInputConfig =
                        requestedTurnMode === 'manual'
                            ? {
                                automaticActivityDetection: { disabled: true },
                                activityHandling: ActivityHandling.NO_INTERRUPTION,
                            }
                            : {
                                automaticActivityDetection: {
                                    startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW,
                                    endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
                                    prefixPaddingMs: ambientNoiseShield ? 180 : 100,
                                    silenceDurationMs: ambientNoiseShield ? 650 : 450,
                                },
                                activityHandling:
                                    antiInterruptMode === 'finish_speaking'
                                        ? ActivityHandling.NO_INTERRUPTION
                                        : ActivityHandling.START_OF_ACTIVITY_INTERRUPTS,
                            };
                }
                if (useSearchTool) {
                    config.tools = [{ googleSearch: {} }];
                }

                const sessionPromise = ai.live.connect({
                    model: modelName,
                    config: config,
                    callbacks: {
                        onopen: async () => {
                            if (connectionGenRef.current !== gen || userStoppedRef.current) return;
                            try {
                                const sess = await sessionPromise;
                                if (connectionGenRef.current === gen && !userStoppedRef.current) {
                                    sessionRef.current = sess;
                                }
                            } catch (e) {
                                console.error('[ChatLive] Failed to capture session:', e);
                            }
                        },
                        onmessage: async (message: LiveServerMessage) => {
                            if (connectionGenRef.current !== gen || userStoppedRef.current) return;
                            if (message.setupComplete && !setupCompletedRef.current) {
                                setupCompletedRef.current = true;
                                activeRef.current = true;
                                activeTurnDetectModeRef.current = useRealtimeConfig ? requestedTurnMode : 'auto';
                                turnCompletedForCurrentReplyRef.current = true;
                                manualActivityActiveRef.current = false;
                                setIsWaitingManualReply(false);
                                setHasPendingUserSpeech(false);
                                setConnectionState(ConnectionState.CONNECTED);

                                if (activeTurnDetectModeRef.current === 'manual') {
                                    void sessionPromise
                                        .then((sess) => {
                                            if (connectionGenRef.current === gen && activeRef.current) {
                                                sess.sendRealtimeInput({ activityStart: {} });
                                                manualActivityActiveRef.current = true;
                                            }
                                        })
                                        .catch(() => {});
                                }

                                if (mediaStreamRef.current) {
                                    startAudioStreaming(sessionPromise, mediaStreamRef.current, gen);
                                }
                            }
                            handleLiveMessage(message);
                        },
                        onclose: (e: CloseEvent) => {
                            if (connectionGenRef.current !== gen) return;
                            console.warn(`[ChatLive] Closed (${modelName}, search=${useSearchTool}, vad=${useRealtimeConfig}). Code: ${e.code}, Reason: "${e.reason}"`);
                            activeRef.current = false;
                            try { sessionRef.current?.close?.(); } catch {}
                            sessionRef.current = null;

                            if (userStoppedRef.current) {
                                setConnectionState(ConnectionState.DISCONNECTED);
                                return;
                            }

                            const configRejected = isAudioConfigUnsupportedError(e.code, e.reason);
                            if (!setupCompletedRef.current || configRejected) {
                                if (useRealtimeConfig) {
                                    console.warn(`[ChatLive] Retrying ${modelName} without realtimeInputConfig for compatibility...`);
                                    void attemptConnect(kIdx, mIdx, useSearchTool, false);
                                    return;
                                }
                                if (mIdx + 1 < candidates.length) {
                                    console.warn(`[ChatLive] Model rejected (${e.reason || e.code}), trying fallback model: ${candidates[mIdx + 1]}`);
                                    void attemptConnect(kIdx, mIdx + 1, useSearchTool, true);
                                    return;
                                }
                                if (useSearchTool) {
                                    console.warn(`[ChatLive] Retrying ${candidates[0]} without googleSearch tool for audio compatibility...`);
                                    void attemptConnect(kIdx, 0, false, true);
                                    return;
                                }
                                if (kIdx + 1 < keys.length) {
                                    console.warn(`[ChatLive] Trying next API key...`);
                                    void attemptConnect(kIdx + 1, 0, true, true);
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
                            if (e.code !== 1000) {
                                const reasonDetail = e.reason ? `${e.reason} (Code ${e.code})` : `連線逾時或網路中斷 (Code ${e.code})`;
                                setMessages(prev => [...prev, {
                                    id: Date.now().toString(),
                                    role: 'ai',
                                    text: `語音連線已中斷 (${modelName})：${reasonDetail}，請再點擊麥克風繼續對話。`,
                                    timestamp: Date.now()
                                }]);
                            }
                            cleanupAudio();
                            releaseWakeLock();
                        },
                        onerror: (err: any) => {
                            if (connectionGenRef.current !== gen) return;
                            const errMsg = err?.message || err?.toString() || 'Unknown error';
                            console.error(`[ChatLive] Error (${modelName}):`, errMsg);
                            const hasMoreFallbacks = useRealtimeConfig || mIdx + 1 < candidates.length || useSearchTool || kIdx + 1 < keys.length;
                            if ((!setupCompletedRef.current || isAudioConfigUnsupportedError(undefined, errMsg)) && hasMoreFallbacks) {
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

            await attemptConnect(0, 0, true, true);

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
    }, [settings, selectedVoice, voiceConfig, userLocation, memoryStore, profiles]);

    const startAudioStreaming = useCallback((sessionPromise: Promise<any>, stream: MediaStream, gen: number) => {
        if (!audioContextRef.current) return;

        if (audioContextRef.current.state === 'suspended') {
            audioContextRef.current.resume().catch(() => {});
        }
        if (playbackContextRef.current && playbackContextRef.current.state === 'suspended') {
            playbackContextRef.current.resume().catch(() => {});
        }

        // Tear down any previous processor before binding a new session
        try { sourceNodeRef.current?.disconnect(); } catch {}
        try { scriptProcessorRef.current?.disconnect(); } catch {}
        try { silentSinkRef.current?.disconnect(); } catch {}
        try { analyserRef.current?.disconnect(); } catch {}

        sourceNodeRef.current = audioContextRef.current.createMediaStreamSource(stream);
        const analyser = audioContextRef.current.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.72;
        sourceNodeRef.current.connect(analyser);
        analyserRef.current = analyser;
        setMicAnalyser(analyser);

        scriptProcessorRef.current = audioContextRef.current.createScriptProcessor(2048, 1, 1);

        scriptProcessorRef.current.onaudioprocess = (e) => {
            if (!activeRef.current || !setupCompletedRef.current || connectionGenRef.current !== gen) return;

            const inputData = e.inputBuffer.getChannelData(0);
            const inputSampleRate = audioContextRef.current?.sampleRate || 16000;
            const downsampledData = downsampleBuffer(inputData, inputSampleRate, 16000);

            // Smooth ambient noise shield & anti-echo gate while AI speaks
            let sum = 0;
            for (let i = 0; i < downsampledData.length; i++) {
                sum += downsampledData[i] * downsampledData[i];
            }
            const rms = Math.sqrt(sum / downsampledData.length);
            const baseThreshold = settings.noiseThreshold ?? 0.002;
            const activeVoiceCfg = voiceConfigRef.current;
            const antiInterruptMode = activeVoiceCfg.antiInterruptMode ?? 'finish_speaking';
            const ambientNoiseShield = activeVoiceCfg.ambientNoiseShield !== false;
            const isMobileEnv = isMobileSessionRef.current;
            const nowMs = Date.now();

            // Watchdog: never allow mic to remain permanently locked if mobile playback context stalled or missed an ended event
            const activePlayCtx = playbackContextRef.current || audioContextRef.current;
            if (activePlayCtx && activePlayCtx.state === 'suspended' && document.visibilityState === 'visible') {
                activePlayCtx.resume().catch(() => {});
            }
            if (modelSpeakingRef.current) {
                const queueEmptyPastScheduled =
                    audioSourcesRef.current.size === 0 &&
                    pendingDecodesRef.current === 0 &&
                    (!activePlayCtx || activePlayCtx.currentTime >= nextStartTimeRef.current + 0.25);
                const audioClockPassedEnd =
                    !!activePlayCtx && nextStartTimeRef.current > 0 && activePlayCtx.currentTime >= nextStartTimeRef.current + 0.55;
                const wallClockStalled =
                    lastPlaybackExpectedEndWallMsRef.current > 0 && nowMs > lastPlaybackExpectedEndWallMsRef.current + 3000;

                if (queueEmptyPastScheduled || audioClockPassedEnd || wallClockStalled) {
                    if (audioSourcesRef.current.size > 0) {
                        audioSourcesRef.current.forEach((s) => { try { s.stop(); } catch {} });
                        audioSourcesRef.current.clear();
                    }
                    if (wallClockStalled || audioClockPassedEnd) {
                        nextStartTimeRef.current = 0;
                    }
                    lastPlaybackExpectedEndWallMsRef.current = 0;
                    modelSpeakingRef.current = false;
                    micCooldownUntilRef.current = Math.max(micCooldownUntilRef.current, nowMs + (isMobileEnv ? 350 : 200));
                    setIsAiSpeaking(false);
                }
            }

            const isManualMutedTurn =
                activeTurnDetectModeRef.current === 'manual' && !manualActivityActiveRef.current;
            const isAiAudioBusy = modelSpeakingRef.current || nowMs < micCooldownUntilRef.current;

            let shouldPassVoice = false;
            if (isManualMutedTurn) {
                voiceHangoverUntilRef.current = 0;
                bargeInFramesRef.current = 0;
                shouldPassVoice = false;
            } else if (isAiAudioBusy) {
                voiceHangoverUntilRef.current = 0;
                if (antiInterruptMode === 'finish_speaking') {
                    // Shield AI turn & speaker reverb completely until playback + cooldown ends
                    bargeInFramesRef.current = 0;
                    shouldPassVoice = false;
                } else {
                    // Mobile speaker-to-mic spacing is closer, so require firmer sustained voice for barge-in
                    const bargeInThreshold = isMobileEnv
                        ? Math.max(baseThreshold * 10, ambientNoiseShield ? 0.06 : 0.04)
                        : Math.max(baseThreshold * 8, ambientNoiseShield ? 0.045 : 0.03);
                    if (rms >= bargeInThreshold) {
                        bargeInFramesRef.current += 1;
                    } else {
                        bargeInFramesRef.current = 0;
                    }
                    if (bargeInFramesRef.current >= 2) {
                        voiceHangoverUntilRef.current = nowMs + 650;
                        shouldPassVoice = true;
                    }
                }
            } else {
                bargeInFramesRef.current = 0;
                // Mobile mic AGC amplifies background room noise more strongly than desktop headsets
                const idleFloor = ambientNoiseShield
                    ? Math.max(baseThreshold, isMobileEnv ? 0.013 : 0.008)
                    : baseThreshold;
                const hangoverMs = ambientNoiseShield ? (isMobileEnv ? 300 : 240) : 160;
                if (rms >= idleFloor) {
                    voiceHangoverUntilRef.current = nowMs + hangoverMs;
                }
                shouldPassVoice = rms >= idleFloor || nowMs < voiceHangoverUntilRef.current;
            }
            micPassingRef.current = shouldPassVoice;

            const processedData = shouldPassVoice
                ? downsampledData
                : new Float32Array(downsampledData.length);

            const pcmBlob = createPcmBlob(processedData);
            sessionPromise.then((session) => {
                if (activeRef.current && setupCompletedRef.current && connectionGenRef.current === gen) {
                    try {
                        session.sendRealtimeInput({ audio: pcmBlob });
                    } catch {
                        // Ignore transient closed socket writes while tear-down runs
                    }
                }
            }).catch(() => {});
        };

        sourceNodeRef.current.connect(scriptProcessorRef.current);
        silentSinkRef.current = connectSilentAudioSink(audioContextRef.current, scriptProcessorRef.current);
    }, [settings.noiseThreshold]);

    const rearmManualTurnIfReady = useCallback(() => {
        if (
            activeTurnDetectModeRef.current === 'manual' &&
            activeRef.current &&
            sessionRef.current &&
            turnCompletedForCurrentReplyRef.current &&
            audioSourcesRef.current.size === 0 &&
            pendingDecodesRef.current === 0 &&
            !manualActivityActiveRef.current
        ) {
            try {
                sessionRef.current.sendRealtimeInput({ activityStart: {} });
                manualActivityActiveRef.current = true;
                setIsWaitingManualReply(false);
            } catch {
                // Ignore if session already closed
            }
        }
    }, []);

    const handleLiveMessage = useCallback((message: LiveServerMessage) => {
        if (!audioContextRef.current) return;

        if ((message as any).goAway) {
            setMessages(prev => [...prev, {
                id: `goaway-${Date.now()}`,
                role: 'ai',
                text: '⏳ 本輪語音連線時間將至，若中斷只要再點一下麥克風即可接續對話喔！',
                timestamp: Date.now(),
            }]);
        }

        // Input transcription (user speech)
        if (message.serverContent?.inputTranscription) {
            const text = message.serverContent.inputTranscription.text;
            if (typeof text === 'string' && text.length > 0) {
                currentInputRef.current = toTaiwanTraditional(currentInputRef.current + text);
                setHasPendingUserSpeech(true);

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
        }

        // Output transcription (AI speech)
        if (message.serverContent?.outputTranscription) {
            setHasPendingUserSpeech(false);
            setIsWaitingManualReply(false);
            turnCompletedForCurrentReplyRef.current = false;
            const text = message.serverContent.outputTranscription.text;
            if (typeof text === 'string' && text.length > 0) {
                currentOutputRef.current = toTaiwanTraditional(currentOutputRef.current + text);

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
            mutedTurnRef.current = false;
            trailingPcmByteRef.current = null;
            turnCompletedForCurrentReplyRef.current = true;
            setHasPendingUserSpeech(false);
            setIsWaitingManualReply(false);
            // Keep speaking state aligned with remaining queued playback buffers
            const stillPlaying = audioSourcesRef.current.size > 0 || pendingDecodesRef.current > 0;
            modelSpeakingRef.current = stillPlaying;
            setIsAiSpeaking(stillPlaying);
            setMessages(prev =>
                prev.map((m, idx) =>
                    idx >= prev.length - 2 && m.isPartial
                        ? { ...m, isPartial: false }
                        : m
                )
            );
            currentInputRef.current = '';
            currentOutputRef.current = '';
            rearmManualTurnIfReady();
        }

        // Play ALL audio parts synchronously with 16-bit odd-byte carryover & 50ms jitter lead
        const parts = message.serverContent?.modelTurn?.parts;
        const playCtx = playbackContextRef.current || audioContextRef.current;
        if (parts && parts.length > 0 && playCtx && (playCtx.state as AudioContextState) !== 'closed' && !mutedTurnRef.current) {
            const audioParts = parts.filter((p: any) => typeof p?.inlineData?.data === 'string' && p.inlineData.data.length > 0);
            if (audioParts.length > 0) {
                setHasPendingUserSpeech(false);
                setIsWaitingManualReply(false);
                turnCompletedForCurrentReplyRef.current = false;
                if (playCtx.state === 'suspended') {
                    void playCtx.resume();
                }

                const destNode: AudioNode = playbackGainRef.current || playCtx.destination;

                for (const part of audioParts) {
                    const mime = String(part.inlineData?.mimeType || '');
                    const rateMatch = mime.match(/rate=(\d+)/i);
                    const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
                    const isBurstStart = nextStartTimeRef.current <= playCtx.currentTime + 0.005;

                    try {
                        const audioBytes = base64ToBytes(part.inlineData.data);
                        const audioBuffer = decodePcm16Sync(
                            audioBytes,
                            playCtx,
                            sampleRate,
                            1,
                            trailingPcmByteRef,
                            isBurstStart
                        );
                        if (!audioBuffer || !activeRef.current || (playCtx.state as AudioContextState) === 'closed') {
                            continue;
                        }

                        modelSpeakingRef.current = true;
                        setIsAiSpeaking(true);
                        const startAt = isBurstStart
                            ? playCtx.currentTime + 0.05
                            : nextStartTimeRef.current;
                        const source = playCtx.createBufferSource();
                        source.buffer = audioBuffer;
                        source.connect(destNode);
                        source.addEventListener('ended', () => {
                            audioSourcesRef.current.delete(source);
                            if (audioSourcesRef.current.size === 0) {
                                lastPlaybackExpectedEndWallMsRef.current = 0;
                                modelSpeakingRef.current = false;
                                micCooldownUntilRef.current = Date.now() + (isMobileSessionRef.current ? 450 : 320);
                                setIsAiSpeaking(false);
                                rearmManualTurnIfReady();
                            }
                        });
                        source.start(startAt);
                        nextStartTimeRef.current = startAt + audioBuffer.duration;
                        lastPlaybackExpectedEndWallMsRef.current =
                            Date.now() + Math.max(0, nextStartTimeRef.current - playCtx.currentTime) * 1000;
                        audioSourcesRef.current.add(source);
                    } catch {
                        // Ignore malformed audio chunk without disrupting stream
                    }
                }
            }
        }

        // Interrupted — stop audio playback but PRESERVE the content already spoken
        if (message.serverContent?.interrupted) {
            mutedTurnRef.current = false;
            trailingPcmByteRef.current = null;
            pendingDecodesRef.current = 0;
            turnCompletedForCurrentReplyRef.current = true;
            audioSourcesRef.current.forEach(source => { try { source.stop(); } catch {} });
            audioSourcesRef.current.clear();
            nextStartTimeRef.current = 0;
            lastPlaybackExpectedEndWallMsRef.current = 0;
            modelSpeakingRef.current = false;
            micCooldownUntilRef.current = 0;
            setIsAiSpeaking(false);
            setIsWaitingManualReply(false);
            rearmManualTurnIfReady();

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
    }, [rearmManualTurnIfReady]);

    const handleManualFinishSpeaking = useCallback(async () => {
        if (!activeRef.current || !sessionRef.current) return;
        voiceHangoverUntilRef.current = 0;
        bargeInFramesRef.current = 0;
        setHasPendingUserSpeech(false);

        if (activeTurnDetectModeRef.current === 'manual') {
            if (!manualActivityActiveRef.current) return;
            manualActivityActiveRef.current = false;
            setIsWaitingManualReply(true);
            try {
                await sessionRef.current.sendRealtimeInput({ activityEnd: {} });
            } catch {
                setIsWaitingManualReply(false);
            }
            return;
        }

        // Auto-VAD nudge when a long speech waits on ambient noise
        setIsWaitingManualReply(true);
        try {
            const silence = createPcmBlob(new Float32Array(1600));
            sessionRef.current.sendRealtimeInput({ audio: silence });
            await sessionRef.current.sendClientContent({
                turns: [{ role: 'user', parts: [{ text: '我剛剛說完了，請直接接著自然回應我上面說的話。' }] }],
                turnComplete: true,
            });
        } catch {
            setIsWaitingManualReply(false);
        }
    }, []);

    const cleanupAudio = useCallback(() => {
        mediaStreamRef.current?.getTracks().forEach(track => {
            track.onended = null;
            track.stop();
        });
        sourceNodeRef.current?.disconnect();
        scriptProcessorRef.current?.disconnect();
        silentSinkRef.current?.disconnect();
        analyserRef.current?.disconnect();
        audioSourcesRef.current.forEach(s => { try { s.stop(); } catch {} });
        audioSourcesRef.current.clear();
        if (playbackGainRef.current) {
            try { playbackGainRef.current.disconnect(); } catch {}
            playbackGainRef.current = null;
        }
        if (playbackContextRef.current && playbackContextRef.current !== audioContextRef.current && playbackContextRef.current.state !== 'closed') {
            playbackContextRef.current.onstatechange = null;
            playbackContextRef.current.close().catch(() => {});
        }
        playbackContextRef.current = null;
        trailingPcmByteRef.current = null;
        if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
            audioContextRef.current.onstatechange = null;
            audioContextRef.current.close().catch(() => {});
        }
        mediaStreamRef.current = null;
        sourceNodeRef.current = null;
        scriptProcessorRef.current = null;
        silentSinkRef.current = null;
        analyserRef.current = null;
        setMicAnalyser(null);
        audioContextRef.current = null;
        nextStartTimeRef.current = 0;
        lastPlaybackExpectedEndWallMsRef.current = 0;
        modelSpeakingRef.current = false;
        micCooldownUntilRef.current = 0;
        bargeInFramesRef.current = 0;
        mutedTurnRef.current = false;
        pendingDecodesRef.current = 0;
        manualActivityActiveRef.current = false;
        turnCompletedForCurrentReplyRef.current = true;
        setIsAiSpeaking(false);
        setIsWaitingManualReply(false);
        setHasPendingUserSpeech(false);
        micPassingRef.current = false;
        voiceHangoverUntilRef.current = 0;
    }, []);

    const disconnectLive = useCallback((skipExtract = false) => {
        const finalized = messagesRef.current.filter((m) => !m.isPartial);
        const hadNewVoiceMessages = finalized.length - liveMsgCountAtConnectRef.current >= 2;

        connectionGenRef.current++;
        userStoppedRef.current = true;
        setupCompletedRef.current = false;
        activeRef.current = false;
        try { sessionRef.current?.close?.(); } catch {}
        sessionRef.current = null;
        cleanupAudio();
        setConnectionState(ConnectionState.DISCONNECTED);
        releaseWakeLock();

        if (!skipExtract && memoryStore.autoExtractEnabled && hadNewVoiceMessages) {
            void runMemoryExtraction(finalized, false);
        }
    }, [cleanupAudio, releaseWakeLock, memoryStore.autoExtractEnabled, runMemoryExtraction]);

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
            const systemInstruction = buildSystemPrompt(userLocation, 'text', memoryStore, profiles, [], voiceConfig);
            const primaryModel = settings.geminiAnalysisModel || 'gemini-3.8-flash';

            const loadingId = `loading-${Date.now()}`;
            setMessages(prev => [...prev, {
                id: loadingId,
                role: 'ai',
                text: '🔍 正在查詢資料與思考中...',
                timestamp: Date.now(),
                isPartial: true,
            }]);

            try {
                const { reply, sources } = await runWithGeminiFallback({
                    rawKeys: settings.apiKeys.gemini,
                    primaryModel,
                    actionLabel: '小家人回覆失敗',
                    task: async (ai, _key, modelName) => {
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
                        return {
                            reply: toTaiwanTraditional(response.text?.trim() || '抱歉，我剛剛走神了...再說一次好嗎？ 😅'),
                            sources: extractGroundingSources(response.candidates?.[0]?.groundingMetadata),
                        };
                    },
                });
                setMessages(prev => prev.map(m =>
                    m.id === loadingId
                        ? { id: (Date.now() + 1).toString(), role: 'ai', text: reply, timestamp: Date.now(), sources }
                        : m
                ));
            } catch (err: any) {
                setMessages(prev => prev.map(m =>
                    m.id === loadingId
                        ? { id: (Date.now() + 1).toString(), role: 'ai', text: `哎呀，${err?.message || '暫時無法連線，請稍後再試'} 😢`, timestamp: Date.now() }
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
            if (activeRef.current && setupCompletedRef.current && sessionRef.current) {
                try {
                    const silence = new Float32Array(160);
                    const pcmBlob = createPcmBlob(silence);
                    sessionRef.current.sendRealtimeInput({ audio: pcmBlob });
                } catch {}
            }
        } catch (e) {
            console.error('Failed to send text:', e);
        }
    }, [messages, settings, userLocation, memoryStore, profiles]);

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
                    <div className="flex items-center gap-1.5 flex-wrap justify-end">
                        {/* Memory Button */}
                        <button
                            onClick={() => {
                                setShowMemoryPanel(!showMemoryPanel);
                                setShowLocationPanel(false);
                                setShowVoicePanel(false);
                            }}
                            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1 transition-all ${
                                showMemoryPanel
                                    ? 'bg-purple-500/20 text-purple-800 dark:text-purple-200 border border-purple-500/40'
                                    : (memoryStore.memories.length > 0 || memoryStore.userNickname || memoryStore.attachedProfileIds.length > 0)
                                        ? 'bg-indigo-500/15 text-indigo-800 dark:text-indigo-200 border border-indigo-500/35 hover:bg-indigo-500/25'
                                        : 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 hover:text-content'
                            }`}
                            title="設定小家人的長期記憶、前情提要與掛載知識庫"
                        >
                            <span>🧠</span>
                            <span>記憶</span>
                            {(memoryStore.memories.length + memoryStore.attachedProfileIds.length) > 0 && (
                                <span className="px-1.5 py-0.2 rounded-full bg-primary/20 text-primary text-xs font-mono">
                                    {memoryStore.memories.length + memoryStore.attachedProfileIds.length}
                                </span>
                            )}
                        </button>
                        {/* Location Button */}
                        <button
                            onClick={() => {
                                setShowLocationPanel(!showLocationPanel);
                                setShowMemoryPanel(false);
                                setShowVoicePanel(false);
                                if (!manualLocationInput && userLocation?.source === 'manual' && userLocation.label) {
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
                                setShowMemoryPanel(false);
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
                                onClick={async () => {
                                    const snapshot = [...messages];
                                    disconnectLive(true);
                                    if (memoryStore.autoExtractEnabled && snapshot.filter((m) => !m.isPartial).length >= 2) {
                                        void runMemoryExtraction(snapshot, false);
                                    }
                                    setMessages([]);
                                    saveFamilyChatHistory([]);
                                    setShowSuggestions(true);
                                }}
                                className="px-2.5 py-1.5 text-xs font-medium bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 rounded-lg hover:bg-zinc-300 dark:hover:bg-zinc-700 hover:text-content transition-colors"
                                title="清空目前對話畫面（已啟用自動記憶時會保留重點與前情摘要）"
                            >
                                🔄 新對話
                            </button>
                        )}
                    </div>
                </div>

                {/* Memory Feedback Toast */}
                {memoryNotice && (
                    <div className="mt-2.5 px-3 py-1.5 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-xs text-indigo-800 dark:text-indigo-200 flex items-center justify-between gap-2 animate-fade-in">
                        <span>{memoryNotice}</span>
                        <button type="button" onClick={() => setMemoryNotice(null)} className="text-zinc-600 dark:text-zinc-400 hover:text-content">✕</button>
                    </div>
                )}

                {/* Long-Term Memory Management Panel */}
                {showMemoryPanel && (
                    <div
                        className="mt-3 p-3.5 bg-background/95 border border-zinc-300 dark:border-zinc-700/80 rounded-xl space-y-4 max-h-[65dvh] sm:max-h-[72dvh] overflow-y-auto overscroll-contain touch-pan-y pr-1 custom-scrollbar animate-fade-in-up"
                        style={{ WebkitOverflowScrolling: 'touch' }}
                    >
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-zinc-200 dark:border-zinc-800">
                            <div>
                                <span className="text-xs text-content font-bold">🧠 小家人的長期記憶庫</span>
                                <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-0.5">儲存在本地瀏覽器，語音與文字對話皆會永久記住</p>
                            </div>
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    disabled={isExtractingMemory || messages.filter((m) => !m.isPartial).length < 2}
                                    onClick={() => void runMemoryExtraction(messages, true)}
                                    className="px-2.5 py-1 text-xs font-medium rounded-lg bg-primary/15 text-primary border border-primary/35 hover:bg-primary/25 disabled:opacity-40 transition-colors"
                                    title="立即請 AI 從上方目前對話萃取值得長期記住的事實與摘要"
                                >
                                    {isExtractingMemory ? '✨ 整理中...' : '✨ 從目前對話整理記憶'}
                                </button>
                            </div>
                        </div>

                        {/* Basic Nickname & Background Notes */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div className="space-y-1">
                                <label htmlFor="family-nickname" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">希望小家人怎麼稱呼你</label>
                                <input
                                    id="family-nickname"
                                    type="text"
                                    value={memoryStore.userNickname}
                                    onChange={(e) => setMemoryStore((prev) => ({ ...prev, userNickname: e.target.value }))}
                                    onBlur={() => void syncMemoryToLiveSession(memoryStore)}
                                    placeholder="例：Jerry、老爸、媽媽"
                                    className="w-full bg-surface dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-content focus:outline-none focus:border-primary"
                                />
                            </div>
                            <div className="space-y-1 flex flex-col justify-end">
                                <label className="flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer py-1.5">
                                    <input
                                        type="checkbox"
                                        checked={memoryStore.autoExtractEnabled}
                                        onChange={(e) => setMemoryStore((prev) => ({ ...prev, autoExtractEnabled: e.target.checked }))}
                                        className="accent-primary w-4 h-4 rounded"
                                    />
                                    <span>結束語音通話／開新對話時自動整理記憶與摘要</span>
                                </label>
                            </div>
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="family-notes" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">個人背景與常用備忘（自由填寫）</label>
                            <textarea
                                id="family-notes"
                                value={memoryStore.familyNotes}
                                onChange={(e) => setMemoryStore((prev) => ({ ...prev, familyNotes: e.target.value }))}
                                onBlur={() => void syncMemoryToLiveSession(memoryStore)}
                                rows={2}
                                placeholder="例：在台中上班，不吃牛肉與蝦蟹，喜歡簡短直接的回覆方式..."
                                className="w-full bg-surface dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-content focus:outline-none focus:border-primary resize-none leading-relaxed"
                            />
                        </div>

                        {/* Add New Structured Memory */}
                        <form onSubmit={handleAddManualMemory} className="space-y-1.5">
                            <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">新增長期記憶條目</span>
                            <div className="flex flex-col sm:flex-row gap-1.5">
                                <select
                                    value={newMemoryCategory}
                                    onChange={(e) => setNewMemoryCategory(e.target.value as MemoryCategory)}
                                    aria-label="記憶分類"
                                    className="bg-surface dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-content focus:outline-none focus:border-primary shrink-0"
                                >
                                    {MEMORY_CATEGORIES.map((c) => (
                                        <option key={c.id} value={c.id}>{c.icon} {c.label}</option>
                                    ))}
                                </select>
                                <input
                                    type="text"
                                    value={newMemoryContent}
                                    onChange={(e) => setNewMemoryContent(e.target.value)}
                                    placeholder="輸入要讓小家人永遠記住的事..."
                                    className="flex-1 min-w-0 bg-surface dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-content focus:outline-none focus:border-primary"
                                />
                                <button
                                    type="submit"
                                    disabled={!newMemoryContent.trim()}
                                    className="px-3 py-1.5 rounded-lg bg-primary text-white text-xs font-semibold hover:bg-primary/90 disabled:opacity-40 shrink-0"
                                >
                                    新增
                                </button>
                            </div>
                        </form>

                        {/* Memories List */}
                        <div className="space-y-1.5">
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">已記住的條目 ({memoryStore.memories.length})</span>
                                {memoryStore.memories.length > 0 && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (confirm('確定要清空所有長期記憶條目嗎？')) {
                                                setMemoryStore((prev) => ({ ...prev, memories: [] }));
                                            }
                                        }}
                                        className="text-xs text-zinc-600 dark:text-zinc-400 hover:text-red-500"
                                    >
                                        全部清除
                                    </button>
                                )}
                            </div>
                            {memoryStore.memories.length === 0 ? (
                                <p className="text-xs text-zinc-600 dark:text-zinc-400 italic py-2 text-center border border-dashed border-zinc-300 dark:border-zinc-800 rounded-lg">
                                    尚未記錄條目，可在上方手動新增，或點選對話氣泡上的「📌 記住」加入
                                </p>
                            ) : (
                                <div className="space-y-1.5 max-h-40 overflow-y-auto custom-scrollbar pr-1">
                                    {memoryStore.memories.map((item) => (
                                        <div key={item.id} className="flex items-start justify-between gap-2 p-2 rounded-lg bg-surface/90 border border-zinc-200 dark:border-zinc-800">
                                            {editingMemoryId === item.id ? (
                                                <div className="flex-1 flex gap-1.5">
                                                    <input
                                                        type="text"
                                                        value={editingMemoryText}
                                                        onChange={(e) => setEditingMemoryText(e.target.value)}
                                                        className="flex-1 bg-background border border-primary rounded px-2 py-1 text-xs text-content outline-none"
                                                        autoFocus
                                                    />
                                                    <button type="button" onClick={() => void handleSaveEditMemory(item.id)} className="px-2 py-1 text-xs bg-primary text-white rounded">儲存</button>
                                                    <button type="button" onClick={() => setEditingMemoryId(null)} className="px-2 py-1 text-xs text-zinc-600 dark:text-zinc-400">取消</button>
                                                </div>
                                            ) : (
                                                <>
                                                    <div className="min-w-0 flex-1 space-y-0.5">
                                                        <div className="flex items-center gap-1.5 flex-wrap">
                                                            <span className="text-xs px-1.5 py-0.2 rounded bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 font-medium">
                                                                {getCategoryLabel(item.category)}
                                                            </span>
                                                            <span className="text-xs text-zinc-600 dark:text-zinc-400">
                                                                {item.source === 'pin' ? '📌 釘選' : item.source === 'auto' ? '✨ 自動萃取' : '✏️ 手動'}
                                                            </span>
                                                        </div>
                                                        <p className="text-xs text-content leading-relaxed break-words">{item.content}</p>
                                                    </div>
                                                    <div className="flex items-center gap-1 shrink-0">
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setEditingMemoryId(item.id);
                                                                setEditingMemoryText(item.content);
                                                            }}
                                                            className="p-1 text-zinc-600 dark:text-zinc-400 hover:text-primary rounded"
                                                            title="編輯"
                                                            aria-label="編輯記憶"
                                                        >
                                                            ✏️
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleDeleteMemoryItem(item.id)}
                                                            className="p-1 text-zinc-600 dark:text-zinc-400 hover:text-red-500 rounded"
                                                            title="刪除"
                                                            aria-label="刪除記憶"
                                                        >
                                                            ✕
                                                        </button>
                                                    </div>
                                                </>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        {/* Episode Summaries */}
                        {memoryStore.episodes.length > 0 && (
                            <div className="space-y-1.5">
                                <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">💬 最近對話前情提要 ({memoryStore.episodes.length})</span>
                                <div className="space-y-1 max-h-28 overflow-y-auto custom-scrollbar pr-1">
                                    {memoryStore.episodes.map((ep) => (
                                        <div key={ep.id} className="flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-surface/70 border border-zinc-200 dark:border-zinc-800 text-xs">
                                            <p className="text-zinc-700 dark:text-zinc-300 leading-relaxed">
                                                <span className="font-mono text-zinc-500 dark:text-zinc-400 mr-1.5">[{ep.dateStr}]</span>
                                                {ep.summary}
                                            </p>
                                            <button
                                                type="button"
                                                onClick={() => setMemoryStore((prev) => ({ ...prev, episodes: prev.episodes.filter((e) => e.id !== ep.id) }))}
                                                className="text-zinc-500 hover:text-red-500 shrink-0"
                                                title="移除此摘要"
                                            >
                                                ✕
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* Attach Left-Sidebar Knowledge Base Profiles */}
                        <div className="space-y-1.5 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                            <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">📂 掛載左側「知識庫管理」文件供小家人參考</span>
                            <div className="flex flex-wrap gap-1.5">
                                {profiles.map((p) => {
                                    const isAttached = memoryStore.attachedProfileIds.includes(p.id);
                                    return (
                                        <button
                                            key={p.id}
                                            type="button"
                                            onClick={() => void handleToggleAttachedProfile(p.id)}
                                            className={`px-2.5 py-1 rounded-lg border text-xs transition-all flex items-center gap-1.5 ${
                                                isAttached
                                                    ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-800 dark:text-emerald-200 font-semibold'
                                                    : 'bg-surface border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:border-primary/50'
                                            }`}
                                        >
                                            <span>{isAttached ? '✅' : '➕'}</span>
                                            <span>{p.name}</span>
                                            <span className="text-zinc-500 dark:text-zinc-400 font-mono">({p.documents.length}檔)</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Export / Import Backup */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                            <span className="text-xs text-zinc-600 dark:text-zinc-400">手機 ↔ 電腦可透過檔案轉移記憶</span>
                            <div className="flex items-center gap-2">
                                <input
                                    ref={importFileRef}
                                    type="file"
                                    accept=".json,application/json"
                                    onChange={handleImportMemoryFile}
                                    className="hidden"
                                />
                                <button
                                    type="button"
                                    onClick={() => importFileRef.current?.click()}
                                    className="px-2.5 py-1 rounded-lg bg-surface border border-zinc-300 dark:border-zinc-700 text-xs font-medium text-content hover:border-primary transition-colors"
                                >
                                    📤 匯入記憶
                                </button>
                                <button
                                    type="button"
                                    onClick={handleExportMemory}
                                    className="px-2.5 py-1 rounded-lg bg-surface border border-zinc-300 dark:border-zinc-700 text-xs font-medium text-content hover:border-primary transition-colors"
                                >
                                    📥 匯出備份
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {/* Location Panel */}
                {showLocationPanel && (
                    <div
                        className="mt-3 p-3.5 bg-background/90 border border-zinc-300 dark:border-zinc-700/70 rounded-xl space-y-2.5 max-h-[65dvh] sm:max-h-[72dvh] overflow-y-auto overscroll-contain touch-pan-y pr-1 custom-scrollbar animate-fade-in-up"
                        style={{ WebkitOverflowScrolling: 'touch' }}
                    >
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
                            <div className="space-y-1.5">
                                <div className="text-xs text-emerald-800 dark:text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2">
                                    <span className="truncate">
                                        目前位置：<strong>{userLocation.label}</strong>
                                        {userLocation.latitude !== undefined && userLocation.longitude !== undefined
                                            ? ` (${userLocation.latitude.toFixed(3)}, ${userLocation.longitude.toFixed(3)})`
                                            : ''}
                                    </span>
                                    <span className="text-xs font-medium text-emerald-700 dark:text-emerald-300 shrink-0">
                                        {userLocation.source === 'gps' ? 'GPS' : userLocation.source === 'ip' ? '網路定位' : '手動'}
                                    </span>
                                </div>
                                {userLocation.notice && (
                                    <p className="text-[11px] text-amber-700 dark:text-amber-300 leading-relaxed px-0.5">
                                        ⚠️ {userLocation.notice}
                                    </p>
                                )}
                            </div>
                        )}
                        <div className="flex flex-col sm:flex-row gap-2">
                            <button
                                type="button"
                                onClick={handleDetectLocation}
                                disabled={isLocating}
                                className="px-3 py-1.5 text-xs font-medium rounded-lg bg-purple-600/20 hover:bg-purple-600/30 text-purple-800 dark:text-purple-200 border border-purple-500/40 transition-colors disabled:opacity-50 shrink-0"
                            >
                                {isLocating ? '📡 定位與校正中...' : '📡 自動抓取目前位置'}
                            </button>
                            <form onSubmit={handleSaveManualLocation} className="flex-1 flex gap-1.5">
                                <input
                                    type="text"
                                    value={manualLocationInput}
                                    onChange={(e) => setManualLocationInput(e.target.value)}
                                    placeholder="手動輸入地點（如：桃園市桃園區）"
                                    className="flex-1 min-w-0 bg-surface dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-content focus:outline-none focus:border-purple-500 placeholder:text-zinc-500 dark:placeholder:text-zinc-400"
                                />
                                <button
                                    type="submit"
                                    disabled={!manualLocationInput.trim() || isLocating}
                                    className="px-3 py-1.5 text-xs font-medium rounded-lg bg-zinc-200 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 text-content border border-zinc-300 dark:border-zinc-700 disabled:opacity-40 shrink-0"
                                >
                                    套用
                                </button>
                            </form>
                        </div>
                        {/* Quick region selection chips */}
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            <span className="text-[11px] text-zinc-600 dark:text-zinc-400">快速選取：</span>
                            {TAIWAN_QUICK_LOCATIONS.map((city) => {
                                const active = userLocation?.label === city;
                                return (
                                    <button
                                        key={city}
                                        type="button"
                                        disabled={isLocating}
                                        onClick={() => void applyQuickOrManualLocation(city)}
                                        className={`px-2 py-0.5 rounded-md text-[11px] border transition-colors ${
                                            active
                                                ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-800 dark:text-emerald-200 font-semibold'
                                                : 'bg-surface dark:bg-zinc-900 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:border-purple-500/50'
                                        }`}
                                    >
                                        {city}
                                    </button>
                                );
                            })}
                        </div>
                        {locationError && (
                            <p role="alert" className="text-xs text-red-600 dark:text-red-400">{locationError}</p>
                        )}
                        <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                            ✨ 開啟位置後，問小家人「附近美食」「今天天氣」「怎麼去…」會自動結合位置與 Google 搜尋查最新資料
                        </p>
                    </div>
                )}

                {/* Voice & Persona Selection Panel */}
                {showVoicePanel && (
                    <div
                        className="mt-3 p-3.5 pb-4 bg-background/90 border border-zinc-300 dark:border-zinc-700/70 rounded-xl space-y-3.5 max-h-[68dvh] sm:max-h-[75dvh] overflow-y-auto overscroll-contain touch-pan-y pr-1 custom-scrollbar animate-fade-in-up"
                        style={{ WebkitOverflowScrolling: 'touch' }}
                    >
                        <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                                <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                                    🎙️ Gemini AI 語音角色 (30 種)
                                    {findVoiceOption(selectedVoice)?.style ? ` · 目前：${selectedVoice} (${findVoiceOption(selectedVoice)?.style})` : ''}
                                </span>
                                {isConnected && (
                                    <span className="text-xs text-amber-700 dark:text-amber-300">⚠️ 需重新連線才能切換語音</span>
                                )}
                            </div>
                            <VoicePickerGrid
                                selectedVoice={selectedVoice}
                                onSelect={(voice) => updateVoiceConfig({ voiceName: voice })}
                                accent="purple"
                                columnsClass="grid-cols-2 sm:grid-cols-3"
                                maxHeightClass="max-h-36 sm:max-h-52"
                            />
                        </div>

                        {/* Persona & Tone Presets */}
                        <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">🎭 小家人說話性格／角色風格</span>
                                <span className="text-[11px] text-zinc-500 dark:text-zinc-400">文字與語音同步套用</span>
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                                {XIAOJIAREN_PERSONAS.map((p) => {
                                    const active = voiceConfig.personaId === p.id;
                                    return (
                                        <button
                                            key={p.id}
                                            type="button"
                                            onClick={() => updateVoiceConfig({ personaId: p.id })}
                                            title={p.description}
                                            className={`flex items-start gap-2 px-2.5 py-2 rounded-lg border transition-all text-left ${
                                                active
                                                    ? 'bg-purple-500/20 border-purple-500/60 text-purple-900 dark:text-purple-200 font-semibold'
                                                    : 'bg-surface dark:bg-zinc-800/50 border-zinc-300 dark:border-zinc-700/60 text-zinc-700 dark:text-zinc-300 hover:border-zinc-400 dark:hover:border-zinc-600'
                                            }`}
                                        >
                                            <span className="text-sm shrink-0">{p.icon}</span>
                                            <div className="min-w-0">
                                                <p className="text-xs font-medium truncate">{p.label}</p>
                                                <p className="text-[11px] text-zinc-600 dark:text-zinc-400 line-clamp-1">{p.description}</p>
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                            <input
                                type="text"
                                value={voiceConfig.customStyleNote}
                                onChange={(e) => updateVoiceConfig({ customStyleNote: e.target.value })}
                                placeholder="自訂稱呼或語氣備註（選填，例：稱呼我 Jerry、語氣像老朋友）"
                                className="w-full bg-surface dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-content placeholder:text-zinc-500 focus:outline-none focus:border-purple-500"
                            />
                            <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-surface/80 dark:bg-zinc-900/70 border border-zinc-300 dark:border-zinc-700/80 cursor-pointer">
                                <span className="text-xs text-content">
                                    🇹🇼 <strong>國台語混合理解</strong>
                                    <span className="text-[11px] text-zinc-600 dark:text-zinc-400 ml-1.5">（說話常夾雜台語時開啟）</span>
                                </span>
                                <input
                                    type="checkbox"
                                    checked={voiceConfig.understandTaigiMix === true}
                                    onChange={(e) => updateVoiceConfig({ understandTaigiMix: e.target.checked })}
                                    className="w-4 h-4 accent-purple-600 cursor-pointer"
                                />
                            </label>

                            {/* Anti-interruption & Ambient Noise Shield */}
                            <div className="pt-2 border-t border-zinc-200/80 dark:border-zinc-800 space-y-2">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">🗣️ 說話結束偵測（短句快答 vs 長話專講）</span>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() => updateVoiceConfig({ turnDetectMode: 'auto' })}
                                        className={`px-2.5 py-2 rounded-lg border text-left transition-all ${
                                            (voiceConfig.turnDetectMode ?? 'auto') === 'auto'
                                                ? 'bg-purple-500/20 border-purple-500/60 text-purple-900 dark:text-purple-200 font-semibold'
                                                : 'bg-surface dark:bg-zinc-800/50 border-zinc-300 dark:border-zinc-700/60 text-zinc-700 dark:text-zinc-300'
                                        }`}
                                    >
                                        <p className="text-xs">🎙️ 自動聽說完（日常聊天）</p>
                                        <p className="text-[11px] text-zinc-600 dark:text-zinc-400">講完停頓約 0.7 秒自動回應</p>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => updateVoiceConfig({ turnDetectMode: 'manual' })}
                                        className={`px-2.5 py-2 rounded-lg border text-left transition-all ${
                                            voiceConfig.turnDetectMode === 'manual'
                                                ? 'bg-purple-500/20 border-purple-500/60 text-purple-900 dark:text-purple-200 font-semibold'
                                                : 'bg-surface dark:bg-zinc-800/50 border-zinc-300 dark:border-zinc-700/60 text-zinc-700 dark:text-zinc-300'
                                        }`}
                                    >
                                        <p className="text-xs">✋ 長話專講（手動點說完了）</p>
                                        <p className="text-[11px] text-zinc-600 dark:text-zinc-400">講再長、邊想邊停都不搶話，按「說完了」才回答</p>
                                    </button>
                                </div>

                                <div className="flex items-center justify-between gap-2 pt-1">
                                    <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">🛡️ 防打斷與抗噪保護</span>
                                    <span className="text-[11px] text-zinc-500 dark:text-zinc-400">講故事／環境吵雜建議開啟</span>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() => updateVoiceConfig({ antiInterruptMode: 'finish_speaking' })}
                                        className={`px-2.5 py-2 rounded-lg border text-left transition-all ${
                                            (voiceConfig.antiInterruptMode ?? 'finish_speaking') === 'finish_speaking'
                                                ? 'bg-purple-500/20 border-purple-500/60 text-purple-900 dark:text-purple-200 font-semibold'
                                                : 'bg-surface dark:bg-zinc-800/50 border-zinc-300 dark:border-zinc-700/60 text-zinc-700 dark:text-zinc-300'
                                        }`}
                                    >
                                        <p className="text-xs">🛡️ 完整講完模式（推薦）</p>
                                        <p className="text-[11px] text-zinc-600 dark:text-zinc-400">小家人說話時不聽環境音，故事講完不中斷</p>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => updateVoiceConfig({ antiInterruptMode: 'allow_barge_in' })}
                                        className={`px-2.5 py-2 rounded-lg border text-left transition-all ${
                                            voiceConfig.antiInterruptMode === 'allow_barge_in'
                                                ? 'bg-purple-500/20 border-purple-500/60 text-purple-900 dark:text-purple-200 font-semibold'
                                                : 'bg-surface dark:bg-zinc-800/50 border-zinc-300 dark:border-zinc-700/60 text-zinc-700 dark:text-zinc-300'
                                        }`}
                                    >
                                        <p className="text-xs">⚡ 隨時可插話模式</p>
                                        <p className="text-[11px] text-zinc-600 dark:text-zinc-400">靠近麥克風連續大聲說話約 0.5 秒可打斷</p>
                                    </button>
                                </div>
                                <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-surface/80 dark:bg-zinc-900/70 border border-zinc-300 dark:border-zinc-700/80 cursor-pointer">
                                    <span className="text-xs text-content">
                                        🔇 <strong>環境抗噪＋換氣停頓緩衝</strong>
                                        <span className="text-[11px] text-zinc-600 dark:text-zinc-400 ml-1.5">（過濾雜音、約 0.6 秒換氣緩衝同時兼顧快速回應）</span>
                                    </span>
                                    <input
                                        type="checkbox"
                                        checked={voiceConfig.ambientNoiseShield !== false}
                                        onChange={(e) => updateVoiceConfig({ ambientNoiseShield: e.target.checked })}
                                        className="w-4 h-4 accent-purple-600 cursor-pointer"
                                    />
                                </label>
                                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                    💡 若對話進行中切換防打斷／抗噪模式，重新按一次下方麥克風重連後即會套用最新伺服器偵測設定。
                                </p>
                            </div>
                        </div>
                        <p className="text-xs text-zinc-600 dark:text-zinc-400">✨ 已自動記憶您的語音與角色風格偏好</p>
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
                            <p className="text-content text-base font-semibold">
                                {(() => {
                                    const hr = new Date().getHours();
                                    const namePart = memoryStore.userName ? `${memoryStore.userName}，` : '';
                                    if (hr >= 5 && hr < 11) return `${namePart}早安呀！今天出門或開工前吃早餐了嗎？☀️`;
                                    if (hr >= 11 && hr < 14) return `${namePart}午安～忙了一早上，吃飽休息一下吧 🍱`;
                                    if (hr >= 14 && hr < 18) return `${namePart}下午好！忙的話別忘了喝口水喘口氣 ☕`;
                                    if (hr >= 18 && hr < 23) return `${namePart}晚安～忙完一天了嗎？我在這陪你聊聊 💜`;
                                    return `${namePart}這麼晚還沒睡呀？先放輕鬆歇一下吧 🌙`;
                                })()}
                            </p>
                            <p className="text-zinc-600 dark:text-zinc-300 text-xs">按下方的麥克風按鈕，像打電話一樣聊聊吧！</p>
                            <p className="text-zinc-600 dark:text-zinc-400 text-xs">也可以直接打字，或使用左上選單「🔥 看火守護」顧爐火</p>
                        </div>

                        {/* Quick Suggestions */}
                        <div className="flex flex-wrap justify-center gap-2 mt-1 max-w-md">
                            {[
                                '這裡今天天氣如何？',
                                '附近有什麼推薦美食？',
                                '幫我查最新新聞',
                                '今天好累，陪我聊聊',
                            ].map(q => (
                                <button
                                    key={q}
                                    onClick={() => sendTextMessage(q)}
                                    className="px-3.5 py-1.5 text-xs font-medium bg-purple-500/15 text-purple-800 dark:text-purple-200 rounded-full border border-purple-500/30 hover:bg-purple-500/25 transition-colors"
                                >
                                    {q}
                                </button>
                            ))}
                            <button
                                type="button"
                                onClick={() => setViewMode('cooking')}
                                className="px-3.5 py-1.5 text-xs font-medium bg-amber-500/15 text-amber-800 dark:text-amber-200 rounded-full border border-amber-500/35 hover:bg-amber-500/25 transition-colors"
                            >
                                🔥 煮食看火守護
                            </button>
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
                                        {!msg.isPartial && msg.text.trim() && (
                                            <button
                                                type="button"
                                                onClick={() => void handlePinMessageMemory(msg)}
                                                className={`text-xs px-1.5 py-0.5 rounded transition-colors ${
                                                    pinnedIds[msg.id]
                                                        ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/10'
                                                        : 'text-zinc-500 dark:text-zinc-400 hover:text-primary hover:bg-primary/10'
                                                }`}
                                                title="把這段重點存入小家人的長期記憶"
                                            >
                                                {pinnedIds[msg.id] ? '📌 已記住' : '📌 記住'}
                                            </button>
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
                <MicWaveformBar
                    analyser={micAnalyser}
                    isActive={isConnected}
                    micPassingRef={micPassingRef}
                    accent="purple"
                />

                {/* Large Mic Button */}
                <div className={`flex justify-center ${isConnected ? 'py-2.5 pb-1.5' : 'py-4 pb-2'}`}>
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

                {/* Status text & Manual Finish-Speaking / Skip Controls */}
                <div className="flex flex-wrap items-center justify-center gap-2 mb-2 px-4">
                    <p className="text-center text-xs text-zinc-600 dark:text-zinc-400 font-medium">
                        {isConnected
                            ? isAiSpeaking
                                ? (voiceConfig.antiInterruptMode ?? 'finish_speaking') === 'finish_speaking'
                                    ? '🔊 小家人說話中（講完自動換你說）'
                                    : '🔊 小家人說話中（靠近說話可打斷）'
                                : isWaitingManualReply
                                    ? '🤔 小家人正在整理回應中...'
                                    : (voiceConfig.turnDetectMode ?? 'auto') === 'manual'
                                        ? '✋ 長話專講中：想講多久都可以，講完按右邊「我說完了」'
                                        : '正在聆聽...直接說話即可（講很長沒回可按「我說完了」）🎙️'
                            : isConnecting
                                ? '正在連線到小家人...'
                                : '點擊麥克風開始語音對話'}
                    </p>
                    {isConnected && !isAiSpeaking && !isWaitingManualReply && ((voiceConfig.turnDetectMode ?? 'auto') === 'manual' || hasPendingUserSpeech) && (
                        <button
                            type="button"
                            onClick={() => void handleManualFinishSpeaking()}
                            className="px-3 py-1 rounded-full bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold shadow-sm shrink-0 transition-colors"
                            title="立即告知小家人你已經說完了，請她馬上回應"
                        >
                            ✋ 我說完了・請回應
                        </button>
                    )}
                    {isConnected && isAiSpeaking && (
                        <button
                            type="button"
                            onClick={() => {
                                mutedTurnRef.current = true;
                                pendingDecodesRef.current = 0;
                                audioSourcesRef.current.forEach(s => { try { s.stop(); } catch {} });
                                audioSourcesRef.current.clear();
                                nextStartTimeRef.current = 0;
                                lastPlaybackExpectedEndWallMsRef.current = 0;
                                modelSpeakingRef.current = false;
                                micCooldownUntilRef.current = Date.now() + 250;
                                setIsAiSpeaking(false);
                                rearmManualTurnIfReady();
                            }}
                            className="px-2.5 py-0.5 rounded-full bg-zinc-200 dark:bg-zinc-800 hover:bg-purple-500/20 border border-zinc-300 dark:border-zinc-700 text-[11px] font-medium text-content shrink-0 transition-colors"
                            title="立即停止播放小家人目前聲音"
                        >
                            🔇 略過聲音
                        </button>
                    )}
                </div>

                {/* Text input — always available */}
                <form onSubmit={handleSubmit} className="px-4 sm:px-6 py-2 pb-[max(1rem,env(safe-area-inset-bottom))] md:py-2 md:pb-3">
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
