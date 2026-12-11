import React, { useRef, useState, useEffect } from 'react';
import { useApp, THEME_PRESETS } from '../contexts/AppContext';
import { useLive } from '../hooks/useLive';
import { formatCountdown, useCookingGuard } from '../contexts/CookingGuardContext';
import { parseFileToText } from '../utils/fileParser';
import { testGeminiAllKeysConnection } from '../services/geminiLive';
import { testOpenRouterConnection, testCustomConnection } from '../services/analysisService';
import { testGeminiLiveConnection, parseApiKeys } from '../utils/liveHelpers';
import { KnowledgeProfile, ProfileDocument, ThemePreset, LLMProvider, AppSettings } from '../types';
import { getActiveMicOwners } from '../utils/micCoordinator';

import UserManual from './UserManual';

const Sidebar: React.FC = () => {

    const ApiKeyInput: React.FC<{ value: string, onChange: (val: string) => void, placeholder?: string, showGeminiKeyCount?: boolean }> = ({ value, onChange, placeholder, showGeminiKeyCount }) => {
        const [isVisible, setIsVisible] = useState(false);
        const parsedKeys = showGeminiKeyCount ? parseApiKeys(value) : [];

        const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
            if (!showGeminiKeyCount) return;
            const pasted = e.clipboardData?.getData('text');
            if (!pasted || !/[\r\n]/.test(pasted)) return;
            // Preserve multi-line API key lists by converting newlines into commas before <input> strips them
            e.preventDefault();
            const normalized = parseApiKeys(pasted).join(', ');
            const inputEl = e.currentTarget;
            const start = inputEl.selectionStart ?? value.length;
            const end = inputEl.selectionEnd ?? value.length;
            const prefix = value.slice(0, start);
            const suffix = value.slice(end);
            const sepBefore = prefix.trim() && !/[,;\s]$/.test(prefix) ? ', ' : '';
            const sepAfter = suffix.trim() && !/^[,;\s]/.test(suffix) ? ', ' : '';
            onChange(`${prefix}${sepBefore}${normalized}${sepAfter}${suffix}`);
        };

        return (
            <div className="space-y-1">
                <div className="relative group/input">
                    <input
                        type={isVisible ? "text" : "password"}
                        value={value}
                        onChange={(e) => onChange(e.target.value)}
                        onPaste={handlePaste}
                        className="w-full bg-background dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-lg p-2 pr-16 text-sm text-content focus:border-primary outline-none transition-all placeholder:text-zinc-500 dark:placeholder:text-zinc-500"
                        placeholder={placeholder}
                    />
                    <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5 bg-surface/90 dark:bg-zinc-900/80 px-1 rounded-md backdrop-blur-sm opacity-75 group-hover/input:opacity-100 transition-opacity">
                        <button
                            onClick={() => setIsVisible(!isVisible)}
                            className="p-1.5 text-zinc-600 dark:text-zinc-400 hover:text-content rounded-md hover:bg-zinc-200 dark:hover:bg-zinc-800 transition-colors"
                            title={isVisible ? "隱藏" : "顯示"}
                            aria-label={isVisible ? "隱藏金鑰" : "顯示金鑰"}
                        >
                            {isVisible ? (
                                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" /></svg>
                            ) : (
                                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" /></svg>
                            )}
                        </button>
                        {value && (
                            <button
                                onClick={() => onChange("")}
                                className="p-1.5 text-zinc-500 hover:text-red-400 rounded-md hover:bg-zinc-800 transition-colors"
                                title="清除"
                            >
                                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M6 18L18 6M6 6l12 12" /></svg>
                            </button>
                        )}
                    </div>
                </div>
                {showGeminiKeyCount && parsedKeys.length > 0 && (
                    <div className="text-[0.72em] text-zinc-400 leading-snug px-0.5">
                        <span className={parsedKeys.length > 1 ? 'text-emerald-400 font-medium' : 'text-zinc-400'}>
                            🔑 已辨識 {parsedKeys.length} 組 Key（{parsedKeys.map((k, i) => `#${i + 1} …${k.slice(-4)}`).join('、')}）
                        </span>
                        {parsedKeys.length > 1 && (
                            <span className="block text-zinc-500 mt-0.5">
                                遇 429 將依序自動輪替；註：需分屬不同 Google Cloud 專案才可獨立計算免費額度。
                            </span>
                        )}
                    </div>
                )}
            </div>
        );
    };

    const {
        history,
        deleteMeeting,
        settings,
        updateSettings,
        profiles,
        addProfile,
        updateProfile,
        deleteProfile,
        addDocumentToProfile,
        removeDocumentFromProfile,
        sidebarTab,
        setSidebarTab,
        isSidebarOpen,
        setSidebarOpen,
        viewMode,
        setViewMode
    } = useApp();

    const [isManualOpen, setIsManualOpen] = useState(false);

    // Updated hook usage for new file list
    const { temporaryFiles, addTemporaryFile, removeTemporaryFile, clearTemporaryFiles, isConnected } = useLive();
    const { isRunning: isCookingRunning, remainingSeconds: cookingRemainingSeconds } = useCookingGuard();
    const safeTemporaryFiles = temporaryFiles || []; // Safety fallback

    const contextFileInputRef = useRef<HTMLInputElement>(null);
    const profileFileInputRef = useRef<HTMLInputElement>(null);

    const [isParsing, setIsParsing] = useState(false);

    // Unused state for upload progress, kept for compatibility if needed later
    // const [uploadProgress, setUploadProgress] = useState(0);

    const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
    const [isCreatingProfile, setIsCreatingProfile] = useState(false);
    const [newProfileName, setNewProfileName] = useState("");

    const [isTesting, setIsTesting] = useState(false);
    const [testResult, setTestResult] = useState<{ success: boolean, message: string } | null>(null);
    const [isTestingLive, setIsTestingLive] = useState(false);
    const [liveTestResult, setLiveTestResult] = useState<{ success: boolean, workingModel?: string, message: string } | null>(null);

    const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);

    // Resizing Logic
    const [width, setWidth] = useState(settings.sidebarWidth || 320);
    const [isResizing, setIsResizing] = useState(false);
    const sidebarRef = useRef<HTMLDivElement>(null);
    const resizingRef = useRef(false);

    // MAX_FILE_SIZE constant inside logic
    const MAX_FILE_SIZE = 10 * 1024 * 1024;

    useEffect(() => {
        // Sync local width with settings on mount or if settings change externally
        if (settings.sidebarWidth) {
            setWidth(settings.sidebarWidth);
        }
    }, [settings.sidebarWidth]);

    useEffect(() => {
        const handleMouseMove = (e: MouseEvent) => {
            if (!resizingRef.current) return;
            // Limit width between 220px and 480px (and max 35% of viewport so center stage stays roomy)
            const maxAllowed = Math.min(480, Math.floor(window.innerWidth * 0.35));
            const newWidth = Math.max(220, Math.min(maxAllowed, e.clientX));
            setWidth(newWidth);
        };

        const handleMouseUp = () => {
            if (resizingRef.current) {
                resizingRef.current = false;
                setIsResizing(false);
                updateSettings({ sidebarWidth: width }); // Save final width
                document.body.style.cursor = 'default';
            }
        };

        if (isResizing) {
            document.addEventListener('mousemove', handleMouseMove);
            document.addEventListener('mouseup', handleMouseUp);
            document.body.style.cursor = 'col-resize';
        }

        return () => {
            document.removeEventListener('mousemove', handleMouseMove);
            document.removeEventListener('mouseup', handleMouseUp);
        };
    }, [isResizing, width, updateSettings]);

    const startResizing = (e: React.MouseEvent) => {
        e.preventDefault();
        resizingRef.current = true;
        setIsResizing(true);
    };

    useEffect(() => {
        const getDevices = async () => {
            if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
                return;
            }
            try {
                let devices = await navigator.mediaDevices.enumerateDevices();
                let inputs = devices.filter(d => d.kind === 'audioinput');
                const hasLabels = inputs.some(d => Boolean(d.label));
                // Only probe with getUserMedia when permission labels are still hidden AND no feature holds an active mic lease
                if (!hasLabels && getActiveMicOwners().length === 0) {
                    const tempStream = await navigator.mediaDevices.getUserMedia({ audio: true });
                    tempStream.getTracks().forEach((track) => track.stop());
                    devices = await navigator.mediaDevices.enumerateDevices();
                    inputs = devices.filter(d => d.kind === 'audioinput');
                }
                setAudioInputs(inputs);
            } catch (e) {
                console.error("Error fetching audio devices:", e);
            }
        };

        if (sidebarTab === 'settings') {
            getDevices();
            if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
                navigator.mediaDevices.addEventListener('devicechange', getDevices);
                return () => {
                    navigator.mediaDevices.removeEventListener('devicechange', getDevices);
                };
            }
        }
    }, [sidebarTab]);

    const handleProfileFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files || []) as File[];
        if (files.length === 0 || !editingProfileId) return;

        for (const file of files) {
            if (file.size > MAX_FILE_SIZE) {
                alert(`檔案 ${file.name} 過大(${(file.size / 1024 / 1024).toFixed(1)}MB)。請上傳小於 10MB 的檔案。`);
                continue;
            }

            processFile(file, (text) => {
                const newDoc: ProfileDocument = {
                    id: Date.now().toString() + '-' + Math.random().toString(36).substr(2, 5),
                    name: file.name,
                    content: text,
                    type: file.name.split('.').pop() || 'txt',
                    dateAdded: Date.now()
                };
                addDocumentToProfile(editingProfileId, newDoc);
            });
        }
        if (profileFileInputRef.current) profileFileInputRef.current.value = '';
    };


    const processFile = async (file: File, onSuccess: (text: string) => void) => {
        setIsParsing(true);
        // setUploadProgress(0);
        try {
            const text = await parseFileToText(file, (_progress) => { /* setUploadProgress(progress) */ });
            if (!text.trim()) {
                alert("檔案內容為空或無法讀取文字。");
                return;
            }
            onSuccess(text);
        } catch (error: any) {
            alert(`上傳失敗: ${error.message} `);
            console.error(error);
        } finally {
            setIsParsing(false);
            // setUploadProgress(0);
        }
    };

    const handleCreateProfile = () => {
        if (!newProfileName.trim()) return;
        const newProfile: KnowledgeProfile = {
            id: Date.now().toString(),
            name: newProfileName.trim(),
            description: "新建立的知識庫設定檔",
            documents: []
        };
        addProfile(newProfile);
        setNewProfileName("");
        setIsCreatingProfile(false);
        setEditingProfileId(newProfile.id);
    };

    const applyPreset = (key: ThemePreset) => {
        updateSettings({
            themePreset: key,
            themeMode: 'preset',
            customColors: { ...THEME_PRESETS[key].colors }
        });
    };

    const updateColor = (key: keyof AppSettings['customColors'], value: string) => {
        const currentColors = settings.customColors || THEME_PRESETS.ocean.colors;
        updateSettings({
            themeMode: 'custom',
            customColors: {
                ...currentColors,
                [key]: value
            }
        });
    };

    const handleSelectMode = (mode: 'meeting' | 'recording' | 'translator' | 'chat' | 'cooking') => {
        setViewMode(mode);
        if (typeof window !== 'undefined' && window.innerWidth < 1024) {
            setSidebarOpen(false);
        }
    };

    if (!isSidebarOpen) return null;

    // Ensure settings.customColors exists
    const colors = settings.customColors || THEME_PRESETS.ocean.colors;

    // --- NEW: Derive Active Tab for Mobile Hierarchy ---
    // If sidebarTab is 'profiles' or 'settings', we are in the "Settings" section.
    // Otherwise (or explicitly 'home'), we are in the "Home" section.
    const isSettingsTabActive = ['profiles', 'settings'].includes(sidebarTab);

    return (
        <>
            {/* Mobile & Tablet Backdrop */}
            <div
                className="lg:hidden fixed inset-0 z-40 bg-black/60 backdrop-blur-sm transition-opacity"
                onClick={() => setSidebarOpen(false)}
            />

            <div
                ref={sidebarRef}
                className={`
                    glass
                    fixed bottom-0 left-0 w-full h-[92dvh] rounded-t-2xl z-[200] transition-transform duration-300 transform translate-y-0
                    sm:top-0 sm:bottom-0 sm:h-full sm:w-[340px] sm:rounded-none sm:rounded-r-2xl
                    lg:relative lg:translate-y-0 lg:h-full lg:w-[var(--sidebar-w)] lg:rounded-none lg:border-r lg:border-zinc-200 dark:lg:border-white/10
                    flex flex-col shadow-[0_-10px_40px_rgba(0,0,0,0.35)] lg:shadow-none
                `}
                style={{ '--sidebar-w': `${width}px` } as React.CSSProperties}
            >


                {/* Desktop Drag Handle */}
                <div
                    className="hidden lg:block absolute right-0 top-0 w-1 h-full cursor-col-resize hover:bg-primary/50 z-50 transition-colors"
                    onMouseDown={startResizing}
                />

                {/* Mobile Drag Indicator */}
                <div className="sm:hidden w-full flex justify-center pt-3 pb-1 shrink-0" onClick={() => setSidebarOpen(false)}>
                    <div className="w-12 h-1.5 rounded-full bg-zinc-400/60 dark:bg-zinc-600/60"></div>
                </div>

                {/* Header */}
                <div className="p-4 pt-2 sm:pt-[max(1rem,env(safe-area-inset-top))] border-b border-zinc-200/80 dark:border-white/10 flex items-center justify-between shrink-0">
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-600 to-purple-600 flex items-center justify-center shadow-lg shadow-blue-500/20 ring-1 ring-white/15 shrink-0">
                            <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z" />
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 14a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M19 11a7 7 0 0 1-7 7m0 0a7 7 0 0 1-7-7m7 7v4m0 0H8m4 0h4" />
                            </svg>
                        </div>
                        <h1 className="font-bold text-xl tracking-tight text-content truncate flex-1">{settings.appName}</h1>
                    </div>
                    <button onClick={() => setSidebarOpen(false)} aria-label="收合側邊選單" title="收合側邊選單" className="p-1.5 text-zinc-600 dark:text-zinc-400 hover:text-content rounded-lg hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors">
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                    </button>
                </div>

                {/* --- NEW ARCHITECTURE: Flex Column Layout --- */}
                <div className="flex-1 flex flex-col min-h-0 overflow-hidden relative">

                    {/* Primary Navigation Tabs (Segmented Control) */}
                    <div className="px-4 pt-3 pb-2 shrink-0">
                        <div className="flex p-1 bg-zinc-200/75 dark:bg-black/25 rounded-xl border border-zinc-300/70 dark:border-white/10">
                            <button
                                onClick={() => setSidebarTab('home')}
                                className={`flex-1 py-2 text-sm font-semibold rounded-lg transition-all ${!isSettingsTabActive ? 'bg-surface text-content shadow-sm dark:bg-zinc-700 dark:text-white' : 'text-zinc-600 dark:text-zinc-300 hover:text-content'}`}
                            >
                                工作模式
                            </button>
                            <button
                                onClick={() => setSidebarTab('settings')}
                                className={`flex-1 py-2 text-sm font-semibold rounded-lg transition-all ${isSettingsTabActive ? 'bg-surface text-content shadow-sm dark:bg-zinc-700 dark:text-white' : 'text-zinc-600 dark:text-zinc-300 hover:text-content'}`}
                            >
                                功能設定
                            </button>
                        </div>
                    </div>

                    {/* Scrollable Content Area */}
                    <div className="flex-1 overflow-y-auto p-4 pt-2 pb-32 space-y-4 custom-scrollbar min-h-0 overscroll-contain touch-pan-y relative px-4">

                        {/* TAB 1: 工作模式 (HOME) */}
                        {!isSettingsTabActive && (
                            <div className="space-y-3 animate-fade-in-right">
                                <label className="text-xs font-bold text-zinc-600 dark:text-zinc-400 uppercase tracking-wider px-1 block">選擇模式</label>
                                <button
                                    onClick={() => handleSelectMode('meeting')}
                                    className={`group w-full flex items-center gap-3.5 p-3.5 rounded-2xl transition-all border ${viewMode === 'meeting' ? 'bg-blue-600/15 border-blue-500/50 relative overflow-hidden' : 'bg-zinc-100/75 dark:bg-white/5 border-zinc-200 dark:border-white/10 hover:bg-zinc-200/70 dark:hover:bg-white/10'}`}
                                >
                                    {viewMode === 'meeting' && <div className="absolute inset-0 bg-gradient-to-r from-blue-600/10 to-transparent pointer-events-none" />}
                                    <div className={`p-3 rounded-xl shrink-0 ${viewMode === 'meeting' ? 'bg-blue-500 text-white shadow-lg shadow-blue-500/30' : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 group-hover:text-content'}`}>
                                        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" /></svg>
                                    </div>
                                    <div className="flex flex-col items-start gap-1 min-w-0">
                                        <span className="text-base font-bold text-content">會議助手 AI</span>
                                        <span className="text-xs text-zinc-600 dark:text-zinc-400 text-left leading-snug">即時轉錄、AI 對話與重點摘要</span>
                                    </div>
                                    {viewMode === 'meeting' && <div className="ml-auto w-2 h-2 rounded-full bg-blue-500 shadow-md shrink-0"></div>}
                                </button>

                                <button
                                    onClick={() => handleSelectMode('recording')}
                                    className={`group w-full flex items-center gap-3.5 p-3.5 rounded-2xl transition-all border ${viewMode === 'recording' ? 'bg-red-600/15 border-red-500/50 relative overflow-hidden' : 'bg-zinc-100/75 dark:bg-white/5 border-zinc-200 dark:border-white/10 hover:bg-zinc-200/70 dark:hover:bg-white/10'}`}
                                >
                                    {viewMode === 'recording' && <div className="absolute inset-0 bg-gradient-to-r from-red-600/10 to-transparent pointer-events-none" />}
                                    <div className={`p-3 rounded-xl shrink-0 ${viewMode === 'recording' ? 'bg-red-500 text-white shadow-lg shadow-red-500/30' : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 group-hover:text-content'}`}>
                                        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" /></svg>
                                    </div>
                                    <div className="flex flex-col items-start gap-1 min-w-0">
                                        <span className="text-base font-bold text-content">獨立錄音</span>
                                        <span className="text-xs text-zinc-600 dark:text-zinc-400 text-left leading-snug">純淨錄音模式，無 AI 干擾，本地儲存</span>
                                    </div>
                                    {viewMode === 'recording' && <div className="ml-auto w-2 h-2 rounded-full bg-red-500 shadow-md shrink-0"></div>}
                                </button>

                                <button
                                    onClick={() => handleSelectMode('translator')}
                                    className={`group w-full flex items-center gap-3.5 p-3.5 rounded-2xl transition-all border ${viewMode === 'translator' ? 'bg-emerald-600/15 border-emerald-500/50 relative overflow-hidden' : 'bg-zinc-100/75 dark:bg-white/5 border-zinc-200 dark:border-white/10 hover:bg-zinc-200/70 dark:hover:bg-white/10'}`}
                                >
                                    {viewMode === 'translator' && <div className="absolute inset-0 bg-gradient-to-r from-emerald-600/10 to-transparent pointer-events-none" />}
                                    <div className={`p-3 rounded-xl shrink-0 ${viewMode === 'translator' ? 'bg-emerald-500 text-white shadow-lg shadow-emerald-500/30' : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 group-hover:text-content'}`}>
                                        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5h12M9 3v2m1.048 9.5A18.022 18.022 0 016.412 9m6.088 9h7M11 21l5-10 5 10M12.751 5C11.783 10.77 8.07 15.61 3 18.129" /></svg>
                                    </div>
                                    <div className="flex flex-col items-start gap-1 min-w-0">
                                        <span className="text-base font-bold text-content">即時翻譯</span>
                                        <span className="text-xs text-zinc-600 dark:text-zinc-400 text-left leading-snug">中/英/日/韓/越 即時雙語互譯</span>
                                    </div>
                                    {viewMode === 'translator' && <div className="ml-auto w-2 h-2 rounded-full bg-emerald-500 shadow-md shrink-0"></div>}
                                </button>

                                <button
                                    onClick={() => handleSelectMode('chat')}
                                    className={`group w-full flex items-center gap-3.5 p-3.5 rounded-2xl transition-all border ${viewMode === 'chat' ? 'bg-purple-600/15 border-purple-500/50 relative overflow-hidden' : 'bg-zinc-100/75 dark:bg-white/5 border-zinc-200 dark:border-white/10 hover:bg-zinc-200/70 dark:hover:bg-white/10'}`}
                                >
                                    {viewMode === 'chat' && <div className="absolute inset-0 bg-gradient-to-r from-purple-600/10 to-transparent pointer-events-none" />}
                                    <div className={`p-3 rounded-xl shrink-0 ${viewMode === 'chat' ? 'bg-gradient-to-br from-purple-500 to-pink-500 text-white shadow-lg shadow-purple-500/30' : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 group-hover:text-content'}`}>
                                        <span className="text-xl block w-6 h-6 flex items-center justify-center">🏠</span>
                                    </div>
                                    <div className="flex flex-col items-start gap-1 min-w-0">
                                        <span className="text-base font-bold text-content">小家人</span>
                                        <span className="text-xs text-zinc-600 dark:text-zinc-400 text-left leading-snug">你的 AI 夥伴，隨時陪你聊</span>
                                    </div>
                                    {viewMode === 'chat' && <div className="ml-auto w-2 h-2 rounded-full bg-purple-500 shadow-md shrink-0"></div>}
                                </button>

                                <button
                                    onClick={() => handleSelectMode('cooking')}
                                    className={`group w-full flex items-center gap-3.5 p-3.5 rounded-2xl transition-all border ${viewMode === 'cooking' ? 'bg-amber-600/15 border-amber-500/50 relative overflow-hidden' : 'bg-zinc-100/75 dark:bg-white/5 border-zinc-200 dark:border-white/10 hover:bg-zinc-200/70 dark:hover:bg-white/10'}`}
                                >
                                    {viewMode === 'cooking' && <div className="absolute inset-0 bg-gradient-to-r from-amber-600/10 to-transparent pointer-events-none" />}
                                    <div className={`p-3 rounded-xl shrink-0 ${viewMode === 'cooking' ? 'bg-gradient-to-br from-amber-500 to-red-500 text-white shadow-lg shadow-amber-500/30' : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 group-hover:text-content'}`}>
                                        <span className="text-xl block w-6 h-6 flex items-center justify-center">🔥</span>
                                    </div>
                                    <div className="flex flex-col items-start gap-1 min-w-0">
                                        <span className="text-base font-bold text-content">看火守護</span>
                                        <span className="text-xs text-zinc-600 dark:text-zinc-400 text-left leading-snug">
                                            {isCookingRunning ? `背景看火中 · 剩 ${formatCountdown(cookingRemainingSeconds)}` : '煮食定時・省電暗屏・離家警報'}
                                        </span>
                                    </div>
                                    {isCookingRunning ? (
                                        <span className="ml-auto px-2 py-0.5 rounded-full bg-red-500/20 border border-red-500/40 text-red-700 dark:text-red-300 text-[11px] font-mono font-bold tabular-nums animate-pulse shrink-0">
                                            {formatCountdown(cookingRemainingSeconds)}
                                        </span>
                                    ) : viewMode === 'cooking' ? (
                                        <div className="ml-auto w-2 h-2 rounded-full bg-amber-500 shadow-md shrink-0"></div>
                                    ) : null}
                                </button>

                                <div className="pt-2 px-1">
                                    <button
                                        type="button"
                                        onClick={() => setSidebarTab('settings')}
                                        className="w-full p-4 rounded-xl bg-gradient-to-br from-indigo-500/10 to-purple-500/10 border border-indigo-500/25 hover:border-indigo-400/50 transition-all text-center space-y-1.5 cursor-pointer"
                                    >
                                        <p className="text-xs text-indigo-700 dark:text-indigo-300 font-semibold">💡 小提示</p>
                                        <p className="text-xs text-zinc-700 dark:text-zinc-300 leading-relaxed">
                                            目前為 <span className="text-content font-semibold font-mono">v2.4 (Mobile Premium)</span> 版本。點擊此處或「功能設定」管理知識庫與系統參數。
                                        </p>
                                        <p className={`text-xs font-medium ${settings.apiKeys.gemini ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-300'}`}>
                                            {settings.apiKeys.gemini ? '✅ Gemini API Key 已設定' : '⚠️ 尚未設定 Gemini API Key（點擊前往設定）'}
                                        </p>
                                    </button>
                                </div>
                            </div>
                        )}
                        {/* TAB 2: 功能設定 (SETTINGS) */}
                        {isSettingsTabActive && (
                            <div className="space-y-5 animate-fade-in-right">
                                {/* Sub-Navigation for Settings */}
                                <div className="flex items-center gap-2 border-b border-zinc-200 dark:border-zinc-800 pb-2.5 mb-3 sticky top-0 bg-surface/95 backdrop-blur-md z-10 pt-1">
                                    <button
                                        onClick={() => setSidebarTab('settings')} // Default settings
                                        className={`flex-1 px-3 py-2 text-xs font-semibold rounded-lg transition-all ${sidebarTab === 'settings' ? 'bg-primary text-white shadow-sm' : 'text-zinc-600 dark:text-zinc-400 hover:text-content hover:bg-zinc-100 dark:hover:bg-zinc-800/70'}`}
                                    >
                                        系統設定
                                    </button>
                                    <button
                                        onClick={() => setSidebarTab('profiles')}
                                        className={`flex-1 px-3 py-2 text-xs font-semibold rounded-lg transition-all ${sidebarTab === 'profiles' ? 'bg-primary text-white shadow-sm' : 'text-zinc-600 dark:text-zinc-400 hover:text-content hover:bg-zinc-100 dark:hover:bg-zinc-800/70'}`}
                                    >
                                        知識庫管理
                                    </button>
                                </div>

                                {sidebarTab === 'profiles' && (
                                    <div className="space-y-4">
                                        {!isCreatingProfile ? (
                                            <button onClick={() => setIsCreatingProfile(true)} className="w-full py-2.5 border border-dashed border-zinc-300 dark:border-zinc-700 rounded-xl text-zinc-600 dark:text-zinc-300 hover:text-primary hover:border-primary hover:bg-primary/5 text-sm font-medium flex items-center justify-center gap-2 transition-all">
                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
                                                建立新設定檔
                                            </button>
                                        ) : (
                                            <div className="p-3 bg-zinc-50 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-xl animate-fade-in-up">
                                                <input type="text" value={newProfileName} onChange={(e) => setNewProfileName(e.target.value)} placeholder="名稱..." autoFocus className="w-full bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-600 rounded-lg px-3 py-1.5 text-sm text-content mb-2.5 outline-none focus:border-primary" />
                                                <div className="flex gap-2 justify-end">
                                                    <button onClick={() => setIsCreatingProfile(false)} className="px-2.5 py-1 text-xs text-zinc-600 dark:text-zinc-400 hover:text-content rounded-lg">取消</button>
                                                    <button onClick={handleCreateProfile} className="text-xs font-medium bg-primary hover:bg-primary/90 text-white px-3 py-1.5 rounded-lg transition-colors">建立</button>
                                                </div>
                                            </div>
                                        )}

                                        <div className="space-y-3">
                                            {profiles.map(p => (
                                                <div key={p.id} className={`rounded-xl border transition-all ${settings.currentProfileId === p.id ? 'border-primary/60 bg-primary/10' : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/30'} `}>
                                                    <div className="p-3 cursor-pointer" onClick={() => updateSettings({ currentProfileId: p.id })}>
                                                        <div className="flex items-center justify-between mb-1">
                                                            <div className="flex items-center gap-2 flex-1 min-w-0">
                                                                {settings.currentProfileId === p.id && <div className="w-1.5 h-1.5 rounded-full bg-primary shrink-0 shadow-[0_0_5px_rgba(59,130,246,0.8)]"></div>}
                                                                <span className={`font-semibold text-sm truncate ${settings.currentProfileId === p.id ? 'text-primary' : 'text-content'}`}>{p.name}</span>
                                                            </div>
                                                            <div className="flex items-center gap-1">
                                                                <button onClick={(e) => { e.stopPropagation(); setEditingProfileId(editingProfileId === p.id ? null : p.id); }} aria-label={`編輯 ${p.name}`} className={`p-1.5 rounded-lg hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors ${editingProfileId === p.id ? 'text-primary' : 'text-zinc-600 dark:text-zinc-400'}`}>
                                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                                                                </button>
                                                            </div>
                                                        </div>
                                                        <div className="text-xs text-zinc-600 dark:text-zinc-400 truncate pl-3.5">
                                                            {p.documents.length} 份文件 · {p.description || "無描述"}
                                                        </div>
                                                    </div>

                                                    {editingProfileId === p.id && (
                                                        <div className="p-3 border-t border-zinc-200 dark:border-zinc-800 bg-white/60 dark:bg-zinc-900/50 space-y-4 animate-fade-in-up cursor-default" onClick={(e) => e.stopPropagation()}>
                                                            <div className="space-y-1.5">
                                                                <label className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 tracking-wide block">設定檔名稱</label>
                                                                <div className="flex gap-2">
                                                                    <input type="text" value={p.name} onChange={(e) => updateProfile(p.id, { name: e.target.value })} className="flex-1 bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-lg px-2.5 py-1.5 text-sm text-content outline-none focus:border-primary" />
                                                                    {p.id !== 'default' && (
                                                                        <button onClick={() => { if (confirm(`確定要刪除「${p.name}」嗎？此動作無法復原。`)) { deleteProfile(p.id); } }} aria-label="刪除設定檔" className="px-2.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:text-red-500 hover:border-red-400/50 transition-colors">
                                                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                                                                        </button>
                                                                    )}
                                                                </div>
                                                            </div>
                                                            <div className="space-y-1.5">
                                                                <label className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 tracking-wide block">描述</label>
                                                                <textarea value={p.description} onChange={(e) => updateProfile(p.id, { description: e.target.value })} className="w-full bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-lg p-2.5 text-sm text-content h-16 resize-none focus:border-primary outline-none leading-relaxed" placeholder="描述此知識庫的用途..." />
                                                            </div>
                                                            <div className="space-y-1.5">
                                                                <label className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 tracking-wide flex justify-between items-center">
                                                                    <span>知識庫文件 ({p.documents.length})</span>
                                                                </label>
                                                                <div className="space-y-1.5 max-h-40 overflow-y-auto custom-scrollbar pr-1">
                                                                    {p.documents.length === 0 && <div className="text-xs text-zinc-600 dark:text-zinc-400 italic py-2.5 text-center border border-dashed border-zinc-300 dark:border-zinc-800 rounded-lg">尚無文件</div>}
                                                                    {p.documents.map(doc => (
                                                                        <div key={doc.id} className="group flex items-center justify-between bg-zinc-100/80 dark:bg-zinc-800/50 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 border border-transparent hover:border-zinc-300 dark:hover:border-zinc-700 rounded-lg px-2.5 py-1.5 transition-all">
                                                                            <div className="flex items-center gap-2 overflow-hidden">
                                                                                <svg className="w-3.5 h-3.5 text-primary shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                                                                                <span className="text-xs text-content truncate" title={doc.name}>{doc.name}</span>
                                                                            </div>
                                                                            <button onClick={() => removeDocumentFromProfile(p.id, doc.id)} className="text-zinc-500 hover:text-red-500 opacity-75 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-all p-1" title="刪除文件" aria-label={`刪除文件 ${doc.name}`}>
                                                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                                                                            </button>
                                                                        </div>
                                                                    ))}
                                                                </div>
                                                                <input type="file" multiple ref={profileFileInputRef} onChange={handleProfileFileChange} className="hidden" />
                                                                <button onClick={() => profileFileInputRef.current?.click()} className="w-full py-2 border border-dashed border-zinc-300 dark:border-zinc-700 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-primary hover:border-primary hover:bg-primary/5 transition-all flex items-center justify-center gap-2">
                                                                    {isParsing ? "解析中..." : "上傳新文件 (PDF/Txt)"}
                                                                </button>
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {sidebarTab === 'settings' && (
                                    <div className="space-y-6 animate-fadeIn">
                                        <div className="space-y-3">
                                            <label className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 uppercase tracking-wider block">外觀主題 (Theme)</label>
                                            
                                            {/* System Auto Button */}
                                            <button 
                                                onClick={() => updateSettings({ themeMode: 'system' })} 
                                                className={`w-full p-2.5 rounded-xl border flex items-center justify-center gap-2 transition-all font-medium ${settings.themeMode === 'system' ? 'border-primary bg-primary/15 text-primary dark:text-white' : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'}`}
                                            >
                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>
                                                <span className="text-xs">系統自動 (System)</span>
                                            </button>

                                            {/* Theme Preset Grid */}
                                            <div className="grid grid-cols-2 gap-2">
                                                {(Object.entries(THEME_PRESETS) as [ThemePreset, typeof THEME_PRESETS[ThemePreset]][]).map(([key, preset]) => (
                                                    <button
                                                        key={key}
                                                        onClick={() => updateSettings({ themeMode: 'preset', themePreset: key })}
                                                        className={`p-2 rounded-xl border flex items-center gap-2 transition-all ${settings.themeMode === 'preset' && settings.themePreset === key ? 'border-primary bg-primary/15 text-primary dark:text-white font-semibold ring-1 ring-primary/30' : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:border-zinc-400 dark:hover:border-zinc-600'}`}
                                                    >
                                                        <div className="flex gap-0.5 shrink-0">
                                                            <div className="w-3 h-3 rounded-full border border-black/10 dark:border-white/10" style={{ backgroundColor: preset.colors.primary }} />
                                                            <div className="w-3 h-3 rounded-full border border-black/10 dark:border-white/10" style={{ backgroundColor: preset.colors.secondary }} />
                                                        </div>
                                                        <span className="text-xs truncate">{preset.name.split(' (')[0]}</span>
                                                    </button>
                                                ))}
                                            </div>

                                            {/* Typography Settings integrated with Colors */}
                                            <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800/70 space-y-4">
                                                <label className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 uppercase tracking-wider block">排版與文字 (Typography)</label>
                                                
                                                <div className="space-y-4">
                                                    {/* Font Size - UI */}
                                                    <div className="space-y-1.5">
                                                        <span className="text-xs text-zinc-600 dark:text-zinc-400 block">介面字體大小 (UI Size)</span>
                                                        <div className="flex gap-1.5">
                                                            {(['sm', 'md', 'lg'] as const).map(size => (
                                                                <button
                                                                    key={size}
                                                                    onClick={() => updateSettings({ uiFontSize: size })}
                                                                    className={`flex-1 py-1.5 rounded-lg border text-xs font-medium transition-colors ${settings.uiFontSize === size ? 'bg-primary/15 border-primary text-primary dark:text-white font-semibold' : 'bg-zinc-50 dark:bg-zinc-900 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:border-zinc-400 dark:hover:border-zinc-600'}`}
                                                                >
                                                                    {size === 'sm' ? '小' : size === 'md' ? '中' : '大'}
                                                                </button>
                                                            ))}
                                                        </div>
                                                    </div>

                                                    {/* Font Size - Content */}
                                                    <div className="space-y-1.5">
                                                        <span className="text-xs text-zinc-600 dark:text-zinc-400 block">內容字體大小 (Content Size)</span>
                                                        <div className="flex gap-1.5">
                                                            {(['sm', 'md', 'lg', 'xl'] as const).map(size => (
                                                                <button
                                                                    key={size}
                                                                    onClick={() => updateSettings({ contentFontSize: size })}
                                                                    className={`flex-1 py-1.5 rounded-lg border text-xs font-medium transition-colors ${settings.contentFontSize === size ? 'bg-primary/15 border-primary text-primary dark:text-white font-semibold' : 'bg-zinc-50 dark:bg-zinc-900 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:border-zinc-400 dark:hover:border-zinc-600'}`}
                                                                >
                                                                    {size === 'sm' ? '小' : size === 'md' ? '中' : size === 'lg' ? '大' : '特大'}
                                                                </button>
                                                            ))}
                                                        </div>
                                                    </div>
                                                </div>

                                                {/* Font Family */}
                                                <div className="space-y-1">
                                                    <span className="text-[0.7em] text-zinc-500 block">字體字型 (Font)</span>
                                                    <div className="flex gap-1.5">
                                                        {(['sans', 'serif', 'mono'] as const).map(font => (
                                                            <button
                                                                key={font}
                                                                onClick={() => updateSettings({ fontFamily: font })}
                                                                className={`flex-1 py-1.5 rounded border text-xs capitalize ${settings.fontFamily === font ? 'bg-primary/20 border-primary text-white' : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:border-zinc-600'}`}
                                                            >
                                                                {font === 'sans' ? '無襯線' : font === 'serif' ? '明體' : '等寬'}
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>


                                            </div>
                                        </div>

                                        <div className="border-t border-zinc-800"></div>

                                        {/* General Settings */}
                                        <div className="space-y-3">
                                            <label className="text-[0.85em] font-semibold text-zinc-400 uppercase tracking-wider">一般設定</label>
                                            <div className="space-y-2">
                                                <span className="text-[0.8em] text-zinc-500 block">應用程式名稱</span>
                                                <input type="text" value={settings.appName} onChange={(e) => updateSettings({ appName: e.target.value })} className="w-full bg-zinc-900 border border-zinc-700 rounded p-2 text-[0.95em] focus:border-primary outline-none" />
                                            </div>

                                            <div className="space-y-2">
                                                <span className="text-[0.8em] text-zinc-500 block">AI 互動模式</span>
                                                <div className="grid grid-cols-2 gap-2">
                                                    <button onClick={() => updateSettings({ aiInteractionMode: 'passive' })} className={`p-2 rounded border text-left transition-all ${settings.aiInteractionMode === 'passive' ? 'bg-primary/20 border-primary text-white' : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:border-zinc-600'}`}>
                                                        <div className="font-medium text-sm mb-0.5">被動模式</div>
                                                    </button>
                                                    <button onClick={() => updateSettings({ aiInteractionMode: 'active' })} className={`p-2 rounded border text-left transition-all ${settings.aiInteractionMode === 'active' ? 'bg-amber-500/20 border-amber-500 text-white' : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:border-zinc-600'}`}>
                                                        <div className="font-medium text-sm mb-0.5">主動模式</div>
                                                    </button>
                                                </div>
                                            </div>

                                            <div className="space-y-2">
                                                <span className="text-[0.8em] text-zinc-500 block">錄製與轉錄語言</span>
                                                <select value={settings.recordingLanguage} onChange={(e) => updateSettings({ recordingLanguage: e.target.value as any })} className="w-full bg-zinc-900 border border-zinc-700 rounded p-2 text-[0.95em] focus:border-primary outline-none">
                                                    <option value="zh-TW">繁體中文 (台灣)</option>
                                                    <option value="zh-TW-nan">繁體中文＋台語夾雜（國台語混合）</option>
                                                    <option value="en-US">English (US)</option>
                                                </select>
                                            </div>

                                            <div className="space-y-2">
                                                <span className="text-[0.8em] text-zinc-500 block">麥克風來源</span>
                                                <select value={settings.selectedMicrophoneId} onChange={(e) => updateSettings({ selectedMicrophoneId: e.target.value })} className="w-full bg-zinc-900 border border-zinc-700 rounded p-2 text-[0.95em] focus:border-primary outline-none">
                                                    <option value="">預設麥克風</option>
                                                    {audioInputs.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || `Mic ${d.deviceId.slice(0, 5)}`}</option>)}
                                                </select>
                                            </div>

                                            <div className="space-y-2">
                                                <div className="flex justify-between items-center">
                                                    <span className="text-[0.8em] text-zinc-500 block">麥克風靈敏度 (Noise Gate)</span>
                                                    <span className="text-[0.75em] text-zinc-400 font-mono">{(settings.noiseThreshold ?? 0.002).toFixed(3)}</span>
                                                </div>
                                                <input
                                                    type="range"
                                                    min="0"
                                                    max="0.5"
                                                    step="0.005"
                                                    value={settings.noiseThreshold ?? 0.002}
                                                    onChange={(e) => updateSettings({ noiseThreshold: parseFloat(e.target.value) })}
                                                    className="w-full accent-primary h-1.5 bg-zinc-700 rounded-lg appearance-none cursor-pointer"
                                                />
                                                <div className="flex justify-between text-[0.7em] text-zinc-600">
                                                    <span>高靈敏 (低門檻)</span>
                                                    <span>低靈敏 (高門檻)</span>
                                                </div>
                                            </div>

                                            <div className="space-y-2 pt-2 border-t border-zinc-800/70">
                                                <div className="flex justify-between items-center">
                                                    <span className="text-[0.8em] text-zinc-400 font-medium block">🌙 獨立錄音自動省電暗屏</span>
                                                    <span className="text-[0.75em] text-primary font-mono">
                                                        {(settings.autoDimDelay ?? 10) === 0 ? '關閉' : `${settings.autoDimDelay ?? 10} 秒`}
                                                    </span>
                                                </div>
                                                <div className="grid grid-cols-5 gap-1.5">
                                                    {([0, 5, 10, 30, 60] as const).map((sec) => {
                                                        const active = (settings.autoDimDelay ?? 10) === sec;
                                                        return (
                                                            <button
                                                                key={sec}
                                                                type="button"
                                                                onClick={() => updateSettings({ autoDimDelay: sec })}
                                                                className={`py-1.5 rounded border text-xs transition-all ${active ? 'bg-primary/20 border-primary text-white font-semibold' : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:border-zinc-600'}`}
                                                            >
                                                                {sec === 0 ? '關閉' : `${sec}秒`}
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                                <p className="text-[0.7em] text-zinc-500 leading-relaxed">
                                                    手機／平板使用「獨立錄音」且無操作時，自動轉為 OLED 低耗電暗屏並維持收音（輕觸即恢復）；會議助手 AI 不會自動暗屏，以免中斷閱讀與提問。
                                                </p>
                                            </div>

                                            {/* --- Section 1: Live Recording (ALWAYS Semantic) --- */}
                                            <div className="space-y-4 pt-2 border-t border-zinc-800">
                                                <div className="space-y-1">
                                                    <div className="flex items-center gap-2 mb-1">
                                                        <span className="text-[0.85em] font-medium text-zinc-300">1. 即時錄音/聽寫設定</span>
                                                        <span className="text-[0.65em] px-1.5 py-0.5 bg-blue-500/20 text-blue-400 rounded border border-blue-500/30">必要</span>
                                                    </div>
                                                    <p className="text-[0.7em] text-zinc-500 mb-2">
                                                        即時語音辨識必須使用 Google Gemini API (WebSocket)。
                                                    </p>
                                                    <span className="text-[0.8em] text-zinc-500">Google Gemini API Key</span>
                                                    <ApiKeyInput
                                                        value={settings.apiKeys.gemini}
                                                        onChange={(val) => updateSettings({ apiKeys: { ...settings.apiKeys, gemini: val } })}
                                                        placeholder="AI Studio Key (多組請用逗號或空白分隔)"
                                                        showGeminiKeyCount
                                                    />
                                                    <div className="pt-2 space-y-1">
                                                        <span className="text-[0.8em] text-zinc-500 block">即時語音模型 (Live API)</span>
                                                        <select
                                                            value={settings.geminiLiveModel}
                                                            onChange={(e) => updateSettings({ geminiLiveModel: e.target.value })}
                                                            className="w-full bg-zinc-900 border border-zinc-700 rounded p-2 text-[0.95em] focus:border-primary outline-none"
                                                        >
                                                            <optgroup label="Gemini 3.8 Live（最新推薦）">
                                                                <option value="gemini-3.8-live">Gemini 3.8 Live ⚡ 即時語音（推薦）</option>
                                                                <option value="gemini-3.8-live-extended-thinking">Gemini 3.8 Live 🧠 深度推理</option>
                                                            </optgroup>
                                                            <optgroup label="舊版備援（若 3.8 無法連線時切換）">
                                                                <option value="gemini-3.1-flash-live-preview">Gemini 3.1 Flash Live Preview</option>
                                                                <option value="gemini-2.5-flash-native-audio-preview-12-2025">Gemini 2.5 Flash Native Audio</option>
                                                            </optgroup>
                                                        </select>
                                                    </div>
                                                    <div className="pt-2">
                                                        <button
                                                            onClick={async () => {
                                                                const keys = parseApiKeys(settings.apiKeys.gemini);
                                                                if (keys.length === 0) {
                                                                    setLiveTestResult({ success: false, message: "請先輸入 Gemini API Key" });
                                                                    return;
                                                                }
                                                                setIsTestingLive(true);
                                                                setLiveTestResult(null);
                                                                const result = await testGeminiLiveConnection(settings.apiKeys.gemini, settings.geminiLiveModel || 'gemini-3.8-live');
                                                                setLiveTestResult(result);
                                                                setIsTestingLive(false);
                                                            }}
                                                            disabled={isTestingLive}
                                                            className={`w-full py-1.5 rounded text-xs border transition-all ${isTestingLive ? 'bg-zinc-800 text-zinc-500 border-zinc-800' : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border-zinc-700'}`}
                                                        >
                                                            {isTestingLive ? "Live API 連線測試中..." : "測試錄音連線 (Test Live API)"}
                                                        </button>
                                                        {liveTestResult && (
                                                            <div className={`mt-2 text-[0.75em] px-2 py-1.5 rounded border space-y-1.5 ${liveTestResult.success ? 'bg-green-500/10 text-green-400 border-green-500/20' : 'bg-red-500/10 text-red-400 border-red-500/20'}`}>
                                                                <div>{liveTestResult.message}</div>
                                                                {!liveTestResult.success && liveTestResult.workingModel && (
                                                                    <button
                                                                        onClick={() => {
                                                                            updateSettings({ geminiLiveModel: liveTestResult.workingModel });
                                                                            setLiveTestResult({ success: true, message: `已切換至可用模型：${liveTestResult.workingModel}` });
                                                                        }}
                                                                        className="px-2 py-1 rounded bg-primary/20 hover:bg-primary/30 text-primary border border-primary/40 text-xs font-medium"
                                                                    >
                                                                        一鍵切換至 {liveTestResult.workingModel}
                                                                    </button>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>

                                            {/* --- Section 2: AI Assistant (Analysis) --- */}
                                            <div className="space-y-4 pt-4 border-t border-zinc-800">
                                                <div className="space-y-1">
                                                    <div className="flex items-center gap-2 mb-1">
                                                        <span className="text-[0.85em] font-medium text-zinc-300">2. AI 助理/分析設定</span>
                                                    </div>
                                                    <p className="text-[0.7em] text-zinc-500 mb-2">
                                                        用於產生摘要、問答與建議。可選擇不同供應商。
                                                    </p>

                                                    <span className="text-[0.8em] text-zinc-500 block">AI 供應商</span>
                                                    <select value={settings.provider} onChange={(e) => updateSettings({ provider: e.target.value as LLMProvider })} className="w-full bg-zinc-900 border border-zinc-700 rounded p-2 text-[0.95em] focus:border-primary outline-none">
                                                        <option value="gemini">Google Gemini (Default)</option>
                                                        <option value="openrouter">OpenRouter (Multi-Model)</option>
                                                        <option value="custom">Custom / Local LLM (OpenAI Format)</option>
                                                    </select>
                                                </div>

                                                {settings.provider === 'custom' && (
                                                    <div className="space-y-1 pl-2 border-l-2 border-zinc-800">
                                                        <div className="space-y-2">
                                                            <div>
                                                                <span className="text-[0.8em] text-zinc-500 block">Base URL</span>
                                                                <input
                                                                    type="text"
                                                                    value={settings.customBaseUrl}
                                                                    onChange={(e) => updateSettings({ customBaseUrl: e.target.value })}
                                                                    placeholder="e.g. http://localhost:11434/v1"
                                                                    className="w-full bg-zinc-900 border border-zinc-700 rounded p-2 text-[0.95em] focus:border-primary outline-none placeholder-zinc-600"
                                                                />
                                                                <p className="text-[0.7em] text-zinc-500 mt-1">
                                                                    * 適用於 Ollama, LM Studio, LocalAI 等。<br />
                                                                    * Ollama 預設: <code>http://localhost:11434/v1</code>
                                                                </p>
                                                            </div>

                                                            <div>
                                                                <span className="text-[0.8em] text-zinc-500 block">API Key (Optional)</span>
                                                                <ApiKeyInput
                                                                    value={settings.customApiKey}
                                                                    onChange={(val) => updateSettings({ customApiKey: val })}
                                                                    placeholder="通常本地端不需 API Key"
                                                                />
                                                            </div>

                                                            <div>
                                                                <span className="text-[0.8em] text-zinc-500 block">Model ID</span>
                                                                <input
                                                                    type="text"
                                                                    value={settings.customModelId}
                                                                    onChange={(e) => updateSettings({ customModelId: e.target.value })}
                                                                    placeholder="e.g. llama3, mistral"
                                                                    className="w-full bg-zinc-900 border border-zinc-700 rounded p-2 text-[0.95em] focus:border-primary outline-none"
                                                                />
                                                            </div>
                                                        </div>

                                                        <div className="pt-2">
                                                            <button
                                                                onClick={async () => {
                                                                    if (!settings.customBaseUrl) {
                                                                        setTestResult({ success: false, message: "請輸入 Base URL" });
                                                                        return;
                                                                    }
                                                                    setIsTesting(true);
                                                                    setTestResult(null);
                                                                    const result = await testCustomConnection(
                                                                        settings.customBaseUrl,
                                                                        settings.customApiKey,
                                                                        settings.customModelId || 'llama3'
                                                                    );
                                                                    setTestResult(result);
                                                                    setIsTesting(false);
                                                                }}
                                                                disabled={isTesting}
                                                                className={`w-full py-1.5 rounded text-xs border transition-all ${isTesting ? 'bg-zinc-800 text-zinc-500 border-zinc-800' : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border-zinc-700'}`}
                                                            >
                                                                {isTesting ? "連線測試中..." : "測試本地連線 (Test Connection)"}
                                                            </button>
                                                            {testResult && (
                                                                <div className={`mt-2 text-[0.75em] px-2 py-1 rounded border ${testResult.success ? 'bg-green-500/10 text-green-400 border-green-500/20' : 'bg-red-500/10 text-red-400 border-red-500/20'}`}>
                                                                    {testResult.message}
                                                                </div>
                                                            )}
                                                        </div>
                                                    </div>
                                                )}

                                                {settings.provider === 'openrouter' && (
                                                    <div className="space-y-1 pl-2 border-l-2 border-zinc-800">
                                                        <span className="text-[0.8em] text-zinc-500">OpenRouter API Key</span>
                                                        <ApiKeyInput value={settings.apiKeys.openrouter} onChange={(val) => updateSettings({ apiKeys: { ...settings.apiKeys, openrouter: val } })} placeholder="sk-or-..." />

                                                        <div className="pt-2 space-y-2">
                                                            <span className="text-[0.8em] text-zinc-500 block">AI 模型選擇</span>

                                                            {/* Quick Select Dropdown */}
                                                            <select
                                                                className="w-full bg-zinc-900 border border-zinc-700 rounded p-2 text-[0.95em] mb-2 focus:border-primary outline-none"
                                                                onChange={(e) => {
                                                                    if (e.target.value) {
                                                                        updateSettings({ openrouterModel: e.target.value });
                                                                    }
                                                                }}
                                                                value={settings.openrouterModel}
                                                            >
                                                                <option value="" disabled>-- 快速選擇模型 --</option>
                                                                <optgroup label="Google Gemini / Gemma">
                                                                    <option value="google/gemini-4-carbon">Google Gemini 4 Carbon</option>
                                                                    <option value="google/gemini-4-neon">Google Gemini 4 Neon</option>
                                                                    <option value="google/gemini-4-hydrogen">Google Gemini 4 Hydrogen</option>
                                                                    <option value="google/gemini-3.8-flash">Google Gemini 3.8 Flash</option>
                                                                    <option value="google/gemini-3.6-flash">Google Gemini 3.6 Flash</option>
                                                                    <option value="google/gemini-3.5-flash-lite">Google Gemini 3.5 Flash Lite</option>
                                                                    <option value="google/gemini-3.1-flash-lite">Google Gemini 3.1 Flash Lite</option>
                                                                    <option value="google/gemma-4-31b-it:free">Google Gemma 4 31B (Free)</option>
                                                                </optgroup>
                                                                <optgroup label="OpenAI / Anthropic / DeepSeek">
                                                                    <option value="openai/gpt-5.4">OpenAI GPT-5.4</option>
                                                                    <option value="openai/gpt-5.4-mini">OpenAI GPT-5.4 Mini</option>
                                                                    <option value="anthropic/claude-sonnet-4.6">Claude Sonnet 4.6</option>
                                                                    <option value="anthropic/claude-opus-4.8">Claude Opus 4.8</option>
                                                                    <option value="deepseek/deepseek-v4.1-flash">DeepSeek V4.1 Flash</option>
                                                                    <option value="deepseek/deepseek-v3.2">DeepSeek V3.2</option>
                                                                </optgroup>
                                                            </select>

                                                            <span className="text-[0.7em] text-zinc-500 block mb-1">或是手動輸入 Model ID:</span>
                                                            <input
                                                                type="text"
                                                                value={settings.openrouterModel || ''}
                                                                onChange={(e) => updateSettings({ openrouterModel: e.target.value })}
                                                                className="w-full bg-zinc-900 border border-zinc-700 rounded p-2 text-[0.95em] focus:border-primary outline-none placeholder-zinc-600"
                                                                placeholder="例如: google/gemini-3.8-flash"
                                                            />
                                                            <p className="text-[0.7em] text-zinc-500 mt-1">
                                                                * 支援 OpenRouter 所有模型 ID。上方選單僅列出常用項目。
                                                            </p>
                                                        </div>

                                                        <div className="pt-2">
                                                            <button
                                                                onClick={async () => {
                                                                    if (!settings.apiKeys.openrouter) {
                                                                        setTestResult({ success: false, message: "請先輸入 API Key" });
                                                                        return;
                                                                    }
                                                                    setIsTesting(true);
                                                                    setTestResult(null);
                                                                    const result = await testOpenRouterConnection(settings.apiKeys.openrouter, settings.openrouterModel || 'google/gemini-3.8-flash');
                                                                    setTestResult(result);
                                                                    setIsTesting(false);
                                                                }}
                                                                disabled={isTesting}
                                                                className={`w-full py-1.5 rounded text-xs border transition-all ${isTesting ? 'bg-zinc-800 text-zinc-500 border-zinc-800' : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border-zinc-700'}`}
                                                            >
                                                                {isTesting ? "連線測試中..." : "測試分析連線 (Test OpenRouter)"}
                                                            </button>
                                                            {testResult && (
                                                                <div className={`mt-2 text-[0.75em] px-2 py-1 rounded border ${testResult.success ? 'bg-green-500/10 text-green-400 border-green-500/20' : 'bg-red-500/10 text-red-400 border-red-500/20'}`}>
                                                                    {testResult.message}
                                                                </div>
                                                            )}
                                                        </div>
                                                    </div>
                                                )}
                                                {settings.provider === 'gemini' && (
                                                    <div className="space-y-1 pl-2 border-l-2 border-zinc-800">
                                                        <div className="flex justify-between">
                                                            <span className="text-[0.8em] text-zinc-500">Gemini API Key</span>
                                                            <span className="text-[0.7em] text-blue-400 cursor-pointer" title="可輸入多個 Key (用逗號隔開) 以自動輪替">多重 Key 支援 ⓘ</span>
                                                        </div>
                                                        <ApiKeyInput
                                                            value={settings.apiKeys.gemini}
                                                            onChange={(val) => updateSettings({ apiKeys: { ...settings.apiKeys, gemini: val } })}
                                                            placeholder="Key1, Key2, ..."
                                                            showGeminiKeyCount
                                                        />

                                                        <div className="pt-2 space-y-2">
                                                            <span className="text-[0.8em] text-zinc-500 block">Gemini 模型 (Analysis)</span>
                                                            <select
                                                                value={settings.geminiAnalysisModel}
                                                                onChange={(e) => updateSettings({ geminiAnalysisModel: e.target.value })}
                                                                className="w-full bg-zinc-900 border border-zinc-700 rounded p-2 text-[0.95em] focus:border-primary outline-none"
                                                            >
                                                                <optgroup label="Gemini 4 系列（最新）">
                                                                    <option value="gemini-4-hydrogen">Gemini 4 Hydrogen 🚀 最新主力（免費額度）</option>
                                                                    <option value="gemini-4-neon">Gemini 4 Neon 🔥 高效均衡推理（付費）</option>
                                                                    <option value="gemini-4-carbon">Gemini 4 Carbon ⭐ 旗艦深度推理（付費）</option>
                                                                </optgroup>
                                                                <optgroup label="Gemini 3 系列（穩定・免費額度）">
                                                                    <option value="gemini-3.8-flash">Gemini 3.8 Flash ⚡ 高速主力（5 RPM）</option>
                                                                    <option value="gemini-3.6-flash">Gemini 3.6 Flash 🚀 穩定均衡（5 RPM）</option>
                                                                    <option value="gemini-3.5-flash-lite">Gemini 3.5 Flash Lite 💨 極速省量（15 RPM）</option>
                                                                    <option value="gemini-3.1-flash-lite">Gemini 3.1 Flash Lite ⚡ 輕量備援（15 RPM）</option>
                                                                </optgroup>
                                                            </select>
                                                        </div>

                                                        <div className="pt-2">
                                                            <button
                                                                onClick={async () => {
                                                                    const keys = parseApiKeys(settings.apiKeys.gemini);
                                                                    if (keys.length === 0) {
                                                                        setTestResult({ success: false, message: "請先輸入 API Key" });
                                                                        return;
                                                                    }
                                                                    setIsTesting(true);
                                                                    setTestResult(null);
                                                                    const result = await testGeminiAllKeysConnection(settings.apiKeys.gemini, settings.geminiAnalysisModel || 'gemini-3.8-flash');
                                                                    setTestResult(result);
                                                                    setIsTesting(false);
                                                                }}
                                                                disabled={isTesting}
                                                                className={`w-full py-1.5 rounded text-xs border transition-all ${isTesting ? 'bg-zinc-800 text-zinc-500 border-zinc-800' : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border-zinc-700'}`}
                                                            >
                                                                {isTesting ? "連線測試中..." : "測試連線 (Test Connection)"}
                                                            </button>
                                                            {testResult && (
                                                                <div className={`mt-2 text-[0.75em] px-2 py-1 rounded border ${testResult.success ? 'bg-green-500/10 text-green-400 border-green-500/20' : 'bg-red-500/10 text-red-400 border-red-500/20'}`}>
                                                                    {testResult.message}
                                                                </div>
                                                            )}
                                                        </div>
                                                    </div>
                                                )}

                                                {/* Removed old placeholder */}
                                            </div>

                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Footer */}
                    <div className="p-3 border-t border-zinc-200 dark:border-white/10 shrink-0">
                        <button
                            onClick={() => setIsManualOpen(true)}
                            className="w-full flex items-center justify-center gap-2 p-2.5 rounded-xl text-zinc-600 dark:text-zinc-300 hover:text-content hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-all text-sm font-medium group"
                        >
                            <svg className="w-5 h-5 group-hover:text-primary transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" /></svg>
                            <span>使用說明書 (User Manual)</span>
                        </button>
                    </div>

                    {/* Resizer */}
                    <div
                        className="absolute right-0 top-0 bottom-0 w-1 bg-transparent hover:bg-primary/50 cursor-col-resize z-50 transition-colors"
                        onMouseDown={startResizing}
                    />
                </div >
            </div >

            <UserManual isOpen={isManualOpen} onClose={() => setIsManualOpen(false)} />
        </>
    );
};

export default Sidebar;