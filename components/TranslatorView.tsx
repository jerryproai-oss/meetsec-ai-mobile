import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useApp } from '../contexts/AppContext';
import { GoogleGenAI, Modality, LiveServerMessage } from '@google/genai';
import { createPcmBlob, base64ToBytes, decodeAudioData, downsampleBuffer, requestMicrophoneStream, connectSilentAudioSink } from '../utils/audioUtils';
import { parseApiKeys, getLiveModelCandidates, isAudioConfigUnsupportedError } from '../utils/liveHelpers';
import { ConnectionState } from '../types';
import { downloadAsWord, downloadAsPDF } from '../utils/downloadUtils';
import { useWakeLock } from '../hooks/useWakeLock';
import { acquireMicLeaseReady, useMicLease } from '../utils/micCoordinator';
import { runWithGeminiFallback } from '../utils/geminiRetry';
import VoicePickerGrid from './VoicePickerGrid';
import MicWaveformBar from './MicWaveformBar';
import { loadTranslatorVoice, saveTranslatorVoice } from '../utils/voices';
import { formatTextForLanguage } from '../utils/zhConvert';

interface TranslationEntry {
    id: string;
    source: string;
    translated: string;
    sourceLang: string;
    targetLang: string;
    sourceLangCode?: string;
    targetLangCode?: string;
}

const LANGUAGES = [
    { code: 'zh-TW', name: '中文（繁體）', flag: '🇹🇼', langHint: 'Traditional Chinese (繁體中文 / 台灣正體字)' },
    { code: 'zh-TW-nan', name: '國台語混合（台灣口語）', flag: '🇹🇼', langHint: 'Mixed Taiwanese Mandarin and Taiwanese Hokkien / Taigi (國台語夾雜，請依實際語意理解並以繁體中文／台灣正體字呈現)' },
    { code: 'zh-CN', name: '中文（簡體）', flag: '🇨🇳', langHint: 'Simplified Chinese (简体中文)' },
    { code: 'en-US', name: 'English', flag: '🇺🇸', langHint: 'English' },
    { code: 'ja-JP', name: '日本語', flag: '🇯🇵', langHint: 'Japanese (日本語)' },
    { code: 'ko-KR', name: '한국어', flag: '🇰🇷', langHint: 'Korean (한국어)' },
    { code: 'vi-VN', name: 'Tiếng Việt', flag: '🇻🇳', langHint: 'Vietnamese (Tiếng Việt)' },
];

const BIDIRECTIONAL_STORAGE_KEY = 'meetsec_translator_bidirectional_v1';
const TRANSLATOR_LAYOUT_KEY = 'meetsec_translator_layout_v1';
const TRANSLATOR_FONTSIZE_KEY = 'meetsec_translator_fontsize_v1';

type TranslatorLayoutMode = 'split' | 'list';
type TranslatorFontSize = 'md' | 'lg' | 'xl';

const FONT_SIZE_CLASSES: Record<TranslatorFontSize, string> = {
    md: 'text-sm leading-relaxed',
    lg: 'text-base leading-relaxed',
    xl: 'text-lg leading-relaxed',
};

const loadBidirectionalPreference = (): boolean => {
    try {
        const raw = localStorage.getItem(BIDIRECTIONAL_STORAGE_KEY);
        return raw === null ? true : raw === '1';
    } catch {
        return true;
    }
};

const loadLayoutPreference = (): TranslatorLayoutMode => {
    try {
        const raw = localStorage.getItem(TRANSLATOR_LAYOUT_KEY);
        return raw === 'list' ? 'list' : 'split';
    } catch {
        return 'split';
    }
};

const loadFontSizePreference = (): TranslatorFontSize => {
    try {
        const raw = localStorage.getItem(TRANSLATOR_FONTSIZE_KEY);
        if (raw === 'lg' || raw === 'xl' || raw === 'md') return raw;
        return 'md';
    } catch {
        return 'md';
    }
};

interface PaneMessageItem {
    id: string;
    speakerOrigin: 'self' | 'other';
    badge: string;
    text: string;
    langCode: string;
    isPartial?: boolean;
    partialKind?: 'listening' | 'translating';
}

interface LanguageWindowPaneProps {
    flag: string;
    langName: string;
    items: PaneMessageItem[];
    partialItem: PaneMessageItem | null;
    fontSizeClass: string;
    scrollRef: React.RefObject<HTMLDivElement | null>;
    onSpeak: (text: string, langCode: string) => void;
    onCopy: (text: string) => void;
    accentTone: 'blue' | 'emerald';
    isFlipped?: boolean;
    containerClassName?: string;
}

