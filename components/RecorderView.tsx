import React, { useEffect, useRef, useState } from 'react';
import { useAudioRecorder, AudioFormat } from '../hooks/useAudioRecorder';
import { useApp } from '../contexts/AppContext';
import { useWakeLock } from '../hooks/useWakeLock';
import RecordingDimOverlay from './RecordingDimOverlay';

// --- Sub-Component: Recorder Tab ---
const RecorderTab: React.FC = () => {
    const { settings, updateSettings, profiles } = useApp();
    const { requestWakeLock, releaseWakeLock } = useWakeLock();
    const [manualDimSignal, setManualDimSignal] = useState(0);
    const {
        isRecording,
        isPaused,
        duration,
        volume,
        frequencyData,
        blob,
        error,
        isProcessing: isRecordingProcessing,
        startRecording,
        pauseRecording,
        resumeRecording,
        stopRecording
    } = useAudioRecorder();

    const [selectedFormat, setSelectedFormat] = useState<AudioFormat>('m4a');
    const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
    const [selectedMicId, setSelectedMicId] = useState<string>(settings.selectedMicrophoneId || '');
    const canvasRef = useRef<HTMLCanvasElement>(null);

    // Analysis State
    const [isSummarizing, setIsSummarizing] = useState(false);
    const [summaryResult, setSummaryResult] = useState<string | null>(null);
    const [analysisError, setAnalysisError] = useState<string | null>(null);
    const [copiedSummary, setCopiedSummary] = useState(false);

    // Fetch Devices
    useEffect(() => {
        if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
            return;
        }
        const getDevices = async () => {
            try {
                const devices = await navigator.mediaDevices.enumerateDevices();
                const inputs = devices.filter(d => d.kind === 'audioinput');
                setAudioDevices(inputs);
                if (!selectedMicId && inputs.length > 0) {
                    const def = inputs.find(d => d.deviceId === 'default');
                    setSelectedMicId(def ? 'default' : inputs[0].deviceId);
                }
            } catch (err) {
                console.error("Error fetching devices", err);
            }
        };
        getDevices();
        if (navigator.mediaDevices.addEventListener) {
            navigator.mediaDevices.addEventListener('devicechange', getDevices);
            return () => navigator.mediaDevices.removeEventListener('devicechange', getDevices);
        }
    }, []);

    useEffect(() => {
        if (settings.selectedMicrophoneId) {
            setSelectedMicId(settings.selectedMicrophoneId);
        }
    }, [settings.selectedMicrophoneId]);

    // Reset summary when starting new recording; ensure wake lock releases if OS stops recording
    useEffect(() => {
        if (isRecording) {
            setSummaryResult(null);
            setAnalysisError(null);
        } else {
            releaseWakeLock();
        }
    }, [isRecording, releaseWakeLock]);

    const formatTime = (seconds: number) => {
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        const s = seconds % 60;
        return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    };

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const width = canvas.width;
        const height = canvas.height;
        const barWidth = (width / frequencyData.length) * 2.5;
        let x = 0;
        for (let i = 0; i < frequencyData.length; i++) {
            const barHeight = (frequencyData[i] / 255) * height;
            const gradient = ctx.createLinearGradient(0, height, 0, height - barHeight);
            gradient.addColorStop(0, '#3b82f6');
            gradient.addColorStop(1, '#a855f7');
            ctx.fillStyle = gradient;
            ctx.fillRect(x, height - barHeight, barWidth, barHeight);
            x += barWidth + 1;
        }
    }, [frequencyData, isRecording]);

    // Audio Playback URL Management
    const [audioUrl, setAudioUrl] = useState<string | null>(null);

    useEffect(() => {
        if (blob) {
            const url = URL.createObjectURL(blob);
            setAudioUrl(url);
            return () => {
                URL.revokeObjectURL(url);
                setAudioUrl(null);
            };
        } else {
            setAudioUrl(null);
        }
    }, [blob]);

    const getFileName = () => {
        const now = new Date();
        const pad = (n: number) => n.toString().padStart(2, '0');
        const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
        const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
        return `Recording_${date}_${time}`;
    };

    const getResolvedExtension = (audioBlob: Blob): AudioFormat => {
        const type = audioBlob.type.toLowerCase();
        if (type.includes('mp4') || type.includes('aac') || type.includes('m4a')) return 'm4a';
        if (type.includes('webm')) return 'webm';
        if (type.includes('mpeg') || type.includes('mp3')) return 'mp3';
        if (type.includes('wav')) return 'wav';
        return selectedFormat;
    };

    const handleSave = async () => {
        if (!blob) return;
        const fileExt = getResolvedExtension(blob);
        const mime = fileExt === 'm4a' ? 'audio/mp4' : `audio/${fileExt}`;
        try {
            if ('showSaveFilePicker' in window) {
                const handle = await (window as any).showSaveFilePicker({
                    suggestedName: `${getFileName()}.${fileExt}`,
                    types: [{
                        description: 'Audio File',
                        accept: { [mime]: [`.${fileExt}`] },
                    }],
                });
                const writable = await handle.createWritable();
                await writable.write(blob);
                await writable.close();
            } else {
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `${getFileName()}.${fileExt}`;
                a.click();
                URL.revokeObjectURL(url);
            }
        } catch (err) {
            console.error('Save cancelled or failed', err);
        }
    };

    const handleGenerateSummary = async () => {
        if (!blob) return;
        setIsSummarizing(true);
        setAnalysisError(null);
        setSummaryResult(null);

        try {
            const fileExt = getResolvedExtension(blob);
            const file = new File([blob], `recording.${fileExt}`, { type: blob.type });
            const { transcribeAudioFile, buildTranscriptionContextHint } = await import('../services/fileUploadService');
            const activeProfile = profiles.find(p => p.id === settings.currentProfileId);
            const contextHint = buildTranscriptionContextHint(activeProfile);
            const transcript = await transcribeAudioFile(file, settings, contextHint);
            const { generateSummaryFromText } = await import('../services/analysisService');
            const summary = await generateSummaryFromText(transcript, settings, formatTime(duration));
            setSummaryResult(summary);
        } catch (err: any) {
            console.error("Summary generation failed", err);
            setAnalysisError(err.message || "生成摘要失敗");
        } finally {
            setIsSummarizing(false);
        }
    };

    return (
        <div className="flex flex-col items-center justify-start pt-8 sm:pt-12 min-h-full w-full max-w-5xl px-4 sm:px-6 mx-auto animate-fade-in pb-10">
            {/* Visualizer Area */}
            <div className="relative w-full max-w-4xl h-32 bg-surface/90 rounded-2xl border border-zinc-200 dark:border-zinc-800 mb-6 overflow-hidden flex items-center justify-center shadow-inner">
                <canvas ref={canvasRef} width={600} height={128} className="w-full h-full opacity-80" />
                {!isRecording && !blob && (
                    <div className="absolute text-zinc-600 dark:text-zinc-400 text-sm font-mono">等待錄音...</div>
                )}
                {isRecording && (
                    <div className={`absolute top-4 left-4 flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full border ${
                        isPaused
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40'
                            : 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/40'
                    }`}>
                        <span className={`w-2 h-2 rounded-full ${isPaused ? 'bg-amber-500 dark:bg-amber-400' : 'bg-red-500 animate-pulse'}`} />
                        {isPaused ? '已暫停' : '錄音中'}
                    </div>
                )}
                <div className="absolute top-4 right-4 font-mono text-2xl font-bold text-primary tabular-nums drop-shadow-sm">
                    {formatTime(duration)}
                </div>
            </div>

            {/* Controls */}
            <div className="flex flex-col items-center gap-6 w-full max-w-md">
                <div className="flex flex-wrap items-center gap-3 w-full justify-center">
                    <select
                        value={selectedFormat}
                        onChange={(e) => setSelectedFormat(e.target.value as AudioFormat)}
                        disabled={isRecording}
                        aria-label="錄音格式"
                        className="bg-surface border border-zinc-300 dark:border-zinc-700 rounded-xl px-3.5 py-2 text-sm text-content focus:border-primary outline-none disabled:opacity-50"
                    >
                        <option value="m4a">M4A (AAC 推薦)</option>
                        <option value="mp3">MP3 (通用格式)</option>
                        <option value="wav">WAV (無損 PCM)</option>
                        <option value="webm">WebM (輕量)</option>
                    </select>
                    <select
                        value={selectedMicId}
                        onChange={(e) => setSelectedMicId(e.target.value)}
                        disabled={isRecording}
                        aria-label="選擇麥克風"
                        className="bg-surface border border-zinc-300 dark:border-zinc-700 rounded-xl px-3.5 py-2 text-sm text-content focus:border-primary outline-none disabled:opacity-50 max-w-[220px] min-w-0"
                    >
                        <option value="">預設麥克風</option>
                        {audioDevices.map(device => (
                            <option key={device.deviceId} value={device.deviceId}>{device.label || `Microphone ${device.deviceId.slice(0, 5)}...`}</option>
                        ))}
                    </select>
                </div>

                <div className="flex items-center gap-5">
                    {!isRecording ? (
                        <button
                            onClick={() => { requestWakeLock(); startRecording(selectedMicId, selectedFormat); }}
                            className="w-16 h-16 rounded-full bg-red-600 hover:bg-red-500 text-white flex items-center justify-center shadow-lg shadow-red-600/25 transition-all hover:scale-105 active:scale-95"
                            title="開始錄音"
                            aria-label="開始錄音"
                        >
                            <svg className="w-6 h-6 fill-current" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" /></svg>
                        </button>
                    ) : (
                        <>
                            {!isPaused ? (
                                <button
                                    onClick={pauseRecording}
                                    className="h-14 px-5 rounded-full bg-amber-500/15 hover:bg-amber-500/25 border border-amber-600/40 dark:border-amber-500/50 text-amber-800 dark:text-amber-300 flex items-center justify-center gap-2 shadow-lg transition-all hover:scale-105 active:scale-95 text-sm font-semibold"
                                    title="暫停錄音"
                                >
                                    <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                                        <rect x="6" y="5" width="4" height="14" rx="1" />
                                        <rect x="14" y="5" width="4" height="14" rx="1" />
                                    </svg>
                                    暫停
                                </button>
                            ) : (
                                <button
                                    onClick={resumeRecording}
                                    className="h-14 px-5 rounded-full bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-600/40 dark:border-emerald-500/50 text-emerald-800 dark:text-emerald-300 flex items-center justify-center gap-2 shadow-lg transition-all hover:scale-105 active:scale-95 text-sm font-semibold"
                                    title="繼續錄音"
                                >
                                    <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                                        <path d="M8 5v14l11-7z" />
                                    </svg>
                                    繼續錄音
                                </button>
                            )}
                            <button
                                onClick={() => { releaseWakeLock(); stopRecording(); }}
                                className="w-14 h-14 rounded-full bg-surface hover:bg-red-500/15 border-2 border-red-500 text-red-600 dark:text-red-400 flex items-center justify-center shadow-lg transition-all hover:scale-105 active:scale-95"
                                title="停止並完成錄音"
                                aria-label="停止並完成錄音"
                            >
                                <div className="w-5 h-5 bg-current rounded-sm" />
                            </button>
                        </>
                    )}
                </div>

                {/* Power-saver auto-dim quick control */}
                <div className="flex flex-wrap items-center justify-center gap-2 text-xs">
                    <span className="text-zinc-600 dark:text-zinc-400">🌙 省電暗屏</span>
                    <select
                        value={settings.autoDimDelay ?? 10}
                        onChange={(e) => updateSettings({ autoDimDelay: Number(e.target.value) })}
                        aria-label="自動省電暗屏秒數"
                        className="bg-surface border border-zinc-300 dark:border-zinc-700 rounded-lg px-2.5 py-1 text-xs text-content focus:border-primary outline-none"
                    >
                        <option value={0}>關閉（保持正常亮度）</option>
                        <option value={5}>5 秒後自動變暗</option>
                        <option value={10}>10 秒後自動變暗</option>
                        <option value={30}>30 秒後自動變暗</option>
                        <option value={60}>60 秒後自動變暗</option>
                    </select>
                    {isRecording && !isPaused && (
                        <button
                            type="button"
                            onClick={() => setManualDimSignal((s) => s + 1)}
                            className="px-2.5 py-1 rounded-lg bg-zinc-200/80 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 border border-zinc-300 dark:border-zinc-700 text-content font-medium transition-colors"
                            title="立即進入省電低亮度顯示"
                        >
                            立即變暗
                        </button>
                    )}
                </div>

                {isRecording && (
                    <p className="text-xs text-zinc-600 dark:text-zinc-400 text-center max-w-sm leading-relaxed">
                        💡 系統已啟用螢幕防休眠；手機瀏覽器錄音請保持螢幕開啟，避免按電源鍵鎖定螢幕導致系統中止麥克風。
                    </p>
                )}

                <RecordingDimOverlay
                    isActive={isRecording && !isPaused}
                    delaySeconds={settings.autoDimDelay ?? 10}
                    durationText={formatTime(duration)}
                    statusLabel="獨立錄音進行中"
                    manualDimSignal={manualDimSignal}
                />

                {isRecordingProcessing && (
                    <div className="text-primary text-sm font-medium animate-pulse">正在處理錄音檔案...</div>
                )}

                {error && (
                    <div role="alert" className="w-full text-center p-3 bg-red-500/10 border border-red-500/40 rounded-xl text-red-600 dark:text-red-300 text-sm leading-relaxed animate-fade-in-up">{error}</div>
                )}
            </div>

            {blob && !isRecording && audioUrl && (
                <div className="flex flex-col items-center gap-4 animate-fade-in-up mt-6 p-4 sm:p-5 bg-surface/90 rounded-2xl border border-zinc-200 dark:border-zinc-700/80 shadow-lg w-full max-w-4xl mb-4">
                    {/* Audio Player */}
                    <div className="w-full">
                        <audio
                            controls
                            src={audioUrl}
                            className="w-full h-10 block rounded-lg focus:outline-none"
                        />
                    </div>

                    {/* Per-recording language mode selection before transcribing */}
                    <div className="flex w-full items-center justify-between gap-2 flex-wrap px-1">
                        <span className="text-xs text-zinc-600 dark:text-zinc-400">轉錄辨識語系：</span>
                        <div className="inline-flex rounded-lg bg-background p-0.5 border border-zinc-300 dark:border-zinc-700">
                            <button
                                type="button"
                                onClick={() => updateSettings({ recordingLanguage: 'zh-TW' })}
                                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                                    settings.recordingLanguage !== 'zh-TW-nan'
                                        ? 'bg-primary text-white'
                                        : 'text-zinc-600 dark:text-zinc-400 hover:text-content'
                                }`}
                            >
                                🇹🇼 標準繁中
                            </button>
                            <button
                                type="button"
                                onClick={() => updateSettings({ recordingLanguage: 'zh-TW-nan' })}
                                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                                    settings.recordingLanguage === 'zh-TW-nan'
                                        ? 'bg-amber-600 text-white'
                                        : 'text-zinc-600 dark:text-zinc-400 hover:text-content'
                                }`}
                            >
                                🇹🇼 國台語混合
                            </button>
                        </div>
                    </div>

                    <div className="flex w-full items-center gap-2.5">
                        <button
                            onClick={handleGenerateSummary}
                            disabled={isSummarizing}
                            className="flex-1 px-4 py-2.5 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white rounded-xl text-sm font-semibold flex items-center justify-center gap-2 transition-all shadow-lg shadow-indigo-500/20 disabled:opacity-50"
                        >
                            {isSummarizing ? (
                                <>
                                    <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                                    分析中...
                                </>
                            ) : (
                                <>
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                                    生成摘要 (AI)
                                </>
                            )}
                        </button>

                        <button onClick={handleSave} className="px-4 py-2.5 bg-zinc-200 dark:bg-zinc-700 hover:bg-zinc-300 dark:hover:bg-zinc-600 text-content rounded-xl text-sm font-semibold flex items-center gap-2 transition-colors">
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                            下載
                        </button>
                    </div>

                    {analysisError && (
                        <div role="alert" className="w-full text-center p-2.5 bg-red-500/10 border border-red-500/30 rounded-lg text-red-600 dark:text-red-300 text-xs animate-fade-in">
                            {analysisError}
                        </div>
                    )}

                    {summaryResult && (
                        <div className="w-full mt-1 animate-fade-in-up">
                            <div className="flex items-center justify-between mb-2">
                                <h3 className="text-xs font-bold text-zinc-600 dark:text-zinc-300 uppercase tracking-wider">分析結果</h3>
                                <button
                                    type="button"
                                    onClick={() => {
                                        navigator.clipboard?.writeText(summaryResult);
                                        setCopiedSummary(true);
                                        setTimeout(() => setCopiedSummary(false), 2000);
                                    }}
                                    className="px-3 py-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 border border-zinc-300 dark:border-zinc-700 text-xs font-medium text-content transition-colors"
                                >
                                    {copiedSummary ? '✅ 已複製' : '📋 複製摘要'}
                                </button>
                            </div>
                            <div className="bg-background/70 border border-zinc-200 dark:border-zinc-700 rounded-xl p-4 sm:p-5 min-h-[220px] max-h-[60dvh] overflow-y-auto custom-scrollbar text-sm text-content whitespace-pre-wrap leading-relaxed">
                                {summaryResult}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

const RecorderView: React.FC = () => {
    return (
        <div className="flex flex-col h-full bg-background">
            <div className="flex flex-col items-center text-center px-4 sm:px-6 pt-5 sm:pt-7 pb-4 bg-surface/75 backdrop-blur-md border-b border-zinc-200 dark:border-zinc-800/70">
                <h2 className="text-2xl font-bold text-content mb-1.5 tracking-tight">獨立錄音室</h2>
                <p className="text-zinc-600 dark:text-zinc-400 text-xs">高品質音訊錄製 · 無 AI 介入 · 本地儲存</p>
            </div>
            <div className="flex-1 overflow-y-auto pb-6 md:pb-0">
                <RecorderTab />
            </div>
        </div>
    );
};

export default RecorderView;
