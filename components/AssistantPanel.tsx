import React, { useState, useRef, useEffect } from 'react';
import { useLive } from '../hooks/useLive';
import { useApp } from '../contexts/AppContext';
import { generateMeetingMinutes, chatWithTranscript } from '../services/analysisService';
import { parseFileToText } from '../utils/fileParser';
import { downloadAsMarkdown, downloadAsWord, downloadAsPDF } from '../utils/downloadUtils';
import { acquireMicLeaseReady, releaseMicLease, useMicLease } from '../utils/micCoordinator';

interface ChatMessage {
    id: string;
    role: 'user' | 'ai';
    content: string;
}

// Polyfill for SpeechRecognition type
interface IWindow extends Window {
    webkitSpeechRecognition: any;
    SpeechRecognition: any;
}

const AssistantPanel: React.FC = () => {
    const { messages, meetingTitle, temporaryFiles, addTemporaryFile, removeTemporaryFile } = useLive();
    const { settings, updateSettings } = useApp();
    const [activeTab, setActiveTab] = useState<'chat' | 'analysis'>('analysis');

    // Analysis State
    const [analysisResult, setAnalysisResult] = useState<string | null>(null);
    const [isAnalyzing, setIsAnalyzing] = useState(false);
    const [analysisInput, setAnalysisInput] = useState(""); // Input for analysis instructions

    // Presets State
    const [showPresetsMenu, setShowPresetsMenu] = useState(false);
    const presetsMenuRef = useRef<HTMLDivElement>(null);
    const [isAddingPreset, setIsAddingPreset] = useState(false);
    const [newPresetName, setNewPresetName] = useState("");
    const [newPresetPrompt, setNewPresetPrompt] = useState("");

    // Template Management State
    const [showTemplateManager, setShowTemplateManager] = useState(false);
    const [isAddingTemplate, setIsAddingTemplate] = useState(false);
    const [newTemplateName, setNewTemplateName] = useState("");
    const [newTemplatePrompt, setNewTemplatePrompt] = useState("");
    const templateManagerRef = useRef<HTMLDivElement>(null);

    // Chat State
    const [chatInput, setChatInput] = useState('');
    const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
    const [isChatting, setIsChatting] = useState(false);
    const chatContainerRef = useRef<HTMLDivElement>(null);
    const [isListening, setIsListening] = useState(false);
    useMicLease('assistant-dictation', isListening);
    const recognitionRef = useRef<any>(null);

    const [error, setError] = useState<string | null>(null);

    // Download Menu State
    const [showDownloadMenu, setShowDownloadMenu] = useState(false);
    const downloadMenuRef = useRef<HTMLDivElement>(null);

    // Resizing Logic
    const [width, setWidth] = useState(settings.assistantWidth || 384);
    const [isResizing, setIsResizing] = useState(false);
    const resizingRef = useRef(false);

    useEffect(() => {
        if (settings.assistantWidth) {
            setWidth(settings.assistantWidth);
        }
    }, [settings.assistantWidth]);

    const contextFileInputRef = useRef<HTMLInputElement>(null);
    const [isParsing, setIsParsing] = useState(false);
    const safeTemporaryFiles = temporaryFiles || [];
    const MAX_FILE_SIZE = 10 * 1024 * 1024;

    const processFile = async (file: File, onSuccess: (text: string) => void) => {
        setIsParsing(true);
        try {
            const text = await parseFileToText(file, () => {});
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
        }
    };

    const handleContextFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files || []) as File[];
        if (files.length === 0) return;

        const maxFiles = 20;
        if (safeTemporaryFiles.length + files.length > maxFiles) {
            alert(`最多只能上傳 ${maxFiles} 個補充檔案。目前已有 ${safeTemporaryFiles.length} 個。`);
            if (contextFileInputRef.current) contextFileInputRef.current.value = '';
            return;
        }

        for (const file of files) {
            if (file.size > MAX_FILE_SIZE) {
                alert(`檔案 ${file.name} 過大(${(file.size / 1024 / 1024).toFixed(1)}MB)。請上傳小於 10MB 的檔案。`);
                continue;
            }
            processFile(file, (text) => {
                addTemporaryFile(file.name, text);
            });
        }
        if (contextFileInputRef.current) contextFileInputRef.current.value = '';
    };

    useEffect(() => {
        const handleMouseMove = (e: MouseEvent) => {
            if (!resizingRef.current) return;
            const maxAllowed = Math.min(600, Math.floor(window.innerWidth * 0.45));
            const newWidth = Math.max(260, Math.min(maxAllowed, window.innerWidth - e.clientX));
            setWidth(newWidth);
        };

        const handleMouseUp = () => {
            if (resizingRef.current) {
                resizingRef.current = false;
                setIsResizing(false);
                updateSettings({ assistantWidth: width });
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
        const handleClickOutside = (event: MouseEvent) => {
            if (downloadMenuRef.current && !downloadMenuRef.current.contains(event.target as Node)) {
                setShowDownloadMenu(false);
            }
            if (presetsMenuRef.current && !presetsMenuRef.current.contains(event.target as Node)) {
                setShowPresetsMenu(false);
                setIsAddingPreset(false);
            }
            if (templateManagerRef.current && !templateManagerRef.current.contains(event.target as Node)) {
                setShowTemplateManager(false);
                setIsAddingTemplate(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    useEffect(() => {
        if (activeTab === 'chat' && chatContainerRef.current) {
            const container = chatContainerRef.current;
            container.scrollTo({
                top: container.scrollHeight,
                behavior: 'smooth'
            });
        }
    }, [chatHistory, activeTab]);

    const hasContent = messages.length > 0 || temporaryFiles.length > 0;

    const handleAnalyze = async (customInstruction?: string) => {
        setIsAnalyzing(true);
        setError(null);
        setShowDownloadMenu(false);

        try {
            const startTime = messages.length > 0 ? messages[0].timestamp : Date.now();
            const endTime = messages.length > 0 ? messages[messages.length - 1].timestamp : Date.now();

            const durationMs = endTime - startTime;
            const minutes = Math.round(durationMs / 60000);
            const hours = Math.floor(minutes / 60);
            const remainingMinutes = minutes % 60;

            let durationStr = "";
            if (hours > 0) {
                durationStr = `${hours}小時 ${remainingMinutes}分鐘`;
            } else {
                durationStr = `${remainingMinutes}分鐘`;
            }
            if (minutes === 0) durationStr = "少於 1 分鐘";

            const dateStr = new Date(startTime).toLocaleString('zh-TW', {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false
            });

            const finalTitle = meetingTitle.trim() || "未命名會議";

            // Get active template prompt
            const activeTemplate = (settings.reportTemplates || []).find(t => t.id === settings.activeTemplateId);
            const templatePrompt = activeTemplate?.prompt;

            const result = await generateMeetingMinutes(
                messages,
                settings,
                finalTitle,
                dateStr,
                durationStr,
                customInstruction,
                temporaryFiles,
                templatePrompt
            );
            setAnalysisResult(result);
        } catch (err: any) {
            setError(err.message);
        } finally {
            setIsAnalyzing(false);
        }
    };

    const handleAnalysisSubmit = (e?: React.FormEvent) => {
        e?.preventDefault();
        if (isAnalyzing) return;
        handleAnalyze(analysisInput.trim() || undefined);
        setAnalysisInput("");
    };

    // Preset Handlers
    const handleSelectPreset = (prompt: string) => {
        setAnalysisInput(prompt);
        setShowPresetsMenu(false);
    };

    const handleAddPreset = () => {
        if (!newPresetName.trim() || !newPresetPrompt.trim()) return;

        const newPreset = {
            id: Date.now().toString(),
            name: newPresetName.trim(),
            prompt: newPresetPrompt.trim()
        };

        const updated = [...(settings.presetCommands || []), newPreset];
        updateSettings({ presetCommands: updated });

        setNewPresetName("");
        setNewPresetPrompt("");
        setIsAddingPreset(false);
    };

    const handleDeletePreset = (id: string) => {
        const updated = (settings.presetCommands || []).filter(p => p.id !== id);
        updateSettings({ presetCommands: updated });
    };

    // Template Management Handlers
    const handleAddTemplate = () => {
        if (!newTemplateName.trim() || !newTemplatePrompt.trim()) return;
        const newTemplate = {
            id: Date.now().toString(),
            name: newTemplateName.trim(),
            prompt: newTemplatePrompt.trim(),
            isDefault: false
        };
        const updated = [...(settings.reportTemplates || []), newTemplate];
        updateSettings({ reportTemplates: updated, activeTemplateId: newTemplate.id });
        setNewTemplateName("");
        setNewTemplatePrompt("");
        setIsAddingTemplate(false);
    };

    const handleDeleteTemplate = (id: string) => {
        const templates = settings.reportTemplates || [];
        const target = templates.find(t => t.id === id);
        if (target?.isDefault) return; // Don't delete default templates
        const updated = templates.filter(t => t.id !== id);
        updateSettings({
            reportTemplates: updated,
            activeTemplateId: updated.length > 0 ? updated[0].id : ''
        });
    };

    const handleRegenerateWithTemplate = (templateId?: string) => {
        if (templateId) {
            updateSettings({ activeTemplateId: templateId });
        }
        handleAnalyze();
    };

    const handleChatSubmit = async (e?: React.FormEvent) => {
        e?.preventDefault();
        if (!chatInput.trim() || isChatting) return;

        const question = chatInput.trim();
        setChatInput('');
        setError(null);

        const newMsg: ChatMessage = { id: Date.now().toString(), role: 'user', content: question };
        setChatHistory(prev => [...prev, newMsg]);
        setIsChatting(true);

        try {
            const contextHistory = chatHistory.map(m => ({ role: m.role, content: m.content }));
            const answer = await chatWithTranscript(messages, question, contextHistory, settings, temporaryFiles);
            setChatHistory(prev => [...prev, { id: (Date.now() + 1).toString(), role: 'ai', content: answer }]);
        } catch (err: any) {
            setChatHistory(prev => [...prev, { id: Date.now().toString(), role: 'ai', content: `錯誤: ${err.message}` }]);
        } finally {
            setIsChatting(false);
        }
    };

    const toggleListening = async () => {
        if (isListening) {
            recognitionRef.current?.stop();
            setIsListening(false);
            releaseMicLease('assistant-dictation');
        } else {
            const SpeechRecognition = (window as unknown as IWindow).SpeechRecognition || (window as unknown as IWindow).webkitSpeechRecognition;
            if (!SpeechRecognition) {
                alert("您的瀏覽器不支援語音輸入功能。");
                return;
            }

            const recognition = new SpeechRecognition();
            recognition.lang = settings.recordingLanguage === 'zh-TW-nan' ? 'zh-TW' : (settings.recordingLanguage || 'zh-TW');
            recognition.continuous = false;
            recognition.interimResults = false;

            recognition.onstart = () => setIsListening(true);
            recognition.onend = () => {
                setIsListening(false);
                releaseMicLease('assistant-dictation');
            };
            recognition.onresult = (event: any) => {
                const transcript = event.results[0][0].transcript;
                if (transcript) {
                    setChatInput(prev => prev ? `${prev} ${transcript}` : transcript);
                }
            };
            recognition.onerror = () => {
                setIsListening(false);
                releaseMicLease('assistant-dictation');
            };

            recognitionRef.current = recognition;
            try {
                await acquireMicLeaseReady('assistant-dictation');
                recognition.start();
            } catch {
                setIsListening(false);
                releaseMicLease('assistant-dictation');
            }
        }
    };

    const getFilename = () => {
        const dateStr = new Date().toLocaleDateString('zh-TW', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '-');
        const title = meetingTitle.trim() || "會議記錄";
        const safeTitle = title.replace(/[\\/:*?"<>|]/g, "_");
        return `${safeTitle}_${dateStr}`;
    };

    return (
        <div
            className="h-full border-l border-zinc-200 dark:border-zinc-800 bg-surface flex flex-col z-20 shadow-2xl relative w-full md:w-[clamp(280px,38vw,384px)] lg:w-[var(--assistant-w)] shrink-0"
            style={{
                '--assistant-w': `${width}px`,
                transition: isResizing ? 'none' : 'width 0.3s ease'
            } as React.CSSProperties}
        >
            <div
                className="hidden lg:block absolute left-0 top-0 w-1 h-full cursor-col-resize hover:bg-primary/50 z-50 transition-colors"
                onMouseDown={startResizing}
            />

            <div className="p-4 border-b border-zinc-200 dark:border-zinc-800 bg-surface/95 backdrop-blur-sm shrink-0 z-10">
                <h2 className="font-bold text-content flex items-center gap-2">
                    <svg className="w-4 h-4 text-secondary" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                    AI 會議助手
                </h2>
                <div className="flex mt-3 bg-zinc-200/70 dark:bg-zinc-900 rounded-xl p-1 border border-zinc-300/70 dark:border-zinc-800">
                    <button onClick={() => setActiveTab('analysis')} className={`flex-1 py-1.5 font-semibold rounded-lg transition-all text-xs ${activeTab === 'analysis' ? 'bg-surface text-content shadow-sm dark:bg-zinc-700 dark:text-white' : 'text-zinc-600 dark:text-zinc-400 hover:text-content'}`}>會議摘要</button>
                    <button onClick={() => setActiveTab('chat')} className={`flex-1 py-1.5 font-semibold rounded-lg transition-all text-xs ${activeTab === 'chat' ? 'bg-surface text-content shadow-sm dark:bg-zinc-700 dark:text-white' : 'text-zinc-600 dark:text-zinc-400 hover:text-content'}`}>AI 對話</button>
                </div>
            </div>

            <div className="flex-1 bg-background/40 relative min-h-0 flex flex-col overflow-hidden">
                {/* ANALYSIS TAB CONTENT */}
                {activeTab === 'analysis' && (
                    <div className="flex-1 flex flex-col relative min-h-0 h-full">
                        <div className="flex-1 overflow-y-auto p-4 custom-scrollbar space-y-4">
                            {error && (
                                <div role="alert" className="p-3 bg-red-500/10 border border-red-500/30 rounded-xl text-sm text-red-700 dark:text-red-200 animate-fade-in-up">
                                    {error}
                                </div>
                            )}

                            {!hasContent && !analysisResult ? (
                                <div className="flex flex-col mt-4">
                                    {/* Upload Box replaces Empty State */}
                                    <div className="p-5 rounded-2xl bg-surface/90 border border-zinc-200 dark:border-zinc-800 shadow-lg w-full max-w-lg mx-auto">
                                        <div className="flex items-center justify-between mb-4">
                                            <h3 className="text-sm font-bold text-content flex items-center gap-2">
                                                <svg className="w-5 h-5 text-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 19a2 2 0 01-2-2V7a2 2 0 012-2h4l2 2h4a2 2 0 012 2v1M5 19h14a2 2 0 002-2v-5a2 2 0 00-2-2H9a2 2 0 00-2 2v5a2 2 0 01-2 2z" /></svg>
                                                補充參考資料
                                            </h3>
                                            <span className="text-xs font-medium text-zinc-600 dark:text-zinc-300 bg-zinc-200/80 dark:bg-zinc-800/80 px-2.5 py-0.5 rounded-full">{safeTemporaryFiles.length} / 20</span>
                                        </div>
                                        <div className="space-y-3">
                                            <div className="max-h-48 overflow-y-auto custom-scrollbar pr-1 space-y-1.5 min-h-[80px]">
                                                {safeTemporaryFiles.map(file => (
                                                    <div key={file.id} className="group flex items-center justify-between bg-zinc-100 dark:bg-zinc-800/80 hover:bg-zinc-200/80 dark:hover:bg-zinc-700/80 border border-zinc-200 dark:border-zinc-700/60 hover:border-zinc-400 dark:hover:border-zinc-500 rounded-xl px-3 py-2 transition-all text-left">
                                                        <div className="flex items-center gap-3 overflow-hidden">
                                                            <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                                                                <svg className="w-4 h-4 text-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                                                            </div>
                                                            <span className="text-sm font-medium text-content truncate" title={file.name}>{file.name}</span>
                                                        </div>
                                                        <button onClick={() => removeTemporaryFile(file.id)} aria-label={`移除 ${file.name}`} className="text-zinc-500 hover:text-red-500 opacity-75 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-all p-1.5 hover:bg-red-500/10 rounded-lg" title="移除">
                                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                                                        </button>
                                                    </div>
                                                ))}
                                                {safeTemporaryFiles.length === 0 && (
                                                    <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); contextFileInputRef.current?.click(); } }} className="h-full min-h-[120px] flex flex-col items-center justify-center text-zinc-600 dark:text-zinc-400 border-2 border-dashed border-zinc-300 dark:border-zinc-700/70 hover:border-primary/50 hover:bg-primary/5 transition-all rounded-xl relative cursor-pointer px-4 text-center" onClick={() => contextFileInputRef.current?.click()}>
                                                        <svg className="w-8 h-8 opacity-70 mb-2 text-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" /></svg>
                                                        <span className="text-sm font-medium text-content">點擊上傳欲分析的檔案</span>
                                                        <span className="text-xs text-zinc-600 dark:text-zinc-400 mt-1">支援 PDF, Word, Excel, TXT 等</span>
                                                    </div>
                                                )}
                                            </div>
                                            <input type="file" multiple ref={contextFileInputRef} onChange={handleContextFileChange} className="hidden" accept=".txt,.json,.md,.csv,.pdf,.doc,.docx,.xls,.xlsx" />
                                            <div className="grid grid-cols-1 gap-3 pt-2 border-t border-zinc-200 dark:border-zinc-800/70 mt-4">
                                                {/* Template Selector */}
                                                <div className="flex items-center gap-2">
                                                    <svg className="w-4 h-4 text-zinc-600 dark:text-zinc-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                                                    <select
                                                        value={settings.activeTemplateId}
                                                        onChange={(e) => updateSettings({ activeTemplateId: e.target.value })}
                                                        aria-label="選擇摘要範本"
                                                        className="flex-1 bg-background dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-xl px-3 py-2 text-xs text-content focus:outline-none focus:border-primary transition-colors"
                                                    >
                                                        {(settings.reportTemplates || []).map(t => (
                                                            <option key={t.id} value={t.id}>{t.name}</option>
                                                        ))}
                                                    </select>
                                                </div>
                                                <div className="grid grid-cols-2 gap-3">
                                                <button onClick={() => contextFileInputRef.current?.click()} disabled={isParsing} className="py-2.5 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 border border-zinc-300 dark:border-zinc-700 hover:border-zinc-400 dark:hover:border-zinc-500 rounded-xl text-sm font-medium text-content transition-all flex items-center justify-center gap-2 disabled:opacity-50">
                                                    {isParsing ? (
                                                        <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                                                    ) : (
                                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
                                                    )}
                                                    {isParsing ? "解析中..." : "批次上傳"}
                                                </button>
                                                <button 
                                                    disabled={safeTemporaryFiles.length === 0 || isAnalyzing}
                                                    onClick={() => handleAnalyze()}
                                                    className="py-2.5 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white rounded-xl text-sm font-bold transition-all shadow-lg shadow-blue-900/20 flex items-center justify-center gap-2 border border-blue-500/50 disabled:opacity-50 disabled:grayscale"
                                                >
                                                    {isAnalyzing ? (
                                                        <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                                                    ) : (
                                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                                                    )}
                                                    直接生成
                                                </button>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                    <p className="text-center text-xs text-zinc-600 dark:text-zinc-400 mt-5 select-none">
                                        或是開始會議並錄音，AI 會自動整理重點內容...
                                    </p>
                                </div>
                            ) : (
                                <>
                                    {!analysisResult && (
                                        <div className="flex flex-col gap-3 mt-10">
                                            <p className="text-sm text-center text-zinc-600 dark:text-zinc-400 mb-2">
                                                使用 <span className="font-bold text-primary uppercase ml-1">{settings.provider}</span> 生成報告
                                            </p>

                                            <button
                                                onClick={() => handleAnalyze()}
                                                disabled={isAnalyzing}
                                                className="group relative w-full py-4 bg-gradient-to-r from-blue-600/20 to-purple-600/20 hover:from-blue-600/30 hover:to-purple-600/30 border border-blue-500/40 text-content dark:text-blue-100 rounded-xl font-semibold flex items-center justify-center gap-2 transition-all overflow-hidden"
                                            >
                                                <div className={`absolute inset-0 bg-gradient-to-r from-blue-500/10 to-purple-500/10 transition-transform duration-1000 ${isAnalyzing ? 'translate-x-full' : '-translate-x-full group-hover:translate-x-0'}`}></div>
                                                {isAnalyzing ? (
                                                    <>
                                                        <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                                                        分析中...
                                                    </>
                                                ) : (
                                                    <>
                                                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19.428 15.428a2 2 0 00-1.022-.547l-2.384-.477a6 6 0 00-3.86.517l-.318.158a6 6 0 01-3.86.517L6.05 15.21a2 2 0 00-1.806.547M8 4h8l-1 1v5.172a2 2 0 00.586 1.414l5 5c1.26 1.26.367 3.414-1.415 3.414H4.828c-1.782 0-2.674-2.154-1.414-3.414l5-5A2 2 0 009 10.172V5L8 4z" /></svg>
                                                        直接生成 (預設)
                                                    </>
                                                )}
                                            </button>
                                        </div>
                                    )}

                                    {analysisResult && (
                                        <div className="animate-fade-in-up pb-2">
                                            <div className="flex items-center justify-between mb-3">
                                                <h3 className="text-xs font-bold text-zinc-600 dark:text-zinc-300 uppercase tracking-wider">分析結果</h3>
                                                <div className="flex gap-2 relative" ref={downloadMenuRef}>
                                                    <button onClick={() => setAnalysisResult(null)} className="p-1.5 hover:bg-zinc-200 dark:hover:bg-zinc-800 rounded-lg text-zinc-600 dark:text-zinc-400 hover:text-content transition-colors" title="清除" aria-label="清除分析結果">
                                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                                                    </button>
                                                    <button
                                                        onClick={() => setShowDownloadMenu(!showDownloadMenu)}
                                                        className="p-1.5 hover:bg-zinc-200 dark:hover:bg-zinc-800 rounded-lg text-primary transition-colors"
                                                        title="下載"
                                                        aria-label="下載分析結果"
                                                    >
                                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                                                    </button>
                                                    {showDownloadMenu && (
                                                        <div className="absolute right-0 top-full mt-2 w-36 bg-surface border border-zinc-300 dark:border-zinc-700 rounded-xl shadow-xl z-50 overflow-hidden">
                                                            <button onClick={() => { downloadAsWord(analysisResult, `${getFilename()}.doc`); setShowDownloadMenu(false); }} className="w-full text-left px-4 py-2 text-xs font-medium text-content hover:bg-zinc-100 dark:hover:bg-zinc-700 flex items-center gap-2"><span className="font-bold text-blue-600 dark:text-blue-400">W</span> Word</button>
                                                            <button onClick={() => { downloadAsPDF(analysisResult, `${getFilename()}.pdf`); setShowDownloadMenu(false); }} className="w-full text-left px-4 py-2 text-xs font-medium text-content hover:bg-zinc-100 dark:hover:bg-zinc-700 flex items-center gap-2"><span className="font-bold text-red-600 dark:text-red-400">P</span> PDF</button>
                                                            <button onClick={() => { downloadAsMarkdown(analysisResult, `${getFilename()}.md`); setShowDownloadMenu(false); }} className="w-full text-left px-4 py-2 text-xs font-medium text-content hover:bg-zinc-100 dark:hover:bg-zinc-700 flex items-center gap-2"><span className="font-bold text-zinc-600 dark:text-zinc-300">M</span> Markdown</button>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>

                                            {/* Regenerate with Template Toolbar */}
                                            <div className="mb-3 p-3 bg-surface/90 border border-zinc-200 dark:border-zinc-800 rounded-xl space-y-2" ref={templateManagerRef}>
                                                <div className="flex items-center gap-2">
                                                    <svg className="w-4 h-4 text-primary shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                                                    <select
                                                        value={settings.activeTemplateId}
                                                        onChange={(e) => updateSettings({ activeTemplateId: e.target.value })}
                                                        aria-label="摘要範本"
                                                        className="flex-1 bg-background dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-content focus:outline-none focus:border-primary transition-colors min-w-0"
                                                    >
                                                        {(settings.reportTemplates || []).map(t => (
                                                            <option key={t.id} value={t.id}>{t.name}</option>
                                                        ))}
                                                    </select>
                                                    <button
                                                        onClick={() => handleRegenerateWithTemplate()}
                                                        disabled={isAnalyzing}
                                                        className="px-3 py-1.5 bg-primary hover:bg-primary/90 text-white rounded-lg text-xs font-semibold transition-colors disabled:opacity-50 flex items-center gap-1.5 shrink-0"
                                                        title="使用選定的範本重新生成"
                                                    >
                                                        {isAnalyzing ? (
                                                            <svg className="animate-spin w-3.5 h-3.5" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                                                        ) : (
                                                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                                                        )}
                                                        重新生成
                                                    </button>
                                                    <button
                                                        onClick={() => setShowTemplateManager(!showTemplateManager)}
                                                        className={`p-1.5 rounded-lg transition-colors shrink-0 ${showTemplateManager ? 'bg-primary/20 text-primary' : 'text-zinc-600 dark:text-zinc-400 hover:text-content hover:bg-zinc-200 dark:hover:bg-zinc-800'}`}
                                                        title="管理範本"
                                                        aria-label="管理範本"
                                                    >
                                                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                                                    </button>
                                                </div>

                                                {/* Template Manager Panel */}
                                                {showTemplateManager && (
                                                    <div className="mt-2 p-3 bg-zinc-100/90 dark:bg-zinc-800/80 border border-zinc-300 dark:border-zinc-700/60 rounded-xl space-y-2 animate-fade-in-up">
                                                        <div className="flex items-center justify-between">
                                                            <span className="text-xs text-zinc-700 dark:text-zinc-300 font-semibold">📄 會議範本管理</span>
                                                            {!isAddingTemplate && (
                                                                <button onClick={() => setIsAddingTemplate(true)} className="text-xs font-medium text-primary hover:underline flex items-center gap-1 px-2 py-0.5 rounded bg-primary/10">
                                                                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
                                                                    新增範本
                                                                </button>
                                                            )}
                                                        </div>

                                                        {isAddingTemplate ? (
                                                            <div className="space-y-2 p-2.5 bg-background/80 rounded-lg border border-zinc-300 dark:border-zinc-700/70 animate-fade-in-up">
                                                                <input
                                                                    type="text"
                                                                    placeholder="範本名稱 (例: 📋 專案進度報告)"
                                                                    value={newTemplateName}
                                                                    onChange={(e) => setNewTemplateName(e.target.value)}
                                                                    className="w-full bg-surface dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-600 rounded-lg px-3 py-1.5 text-xs text-content focus:border-primary outline-none"
                                                                    autoFocus
                                                                />
                                                                <textarea
                                                                    placeholder="範本指令 (例: 請整理一份專案進度報告，包含...)"
                                                                    value={newTemplatePrompt}
                                                                    onChange={(e) => setNewTemplatePrompt(e.target.value)}
                                                                    className="w-full bg-surface dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-600 rounded-lg px-3 py-1.5 text-xs text-content focus:border-primary outline-none h-20 resize-none leading-relaxed"
                                                                />
                                                                <div className="flex justify-end gap-2">
                                                                    <button onClick={() => { setIsAddingTemplate(false); setNewTemplateName(''); setNewTemplatePrompt(''); }} className="text-xs text-zinc-600 dark:text-zinc-400 hover:text-content px-2 py-1">取消</button>
                                                                    <button onClick={handleAddTemplate} disabled={!newTemplateName.trim() || !newTemplatePrompt.trim()} className="text-xs font-medium bg-primary hover:bg-primary/90 text-white px-3 py-1 rounded-lg disabled:opacity-50">儲存</button>
                                                                </div>
                                                            </div>
                                                        ) : (
                                                            <div className="space-y-1 max-h-48 overflow-y-auto custom-scrollbar">
                                                                {(settings.reportTemplates || []).map(template => (
                                                                    <div key={template.id} className="group flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-zinc-200/70 dark:hover:bg-zinc-700/50 transition-colors">
                                                                        <button
                                                                            onClick={() => {
                                                                                updateSettings({ activeTemplateId: template.id });
                                                                                setShowTemplateManager(false);
                                                                                handleRegenerateWithTemplate(template.id);
                                                                            }}
                                                                            className={`flex-1 text-left text-xs truncate transition-colors ${
                                                                                settings.activeTemplateId === template.id
                                                                                    ? 'text-primary font-semibold'
                                                                                    : 'text-zinc-700 dark:text-zinc-300 group-hover:text-content'
                                                                            }`}
                                                                            title={template.prompt}
                                                                        >
                                                                            {settings.activeTemplateId === template.id && <span className="mr-1">✓</span>}
                                                                            {template.name}
                                                                        </button>
                                                                        {!template.isDefault && (
                                                                            <button
                                                                                onClick={(e) => { e.stopPropagation(); handleDeleteTemplate(template.id); }}
                                                                                className="text-zinc-500 hover:text-red-500 opacity-75 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 transition-all"
                                                                                title="刪除此範本"
                                                                                aria-label={`刪除範本 ${template.name}`}
                                                                            >
                                                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                                                                            </button>
                                                                        )}
                                                                    </div>
                                                                ))}
                                                            </div>
                                                        )}
                                                    </div>
                                                )}
                                            </div>

                                            <div className="prose dark:prose-invert prose-sm max-w-none bg-surface p-4 rounded-xl border border-zinc-200 dark:border-zinc-800/70 shadow-inner">
                                                <div className="whitespace-pre-wrap font-mono text-sm leading-relaxed text-content">
                                                    {analysisResult}
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>

                        {/* Analysis Input Bar (Fixed Bottom, Force Visible) */}
                        <form
                            onSubmit={handleAnalysisSubmit}
                            className="shrink-0 p-4 border-t border-zinc-200 dark:border-zinc-800 bg-surface/95 backdrop-blur-sm z-10"
                        >
                            <div className="relative flex items-center gap-2">
                                {/* Preset Commands Button */}
                                <div className="relative" ref={presetsMenuRef}>
                                    <button
                                        type="button"
                                        onClick={() => setShowPresetsMenu(!showPresetsMenu)}
                                        className={`p-3 rounded-xl transition-all ${showPresetsMenu ? 'bg-primary text-white shadow-sm' : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:text-primary hover:bg-zinc-200 dark:hover:bg-zinc-700'}`}
                                        title="常用指令"
                                        aria-label="常用指令"
                                    >
                                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                                    </button>

                                    {/* Presets Popover */}
                                    {showPresetsMenu && (
                                        <div className="absolute bottom-full left-0 mb-3 w-72 bg-surface border border-zinc-300 dark:border-zinc-700 rounded-2xl shadow-2xl z-50 overflow-hidden flex flex-col max-h-[400px]">
                                            <div className="p-3 border-b border-zinc-200 dark:border-zinc-700 flex justify-between items-center bg-zinc-100/80 dark:bg-zinc-900/50">
                                                <h3 className="text-sm font-semibold text-content">常用指令</h3>
                                                {!isAddingPreset && (
                                                    <button onClick={() => setIsAddingPreset(true)} className="text-xs font-medium text-primary hover:underline flex items-center gap-1">
                                                        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
                                                        新增
                                                    </button>
                                                )}
                                            </div>

                                            <div className="overflow-y-auto p-2 custom-scrollbar">
                                                {isAddingPreset ? (
                                                    <div className="space-y-3 p-1 animate-fade-in-up">
                                                        <input
                                                            type="text"
                                                            placeholder="按鈕名稱 (例: 整理摘要)"
                                                            value={newPresetName}
                                                            onChange={(e) => setNewPresetName(e.target.value)}
                                                            className="w-full bg-background dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-600 rounded-lg px-2.5 py-1.5 text-xs text-content focus:border-primary outline-none"
                                                            autoFocus
                                                        />
                                                        <textarea
                                                            placeholder="完整指令 (例: 請幫我整理...)"
                                                            value={newPresetPrompt}
                                                            onChange={(e) => setNewPresetPrompt(e.target.value)}
                                                            className="w-full bg-background dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-600 rounded-lg px-2.5 py-1.5 text-xs text-content focus:border-primary outline-none h-20 resize-none leading-relaxed"
                                                        />
                                                        <div className="flex justify-end gap-2">
                                                            <button onClick={() => setIsAddingPreset(false)} className="text-xs text-zinc-600 dark:text-zinc-400 hover:text-content px-2 py-1">取消</button>
                                                            <button onClick={handleAddPreset} className="text-xs font-medium bg-primary hover:bg-primary/90 text-white px-3 py-1.5 rounded-lg">儲存</button>
                                                        </div>
                                                    </div>
                                                ) : (
                                                    <div className="space-y-1">
                                                        {(settings.presetCommands || []).map(preset => (
                                                            <div key={preset.id} className="group flex items-center gap-2 p-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-700/50 transition-colors">
                                                                <button
                                                                    onClick={() => handleSelectPreset(preset.prompt)}
                                                                    className="flex-1 text-left text-sm text-content truncate"
                                                                    title={preset.prompt}
                                                                >
                                                                    {preset.name}
                                                                </button>
                                                                <button
                                                                    onClick={(e) => { e.stopPropagation(); handleDeletePreset(preset.id); }}
                                                                    className="text-zinc-500 hover:text-red-500 opacity-75 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1"
                                                                    title="刪除"
                                                                    aria-label={`刪除常用指令 ${preset.name}`}
                                                                >
                                                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                                                                </button>
                                                            </div>
                                                        ))}
                                                        {(settings.presetCommands || []).length === 0 && (
                                                            <div className="text-center text-xs text-zinc-600 dark:text-zinc-400 py-4">暫無常用指令</div>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>

                                <div className="relative flex-1">
                                    <input
                                        type="text"
                                        value={analysisInput}
                                        onChange={(e) => setAnalysisInput(e.target.value)}
                                        placeholder={analysisResult ? "輸入調整指令 (例: 只列生管欠料與交期、整理客訴明細)..." : "輸入指令 (例: 僅整理營業急單與出貨日、依事實精簡摘要)..."}
                                        disabled={isAnalyzing}
                                        className="w-full bg-background dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-600 rounded-xl pl-4 pr-10 py-3 focus:outline-none focus:border-secondary focus:ring-1 focus:ring-secondary transition-all shadow-sm text-content text-sm placeholder:text-zinc-500 dark:placeholder:text-zinc-400"
                                    />
                                    <button
                                        type="submit"
                                        disabled={!analysisInput.trim() || isAnalyzing}
                                        aria-label="執行指令"
                                        className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 bg-secondary text-white rounded-lg hover:bg-secondary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                        {isAnalyzing ? (
                                            <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                                        ) : (
                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                                        )}
                                    </button>
                                </div>
                            </div>
                        </form>
                    </div>
                )}

                {/* CHAT TAB CONTENT */}
                {activeTab === 'chat' && (
                    <div className="absolute inset-0 flex flex-col p-4">
                        <div ref={chatContainerRef} className="flex-1 overflow-y-auto space-y-4 mb-4 pr-1 custom-scrollbar">
                            {chatHistory.length === 0 && !isChatting ? (
                                <div className="text-center text-zinc-600 dark:text-zinc-400 mt-10 text-sm space-y-2">
                                    <svg className="w-10 h-10 mx-auto text-zinc-500 dark:text-zinc-500 mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" /></svg>
                                    <p className="font-medium text-content">您可以隨時輸入文字或語音與 AI 對話。</p>
                                    <p className="text-zinc-600 dark:text-zinc-400 text-xs">上傳檔案或啟動會議後，AI 將能使用更多背景資料回答。</p>
                                </div>
                            ) : (
                                <>
                                    {chatHistory.map(msg => (
                                        <div key={msg.id} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'} animate-fade-in-up`}>
                                            <div className={`px-3.5 py-2.5 rounded-xl max-w-[90%] shadow-sm text-sm leading-relaxed ${msg.role === 'user'
                                                ? 'bg-blue-500/15 dark:bg-blue-600/20 text-content rounded-br-none border border-blue-500/30'
                                                : 'bg-surface dark:bg-zinc-800 text-content rounded-tl-none border border-zinc-200 dark:border-zinc-700'
                                                }`}>
                                                {msg.content}
                                            </div>
                                        </div>
                                    ))}
                                    {isChatting && (
                                        <div className="flex justify-start">
                                            <div className="bg-surface dark:bg-zinc-800 rounded-2xl rounded-tl-none px-4 py-3 text-zinc-500 border border-zinc-200 dark:border-zinc-700 flex items-center gap-1">
                                                <span className="w-1.5 h-1.5 bg-zinc-500 rounded-full animate-bounce"></span>
                                                <span className="w-1.5 h-1.5 bg-zinc-500 rounded-full animate-bounce delay-100"></span>
                                                <span className="w-1.5 h-1.5 bg-zinc-500 rounded-full animate-bounce delay-200"></span>
                                            </div>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>

                        <form onSubmit={handleChatSubmit} className="mt-auto relative shrink-0">
                            <div className="relative flex items-center">
                                <input
                                    type="text"
                                    value={chatInput}
                                    onChange={(e) => setChatInput(e.target.value)}
                                    placeholder={isListening ? "正在聆聽中..." : "輸入文字或點擊麥克風語音對話..."}
                                    disabled={isChatting}
                                    className={`w-full bg-surface dark:bg-zinc-900 border ${isListening ? 'border-red-500/50 shadow-[0_0_10px_rgba(239,68,68,0.2)]' : 'border-zinc-300 dark:border-zinc-700'} rounded-xl pl-10 pr-10 py-3 focus:outline-none focus:border-secondary focus:ring-1 focus:ring-secondary transition-all shadow-sm disabled:opacity-50 text-sm text-content placeholder:text-zinc-500 dark:placeholder:text-zinc-400`}
                                />
                                <button
                                    type="button"
                                    onClick={toggleListening}
                                    disabled={isChatting}
                                    aria-label={isListening ? '停止語音輸入' : '開始語音輸入'}
                                    className={`absolute left-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full transition-all ${isListening
                                        ? 'text-red-500 hover:bg-red-500/10 animate-pulse'
                                        : 'text-zinc-600 dark:text-zinc-400 hover:text-content hover:bg-zinc-200 dark:hover:bg-zinc-800'
                                        }`}
                                >
                                    {isListening ? (
                                        <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 2.34 9 4v6c0 1.66 1.34 3 3 3z" /><path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" /></svg>
                                    ) : (
                                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" /></svg>
                                    )}
                                </button>
                                <button
                                    type="submit"
                                    disabled={!chatInput.trim() || isChatting}
                                    aria-label="傳送對話訊息"
                                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 bg-secondary text-white rounded-lg hover:bg-secondary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" /></svg>
                                </button>
                            </div>
                        </form>
                    </div>
                )}
            </div>
        </div>
    );
};

export default AssistantPanel;