const LanguageWindowPane: React.FC<LanguageWindowPaneProps> = ({
    flag,
    langName,
    items,
    partialItem,
    fontSizeClass,
    scrollRef,
    onSpeak,
    onCopy,
    accentTone,
    isFlipped = false,
    containerClassName = '',
}) => {
    const headerAccent =
        accentTone === 'emerald'
            ? 'border-emerald-500/30 bg-emerald-500/8 text-emerald-800 dark:text-emerald-300'
            : 'border-blue-500/30 bg-blue-500/8 text-blue-800 dark:text-blue-300';

    return (
        <section
            aria-label={`${langName} 對話譯文視窗`}
            className={`flex flex-col min-h-0 rounded-2xl border border-zinc-300/75 dark:border-zinc-800 bg-surface/85 backdrop-blur-sm shadow-sm overflow-hidden transition-transform duration-300 ${
                isFlipped ? 'rotate-180' : ''
            } ${containerClassName}`}
        >
            {/* Minimal Window Header */}
            <div className={`shrink-0 px-3 py-1.5 border-b flex items-center justify-between gap-2 ${headerAccent}`}>
                <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-sm leading-none">{flag}</span>
                    <span className="text-xs font-semibold truncate">{langName}</span>
                </div>
                {isFlipped && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 font-medium shrink-0">
                        對方視角
                    </span>
                )}
            </div>

            {/* Scrollable Messages */}
            <div ref={scrollRef} className="flex-1 overflow-y-auto p-2.5 sm:p-3 space-y-2 custom-scrollbar">
                {items.length === 0 && !partialItem ? (
                    <div className="h-full flex items-center justify-center text-center px-3 py-4 text-zinc-500 dark:text-zinc-400">
                        <p className="text-xs opacity-80">{langName}</p>
                    </div>
                ) : (
                    <>
                        {items.map((item) => {
                            const isSelfOrigin = item.speakerOrigin === 'self';
                            return (
                                <div
                                    key={item.id}
                                    className={`group rounded-xl px-3 py-2 border border-l-[3px] transition-all ${
                                        isSelfOrigin
                                            ? 'bg-blue-500/8 border-zinc-200/80 dark:border-zinc-800/90 border-l-blue-500'
                                            : 'bg-emerald-500/8 border-zinc-200/80 dark:border-zinc-800/90 border-l-emerald-500'
                                    }`}
                                >
                                    <div className="flex items-start justify-between gap-2">
                                        <p className={`text-content font-medium break-words flex-1 ${fontSizeClass}`}>
                                            <span className={`inline-block text-[10px] font-semibold mr-1.5 px-1.5 py-0.2 rounded align-middle ${
                                                isSelfOrigin
                                                    ? 'bg-blue-500/15 text-blue-700 dark:text-blue-300'
                                                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                            }`}>
                                                {item.badge}
                                            </span>
                                            {item.text}
                                        </p>
                                        <div className="flex items-center gap-0.5 shrink-0 opacity-60 group-hover:opacity-100 transition-opacity pt-0.5">
                                            <button
                                                type="button"
                                                onClick={() => onSpeak(item.text, item.langCode)}
                                                className="p-1 text-zinc-600 dark:text-zinc-400 hover:text-content rounded"
                                                title="朗讀此句"
                                                aria-label="朗讀此句"
                                            >
                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.536 8.464a5 5 0 010 7.072M17.95 6.05a8 8 0 010 11.9M6.5 8.8l4.14-3.45a.75.75 0 011.36.45v12.4a.75.75 0 01-1.36.45L6.5 15.2H4a1 1 0 01-1-1v-4.4a1 1 0 011-1h2.5z" /></svg>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => onCopy(item.text)}
                                                className="p-1 text-zinc-600 dark:text-zinc-400 hover:text-content rounded"
                                                title="複製此句"
                                                aria-label="複製此句"
                                            >
                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}

                        {partialItem && (
                            <div className="rounded-xl px-3 py-2 border border-emerald-500/40 bg-emerald-500/10 animate-pulse">
                                <p className={`text-content italic break-words ${fontSizeClass}`}>
                                    <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500 mr-1.5 align-middle" />
                                    {partialItem.text}
                                </p>
                            </div>
                        )}
                    </>
                )}
            </div>
        </section>
    );
};

/**
 * Infers which side of a bidirectional language pair a piece of text belongs to
 * so history labels and TTS playback use the matching language.
 */
const inferLangPairOrder = (
    text: string,
    langA: string,
    langB: string
): { sourceCode: string; targetCode: string } => {
    const trimmed = text.trim();
    if (!trimmed || langA === langB) {
        return { sourceCode: langA, targetCode: langB };
    }

    const hasKana = /[\u3040-\u30ff]/.test(trimmed);
    const hasHangul = /[\uac00-\ud7af\u1100-\u11ff]/.test(trimmed);
    const hasVietnamese = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(trimmed);
    const hasHan = /[\u4e00-\u9fff]/.test(trimmed);

    let detected: string | null = null;
    if (hasKana) detected = 'ja-JP';
    else if (hasHangul) detected = 'ko-KR';
    else if (hasVietnamese) detected = 'vi-VN';
    else if (hasHan) detected = langA.startsWith('zh') ? langA : langB.startsWith('zh') ? langB : 'zh-TW';
    else if (/[A-Za-z]/.test(trimmed)) detected = 'en-US';

    if (detected === langB || (detected && langB.startsWith(detected.split('-')[0]) && !langA.startsWith(detected.split('-')[0]))) {
        return { sourceCode: langB, targetCode: langA };
    }
    return { sourceCode: langA, targetCode: langB };
};

const TranslatorView: React.FC = () => {
    const { settings } = useApp();
    const { requestWakeLock, releaseWakeLock } = useWakeLock();
    const [sourceLang, setSourceLang] = useState('zh-TW');
    const [targetLang, setTargetLang] = useState('en-US');
    const [isBidirectional, setIsBidirectional] = useState<boolean>(() => loadBidirectionalPreference());
    const [layoutMode, setLayoutMode] = useState<TranslatorLayoutMode>(() => loadLayoutPreference());
    const [fontSize, setFontSize] = useState<TranslatorFontSize>(() => loadFontSizePreference());
    const [isOpponentFlipped, setIsOpponentFlipped] = useState(false);
    const [showLiveTextInput, setShowLiveTextInput] = useState(false);
    const [history, setHistory] = useState<TranslationEntry[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [showSettings, setShowSettings] = useState(false);
    const [selectedVoice, setSelectedVoice] = useState(() => loadTranslatorVoice(settings.voiceName || 'Kore'));
    const [inputText, setInputText] = useState('');

    const handleSelectVoice = (voiceName: string) => {
        setSelectedVoice(voiceName);
        saveTranslatorVoice(voiceName);
    };
    const [isTranslating, setIsTranslating] = useState(false);

    // TTS (Browser SpeechSynthesis for text mode)
    type TTSMode = 'off' | 'target' | 'both';
    const [ttsMode, setTtsMode] = useState<TTSMode>('off');
    const [isSpeaking, setIsSpeaking] = useState(false);
    const ttsModeRef = useRef<TTSMode>('off');
    useEffect(() => { ttsModeRef.current = ttsMode; }, [ttsMode]);

    // Live connection state
    const [connectionState, setConnectionState] = useState<ConnectionState>(ConnectionState.DISCONNECTED);
    useMicLease(
        'translator-live',
        connectionState === ConnectionState.CONNECTING ||
        connectionState === ConnectionState.CONNECTED ||
        connectionState === ConnectionState.RECONNECTING
    );

    // Partial transcription display
    const [partialInput, setPartialInput] = useState('');
    const [partialOutput, setPartialOutput] = useState('');

    // Live session refs
    const activeRef = useRef(false);
    const sessionRef = useRef<any>(null);
    const setupCompletedRef = useRef(false);
    const userStoppedRef = useRef(false);
    const connectionGenRef = useRef(0);
    const audioContextRef = useRef<AudioContext | null>(null);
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

    // Echo suppression during AI audio playback (prevents open-speaker feedback loop in bidirectional mode)
    const modelSpeakingRef = useRef(false);
    const micCooldownUntilRef = useRef(0);

    // Transcription accumulation
    const currentInputRef = useRef('');
    const currentOutputRef = useRef('');
    const sourceLangRef = useRef(sourceLang);
    const targetLangRef = useRef(targetLang);
    const isBidirectionalRef = useRef(isBidirectional);

    const historyContainerRef = useRef<HTMLDivElement>(null);
    const paneARef = useRef<HTMLDivElement>(null);
    const paneBRef = useRef<HTMLDivElement>(null);

    // Keep refs in sync
    useEffect(() => { sourceLangRef.current = sourceLang; }, [sourceLang]);
    useEffect(() => { targetLangRef.current = targetLang; }, [targetLang]);
    useEffect(() => {
        isBidirectionalRef.current = isBidirectional;
        try {
            localStorage.setItem(BIDIRECTIONAL_STORAGE_KEY, isBidirectional ? '1' : '0');
        } catch {
            // ignore
        }
    }, [isBidirectional]);

    useEffect(() => {
        try { localStorage.setItem(TRANSLATOR_LAYOUT_KEY, layoutMode); } catch {}
    }, [layoutMode]);

    useEffect(() => {
        try { localStorage.setItem(TRANSLATOR_FONTSIZE_KEY, fontSize); } catch {}
    }, [fontSize]);

    useEffect(() => {
        if (historyContainerRef.current) {
            historyContainerRef.current.scrollTop = historyContainerRef.current.scrollHeight;
        }
        if (paneARef.current) {
            paneARef.current.scrollTop = paneARef.current.scrollHeight;
        }
        if (paneBRef.current) {
            paneBRef.current.scrollTop = paneBRef.current.scrollHeight;
        }
    }, [history, partialInput, partialOutput, layoutMode]);

    // Cleanup on unmount
    useEffect(() => {
        return () => {
            disconnectLive();
            window.speechSynthesis?.cancel();
        };
    }, []);

    // --- Browser TTS for text-mode translations ---
    const speakText = useCallback((text: string, langCode: string): Promise<void> => {
        return new Promise((resolve) => {
            if (!window.speechSynthesis) { resolve(); return; }
            const ttsLang = langCode === 'zh-TW-nan' ? 'zh-TW' : langCode;
            const utterance = new SpeechSynthesisUtterance(text);
            utterance.lang = ttsLang;
            utterance.rate = 0.92;
            const voices = window.speechSynthesis.getVoices();
            const langPrefix = ttsLang.split('-')[0];
            const candidates = voices
                .filter(v => v.lang === ttsLang || v.lang.startsWith(langPrefix))
                .sort((a, b) => {
                    if (!a.localService && b.localService) return -1;
                    if (a.localService && !b.localService) return 1;
                    const aG = a.name.toLowerCase().includes('google');
                    const bG = b.name.toLowerCase().includes('google');
                    if (aG && !bG) return -1;
                    if (!aG && bG) return 1;
                    return 0;
                });
            if (candidates[0]) utterance.voice = candidates[0];
            utterance.onend = () => resolve();
            utterance.onerror = () => resolve();
            window.speechSynthesis.speak(utterance);
        });
    }, []);

    const handleTTS = useCallback(async (entry: TranslationEntry, mode: TTSMode) => {
        if (mode === 'off') return;
        setIsSpeaking(true);
        const srcCode = entry.sourceLangCode || sourceLangRef.current;
        const tgtCode = entry.targetLangCode || targetLangRef.current;
        try {
            if (mode === 'both') {
                await speakText(entry.source, srcCode);
                await new Promise(r => setTimeout(r, 400));
            }
            await speakText(entry.translated, tgtCode);
        } finally {
            setIsSpeaking(false);
        }
    }, [speakText]);

    const replayTTS = (entry: TranslationEntry, mode: 'source' | 'target') => {
        window.speechSynthesis?.cancel();
        const langCode = mode === 'source'
            ? (entry.sourceLangCode || sourceLangRef.current)
            : (entry.targetLangCode || targetLangRef.current);
        const text = mode === 'source' ? entry.source : entry.translated;
        speakText(text, langCode);
    };

    const getLanguageName = (code: string) => LANGUAGES.find(l => l.code === code)?.name || code;
    const getLanguageHint = (code: string) => LANGUAGES.find(l => l.code === code)?.langHint || code;
    const getLanguageFlag = (code: string) => LANGUAGES.find(l => l.code === code)?.flag || '🌐';

    const fontSizeClass = FONT_SIZE_CLASSES[fontSize];

    // Partition conversation entries & live streaming deltas into Language A and Language B windows
    const { paneAItems, paneBItems, partialPaneA, partialPaneB } = useMemo(() => {
        const aItems: PaneMessageItem[] = [];
        const bItems: PaneMessageItem[] = [];

        for (const entry of history) {
            const spokenByB = isBidirectional && (
                entry.sourceLangCode === targetLang ||
                (!entry.sourceLangCode && entry.sourceLang === getLanguageName(targetLang))
            );

            if (!spokenByB) {
                aItems.push({
                    id: `${entry.id}-a`,
                    speakerOrigin: 'self',
                    badge: '我方',
                    text: entry.source,
                    langCode: entry.sourceLangCode || sourceLang,
                });
                bItems.push({
                    id: `${entry.id}-b`,
                    speakerOrigin: 'self',
                    badge: '我方',
                    text: entry.translated,
                    langCode: entry.targetLangCode || targetLang,
                });
            } else {
                aItems.push({
                    id: `${entry.id}-a`,
                    speakerOrigin: 'other',
                    badge: '對方',
                    text: entry.translated,
                    langCode: entry.targetLangCode || sourceLang,
                });
                bItems.push({
                    id: `${entry.id}-b`,
                    speakerOrigin: 'other',
                    badge: '對方',
                    text: entry.source,
                    langCode: entry.sourceLangCode || targetLang,
                });
            }
        }

        let pA: PaneMessageItem | null = null;
        let pB: PaneMessageItem | null = null;

        if (partialInput || partialOutput) {
            let inputBelongsToB = false;
            if (isBidirectional) {
                if (partialInput) {
                    const pair = inferLangPairOrder(partialInput, sourceLang, targetLang);
                    inputBelongsToB = pair.sourceCode === targetLang;
                } else if (partialOutput) {
                    const pair = inferLangPairOrder(partialOutput, sourceLang, targetLang);
                    // If translated output is already Language A, then the speaker was Language B
                    inputBelongsToB = pair.sourceCode === sourceLang;
                }
            }

            if (!inputBelongsToB) {
                if (partialInput) {
                    pA = {
                        id: 'partial-a',
                        speakerOrigin: 'self',
                        badge: '我方辨識中...',
                        text: formatTextForLanguage(partialInput, sourceLang),
                        langCode: sourceLang,
                        isPartial: true,
                    };
                }
                if (partialOutput) {
                    pB = {
                        id: 'partial-b',
                        speakerOrigin: 'self',
                        badge: '即時翻譯中...',
                        text: formatTextForLanguage(partialOutput, targetLang),
                        langCode: targetLang,
                        isPartial: true,
                    };
                }
            } else {
                if (partialInput) {
                    pB = {
                        id: 'partial-b',
                        speakerOrigin: 'other',
                        badge: '對方辨識中...',
                        text: formatTextForLanguage(partialInput, targetLang),
                        langCode: targetLang,
                        isPartial: true,
                    };
                }
                if (partialOutput) {
                    pA = {
                        id: 'partial-a',
                        speakerOrigin: 'other',
                        badge: '即時翻回中...',
                        text: formatTextForLanguage(partialOutput, sourceLang),
                        langCode: sourceLang,
                        isPartial: true,
                    };
                }
            }
        }

        return { paneAItems: aItems, paneBItems: bItems, partialPaneA: pA, partialPaneB: pB };
    }, [history, partialInput, partialOutput, sourceLang, targetLang, isBidirectional]);

    const swapLanguages = () => {
        if (connectionState === ConnectionState.CONNECTED) {
            // Disconnect and reconnect with swapped languages
            disconnectLive();
        }
        setSourceLang(targetLang);
        setTargetLang(sourceLang);
    };

    const buildSystemPrompt = useCallback(() => {
        const srcName = getLanguageName(sourceLang);
        const srcHint = getLanguageHint(sourceLang);
        const tgtName = getLanguageName(targetLang);
        const tgtHint = getLanguageHint(targetLang);
        const hasTaigiMix = sourceLang === 'zh-TW-nan' || targetLang === 'zh-TW-nan';
        const taigiRule = hasTaigiMix
            ? `\n- **國台語混合處理**：若說話者同一句話中夾雜台灣國語與台語（閩南語），請依真實語意準確理解後再進行口譯，勿將台語字音直譯成無意義諧音；輸出中文時一律使用清楚流暢的台灣繁體中文。`
            : '';

        if (isBidirectional) {
            return `你是一位專業的雙向即時口譯員（Bidirectional Live Interpreter）。

## 任務（雙向自動互譯）
對話雙方會在【語言 A：${srcName} (${srcHint})】與【語言 B：${tgtName} (${tgtHint})】之間進行溝通：
- 當你聽到說話者使用 **${srcName}** 時，立即精準翻譯並說出 **${tgtName} (${tgtHint})**。
- 當你聽到說話者使用 **${tgtName}** 時，立即精準翻譯並說出 **${srcName} (${srcHint})**。

## 絕對規則
1. **只回覆翻譯結果**。不要加任何解釋、評論、問候語或「這句的意思是...」。
2. **回覆只能使用對應的目標語言**，不可夾雜第三種語言；若翻譯成「中文（繁體）」或台灣語言，嚴格使用台灣繁體中文（正體字），嚴禁簡體中文。${taigiRule}
3. 自動依據說話者的語氣、正式程度與商業／製造業情境精準傳意，不增刪原意。
4. 若為招呼語（例如你好、Hello），直接翻成另一邊的自然招呼語。
5. 若完全聽不清楚內容，用與上一句對應的語言簡短提示再說一次。
6. 使用口語化、自然流暢的譯文，不要輸出任何 markdown 符號。`;
        }

        return `你是一位專業的即時口譯員。

## 任務
使用者會用 ${srcName} 對你說話。你必須將他說的內容**即時翻譯成 ${tgtName} (${tgtHint})**。

## 絕對規則
1. **只回覆翻譯結果**。不要加任何解釋、評論、問候語或寒暄。
2. **回覆必須完全使用 ${tgtName}**，不可夾雜其他語言；若目標語言為繁體中文或台灣語言，嚴格使用台灣繁體中文（正體字）。${taigiRule}
3. 保持原文的語氣、正式程度和情感。
4. 如果使用者說「你好」或其他招呼語，直接翻譯成 ${tgtName} 的對應打招呼用語。
5. 如果無法聽清使用者說的話，用 ${tgtName} 說「請再說一次」。
6. 用口語化、自然的方式翻譯，因為你的回答會被直接朗讀出來。
7. 不要使用任何 markdown 格式符號。
8. 翻譯要簡潔精準，口語對話風格。`;
    }, [sourceLang, targetLang, isBidirectional]);

    // --- Gemini Live Connection ---
    const connectLive = useCallback(async () => {
        const keys = parseApiKeys(settings.apiKeys.gemini);
        if (keys.length === 0) {
            setError('請先在系統設定中填入 Gemini API Key。');
            return;
        }

        try {
            userStoppedRef.current = false;
            setConnectionState(ConnectionState.CONNECTING);
            setError(null);
            requestWakeLock();

            // Setup audio once before trying model/key candidates
            if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
                audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
            } else if (audioContextRef.current.state === 'suspended') {
                await audioContextRef.current.resume();
            }
            const ctx = audioContextRef.current;
            ctx.onstatechange = () => {
                if (activeRef.current && ctx.state !== 'running' && ctx.state !== 'closed' && document.visibilityState === 'visible') {
                    ctx.resume().catch(() => {});
                }
            };

            await acquireMicLeaseReady('translator-live');
            const stream = await requestMicrophoneStream(settings.selectedMicrophoneId);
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
                        setError('偵測到麥克風音訊連線遭系統中止（螢幕鎖定、來電或裝置切換），已結束即時翻譯。');
                        userStoppedRef.current = true;
                        activeRef.current = false;
                        try { sessionRef.current?.close?.(); } catch {}
                        sessionRef.current = null;
                        cleanupAudio();
                        setConnectionState(ConnectionState.DISCONNECTED);
                        releaseWakeLock();
                    }
                };
            });
            mediaStreamRef.current = stream;

            const candidates = getLiveModelCandidates(settings.geminiLiveModel);

            const attemptConnect = async (kIdx: number, mIdx: number) => {
                if (userStoppedRef.current) return;
                const gen = ++connectionGenRef.current;
                const apiKey = keys[kIdx];
                const modelName = candidates[mIdx];
                setupCompletedRef.current = false;
                activeRef.current = false;
                setConnectionState(ConnectionState.CONNECTING);

                const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
                const config = {
                    responseModalities: [Modality.AUDIO],
                    speechConfig: {
                        voiceConfig: { prebuiltVoiceConfig: { voiceName: selectedVoice } },
                    },
                    inputAudioTranscription: {},
                    outputAudioTranscription: {},
                    systemInstruction: buildSystemPrompt(),
                };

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
                                console.error('[TranslatorLive] Failed to capture session:', e);
                            }
                        },
                        onmessage: async (message: LiveServerMessage) => {
                            if (connectionGenRef.current !== gen || userStoppedRef.current) return;
                            if (message.setupComplete && !setupCompletedRef.current) {
                                setupCompletedRef.current = true;
                                activeRef.current = true;
                                setConnectionState(ConnectionState.CONNECTED);
                                if (mediaStreamRef.current) {
                                    startAudioStreaming(sessionPromise, mediaStreamRef.current, gen);
                                }
                            }
                            handleLiveMessage(message);
                        },
                        onclose: (e: CloseEvent) => {
                            if (connectionGenRef.current !== gen) return;
                            console.warn(`[TranslatorLive] Closed (${modelName}). Code: ${e.code}, Reason: "${e.reason}"`);
                            activeRef.current = false;
                            try { sessionRef.current?.close?.(); } catch {}
                            sessionRef.current = null;

                            if (userStoppedRef.current) {
                                setConnectionState(ConnectionState.DISCONNECTED);
                                return;
                            }

                            if (!setupCompletedRef.current || isAudioConfigUnsupportedError(e.code, e.reason)) {
                                if (mIdx + 1 < candidates.length) {
                                    console.warn(`[TranslatorLive] Setup/config failed (${e.reason || e.code}), trying fallback model: ${candidates[mIdx + 1]}`);
                                    void attemptConnect(kIdx, mIdx + 1);
                                    return;
                                }
                                if (kIdx + 1 < keys.length) {
                                    console.warn(`[TranslatorLive] Trying next API key...`);
                                    void attemptConnect(kIdx + 1, 0);
                                    return;
                                }
                                const detail = e.reason ? `${e.reason} (Code ${e.code})` : `WebSocket 關閉 (Code ${e.code})`;
                                setConnectionState(ConnectionState.ERROR);
                                setError(`即時語音模型無法連線 (${modelName})：${detail}`);
                                cleanupAudio();
                                releaseWakeLock();
                                return;
                            }

                            setConnectionState(ConnectionState.DISCONNECTED);
                            if (e.code !== 1000 && e.reason) {
                                setError(`語音連線中斷 (${modelName})：${e.reason} (Code ${e.code})`);
                            }
                            cleanupAudio();
                            releaseWakeLock();
                        },
                        onerror: (err: any) => {
                            if (connectionGenRef.current !== gen) return;
                            const errMsg = err?.message || err?.toString() || 'Unknown error';
                            console.error(`[TranslatorLive] Error (${modelName}):`, errMsg);
                            const hasMoreFallbacks = mIdx + 1 < candidates.length || kIdx + 1 < keys.length;
                            if ((!setupCompletedRef.current || isAudioConfigUnsupportedError(undefined, errMsg)) && hasMoreFallbacks) {
                                return;
                            }
                            setConnectionState(ConnectionState.ERROR);
                            setError(`連線錯誤 (${modelName}): ${errMsg}`);
                            cleanupAudio();
                            releaseWakeLock();
                        }
                    }
                });

                await sessionPromise;
            };

            await attemptConnect(0, 0);

        } catch (error: any) {
            console.error('[TranslatorLive] Connect failed:', error);
            setConnectionState(ConnectionState.ERROR);
            setError(`無法連線: ${error.message}`);
            cleanupAudio();
            releaseWakeLock();
        }
    }, [settings, selectedVoice, buildSystemPrompt]);

    const startAudioStreaming = useCallback((sessionPromise: Promise<any>, stream: MediaStream, gen: number) => {
        if (!audioContextRef.current) return;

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

        scriptProcessorRef.current = audioContextRef.current.createScriptProcessor(4096, 1, 1);

        scriptProcessorRef.current.onaudioprocess = (e) => {
            if (!activeRef.current || !setupCompletedRef.current || connectionGenRef.current !== gen) return;

            const inputData = e.inputBuffer.getChannelData(0);
            const inputSampleRate = audioContextRef.current?.sampleRate || 16000;
            const downsampledData = downsampleBuffer(inputData, inputSampleRate, 16000);

            // Suppress microphone transmission while AI audio is playing (+ brief speaker reverb cooldown)
            // so open-speaker bidirectional mode will not translate its own spoken output
            const isSuppressingEcho = modelSpeakingRef.current || Date.now() < micCooldownUntilRef.current;

            let processedData = downsampledData;
            if (isSuppressingEcho) {
                micPassingRef.current = false;
                voiceHangoverUntilRef.current = 0;
                processedData = new Float32Array(downsampledData.length);
            } else {
                // Smooth hangover noise gate so soft consonants are not chopped
                let sum = 0;
                for (let i = 0; i < downsampledData.length; i++) {
                    sum += downsampledData[i] * downsampledData[i];
                }
                const rms = Math.sqrt(sum / downsampledData.length);
                const threshold = settings.noiseThreshold ?? 0.002;
                const nowMs = Date.now();
                if (rms >= threshold) {
                    voiceHangoverUntilRef.current = nowMs + 450;
                }
                const shouldPassVoice = rms >= threshold || nowMs < voiceHangoverUntilRef.current;
                micPassingRef.current = shouldPassVoice;

                if (!shouldPassVoice) {
                    processedData = new Float32Array(downsampledData.length);
                }
            }

            const pcmBlob = createPcmBlob(processedData);
            sessionPromise.then((session) => {
                if (activeRef.current && setupCompletedRef.current && connectionGenRef.current === gen) {
                    session.sendRealtimeInput({ audio: pcmBlob });
                }
            }).catch(() => {});
        };

        sourceNodeRef.current.connect(scriptProcessorRef.current);
        silentSinkRef.current = connectSilentAudioSink(audioContextRef.current, scriptProcessorRef.current);
    }, [settings.noiseThreshold]);

    const handleLiveMessage = useCallback((message: LiveServerMessage) => {
        if (!audioContextRef.current) return;

        // Input transcription (user speech = source language)
        if (message.serverContent?.inputTranscription) {
            const text = message.serverContent.inputTranscription.text;
            if (typeof text === 'string' && text.length > 0) {
                currentInputRef.current += text;
                setPartialInput(currentInputRef.current);
            }
        }

        // Output transcription (AI speech = translated text)
        if (message.serverContent?.outputTranscription) {
            const text = message.serverContent.outputTranscription.text;
            if (typeof text === 'string' && text.length > 0) {
                currentOutputRef.current += text;
                setPartialOutput(currentOutputRef.current);
            }
        }

        // Turn complete — save to history
        if (message.serverContent?.turnComplete) {
            const inputText = currentInputRef.current.trim();
            const outputText = currentOutputRef.current.trim();

            if (inputText || outputText) {
                const pair = isBidirectionalRef.current && inputText
                    ? inferLangPairOrder(inputText, sourceLangRef.current, targetLangRef.current)
                    : { sourceCode: sourceLangRef.current, targetCode: targetLangRef.current };

                const normalizedInput = inputText ? formatTextForLanguage(inputText, pair.sourceCode) : '...';
                const normalizedOutput = outputText ? formatTextForLanguage(outputText, pair.targetCode) : '(翻譯中...)';

                const entry: TranslationEntry = {
                    id: Date.now().toString(),
                    source: normalizedInput,
                    translated: normalizedOutput,
                    sourceLang: getLanguageName(pair.sourceCode),
                    targetLang: getLanguageName(pair.targetCode),
                    sourceLangCode: pair.sourceCode,
                    targetLangCode: pair.targetCode,
                };
                setHistory(prev => [...prev, entry]);
            }

            currentInputRef.current = '';
            currentOutputRef.current = '';
            setPartialInput('');
            setPartialOutput('');
        }

        // Play audio
        const base64Audio = message.serverContent?.modelTurn?.parts?.find((p: any) => p?.inlineData?.data)?.inlineData?.data;
        if (base64Audio && audioContextRef.current) {
            const ctx = audioContextRef.current;
            if (ctx.state === 'suspended') {
                void ctx.resume();
            }
            modelSpeakingRef.current = true;

            const audioBytes = base64ToBytes(base64Audio);
            decodeAudioData(audioBytes, ctx, 24000, 1).then(audioBuffer => {
                if (!activeRef.current || (ctx.state as AudioContextState) === 'closed') return;
                const startAt = Math.max(nextStartTimeRef.current, ctx.currentTime);
                const source = ctx.createBufferSource();
                source.buffer = audioBuffer;
                source.connect(ctx.destination);
                source.addEventListener('ended', () => {
                    audioSourcesRef.current.delete(source);
                    if (audioSourcesRef.current.size === 0) {
                        modelSpeakingRef.current = false;
                        micCooldownUntilRef.current = Date.now() + 450;
                    }
                });
                source.start(startAt);
                nextStartTimeRef.current = startAt + audioBuffer.duration;
                audioSourcesRef.current.add(source);
            }).catch(() => {});
        }

        // Interrupted
        if (message.serverContent?.interrupted) {
            audioSourcesRef.current.forEach(source => { try { source.stop(); } catch {} });
            audioSourcesRef.current.clear();
            nextStartTimeRef.current = 0;
            modelSpeakingRef.current = false;
            micCooldownUntilRef.current = 0;
            currentOutputRef.current = '';
            setPartialOutput('');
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
        modelSpeakingRef.current = false;
        micCooldownUntilRef.current = 0;
        micPassingRef.current = false;
        voiceHangoverUntilRef.current = 0;
    }, []);

    const disconnectLive = useCallback(() => {
        connectionGenRef.current++;
        userStoppedRef.current = true;
        setupCompletedRef.current = false;
        activeRef.current = false;
        try { sessionRef.current?.close?.(); } catch {}
        sessionRef.current = null;
        cleanupAudio();
        setConnectionState(ConnectionState.DISCONNECTED);
        setPartialInput('');
        setPartialOutput('');
        releaseWakeLock();
    }, [cleanupAudio, releaseWakeLock]);

    const toggleConnection = useCallback(() => {
        if (connectionState === ConnectionState.CONNECTED || connectionState === ConnectionState.CONNECTING) {
            disconnectLive();
        } else {
            connectLive();
        }
    }, [connectionState, connectLive, disconnectLive]);

    // --- Text-based translation (REST fallback when not in live mode) ---
    const translateText = useCallback(async (text: string) => {
        if (!text.trim() || isTranslating) return;

        const keys = parseApiKeys(settings.apiKeys.gemini);
        if (keys.length === 0) {
            setError('請先在系統設定中填入 Gemini API Key。');
            return;
        }

        setIsTranslating(true);
        setError(null);
        setInputText('');

        const resolvedPair = isBidirectional
            ? inferLangPairOrder(text, sourceLang, targetLang)
            : { sourceCode: sourceLang, targetCode: targetLang };

        const srcName = getLanguageName(resolvedPair.sourceCode);
        const tgtName = getLanguageName(resolvedPair.targetCode);
        const tgtHint = getLanguageHint(resolvedPair.targetCode);

        const prompt = `You are a professional translator.\n\n## CRITICAL RULE:\nYou MUST translate into ${tgtName} (${tgtHint}).\nDo NOT translate into any other language.\nThe output MUST be written entirely in ${tgtName}.${(resolvedPair.targetCode === 'zh-TW' || resolvedPair.targetCode === 'zh-TW-nan') ? ' Strictly use Traditional Chinese (繁體中文／台灣正體字), never Simplified Chinese.' : ''}\n\n## Task:\nTranslate the following text from ${srcName} into ${tgtName}.\n\n## Rules:\n- Output ONLY the translated text in ${tgtName}, nothing else.\n- Do NOT add any explanations, notes, or annotations.\n- Maintain the original tone and formality.\n\n## Text to translate:\n${text}`;

        const primaryModel = settings.geminiAnalysisModel || 'gemini-3.8-flash';

        let translated = '';
        let success = false;

        try {
            translated = await runWithGeminiFallback({
                rawKeys: settings.apiKeys.gemini,
                primaryModel,
                actionLabel: '翻譯失敗',
                task: async (ai, _key, modelName) => {
                    const response = await ai.models.generateContent({
                        model: modelName,
                        contents: prompt,
                    });
                    return response.text?.trim() || '翻譯失敗';
                },
            });
            success = true;
        } catch (err: any) {
            translated = err?.message || '暫時無法翻譯，請稍後再試。';
        }

        const normalizedSource = formatTextForLanguage(text, resolvedPair.sourceCode);
        const normalizedTranslated = success ? formatTextForLanguage(translated, resolvedPair.targetCode) : translated;

        const entry: TranslationEntry = {
            id: Date.now().toString(),
            source: normalizedSource,
            translated: normalizedTranslated,
            sourceLang: srcName,
            targetLang: tgtName,
            sourceLangCode: resolvedPair.sourceCode,
            targetLangCode: resolvedPair.targetCode,
        };
        setHistory(prev => [...prev, entry]);
        setIsTranslating(false);

        // Auto TTS after text translation
        if (ttsModeRef.current !== 'off' && success) {
            handleTTS(entry, ttsModeRef.current);
        }
    }, [settings, sourceLang, targetLang, isBidirectional, isTranslating, handleTTS]);

    // Send text through Live session
    const sendTextToLive = useCallback((text: string) => {
        if (!text.trim()) return;
        if (activeRef.current && sessionRef.current) {
            sessionRef.current.sendClientContent({
                turns: [{ role: 'user', parts: [{ text: `請翻譯：${text}` }] }],
                turnComplete: true,
            });
            setInputText('');
        }
    }, []);

    const handleTextSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!inputText.trim()) return;
        if (isConnected) {
            sendTextToLive(inputText);
        } else {
            translateText(inputText);
        }
    };

    const copyToClipboard = (text: string) => {
        navigator.clipboard.writeText(text);
    };

    const handleExport = (format: 'word' | 'pdf') => {
        if (history.length === 0) return;
        const content = history.map((e, i) =>
            `## 翻譯 #${i + 1}\n\n**${e.sourceLang}：** ${e.source}\n\n**${e.targetLang}：** ${e.translated}\n\n---\n`
        ).join('\n');
        const title = `翻譯紀錄 - ${new Date().toLocaleDateString('zh-TW')}`;
        if (format === 'word') downloadAsWord(content, title);
        else downloadAsPDF(content, title);
    };

    const clearHistory = () => setHistory([]);

    const isConnected = connectionState === ConnectionState.CONNECTED;
    const isConnecting = connectionState === ConnectionState.CONNECTING;

    return (
        <div className="flex-1 flex flex-col h-full overflow-hidden relative">
            {/* Background */}
            <div className="absolute inset-0 pointer-events-none z-0 opacity-30">
                <div className="absolute top-[-10%] left-[20%] w-[400px] h-[400px] bg-emerald-600/10 rounded-full blur-[100px]"></div>
                <div className="absolute bottom-[-10%] right-[20%] w-[400px] h-[400px] bg-cyan-600/10 rounded-full blur-[100px]"></div>
            </div>

            {/* Header: Ultra-compact during live translation; secondary tools inside Settings */}
            <div className="shrink-0 px-3 sm:px-6 py-2.5 border-b border-zinc-200 dark:border-zinc-800/70 z-10 bg-surface/85 backdrop-blur-md">
                {isConnected ? (
                    /* Focused Live Mode Header (Single Slim Line) */
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                            <span className="text-xs sm:text-sm font-semibold text-content truncate">
                                {getLanguageFlag(sourceLang)} {getLanguageName(sourceLang)} {isBidirectional ? '⇄' : '→'} {getLanguageFlag(targetLang)} {getLanguageName(targetLang)}
                            </span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                            {layoutMode === 'split' && (
                                <button
                                    type="button"
                                    onClick={() => setIsOpponentFlipped((v) => !v)}
                                    className={`px-2 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                                        isOpponentFlipped
                                            ? 'bg-emerald-600 text-white border-emerald-600'
                                            : 'bg-zinc-200/80 dark:bg-zinc-800 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:text-content'
                                    }`}
                                    title="180° 旋轉對方視窗（面對面使用）"
                                    aria-label="180° 旋轉對方視窗"
                                >
                                    🔄 {isOpponentFlipped ? '已翻轉' : '翻轉'}
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => setShowSettings(!showSettings)}
                                className={`p-1.5 rounded-lg transition-colors ${showSettings ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300' : 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 hover:text-content'}`}
                                title="翻譯設定與工具"
                                aria-label="翻譯設定與工具"
                            >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                            </button>
                        </div>
                    </div>
                ) : (
                    /* Idle Header: Clean Title + Quick Flip + Settings + Language Pair */
                    <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                                <div className="p-1.5 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 shrink-0">
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5h12M9 3v2m1.048 9.5A18.022 18.022 0 016.412 9m6.088 9h7M11 21l5-10 5 10M12.751 5C11.783 10.77 8.07 15.61 3 18.129" /></svg>
                                </div>
                                <div className="min-w-0">
                                    <h2 className="text-sm sm:text-base font-bold text-content truncate">
                                        即時語音翻譯
                                        <span className="ml-2 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                                            {isBidirectional ? '⇄ 雙向自動' : '→ 單向'} · {layoutMode === 'split' ? '雙視窗' : '列表'}
                                        </span>
                                    </h2>
                                </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                                {layoutMode === 'split' && (
                                    <button
                                        type="button"
                                        onClick={() => setIsOpponentFlipped((v) => !v)}
                                        className={`px-2 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                                            isOpponentFlipped
                                                ? 'bg-emerald-600 text-white border-emerald-600'
                                                : 'bg-zinc-200/80 dark:bg-zinc-800 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:text-content'
                                        }`}
                                        title="180° 旋轉對方視窗（面對面使用）"
                                        aria-label="180° 旋轉對方視窗"
                                    >
                                        🔄 {isOpponentFlipped ? '已翻轉' : '翻轉'}
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => setShowSettings(!showSettings)}
                                    className={`p-2 rounded-lg transition-colors ${showSettings ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300' : 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 hover:text-content'}`}
                                    title="翻譯設定與匯出"
                                    aria-label="翻譯設定與匯出"
                                >
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                                </button>
                            </div>
                        </div>

                        {/* Language Selector Pair */}
                        <div className="flex items-center gap-2 justify-center">
                            <select
                                value={sourceLang}
                                onChange={(e) => setSourceLang(e.target.value)}
                                aria-label={isBidirectional ? '語言 A' : '來源語言'}
                                className="bg-background dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-xl px-2.5 py-1.5 text-sm text-content focus:outline-none focus:border-emerald-500 transition-colors flex-1 min-w-0"
                            >
                                {LANGUAGES.map(l => (
                                    <option key={l.code} value={l.code}>{l.flag} {l.name}</option>
                                ))}
                            </select>

                            <button
                                type="button"
                                onClick={swapLanguages}
                                className="px-2.5 py-1.5 rounded-xl bg-zinc-200/80 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 text-emerald-700 dark:text-emerald-400 transition-all border border-zinc-300 dark:border-zinc-700 shrink-0 text-sm font-bold"
                                title="交換語言位置"
                                aria-label="交換語言"
                            >
                                {isBidirectional ? '⇄' : '→'}
                            </button>

                            <select
                                value={targetLang}
                                onChange={(e) => setTargetLang(e.target.value)}
                                aria-label={isBidirectional ? '語言 B' : '目標語言'}
                                className="bg-background dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-xl px-2.5 py-1.5 text-sm text-content focus:outline-none focus:border-emerald-500 transition-colors flex-1 min-w-0"
                            >
                                {LANGUAGES.map(l => (
                                    <option key={l.code} value={l.code}>{l.flag} {l.name}</option>
                                ))}
                            </select>
                        </div>
                    </div>
                )}

                {/* Settings & Tools Drawer (Collapsible) */}
                {showSettings && (
                    <div className="mt-2.5 p-3.5 bg-background/95 border border-zinc-300 dark:border-zinc-700/70 rounded-xl space-y-3 animate-fade-in-up max-h-[60vh] overflow-y-auto custom-scrollbar">
                        {/* Mode & Layout Controls */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div className="space-y-1">
                                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">翻譯方向</span>
                                <div className="grid grid-cols-2 gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() => { if (!isBidirectional) { if (isConnected) disconnectLive(); setIsBidirectional(true); } }}
                                        className={`py-1.5 px-2 rounded-lg text-xs font-medium border transition-all ${isBidirectional ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-surface dark:bg-zinc-800 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300'}`}
                                    >
                                        ⇄ 雙向互譯
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => { if (isBidirectional) { if (isConnected) disconnectLive(); setIsBidirectional(false); } }}
                                        className={`py-1.5 px-2 rounded-lg text-xs font-medium border transition-all ${!isBidirectional ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-surface dark:bg-zinc-800 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300'}`}
                                    >
                                        → 單向固定
                                    </button>
                                </div>
                            </div>

                            <div className="space-y-1">
                                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">顯示版型</span>
                                <div className="grid grid-cols-2 gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() => setLayoutMode('split')}
                                        className={`py-1.5 px-2 rounded-lg text-xs font-medium border transition-all ${layoutMode === 'split' ? 'bg-blue-600 text-white border-blue-600' : 'bg-surface dark:bg-zinc-800 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300'}`}
                                    >
                                        🪟 雙視窗
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setLayoutMode('list')}
                                        className={`py-1.5 px-2 rounded-lg text-xs font-medium border transition-all ${layoutMode === 'list' ? 'bg-blue-600 text-white border-blue-600' : 'bg-surface dark:bg-zinc-800 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300'}`}
                                    >
                                        📋 逐句對照
                                    </button>
                                </div>
                            </div>
                        </div>

                        {/* Font Size */}
                        <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                            <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">🔠 譯文字級</span>
                            <div className="flex gap-1.5">
                                {([
                                    { id: 'md' as TranslatorFontSize, label: '標準' },
                                    { id: 'lg' as TranslatorFontSize, label: '大字' },
                                    { id: 'xl' as TranslatorFontSize, label: '特大' },
                                ]).map((sz) => (
                                    <button
                                        key={sz.id}
                                        type="button"
                                        onClick={() => setFontSize(sz.id)}
                                        className={`px-2.5 py-1 rounded-lg text-xs border transition-colors ${
                                            fontSize === sz.id
                                                ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-800 dark:text-emerald-300 font-semibold'
                                                : 'bg-surface dark:bg-zinc-800 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300'
                                        }`}
                                    >
                                        {sz.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* Voice Selection */}
                        <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">🎙️ AI 語音角色 (30 種)</span>
                                <span className="text-xs text-emerald-700 dark:text-emerald-300 font-medium">目前：{selectedVoice}</span>
                            </div>
                            <VoicePickerGrid
                                selectedVoice={selectedVoice}
                                onSelect={handleSelectVoice}
                                accent="emerald"
                                columnsClass="grid-cols-2 sm:grid-cols-3"
                                maxHeightClass="max-h-40"
                            />
                        </div>

                        {/* TTS Mode (for text translation) */}
                        <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                            <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">🔊 文字翻譯朗讀</span>
                            <div className="flex gap-1.5">
                                {([
                                    { value: 'off' as TTSMode, label: '關閉' },
                                    { value: 'target' as TTSMode, label: '單向' },
                                    { value: 'both' as TTSMode, label: '雙向' },
                                ]).map(opt => (
                                    <button
                                        key={opt.value}
                                        type="button"
                                        onClick={() => setTtsMode(opt.value)}
                                        className={`px-2.5 py-1 text-xs rounded-lg border transition-all ${
                                            ttsMode === opt.value
                                                ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-800 dark:text-emerald-300 font-semibold'
                                                : 'bg-surface dark:bg-zinc-800 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300'
                                        }`}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* History Export & Clear */}
                        {history.length > 0 && (
                            <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800 flex-wrap">
                                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">紀錄管理 ({history.length} 筆)</span>
                                <div className="flex items-center gap-1.5">
                                    <button type="button" onClick={() => handleExport('word')} className="px-2.5 py-1 text-xs bg-blue-500/15 text-blue-700 dark:text-blue-300 rounded-lg border border-blue-500/30">📄 Word</button>
                                    <button type="button" onClick={() => handleExport('pdf')} className="px-2.5 py-1 text-xs bg-red-500/15 text-red-700 dark:text-red-300 rounded-lg border border-red-500/30">📕 PDF</button>
                                    <button type="button" onClick={clearHistory} className="px-2.5 py-1 text-xs bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 rounded-lg">🗑️ 清除</button>
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* Translation Area: Split Dual-Window OR Unified List */}
            {layoutMode === 'split' ? (
                <div className="flex-1 min-h-0 px-3 sm:px-6 py-2.5 grid grid-cols-1 grid-rows-2 md:grid-rows-1 md:grid-cols-2 gap-2.5 sm:gap-3 z-10 overflow-hidden">
                    {/* Window A (Source/User Language — Bottom on Mobile, Left on PC/Tablet) */}
                    <LanguageWindowPane
                        flag={getLanguageFlag(sourceLang)}
                        langName={getLanguageName(sourceLang)}
                        items={paneAItems}
                        partialItem={partialPaneA}
                        fontSizeClass={fontSizeClass}
                        scrollRef={paneARef}
                        onSpeak={(txt, code) => { window.speechSynthesis?.cancel(); void speakText(txt, code); }}
                        onCopy={copyToClipboard}
                        accentTone="blue"
                        containerClassName="order-2 md:order-1"
                    />

                    {/* Window B (Target/Opponent Language — Top on Mobile with 180° Face-to-Face Flip, Right on PC/Tablet) */}
                    <LanguageWindowPane
                        flag={getLanguageFlag(targetLang)}
                        langName={getLanguageName(targetLang)}
                        items={paneBItems}
                        partialItem={partialPaneB}
                        fontSizeClass={fontSizeClass}
                        scrollRef={paneBRef}
                        onSpeak={(txt, code) => { window.speechSynthesis?.cancel(); void speakText(txt, code); }}
                        onCopy={copyToClipboard}
                        accentTone="emerald"
                        isFlipped={isOpponentFlipped}
                        containerClassName="order-1 md:order-2"
                    />
                </div>
            ) : (
            <div ref={historyContainerRef} className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-3 custom-scrollbar z-10">
                {history.length === 0 && !partialInput && !partialOutput ? (
                    <div className="flex flex-col items-center justify-center h-full text-zinc-600 dark:text-zinc-300 gap-4">
                        <svg className="w-16 h-16 text-zinc-400 dark:text-zinc-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.25} d="M3 5h12M9 3v2m1.048 9.5A18.022 18.022 0 016.412 9m6.088 9h7M11 21l5-10 5 10M12.751 5C11.783 10.77 8.07 15.61 3 18.129" /></svg>
                        <p className="text-sm font-medium text-content">點擊下方麥克風開始{isBidirectional ? '雙向自動語音互譯' : '即時語音翻譯'}</p>
                        <p className="text-xs text-zinc-600 dark:text-zinc-400 text-center max-w-sm leading-relaxed">
                            {isBidirectional
                                ? `已啟用雙向模式：講 ${getLanguageName(sourceLang)} 會翻成 ${getLanguageName(targetLang)}，講 ${getLanguageName(targetLang)} 會自動翻回 ${getLanguageName(sourceLang)}`
                                : '使用 Gemini AI 即時口譯，說話即翻譯'}
                        </p>
                        <div className="flex flex-wrap gap-2 justify-center mt-2">
                            <span className="text-xs bg-surface border border-zinc-300 dark:border-zinc-700/70 px-3 py-1 rounded-full text-zinc-700 dark:text-zinc-300">🎙️ 語音輸入</span>
                            <span className="text-xs bg-surface border border-zinc-300 dark:border-zinc-700/70 px-3 py-1 rounded-full text-zinc-700 dark:text-zinc-300">🔊 AI 語音輸出</span>
                            <span className="text-xs bg-surface border border-zinc-300 dark:border-zinc-700/70 px-3 py-1 rounded-full text-zinc-700 dark:text-zinc-300">📝 即時文字顯示</span>
                        </div>
                    </div>
                ) : (
                    <>
                        {history.map((entry) => (
                            <div key={entry.id} className="bg-surface/90 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden backdrop-blur-sm animate-fade-in-up shadow-sm">
                                {/* Source */}
                                <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800/70">
                                    <div className="flex items-center justify-between mb-1.5">
                                        <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-400">{entry.sourceLang}</span>
                                        <div className="flex items-center gap-1">
                                            <button onClick={() => replayTTS(entry, 'source')} className="text-zinc-600 dark:text-zinc-400 hover:text-content transition-colors p-1 rounded" title="朗讀原文" aria-label="朗讀原文">
                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.536 8.464a5 5 0 010 7.072M17.95 6.05a8 8 0 010 11.9M6.5 8.8l4.14-3.45a.75.75 0 011.36.45v12.4a.75.75 0 01-1.36.45L6.5 15.2H4a1 1 0 01-1-1v-4.4a1 1 0 011-1h2.5z" /></svg>
                                            </button>
                                            <button onClick={() => copyToClipboard(entry.source)} className="text-zinc-600 dark:text-zinc-400 hover:text-content transition-colors p-1 rounded" title="複製原文" aria-label="複製原文">
                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
                                            </button>
                                        </div>
                                    </div>
                                    <p className={`text-content ${fontSizeClass}`}>{entry.source}</p>
                                </div>
                                {/* Translated */}
                                <div className="px-4 py-3 bg-emerald-500/10 dark:bg-emerald-500/5">
                                    <div className="flex items-center justify-between mb-1.5">
                                        <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">{entry.targetLang}</span>
                                        <div className="flex items-center gap-1">
                                            <button onClick={() => replayTTS(entry, 'target')} className="text-zinc-600 dark:text-zinc-400 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors p-1 rounded" title="朗讀翻譯" aria-label="朗讀翻譯">
                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.536 8.464a5 5 0 010 7.072M17.95 6.05a8 8 0 010 11.9M6.5 8.8l4.14-3.45a.75.75 0 011.36.45v12.4a.75.75 0 01-1.36.45L6.5 15.2H4a1 1 0 01-1-1v-4.4a1 1 0 011-1h2.5z" /></svg>
                                            </button>
                                            <button onClick={() => copyToClipboard(entry.translated)} className="text-zinc-600 dark:text-zinc-400 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors p-1 rounded" title="複製翻譯" aria-label="複製翻譯">
                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
                                            </button>
                                        </div>
                                    </div>
                                    <p className={`text-emerald-950 dark:text-emerald-100 font-medium ${fontSizeClass}`}>{entry.translated}</p>
                                </div>
                            </div>
                        ))}

                        {/* Partial Transcription (Real-time) */}
                        {(partialInput || partialOutput) && (
                            <div className="bg-surface/90 border border-emerald-500/40 rounded-2xl overflow-hidden backdrop-blur-sm animate-fade-in-up shadow-[0_0_15px_rgba(16,185,129,0.12)]">
                                {partialInput && (
                                    <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800/70">
                                        <div className="flex items-center gap-2 mb-1.5">
                                            <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></div>
                                            <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                                                {isBidirectional ? `${getLanguageName(sourceLang)} / ${getLanguageName(targetLang)} (自動辨識中...)` : `${getLanguageName(sourceLang)} (辨識中...)`}
                                            </span>
                                        </div>
                                        <p className={`text-content italic ${fontSizeClass}`}>
                                            {formatTextForLanguage(
                                                partialInput,
                                                isBidirectional
                                                    ? inferLangPairOrder(partialInput, sourceLang, targetLang).sourceCode
                                                    : sourceLang
                                            )}
                                        </p>
                                    </div>
                                )}
                                {partialOutput && (
                                    <div className="px-4 py-3 bg-emerald-500/10 dark:bg-emerald-500/5">
                                        <div className="flex items-center gap-2 mb-1.5">
                                            <div className="flex gap-0.5">
                                                <div className="w-1 h-3 bg-emerald-500 rounded-full animate-pulse" style={{animationDelay: '0ms'}}></div>
                                                <div className="w-1 h-4 bg-emerald-500 rounded-full animate-pulse" style={{animationDelay: '150ms'}}></div>
                                                <div className="w-1 h-3 bg-emerald-500 rounded-full animate-pulse" style={{animationDelay: '300ms'}}></div>
                                            </div>
                                            <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                                                {isBidirectional ? `${getLanguageName(sourceLang)} ⇄ ${getLanguageName(targetLang)} (雙向翻譯中...)` : `${getLanguageName(targetLang)} (翻譯中...)`}
                                            </span>
                                        </div>
                                        <p className={`text-emerald-950 dark:text-emerald-100 font-medium italic ${fontSizeClass}`}>
                                            {formatTextForLanguage(
                                                partialOutput,
                                                isBidirectional
                                                    ? inferLangPairOrder(partialOutput, targetLang, sourceLang).sourceCode
                                                    : targetLang
                                            )}
                                        </p>
                                    </div>
                                )}
                            </div>
                        )}
                    </>
                )}
            </div>
            )}

            {/* Error */}
            {error && (
                <div role="alert" className="mx-4 sm:mx-6 mb-2 p-3 bg-red-500/15 border border-red-500/35 rounded-xl text-red-700 dark:text-red-300 text-xs z-10">
                    {error}
                </div>
            )}

            {/* Bottom Control Bar: Clean single-row focus during live voice */}
            <form onSubmit={handleTextSubmit} className="shrink-0 px-3 sm:px-6 py-2.5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:py-3 border-t border-zinc-200 dark:border-zinc-800/70 z-10 bg-surface/90 backdrop-blur-md space-y-2">
                {isConnected ? (
                    <>
                        <MicWaveformBar
                            analyser={micAnalyser}
                            isActive={isConnected}
                            micPassingRef={micPassingRef}
                            accent="emerald"
                            compact
                        />
                        {showLiveTextInput && (
                            <div className="relative flex items-center animate-fade-in-up">
                                <input
                                    type="text"
                                    value={inputText}
                                    onChange={(e) => setInputText(e.target.value)}
                                    placeholder="輸入文字翻譯..."
                                    disabled={isTranslating}
                                    className="w-full bg-background dark:bg-zinc-900 border border-emerald-500/40 rounded-xl pl-3.5 pr-11 py-2 focus:outline-none focus:border-emerald-500 text-sm text-content placeholder:text-zinc-500 dark:placeholder:text-zinc-400"
                                />
                                <button
                                    type="submit"
                                    disabled={!inputText.trim() || isTranslating}
                                    aria-label="傳送翻譯文字"
                                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 bg-emerald-600 text-white rounded-lg hover:bg-emerald-500 disabled:opacity-40"
                                >
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" /></svg>
                                </button>
                            </div>
                        )}
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                                <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse shrink-0" />
                                <span className="text-xs sm:text-sm font-medium text-emerald-800 dark:text-emerald-300 truncate">
                                    {isBidirectional ? '雙向互譯收音中' : '即時翻譯收音中'}
                                </span>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                                <button
                                    type="button"
                                    onClick={() => setShowLiveTextInput((v) => !v)}
                                    className={`px-2.5 py-2 rounded-xl text-xs font-medium border transition-colors whitespace-nowrap ${
                                        showLiveTextInput
                                            ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-800 dark:text-emerald-200'
                                            : 'bg-background dark:bg-zinc-800 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300'
                                    }`}
                                    title="顯示或隱藏文字輸入框"
                                    aria-label="切換文字輸入框"
                                >
                                    ⌨️ 文字
                                </button>
                                <button
                                    type="button"
                                    onClick={disconnectLive}
                                    className="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-red-600 hover:bg-red-500 text-white shadow-sm transition-colors whitespace-nowrap"
                                >
                                    ⏹ 結束翻譯
                                </button>
                            </div>
                        </div>
                    </>
                ) : (
                    <div className="relative flex items-center gap-2">
                        <button
                            type="button"
                            onClick={toggleConnection}
                            disabled={isTranslating || isConnecting}
                            aria-label={isConnecting ? '正在連線' : '開始語音翻譯'}
                            className={`px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-1.5 shrink-0 transition-all whitespace-nowrap shadow-sm ${
                                isConnecting
                                    ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/40'
                                    : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                            }`}
                        >
                            {isConnecting ? (
                                <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                            ) : (
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" /></svg>
                            )}
                            <span>{isConnecting ? '連線中...' : '語音翻譯'}</span>
                        </button>
                        <div className="relative flex-1 min-w-0">
                            <input
                                type="text"
                                value={inputText}
                                onChange={(e) => setInputText(e.target.value)}
                                placeholder="或輸入文字翻譯..."
                                disabled={isTranslating || isConnecting}
                                className="w-full bg-background dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-xl pl-3.5 pr-10 py-2.5 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 transition-all shadow-sm disabled:opacity-50 text-sm text-content placeholder:text-zinc-500 dark:placeholder:text-zinc-400"
                            />
                            <button
                                type="submit"
                                disabled={!inputText.trim() || isTranslating || isConnecting}
                                aria-label="傳送翻譯文字"
                                className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 bg-emerald-600 text-white rounded-lg hover:bg-emerald-500 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                                {isTranslating ? (
                                    <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                                ) : (
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" /></svg>
                                )}
                            </button>
                        </div>
                    </div>
                )}
            </form>
        </div>
    );
};

export default TranslatorView;
