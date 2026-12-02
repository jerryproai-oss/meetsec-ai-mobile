import React, { useEffect, useRef, useState, useLayoutEffect } from 'react';
import { useLive } from '../hooks/useLive';
import { useApp } from '../contexts/AppContext';
import { Message } from '../types';

const isImeComposing = (e: React.KeyboardEvent): boolean =>
    e.nativeEvent.isComposing || e.keyCode === 229;

// ============================================================================
// COMPONENT: Transcript Line
// ============================================================================
interface TranscriptLineProps {
    rawLine: string;
    onPlayAudio: (seconds: number) => void;
    onStopAudio: () => void;
    onRenameSpeaker: (oldName: string, newName: string) => void;
    onUpdateLine: (newLine: string) => void;
    contentTextSize: string;
    isPlaying: boolean;
}

const TranscriptLine: React.FC<TranscriptLineProps> = ({
    rawLine,
    onPlayAudio,
    onStopAudio,
    onRenameSpeaker,
    onUpdateLine,
    contentTextSize,
    isPlaying
}) => {
    const [isEditingContent, setIsEditingContent] = useState(false);
    const [editContentValue, setEditContentValue] = useState(rawLine);

    const [isRenamingSpeaker, setIsRenamingSpeaker] = useState(false);
    const [renameSpeakerValue, setRenameSpeakerValue] = useState("");

    // Regex to parse: [00:12] Speaker: Content
    const parseRegex = /^(\[?\d{1,2}:\d{2}\]?)?\s*([^:：\n]+[:：])?\s*(.+)?$/;
    const match = rawLine.match(parseRegex);

    const timestampStr = match?.[1] || "";
    const speakerStr = match?.[2] || "";
    const contentStr = match?.[3] || "";

    // Remove colon for display/editing
    const speakerNameRaw = speakerStr.replace(/[:：]\s*$/, "").trim();

    useEffect(() => {
        if (isRenamingSpeaker) {
            setRenameSpeakerValue(speakerNameRaw);
        }
    }, [isRenamingSpeaker, speakerNameRaw]);

    const handleTimestampClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (isPlaying) {
            onStopAudio();
        } else if (timestampStr) {
            const cleanTs = timestampStr.replace(/[\[\]]/g, "");
            const timeParts = cleanTs.split(':');
            if (timeParts.length === 2) {
                const seconds = parseInt(timeParts[0]) * 60 + parseInt(timeParts[1]);
                onPlayAudio(seconds);
            }
        }
    };

    const handleContentSave = () => {
        setIsEditingContent(false);
        if (editContentValue.trim() !== rawLine) {
            onUpdateLine(editContentValue);
        }
    };

    const handleSpeakerRenameSave = () => {
        setIsRenamingSpeaker(false);
        const newName = renameSpeakerValue.trim();
        if (newName && newName !== speakerNameRaw) {
            onRenameSpeaker(speakerNameRaw, newName);
        }
    };

    if (isEditingContent) {
        return (
            <div className="py-1">
                <input
                    type="text"
                    value={editContentValue}
                    onChange={(e) => setEditContentValue(e.target.value)}
                    onBlur={handleContentSave}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                            if (isImeComposing(e)) return;
                            e.preventDefault();
                            handleContentSave();
                        }
                    }}
                    autoFocus
                    className="w-full bg-zinc-900 border border-blue-500 rounded px-2 py-1 text-zinc-100 font-mono text-sm outline-none"
                />
            </div>
        );
    }

    return (
        <div className={`group/line flex items-baseline hover:bg-white/5 rounded px-1 -mx-1 py-0.5 transition-colors leading-relaxed ${contentTextSize} ${isPlaying ? 'bg-blue-500/10' : ''}`}>

            {/* 1. Timestamp Button (Toggle Play/Stop) */}
            {timestampStr && (
                <button
                    onClick={handleTimestampClick}
                    className={`shrink-0 text-[0.8em] font-mono rounded px-1 mr-2 select-none cursor-pointer flex items-center gap-1 transition-colors ${isPlaying ? 'text-red-400 hover:text-red-300' : 'text-blue-400 hover:text-blue-300'}`}
                    title={isPlaying ? "停止播放" : "播放此段落"}
                >
                    {isPlaying ? (
                        <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24"><path d="M6 6h12v12H6z" /></svg> // Stop Icon
                    ) : (
                        <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg> // Play Icon
                    )}
                    {timestampStr}
                </button>
            )}

            {/* 2. Speaker Label (Inline Rename) */}
            {speakerNameRaw && (
                isRenamingSpeaker ? (
                    <div className="flex items-center gap-1 shrink-0 mr-2 bg-surface border border-amber-500/50 rounded-md px-1.5 py-0.5">
                        <input
                            type="text"
                            value={renameSpeakerValue}
                            onChange={(e) => setRenameSpeakerValue(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    if (isImeComposing(e)) return;
                                    e.preventDefault();
                                    setIsRenamingSpeaker(false);
                                    const newName = renameSpeakerValue.trim();
                                    if (newName && newName !== speakerNameRaw) {
                                        const newLine = rawLine.replace(speakerNameRaw, newName);
                                        onUpdateLine(newLine);
                                    }
                                } else if (e.key === 'Escape') {
                                    setIsRenamingSpeaker(false);
                                }
                            }}
                            onClick={(e) => e.stopPropagation()}
                            autoFocus
                            className="font-bold text-amber-600 dark:text-amber-400 bg-transparent border-none text-sm outline-none w-20"
                        />
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                setIsRenamingSpeaker(false);
                                const newName = renameSpeakerValue.trim();
                                if (newName && newName !== speakerNameRaw) {
                                    const newLine = rawLine.replace(speakerNameRaw, newName);
                                    onUpdateLine(newLine);
                                }
                            }}
                            className="px-1.5 py-0.5 text-xs bg-zinc-200 dark:bg-zinc-800 text-content rounded border border-zinc-300 dark:border-zinc-700"
                            title="僅修改此行 (Single)"
                        >
                            單
                        </button>
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                setIsRenamingSpeaker(false);
                                const newName = renameSpeakerValue.trim();
                                if (newName && newName !== speakerNameRaw) {
                                    onRenameSpeaker(speakerNameRaw, newName);
                                }
                            }}
                            className="px-1.5 py-0.5 text-xs bg-zinc-200 dark:bg-zinc-800 text-content rounded border border-zinc-300 dark:border-zinc-700"
                            title="全部取代 (Batch)"
                        >
                            全
                        </button>
                    </div>
                ) : (
                    <span
                        className="shrink-0 font-bold text-amber-700 dark:text-amber-400 mr-2 cursor-pointer hover:bg-amber-500/15 px-1 rounded transition-colors select-none"
                        onClick={(e) => { e.stopPropagation(); setIsRenamingSpeaker(true); }}
                        title={`點擊修改 "${speakerNameRaw}" (將同步更新所有相同名稱)`}
                    >
                        {speakerNameRaw}:
                    </span>
                )
            )}

            {/* 3. Content Text (Editable) */}
            <span
                className="flex-1 cursor-text text-content hover:opacity-90 min-w-0 break-words whitespace-pre-wrap leading-relaxed"
                onClick={() => setIsEditingContent(true)}
                title="點擊修改此行文字"
            >
                {contentStr || (speakerNameRaw ? "" : rawLine.replace(/^\[?\d{1,2}:\d{2}\]?\s*/, ""))}
            </span>
        </div>
    );
};


