import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useApp } from '../contexts/AppContext';
import { GoogleGenAI, Modality, LiveServerMessage } from '@google/genai';
import { createPcmBlob, base64ToBytes, decodeAudioData, downsampleBuffer } from '../utils/audioUtils';
import { parseApiKeys, getLiveModelCandidates } from '../utils/liveHelpers';
import { ConnectionState } from '../types';
import { downloadAsWord, downloadAsPDF } from '../utils/downloadUtils';
import { useWakeLock } from '../hooks/useWakeLock';
import { runWithGeminiFallback } from '../utils/geminiRetry';
import VoicePickerGrid from './VoicePickerGrid';
import { loadTranslatorVoice, saveTranslatorVoice } from '../utils/voices';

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
    roleTitle: string;
    langCode: string;
    items: PaneMessageItem[];
    partialItem: PaneMessageItem | null;
    fontSizeClass: string;
    scrollRef: React.RefObject<HTMLDivElement | null>;
    onSpeak: (text: string, langCode: string) => void;
    onCopy: (text: string) => void;
    accentTone: 'blue' | 'emerald';
    isFlipped?: boolean;
    onToggleFlip?: () => void;
    containerClassName?: string;
}

const LanguageWindowPane: React.FC<LanguageWindowPaneProps> = ({
    flag,
    langName,
    roleTitle,
    items,
    partialItem,
    fontSizeClass,
    scrollRef,
    onSpeak,
    onCopy,
    accentTone,
    isFlipped = false,
    onToggleFlip,
    containerClassName = '',
}) => {
    const headerAccent =
        accentTone === 'emerald'
            ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
            : 'border-blue-500/35 bg-blue-500/10 text-blue-800 dark:text-blue-300';

    return (
        <section
            aria-label={`${langName} 對話譯文視窗`}
            className={`flex flex-col min-h-0 rounded-2xl border border-zinc-300/80 dark:border-zinc-800 bg-surface/85 backdrop-blur-sm shadow-sm overflow-hidden transition-transform duration-300 ${
                isFlipped ? 'rotate-180' : ''
            } ${containerClassName}`}
        >
            {/* Window Header */}
            <div className={`shrink-0 px-3.5 py-2 border-b flex items-center justify-between gap-2 ${headerAccent}`}>
                <div className="flex items-center gap-2 min-w-0">
                    <span className="text-base leading-none">{flag}</span>
                    <span className="text-xs font-bold truncate">{langName}</span>
                    <span className="text-[11px] px-1.5 py-0.5 rounded bg-background/70 dark:bg-zinc-900/70 text-zinc-700 dark:text-zinc-300 shrink-0">
                        {roleTitle}
                    </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    {onToggleFlip && (
                        <button
                            type="button"
                            onClick={onToggleFlip}
                            className={`px-2 py-0.5 rounded-md text-[11px] font-medium border transition-colors ${
                                isFlipped
                                    ? 'bg-emerald-600 text-white border-emerald-600'
                                    : 'bg-background/80 dark:bg-zinc-900/80 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:border-emerald-500'
                            }`}
                            title="180° 旋轉此視窗以便面對面溝通"
                        >
                            🔄 {isFlipped ? '已翻轉' : '面對面翻轉'}
                        </button>
                    )}
                </div>
            </div>

            {/* Scrollable Messages */}
            <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 space-y-2.5 custom-scrollbar">
                {items.length === 0 && !partialItem ? (
                    <div className="h-full flex flex-col items-center justify-center text-center px-3 py-4 text-zinc-500 dark:text-zinc-400">
                        <p className="text-xs font-medium">
                            {langName} 對話與譯文將顯示於此
                        </p>
                    </div>
                ) : (
                    <>
                        {items.map((item) => {
                            const isSelfOrigin = item.speakerOrigin === 'self';
                            return (
                                <div
                                    key={item.id}
                                    className={`rounded-xl px-3 py-2.5 border border-l-4 transition-all ${
                                        isSelfOrigin
                                            ? 'bg-blue-500/10 dark:bg-blue-500/10 border-zinc-200 dark:border-zinc-800 border-l-blue-500'
                                            : 'bg-emerald-500/10 dark:bg-emerald-500/10 border-zinc-200 dark:border-zinc-800 border-l-emerald-500'
                                    }`}
                                >
                                    <div className="flex items-center justify-between gap-2 mb-1">
                                        <span className={`text-[11px] font-semibold ${
                                            isSelfOrigin ? 'text-blue-700 dark:text-blue-300' : 'text-emerald-700 dark:text-emerald-300'
                                        }`}>
                                            {item.badge}
                                        </span>
                                        <div className="flex items-center gap-0.5">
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
                                    <p className={`text-content font-medium break-words ${fontSizeClass}`}>
                                        {item.text}
                                    </p>
                                </div>
                            );
                        })}

                        {partialItem && (
                            <div className="rounded-xl px-3 py-2.5 border border-emerald-500/45 bg-emerald-500/10 animate-pulse">
                                <div className="flex items-center gap-1.5 mb-1">
                                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                                    <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                                        {partialItem.badge}
                                    </span>
                                </div>
                                <p className={`text-content italic break-words ${fontSizeClass}`}>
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

    // Partial transcription display
    const [partialInput, setPartialInput] = useState('');
    const [partialOutput, setPartialOutput] = useState('');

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
            const utterance = new SpeechSynthesisUtterance(text);
            utterance.lang = langCode;
            utterance.rate = 0.92;
            const voices = window.speechSynthesis.getVoices();
            const langPrefix = langCode.split('-')[0];
            const candidates = voices
                .filter(v => v.lang === langCode || v.lang.startsWith(langPrefix))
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
                    badge: '我方說（原文）',
                    text: entry.source,
                    langCode: entry.sourceLangCode || sourceLang,
                });
                bItems.push({
                    id: `${entry.id}-b`,
                    speakerOrigin: 'self',
                    badge: '譯給對方',
                    text: entry.translated,
                    langCode: entry.targetLangCode || targetLang,
                });
            } else {
                aItems.push({
                    id: `${entry.id}-a`,
                    speakerOrigin: 'other',
                    badge: '對方說（譯文）',
                    text: entry.translated,
                    langCode: entry.targetLangCode || sourceLang,
                });
                bItems.push({
                    id: `${entry.id}-b`,
                    speakerOrigin: 'other',
                    badge: '對方說（原文）',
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
                        text: partialInput,
                        langCode: sourceLang,
                        isPartial: true,
                    };
                }
                if (partialOutput) {
                    pB = {
                        id: 'partial-b',
                        speakerOrigin: 'self',
                        badge: '即時翻譯中...',
                        text: partialOutput,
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
                        text: partialInput,
                        langCode: targetLang,
                        isPartial: true,
                    };
                }
                if (partialOutput) {
                    pA = {
                        id: 'partial-a',
                        speakerOrigin: 'other',
                        badge: '即時翻回中...',
                        text: partialOutput,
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

        if (isBidirectional) {
            return `你是一位專業的雙向即時口譯員（Bidirectional Live Interpreter）。

## 任務（雙向自動互譯）
對話雙方會在【語言 A：${srcName} (${srcHint})】與【語言 B：${tgtName} (${tgtHint})】之間進行溝通：
- 當你聽到說話者使用 **${srcName}** 時，立即精準翻譯並說出 **${tgtName} (${tgtHint})**。
- 當你聽到說話者使用 **${tgtName}** 時，立即精準翻譯並說出 **${srcName} (${srcHint})**。

## 絕對規則
1. **只回覆翻譯結果**。不要加任何解釋、評論、問候語或「這句的意思是...」。
2. **回覆只能使用對應的目標語言**，不可夾雜第三種語言；若翻譯成「中文（繁體）」，嚴格使用台灣繁體中文（正體字），嚴禁簡體中文。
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
2. **回覆必須完全使用 ${tgtName}**，不可夾雜其他語言；若目標語言為繁體中文，嚴格使用台灣繁體中文（正體字）。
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

            try {
                mediaStreamRef.current = await navigator.mediaDevices.getUserMedia({
                    audio: {
                        echoCancellation: true,
                        deviceId: settings.selectedMicrophoneId ? { ideal: settings.selectedMicrophoneId } : undefined
                    }
                });
            } catch {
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
                    systemInstruction: buildSystemPrompt(),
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
                                console.error('[TranslatorLive] Failed to capture session:', e);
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
                            console.warn(`[TranslatorLive] Closed (${modelName}). Code: ${e.code}, Reason: "${e.reason}"`);
                            activeRef.current = false;
                            try { sessionRef.current?.close?.(); } catch {}
                            sessionRef.current = null;

                            if (userStoppedRef.current) {
                                setConnectionState(ConnectionState.DISCONNECTED);
                                return;
                            }

                            if (!setupCompletedRef.current) {
                                if (mIdx + 1 < candidates.length) {
                                    console.warn(`[TranslatorLive] Setup failed (${e.reason || e.code}), trying fallback model: ${candidates[mIdx + 1]}`);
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
                                setError(`語音連線中斷：${e.reason} (Code ${e.code})`);
                            }
                            cleanupAudio();
                            releaseWakeLock();
                        },
                        onerror: (err: any) => {
                            const errMsg = err?.message || err?.toString() || 'Unknown error';
                            console.error(`[TranslatorLive] Error (${modelName}):`, errMsg);
                            if (!setupCompletedRef.current && (mIdx + 1 < candidates.length || kIdx + 1 < keys.length)) {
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

    const startAudioStreaming = useCallback((sessionPromise: Promise<any>, stream: MediaStream) => {
        if (!audioContextRef.current) return;

        sourceNodeRef.current = audioContextRef.current.createMediaStreamSource(stream);
        scriptProcessorRef.current = audioContextRef.current.createScriptProcessor(4096, 1, 1);

        scriptProcessorRef.current.onaudioprocess = (e) => {
            if (!activeRef.current) return;

            const inputData = e.inputBuffer.getChannelData(0);
            const inputSampleRate = audioContextRef.current?.sampleRate || 16000;
            const downsampledData = downsampleBuffer(inputData, inputSampleRate, 16000);

            // Suppress microphone transmission while AI audio is playing (+ brief speaker reverb cooldown)
            // so open-speaker bidirectional mode will not translate its own spoken output
            const isSuppressingEcho = modelSpeakingRef.current || Date.now() < micCooldownUntilRef.current;

            let processedData = downsampledData;
            if (isSuppressingEcho) {
                processedData = new Float32Array(downsampledData.length);
            } else {
                // Noise gate
                let sum = 0;
                for (let i = 0; i < downsampledData.length; i++) {
                    sum += downsampledData[i] * downsampledData[i];
                }
                const rms = Math.sqrt(sum / downsampledData.length);
                const threshold = settings.noiseThreshold ?? 0.002;

                if (rms < threshold) {
                    processedData = new Float32Array(downsampledData.length);
                }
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

                const entry: TranslationEntry = {
                    id: Date.now().toString(),
                    source: inputText || '...',
                    translated: outputText || '(翻譯中...)',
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
        const base64Audio = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
        if (base64Audio && audioContextRef.current) {
            const ctx = audioContextRef.current;
            nextStartTimeRef.current = Math.max(nextStartTimeRef.current, ctx.currentTime);
            modelSpeakingRef.current = true;

            const audioBytes = base64ToBytes(base64Audio);
            decodeAudioData(audioBytes, ctx, 24000, 1).then(audioBuffer => {
                if (!activeRef.current) return;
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
                source.start(nextStartTimeRef.current);
                nextStartTimeRef.current += audioBuffer.duration;
                audioSourcesRef.current.add(source);
            });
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
        micCooldownUntilRef.current = 0;
    }, []);

    const disconnectLive = useCallback(() => {
        userStoppedRef.current = true;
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

        const prompt = `You are a professional translator.\n\n## CRITICAL RULE:\nYou MUST translate into ${tgtName} (${tgtHint}).\nDo NOT translate into any other language.\nThe output MUST be written entirely in ${tgtName}.${resolvedPair.targetCode === 'zh-TW' ? ' Strictly use Traditional Chinese (繁體中文／台灣正體字), never Simplified Chinese.' : ''}\n\n## Task:\nTranslate the following text from ${srcName} into ${tgtName}.\n\n## Rules:\n- Output ONLY the translated text in ${tgtName}, nothing else.\n- Do NOT add any explanations, notes, or annotations.\n- Maintain the original tone and formality.\n\n## Text to translate:\n${text}`;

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

        const entry: TranslationEntry = {
            id: Date.now().toString(),
            source: text,
            translated,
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

            {/* Header */}
            <div className="shrink-0 px-4 sm:px-6 py-3 border-b border-zinc-200 dark:border-zinc-800/70 z-10 bg-surface/85 backdrop-blur-md">
                <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-3">
                        <div className={`p-2 rounded-xl ${isConnected ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-400' : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'}`}>
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5h12M9 3v2m1.048 9.5A18.022 18.022 0 016.412 9m6.088 9h7M11 21l5-10 5 10M12.751 5C11.783 10.77 8.07 15.61 3 18.129" /></svg>
                        </div>
                        <div>
                            <h2 className="text-base font-bold text-content">即時語音翻譯</h2>
                            <p className="text-xs text-zinc-600 dark:text-zinc-400">
                                {isConnected ? '🟢 即時翻譯中 — 請對著麥克風說話' :
                                 isConnecting ? '🟡 正在連線...' :
                                 '🎙️ Gemini AI 即時語音翻譯'}
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                        {/* Settings Toggle */}
                        <button
                            onClick={() => setShowSettings(!showSettings)}
                            className={`p-2 rounded-lg transition-colors ${showSettings ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300' : 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 hover:text-content'}`}
                            title="翻譯設定"
                            aria-label="翻譯設定"
                        >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                        </button>
                        {history.length > 0 && (
                            <>
                                <button onClick={() => handleExport('word')} className="px-2.5 py-1.5 text-xs bg-blue-500/15 text-blue-700 dark:text-blue-300 rounded-lg hover:bg-blue-500/25 transition-colors border border-blue-500/30" title="匯出 Word" aria-label="匯出 Word">📄</button>
                                <button onClick={() => handleExport('pdf')} className="px-2.5 py-1.5 text-xs bg-red-500/15 text-red-700 dark:text-red-300 rounded-lg hover:bg-red-500/25 transition-colors border border-red-500/30" title="匯出 PDF" aria-label="匯出 PDF">📕</button>
                                <button onClick={clearHistory} className="px-2.5 py-1.5 text-xs bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 rounded-lg hover:bg-zinc-300 dark:hover:bg-zinc-700 transition-colors" title="清除紀錄" aria-label="清除翻譯紀錄">🗑️</button>
                            </>
                        )}
                    </div>
                </div>

                {/* Settings Panel (Collapsible) */}
                {showSettings && (
                    <div className="mb-3 p-3.5 bg-background/85 border border-zinc-300 dark:border-zinc-700/70 rounded-xl space-y-3 animate-fade-in-up">
                        {/* Voice Selection */}
                        <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">🎙️ AI 語音角色 (30 種)</span>
                                <span className="text-xs text-emerald-700 dark:text-emerald-300 font-medium">目前：{selectedVoice}</span>
                            </div>
                            <VoicePickerGrid
                                selectedVoice={selectedVoice}
                                onSelect={handleSelectVoice}
                                accent="emerald"
                                columnsClass="grid-cols-2 sm:grid-cols-3"
                                maxHeightClass="max-h-48"
                            />
                        </div>
                        <p className="text-xs text-zinc-600 dark:text-zinc-400 pl-1">
                            ⚠️ 切換語音需重新連線才會生效（語音翻譯模式使用 AI 語音）
                        </p>

                        {/* TTS Mode (for text translation) */}
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">🔊 語音朗讀</span>
                                <span className="text-xs text-zinc-600 dark:text-zinc-400">(文字翻譯)</span>
                            </div>
                            <div className="flex gap-1.5">
                                {([
                                    { value: 'off' as TTSMode, label: '關閉', icon: '🔇' },
                                    { value: 'target' as TTSMode, label: '單向', icon: '🔈' },
                                    { value: 'both' as TTSMode, label: '雙向', icon: '🔊' },
                                ]).map(opt => (
                                    <button
                                        key={opt.value}
                                        onClick={() => setTtsMode(opt.value)}
                                        className={`px-2.5 py-1 text-xs rounded-lg border transition-all ${
                                            ttsMode === opt.value
                                                ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-800 dark:text-emerald-300 font-semibold'
                                                : 'bg-surface dark:bg-zinc-800 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:border-zinc-400'
                                        }`}
                                    >
                                        {opt.icon} {opt.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        {ttsMode !== 'off' && (
                            <p className="text-xs text-zinc-600 dark:text-zinc-400 pl-1">
                                {ttsMode === 'target' ? '📌 文字翻譯完成後自動朗讀目標語言' : '📌 文字翻譯完成後先朗讀原文，再朗讀譯文'}
                            </p>
                        )}
                    </div>
                )}

                {/* Direction Mode & Language Selector */}
                <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 flex-wrap">
                            {/* Direction Toggle */}
                            <div className="inline-flex rounded-lg bg-background/80 p-0.5 border border-zinc-300 dark:border-zinc-700/80">
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (!isBidirectional) {
                                            if (isConnected) disconnectLive();
                                            setIsBidirectional(true);
                                        }
                                    }}
                                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                                        isBidirectional
                                            ? 'bg-emerald-600 text-white shadow-sm'
                                            : 'text-zinc-600 dark:text-zinc-400 hover:text-content'
                                    }`}
                                >
                                    ⇄ 雙向自動互譯
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (isBidirectional) {
                                            if (isConnected) disconnectLive();
                                            setIsBidirectional(false);
                                        }
                                    }}
                                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                                        !isBidirectional
                                            ? 'bg-emerald-600 text-white shadow-sm'
                                            : 'text-zinc-600 dark:text-zinc-400 hover:text-content'
                                    }`}
                                >
                                    → 單向翻譯
                                </button>
                            </div>

                            {/* Split vs List Layout Toggle */}
                            <div className="inline-flex rounded-lg bg-background/80 p-0.5 border border-zinc-300 dark:border-zinc-700/80">
                                <button
                                    type="button"
                                    onClick={() => setLayoutMode('split')}
                                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                                        layoutMode === 'split'
                                            ? 'bg-blue-600 text-white shadow-sm'
                                            : 'text-zinc-600 dark:text-zinc-400 hover:text-content'
                                    }`}
                                >
                                    🪟 雙視窗
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setLayoutMode('list')}
                                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                                        layoutMode === 'list'
                                            ? 'bg-blue-600 text-white shadow-sm'
                                            : 'text-zinc-600 dark:text-zinc-400 hover:text-content'
                                    }`}
                                >
                                    📋 逐句對照
                                </button>
                            </div>
                        </div>

                        {/* Font Size + Quick Unflip Controls */}
                        <div className="flex items-center gap-1.5 flex-wrap">
                            {layoutMode === 'split' && isOpponentFlipped && (
                                <button
                                    type="button"
                                    onClick={() => setIsOpponentFlipped(false)}
                                    className="px-2 py-1 rounded-md text-[11px] font-medium bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 border border-emerald-500/40"
                                >
                                    🔄 取消翻轉
                                </button>
                            )}
                            <div className="inline-flex items-center rounded-lg bg-background/80 p-0.5 border border-zinc-300 dark:border-zinc-700/80" title="譯文字級大小">
                                {([
                                    { id: 'md' as TranslatorFontSize, label: '標準' },
                                    { id: 'lg' as TranslatorFontSize, label: '大字' },
                                    { id: 'xl' as TranslatorFontSize, label: '特大' },
                                ]).map((sz) => (
                                    <button
                                        key={sz.id}
                                        type="button"
                                        onClick={() => setFontSize(sz.id)}
                                        className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                                            fontSize === sz.id
                                                ? 'bg-zinc-800 text-white dark:bg-zinc-200 dark:text-zinc-900'
                                                : 'text-zinc-600 dark:text-zinc-400 hover:text-content'
                                        }`}
                                    >
                                        {sz.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    </div>

                    <div className="flex items-center gap-2 justify-center">
                        <select
                            value={sourceLang}
                            onChange={(e) => {
                                if (isConnected) disconnectLive();
                                setSourceLang(e.target.value);
                            }}
                            aria-label={isBidirectional ? '語言 A' : '來源語言'}
                            className="bg-background dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-xl px-3 py-2 text-sm text-content focus:outline-none focus:border-emerald-500 transition-colors flex-1 min-w-0"
                        >
                            {LANGUAGES.map(l => (
                                <option key={l.code} value={l.code}>{l.flag} {l.name}</option>
                            ))}
                        </select>

                        <button
                            type="button"
                            onClick={swapLanguages}
                            className="px-2.5 py-2 rounded-xl bg-zinc-200/80 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 text-emerald-700 dark:text-emerald-400 transition-all hover:scale-105 active:scale-95 border border-zinc-300 dark:border-zinc-700 shrink-0 text-sm font-bold"
                            title="交換語言位置"
                            aria-label="交換語言"
                        >
                            {isBidirectional ? '⇄' : (
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" /></svg>
                            )}
                        </button>

                        <select
                            value={targetLang}
                            onChange={(e) => {
                                if (isConnected) disconnectLive();
                                setTargetLang(e.target.value);
                            }}
                            aria-label={isBidirectional ? '語言 B' : '目標語言'}
                            className="bg-background dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-xl px-3 py-2 text-sm text-content focus:outline-none focus:border-emerald-500 transition-colors flex-1 min-w-0"
                        >
                            {LANGUAGES.map(l => (
                                <option key={l.code} value={l.code}>{l.flag} {l.name}</option>
                            ))}
                        </select>
                    </div>
                </div>
            </div>

            {/* Translation Area: Split Dual-Window OR Unified List */}
            {layoutMode === 'split' ? (
                <div className="flex-1 min-h-0 px-3 sm:px-6 py-3 grid grid-cols-1 grid-rows-2 md:grid-rows-1 md:grid-cols-2 gap-3 z-10 overflow-hidden">
                    {/* Window A (Source/User Language — Bottom on Mobile, Left on PC/Tablet) */}
                    <LanguageWindowPane
                        flag={getLanguageFlag(sourceLang)}
                        langName={getLanguageName(sourceLang)}
                        roleTitle={isBidirectional ? '我方視窗' : '來源語言'}
                        langCode={sourceLang}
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
                        roleTitle={isBidirectional ? '對方視窗' : '目標語言'}
                        langCode={targetLang}
                        items={paneBItems}
                        partialItem={partialPaneB}
                        fontSizeClass={fontSizeClass}
                        scrollRef={paneBRef}
                        onSpeak={(txt, code) => { window.speechSynthesis?.cancel(); void speakText(txt, code); }}
                        onCopy={copyToClipboard}
                        accentTone="emerald"
                        isFlipped={isOpponentFlipped}
                        onToggleFlip={() => setIsOpponentFlipped((v) => !v)}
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
                                        <p className={`text-content italic ${fontSizeClass}`}>{partialInput}</p>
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
                                        <p className={`text-emerald-950 dark:text-emerald-100 font-medium italic ${fontSizeClass}`}>{partialOutput}</p>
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

            {/* Bottom Control Bar */}
            <form onSubmit={handleTextSubmit} className="shrink-0 px-4 sm:px-6 py-3 pb-8 md:py-3 border-t border-zinc-200 dark:border-zinc-800/70 z-10 bg-surface/90 backdrop-blur-md">
                {/* Status Bar when connected */}
                {isConnected && (
                    <div className="mb-2 flex items-center justify-between bg-emerald-500/15 border border-emerald-500/35 rounded-xl px-3 py-1.5">
                        <div className="flex items-center gap-2 min-w-0">
                            <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse shrink-0"></div>
                            <span className="text-xs font-medium text-emerald-800 dark:text-emerald-300 truncate">
                                {isBidirectional
                                    ? `雙向自動互譯中 · ${getLanguageName(sourceLang)} ⇄ ${getLanguageName(targetLang)}（防回音開啟）`
                                    : `即時語音翻譯中 · ${getLanguageName(sourceLang)} → ${getLanguageName(targetLang)}`}
                            </span>
                        </div>
                        <button
                            type="button"
                            onClick={disconnectLive}
                            className="text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:text-red-600 dark:hover:text-red-400 transition-colors px-2.5 py-0.5 rounded-md bg-surface dark:bg-zinc-800/70 border border-zinc-300 dark:border-zinc-700"
                        >
                            停止
                        </button>
                    </div>
                )}
                <div className="relative flex items-center">
                    {/* Mic / Live Toggle Button */}
                    <button
                        type="button"
                        onClick={toggleConnection}
                        disabled={isTranslating}
                        aria-label={isConnected ? '停止語音翻譯' : '開始語音翻譯'}
                        className={`absolute left-3 top-1/2 -translate-y-1/2 p-1.5 rounded-full transition-all z-10 ${
                            isConnected
                                ? 'text-red-500 hover:bg-red-500/10 animate-pulse'
                                : isConnecting
                                    ? 'text-amber-500 animate-pulse'
                                    : 'text-zinc-600 dark:text-zinc-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-800'
                        }`}
                        title={isConnected ? '停止語音翻譯' : '開始語音翻譯'}
                    >
                        {isConnecting ? (
                            <svg className="animate-spin w-5 h-5" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                        ) : isConnected ? (
                            <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 2.34 9 4v6c0 1.66 1.34 3 3 3z" /><path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" /></svg>
                        ) : (
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" /></svg>
                        )}
                    </button>
                    <input
                        type="text"
                        value={inputText}
                        onChange={(e) => setInputText(e.target.value)}
                        placeholder={isConnected ? '語音翻譯中，也可輸入文字...' : isConnecting ? '正在連線...' : '輸入文字翻譯，或按左側🎙️語音翻譯'}
                        disabled={isTranslating || isConnecting}
                        className={`w-full bg-background dark:bg-zinc-900 border ${isConnected ? 'border-emerald-500/50 shadow-[0_0_10px_rgba(16,185,129,0.2)]' : 'border-zinc-300 dark:border-zinc-700'} rounded-xl pl-12 pr-12 py-3 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 transition-all shadow-sm disabled:opacity-50 text-sm text-content placeholder:text-zinc-500 dark:placeholder:text-zinc-400`}
                    />
                    <button
                        type="submit"
                        disabled={!inputText.trim() || isTranslating || isConnecting}
                        aria-label="傳送翻譯文字"
                        className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 bg-emerald-600 text-white rounded-lg hover:bg-emerald-500 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        {isTranslating ? (
                            <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                        ) : (
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" /></svg>
                        )}
                    </button>
                </div>
            </form>
        </div>
    );
};

export default TranslatorView;