// ============================================================================
// COMPONENT: Message Bubble
// ============================================================================
const MessageBubble: React.FC<{ msg: Message }> = ({ msg }) => {
    const { updateMessage, renameSpeaker, updateMessageSpeaker } = useLive();
    const { settings } = useApp();

    const [isEditingHeaderName, setIsEditingHeaderName] = useState(false);
    const [headerNameInput, setHeaderNameInput] = useState(msg.speaker || (msg.role === 'user' ? 'User / Audio' : 'AI'));

    // Audio Playback
    const [isPlaying, setIsPlaying] = useState(false);
    const audioRef = useRef<HTMLAudioElement | null>(null);

    const contentTextSize = {
        sm: 'text-sm',
        md: 'text-base',
        lg: 'text-lg',
        xl: 'text-xl'
    }[settings.contentFontSize] || 'text-base';

    const performRename = (oldName: string, newName: string) => {
        renameSpeaker(oldName, newName);
    };

    const handleHeaderRenameSave = () => {
        setIsEditingHeaderName(false);
        const currentName = msg.speaker || (msg.role === 'user' ? 'User / Audio' : 'AI');
        const newName = headerNameInput.trim();

        if (newName && newName !== currentName) {
            // Header rename also treats as batch rename for consistency
            renameSpeaker(currentName, newName);
        }
    };

    const togglePlayback = () => {
        if (!audioRef.current && msg.audioUrl) {
            audioRef.current = new Audio(msg.audioUrl);
            audioRef.current.onended = () => setIsPlaying(false);
        }
        if (audioRef.current) {
            if (isPlaying) {
                audioRef.current.pause();
                setIsPlaying(false);
            } else {
                audioRef.current.play();
                setIsPlaying(true);
            }
        }
    };

    const stopPlayback = () => {
        if (audioRef.current) {
            audioRef.current.pause();
            setIsPlaying(false);
        } else {
            // If audioRef isn't attached yet (e.g. rich transcript player), find it by ID
            const audioEl = document.getElementById(`audio-${msg.id}`) as HTMLAudioElement;
            if (audioEl) {
                audioEl.pause();
                // Since HTMLAudioElement controls its own state visually, we mostly update React state here
            }
        }
    };

    const seekAudio = (seconds: number) => {
        const audioEl = document.getElementById(`audio-${msg.id}`) as HTMLAudioElement;
        if (audioEl) {
            audioEl.currentTime = seconds;
            audioEl.play().catch(console.error);
        } else if (msg.audioUrl) {
            if (!audioRef.current) audioRef.current = new Audio(msg.audioUrl);
            audioRef.current.currentTime = seconds;
            audioRef.current.play();
            setIsPlaying(true);
        }
    };

    const handleLineUpdate = (index: number, newLine: string) => {
        const lines = msg.text.split('\n');
        lines[index] = newLine;
        const newText = lines.join('\n');
        updateMessage(msg.id, { text: newText });
    };

    const isRichTranscript = !!msg.audioUrl && !msg.isPartial && msg.text.length >= 50;

    return (
        <div className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div
                className={`max-w-[95%] lg:max-w-[85%] rounded-2xl px-4 py-3 shadow-sm transition-all duration-300 ${msg.role === 'user'
                    ? 'bg-blue-500/15 dark:bg-blue-600/20 border border-blue-500/30 text-content rounded-br-none'
                    : msg.role === 'system'
                        ? 'bg-zinc-100 dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-600 text-zinc-700 dark:text-zinc-300 w-full max-w-full text-center italic'
                        : 'bg-surface/90 dark:bg-zinc-800/80 border border-zinc-200 dark:border-zinc-700 text-content rounded-bl-none'
                    } ${msg.isPartial ? 'animate-pulse opacity-80' : ''} ${isPlaying ? 'ring-2 ring-green-500/50 bg-green-500/10' : ''}`}
            >
                {msg.role !== 'system' && (
                    <div className="flex flex-col gap-2 mb-2">

                        {/* Rich Audio Player (Sticky Header) */}
                        {isRichTranscript && (
                            <div className="sticky top-0 z-40 w-[calc(100%+2rem)] -mx-4 px-4 py-2.5 bg-surface/95 dark:bg-zinc-800/95 backdrop-blur-md border-b border-zinc-200 dark:border-zinc-700 mb-4 shadow-md -mt-3 rounded-t-xl">
                                <div className="flex items-center gap-2 mb-2 text-xs text-zinc-600 dark:text-zinc-300 justify-between flex-wrap">
                                    <div className="flex items-center gap-2 font-medium">
                                        <svg className="w-3.5 h-3.5 text-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" /></svg>
                                        原始音檔 (點擊時間戳記可跳轉/停止)
                                    </div>
                                    <span className="text-xs text-zinc-600 dark:text-zinc-400">
                                        提示: 點擊文字/名稱可直接修改
                                    </span>
                                </div>
                                <audio
                                    id={`audio-${msg.id}`}
                                    controls
                                    src={msg.audioUrl}
                                    className="w-full h-8 block custom-audio-player"
                                    controlsList="nodownload"
                                    onPlay={() => setIsPlaying(true)}
                                    onPause={() => setIsPlaying(false)}
                                    onEnded={() => setIsPlaying(false)}
                                />
                            </div>
                        )}

                        {/* Header Row */}
                        <div className="flex items-center gap-2 group/header flex-wrap">
                            {isEditingHeaderName ? (
                                <div className="flex items-center gap-1 bg-surface border border-zinc-300 dark:border-zinc-600 rounded-md px-1.5 py-0.5">
                                    <input
                                        type="text"
                                        value={headerNameInput}
                                        onChange={(e) => setHeaderNameInput(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                                if (isImeComposing(e)) return;
                                                e.preventDefault();
                                                setIsEditingHeaderName(false);
                                                const newName = headerNameInput.trim();
                                                if (newName && newName !== (msg.speaker || '')) {
                                                    updateMessageSpeaker(msg.id, newName);
                                                }
                                            } else if (e.key === 'Escape') {
                                                setIsEditingHeaderName(false);
                                            }
                                        }}
                                        autoFocus
                                        className="bg-transparent border-none text-xs text-content focus:outline-none w-24"
                                    />
                                    <div className="flex bg-zinc-200 dark:bg-zinc-800 rounded border border-zinc-300 dark:border-zinc-700 overflow-hidden shrink-0">
                                        <button
                                            onClick={() => {
                                                setIsEditingHeaderName(false);
                                                const newName = headerNameInput.trim();
                                                if (newName) updateMessageSpeaker(msg.id, newName);
                                            }}
                                            className="px-1.5 py-0.5 text-xs text-content hover:bg-zinc-300 dark:hover:bg-zinc-700 border-r border-zinc-300 dark:border-zinc-700 transition-colors"
                                            title="僅修改此則 (Single Edit)"
                                        >
                                            單筆
                                        </button>
                                        <button
                                            onClick={() => {
                                                setIsEditingHeaderName(false);
                                                const currentName = msg.speaker || (msg.role === 'user' ? 'User / Audio' : 'AI');
                                                const newName = headerNameInput.trim();
                                                if (newName && newName !== currentName) renameSpeaker(currentName, newName);
                                            }}
                                            className="px-1.5 py-0.5 text-xs text-content hover:bg-zinc-300 dark:hover:bg-zinc-700 transition-colors"
                                            title="全部取代 (Batch Rename)"
                                        >
                                            全部
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => setIsEditingHeaderName(true)}
                                    className={`flex items-center gap-2 cursor-pointer hover:bg-zinc-200/60 dark:hover:bg-white/5 rounded px-1.5 py-0.5 -ml-1 transition-colors ${msg.role === 'user' ? 'text-blue-700 dark:text-blue-400' : 'text-purple-700 dark:text-purple-400'
                                        }`}
                                    title="修改發言者"
                                >
                                    <span className="text-xs font-bold uppercase tracking-wider">
                                        {msg.speaker || (msg.role === 'user' ? 'User / Audio' : 'AI')}
                                    </span>
                                </button>
                            )}

                            <span className="text-xs text-zinc-600 dark:text-zinc-400 select-none">
                                {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>

                            {/* Small Playback for normal messages */}
                            {msg.audioUrl && !msg.isPartial && !isRichTranscript && (
                                <button
                                    onClick={togglePlayback}
                                    className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium transition-all border ${isPlaying
                                        ? 'bg-green-500/20 text-green-700 dark:text-green-300 border-green-500/50 hover:bg-green-500/30'
                                        : 'bg-zinc-200/70 dark:bg-zinc-700/40 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700 hover:bg-zinc-300 dark:hover:bg-zinc-700'
                                        }`}
                                >
                                    {isPlaying ? (
                                        <span className="flex items-center gap-1">
                                            <span className="animate-pulse bg-green-500 w-1.5 h-1.5 rounded-full"></span> 停止
                                        </span>
                                    ) : (
                                        <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
                                    )}
                                </button>
                            )}
                        </div>
                    </div>
                )}

                <div className={`relative ${contentTextSize}`}>
                    {isRichTranscript ? (
                        <div className="flex flex-col gap-0.5">
                            {msg.text.split('\n').map((line, i) => (
                                <TranscriptLine
                                    key={i}
                                    rawLine={line}
                                    onPlayAudio={seekAudio}
                                    onStopAudio={stopPlayback}
                                    onRenameSpeaker={performRename}
                                    onUpdateLine={(newLine) => handleLineUpdate(i, newLine)}
                                    contentTextSize={contentTextSize}
                                    isPlaying={isPlaying}
                                />
                            ))}
                        </div>
                    ) : (
                        <div className="whitespace-pre-wrap leading-relaxed break-words">
                            {msg.role === 'system' && msg.text.includes('正在上傳並分析音檔') ? (
                                <div className="flex flex-col items-center gap-3 py-4">
                                    <div className="flex items-center gap-2 text-blue-400 font-medium">
                                        <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24">
                                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"></circle>
                                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                        </svg>
                                        <span>{msg.text}</span>
                                    </div>
                                    <div className="w-48 md:w-64 h-1.5 bg-zinc-700/50 rounded-full overflow-hidden relative">
                                        <div className="absolute top-0 left-0 h-full bg-blue-500 rounded-full w-full animate-pulse opacity-80"></div>
                                    </div>
                                    <span className="text-xs text-zinc-600 dark:text-zinc-400 tracking-wide mt-1">
                                        音檔上傳、轉錄與分段識別中，處理時間視檔案大小而定，請稍候...
                                    </span>
                                </div>
                            ) : (
                                msg.text
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}

const Transcript: React.FC = () => {
    const { messages } = useLive();
    const containerRef = useRef<HTMLDivElement>(null);
    const bottomRef = useRef<HTMLDivElement>(null);
    const [shouldAutoScroll, setShouldAutoScroll] = useState(true);

    const handleScroll = () => {
        const container = containerRef.current;
        if (!container) return;
        const { scrollTop, scrollHeight, clientHeight } = container;
        const isAtBottom = scrollHeight - scrollTop - clientHeight < 250;
        setShouldAutoScroll(isAtBottom);
    };

    useLayoutEffect(() => {
        if (shouldAutoScroll && bottomRef.current) {
            bottomRef.current.scrollIntoView({ behavior: 'auto', block: 'end' });
        }
    }, [messages, shouldAutoScroll]);

    return (
        <div
            ref={containerRef}
            onScroll={handleScroll}
            className="flex-1 overflow-y-auto p-4 pb-6 space-y-4 relative custom-scrollbar h-full"
        >
            {messages.length === 0 && (
                <div className="flex flex-col items-center justify-center h-full text-zinc-600 dark:text-zinc-400">
                    <svg className="w-16 h-16 mb-4 opacity-70" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.25} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
                    </svg>
                    <p className="text-sm font-medium">開始對話或上傳音檔...</p>
                </div>
            )}

            {messages.map((msg) => (
                <MessageBubble key={msg.id} msg={msg} />
            ))}
            <div ref={bottomRef} className="h-2 shrink-0" />

            {!shouldAutoScroll && messages.length > 0 && (
                <button
                    onClick={() => {
                        setShouldAutoScroll(true);
                        bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
                    }}
                    className="sticky bottom-4 left-1/2 -translate-x-1/2 bg-blue-600 text-white rounded-full p-2 shadow-lg hover:bg-blue-500 transition-all animate-bounce z-10"
                >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 14l-7 7m0 0l-7-7m7 7V3" /></svg>
                </button>
            )}
        </div>
    );
};

export default Transcript;