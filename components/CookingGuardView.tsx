import React, { useState } from 'react';
import { useApp } from '../contexts/AppContext';
import {
    COOK_TASK_PRESETS,
    formatCountdown,
    MOVEMENT_DISTANCE_OPTIONS,
    useCookingGuard,
} from '../contexts/CookingGuardContext';
import { findVoiceOption } from '../utils/voices';
import { loadFamilyMemory } from '../utils/familyMemory';
import VoicePickerGrid from './VoicePickerGrid';
import GasStoveFlame from './GasStoveFlame';

const CookingGuardView: React.FC = () => {
    const { settings, updateSettings } = useApp();
    const [showVoicePicker, setShowVoicePicker] = useState(false);
    const {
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
        saveCallerName,
        isRunning,
        remainingSeconds,
        elapsedSeconds,
        gpsStatusText,
        voiceStatusText,
        voiceListenStatusText,
        previewVoiceNotice,
        isTestingVoice,
        completionMessage,
        triggerManualDim,
        handlePreviewXiaoJiaRenVoice,
        handleStartGuard,
        handleConfirmStoveOff,
        handleExtendMinutes,
        handleToggleVoiceWhileRunning,
    } = useCookingGuard();

    const dimDelay = settings.autoDimDelay ?? 10;
    const activeVoiceOption = findVoiceOption(effectiveVoiceName);
    const activeVoiceText = activeVoiceOption
        ? `${activeVoiceOption.label}（${activeVoiceOption.gender}・${activeVoiceOption.style}）`
        : effectiveVoiceName;
    const xiaoJiaRenNickname = loadFamilyMemory().userNickname?.trim() || '';
    const totalPlannedSeconds = Math.max(60, targetMinutes * 60);
    const progressPercent = isRunning
        ? Math.min(100, Math.max(0, Math.round((remainingSeconds / totalPlannedSeconds) * 100)))
        : 100;

    return (
        <div className="flex flex-col h-full min-h-0 w-full max-w-5xl px-4 sm:px-6 mx-auto pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] md:py-4 gap-3 md:gap-2.5 overflow-y-auto md:overflow-hidden md:justify-between animate-fade-in custom-scrollbar">
            {/* Compact Header Bar */}
            <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-zinc-200/70 dark:border-zinc-800/70">
                <div className="flex items-center gap-2">
                    <h2 className="text-lg font-bold text-content tracking-tight flex items-center gap-1.5 whitespace-nowrap">
                        <span>🔥</span>
                        <span>煮食看火守護</span>
                    </h2>
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-700 dark:text-amber-300 text-[11px] font-semibold whitespace-nowrap">
                        全域常駐安全守護
                    </span>
                </div>
                <p className="text-[11px] text-zinc-600 dark:text-zinc-400">
                    切去其他功能仍背景倒數偵測；切回本頁自動省電暗屏
                </p>
            </div>

            {completionMessage && !isRunning && (
                <div className="shrink-0 w-full px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-800 dark:text-emerald-200 text-xs text-center animate-fade-in-up">
                    {completionMessage}
                </div>
            )}

            {/* Main Content */}
            {!isRunning ? (
                <div className="shrink-0 md:shrink md:flex-1 md:min-h-0 flex flex-col gap-3 md:justify-between md:gap-2.5">
                    {/* Two-Column Balanced Cockpit on Tablet/Desktop */}
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-stretch">
                        {/* Left Column: Cooking Preset + Timer + OLED Auto-dim */}
                        <div className="md:col-span-6 bg-surface/90 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-3.5 sm:p-4 shadow-lg flex flex-col gap-3 md:justify-between">
                            {/* Task Type (2x2 clean grid) */}
                            <div className="space-y-1.5">
                                <label className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 block">
                                    料理情境（可選）
                                </label>
                                <div className="grid grid-cols-2 gap-2">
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
                                                className={`px-2.5 py-2 rounded-xl border text-left transition-all flex items-center gap-2 ${
                                                    active
                                                        ? 'bg-amber-500/15 border-amber-500/60 text-content font-semibold'
                                                        : 'bg-background/70 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:border-amber-500/40'
                                                }`}
                                            >
                                                <span className="text-lg shrink-0">{task.icon}</span>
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
                            <div className="space-y-2 pt-2 border-t border-zinc-200/70 dark:border-zinc-800/80">
                                <div className="flex items-center justify-between">
                                    <label className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                                        看火提醒時間
                                    </label>
                                    <span className="text-sm font-mono font-bold text-amber-600 dark:text-amber-400">
                                        {targetMinutes} 分鐘
                                    </span>
                                </div>
                                <div className="grid grid-cols-5 gap-1.5">
                                    {[5, 10, 15, 20, 30].map((mins) => (
                                        <button
                                            key={mins}
                                            type="button"
                                            onClick={() => savePreferredMinutes(mins)}
                                            className={`py-1.5 rounded-xl border text-xs font-semibold whitespace-nowrap transition-all ${
                                                targetMinutes === mins
                                                    ? 'bg-amber-600 text-white border-amber-600 shadow-sm'
                                                    : 'bg-background/70 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:border-amber-500/50'
                                            }`}
                                        >
                                            {mins} 分
                                        </button>
                                    ))}
                                </div>
                                <div className="flex items-center gap-2">
                                    <span className="text-xs text-zinc-600 dark:text-zinc-400">自訂分鐘：</span>
                                    <input
                                        type="number"
                                        min={1}
                                        max={180}
                                        value={targetMinutes}
                                        onChange={(e) => savePreferredMinutes(Number(e.target.value) || 1)}
                                        className="w-20 bg-background dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-lg px-2 py-1 text-xs font-mono text-content focus:outline-none focus:border-amber-500"
                                    />
                                    <span className="text-xs text-zinc-500">分鐘（1～180）</span>
                                </div>
                            </div>

                            {/* Reminder Voice Selector */}
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-200/70 dark:border-zinc-800/80">
                                <div className="min-w-0 flex items-center gap-1.5">
                                    <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400 shrink-0">🗣️ 提醒人聲</span>
                                    <span className="text-xs font-semibold text-amber-700 dark:text-amber-300 truncate">
                                        {selectedVoiceName ? activeVoiceText : `跟隨小家人・${activeVoiceText}`}
                                    </span>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setShowVoicePicker(true)}
                                    className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-800 dark:text-amber-200 text-xs font-semibold transition-colors shrink-0"
                                >
                                    更換人聲 (30款) ▾
                                </button>
                            </div>

                            {/* Custom Caller Name Selector */}
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-200/70 dark:border-zinc-800/80">
                                <div className="min-w-0 flex items-center gap-1.5 flex-1">
                                    <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400 shrink-0">👤 提醒稱呼</span>
                                    <input
                                        type="text"
                                        maxLength={16}
                                        value={callerName === null ? '' : callerName}
                                        onChange={(e) => saveCallerName(e.target.value)}
                                        placeholder={xiaoJiaRenNickname ? `跟隨：${xiaoJiaRenNickname}` : '自訂稱呼 (例: 媽媽)'}
                                        aria-label="看火守護提醒稱呼"
                                        className="min-w-0 flex-1 max-w-[165px] bg-background dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-lg px-2 py-1 text-xs text-content placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
                                    />
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                    <button
                                        type="button"
                                        onClick={() => saveCallerName('')}
                                        title="語音開頭不加任何稱呼，直接播報提醒"
                                        className={`px-2 py-1 rounded-md text-[11px] border transition-colors ${
                                            callerName === ''
                                                ? 'bg-amber-500/15 border-amber-500/70 text-amber-800 dark:text-amber-200 font-semibold'
                                                : 'bg-background border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:border-amber-500/40'
                                        }`}
                                    >
                                        不稱呼
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => saveCallerName(null)}
                                        title="改回跟隨「小家人」記憶中的使用者暱稱"
                                        className={`px-2 py-1 rounded-md text-[11px] border transition-colors ${
                                            callerName === null
                                                ? 'bg-amber-500/15 border-amber-500/70 text-amber-800 dark:text-amber-200 font-semibold'
                                                : 'bg-background border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:border-amber-500/40'
                                        }`}
                                    >
                                        跟隨小家人
                                    </button>
                                </div>
                            </div>

                            {/* OLED Auto-Dim Selector */}
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-200/70 dark:border-zinc-800/80">
                                <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">🌙 自動省電暗屏</span>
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
                        </div>

                        {/* Right Column: Safety Features (GPS Movement, Midway Check-In, Voice Dismiss) */}
                        <div className="md:col-span-6 bg-surface/90 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-3.5 sm:p-4 shadow-lg flex flex-col gap-2.5 md:justify-between">
                            {/* GPS Movement Guard */}
                            <div className="p-2.5 rounded-xl bg-background/70 border border-zinc-200 dark:border-zinc-800 space-y-2">
                                <label className="flex items-start justify-between gap-2.5 cursor-pointer">
                                    <div className="min-w-0">
                                        <p className="text-xs font-semibold text-content">
                                            📍 離家移動警示（&ge; {movementDistanceMeters} 公尺複測急響）
                                        </p>
                                        <p className="text-[11px] text-zinc-600 dark:text-zinc-400 mt-0.5 leading-snug">
                                            記錄開火高精 GPS；超出距離且 2.5 秒複測確認即響警報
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
                                    <div className="grid grid-cols-3 gap-1.5">
                                        {MOVEMENT_DISTANCE_OPTIONS.map((opt) => {
                                            const selected = movementDistanceMeters === opt.meters;
                                            return (
                                                <button
                                                    key={opt.meters}
                                                    type="button"
                                                    onClick={() => savePreferredDistance(opt.meters)}
                                                    className={`px-2 py-1 rounded-lg border text-left transition-all ${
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

                            {/* Midway Check-In */}
                            <div className="p-2.5 rounded-xl bg-background/70 border border-zinc-200 dark:border-zinc-800 space-y-2">
                                <label className="flex items-start justify-between gap-2.5 cursor-pointer">
                                    <div className="min-w-0">
                                        <p className="text-xs font-semibold text-content">
                                            🔁 中途溫馨關切（每 {midwayIntervalMinutes} 分鐘口頭提示）
                                        </p>
                                        <p className="text-[11px] text-zinc-600 dark:text-zinc-400 mt-0.5 leading-snug">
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

                                <div className={`space-y-1.5 transition-opacity ${enableMidwayCheckIn ? 'opacity-100' : 'opacity-65'}`}>
                                    <div className="grid grid-cols-5 gap-1">
                                        {[1, 2, 3, 5, 10].map((mins) => (
                                            <button
                                                key={mins}
                                                type="button"
                                                onClick={() => {
                                                    savePreferredMidwayMinutes(mins);
                                                    setEnableMidwayCheckIn(true);
                                                }}
                                                className={`py-1 rounded-lg border text-[11px] font-semibold whitespace-nowrap transition-all ${
                                                    midwayIntervalMinutes === mins && enableMidwayCheckIn
                                                        ? 'bg-amber-500/15 border-amber-500/70 text-content'
                                                        : midwayIntervalMinutes === mins
                                                            ? 'bg-amber-500/10 border-amber-500/40 text-content'
                                                            : 'bg-background border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:border-amber-500/40'
                                                }`}
                                            >
                                                {mins}分
                                            </button>
                                        ))}
                                    </div>
                                    <div className="flex items-center gap-2">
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
                                            className="w-16 bg-background dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-lg px-2 py-0.5 text-xs font-mono text-content focus:outline-none focus:border-amber-500"
                                        />
                                        <span className="text-[11px] text-zinc-500">分鐘（1～60）</span>
                                    </div>
                                    {enableMidwayCheckIn && midwayIntervalMinutes >= targetMinutes && (
                                        <p className="text-[11px] text-amber-700 dark:text-amber-300 leading-snug">
                                            💡 關切間隔（{midwayIntervalMinutes} 分）需小於總看火時間（{targetMinutes} 分）才會中途提醒
                                        </p>
                                    )}
                                </div>
                            </div>

                            {/* Voice Dismiss Toggle */}
                            <label className={`flex items-start justify-between gap-2.5 p-2.5 rounded-xl bg-background/70 border border-zinc-200 dark:border-zinc-800 ${voiceSupported ? 'cursor-pointer' : 'opacity-65 cursor-not-allowed'}`}>
                                <div className="min-w-0">
                                    <p className="text-xs font-semibold text-content">
                                        🎙️ 語音聲控解除（說「我關火了 / 解除警報」）
                                    </p>
                                    <p className="text-[11px] text-zinc-600 dark:text-zinc-400 mt-0.5 leading-snug">
                                        {voiceSupported
                                            ? '未佔用麥克風時可直接說「我關火了」、「煮好了」或「解除警報」（含防回音保護）'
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
                        </div>
                    </div>

                    {/* Docked Action Row + Compact Footer */}
                    <div className="shrink-0 space-y-2">
                        {previewVoiceNotice && (
                            <div className="text-xs px-3 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-center">
                                {previewVoiceNotice}
                            </div>
                        )}

                        <div className="flex flex-col sm:flex-row gap-2.5">
                            <button
                                type="button"
                                onClick={handlePreviewXiaoJiaRenVoice}
                                disabled={isTestingVoice}
                                className="sm:w-52 py-3 px-4 rounded-2xl bg-surface/90 hover:bg-amber-500/10 border border-zinc-300 dark:border-zinc-700 hover:border-amber-500/50 text-content font-semibold text-sm transition-colors flex items-center justify-center gap-1.5 disabled:opacity-60 shadow-sm"
                            >
                                <span>{isTestingVoice ? '⏳' : '🔊'}</span>
                                <span>{isTestingVoice ? '連線試聽中...' : '試聽小家人聲音'}</span>
                            </button>
                            <button
                                type="button"
                                onClick={handleStartGuard}
                                className="flex-1 py-3 rounded-2xl bg-gradient-to-r from-amber-600 to-red-600 hover:from-amber-500 hover:to-red-500 text-white font-bold text-base shadow-lg shadow-amber-900/25 transition-all active:scale-[0.99] flex items-center justify-center gap-2"
                            >
                                <span>🔥</span>
                                <span>開始看火守護（{targetMinutes} 分鐘）</span>
                            </button>
                        </div>
                    </div>
                </div>
            ) : (
                /* Running Guard Panel (Centered View) */
                <div className="shrink-0 md:shrink my-auto w-full flex items-center justify-center py-2">
                    <div className="w-full max-w-2xl bg-surface/95 border border-amber-500/45 rounded-2xl p-4 sm:p-6 shadow-2xl space-y-4 animate-fade-in-up">
                        <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-red-500/15 border border-red-500/40 text-red-700 dark:text-red-300 text-xs font-semibold">
                                <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                                {activeTask.icon} {activeTask.label} 看火中
                            </span>
                            <span className="text-xs font-mono text-zinc-600 dark:text-zinc-400">
                                已開火 {formatCountdown(elapsedSeconds)}
                            </span>
                        </div>

                        {/* Gas Stove Animation + Giant Countdown */}
                        <div className="flex flex-col items-center text-center py-1 space-y-2">
                            <GasStoveFlame size="compact" />
                            <p className="text-xs text-zinc-500 dark:text-zinc-400">距離提醒倒數</p>
                            <div className="text-5xl sm:text-6xl font-mono font-bold text-amber-600 dark:text-amber-400 tabular-nums tracking-wider">
                                {formatCountdown(remainingSeconds)}
                            </div>
                            <div className="w-full h-2 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden mt-2">
                                <div
                                    className="h-full bg-gradient-to-r from-amber-500 to-red-500 transition-all duration-1000"
                                    style={{ width: `${progressPercent}%` }}
                                />
                            </div>
                        </div>

                        {(gpsStatusText || voiceStatusText || voiceListenStatusText) && (
                            <div className="space-y-1.5">
                                {voiceStatusText && (
                                    <div className="text-xs px-3 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 leading-snug">
                                        {voiceStatusText}
                                    </div>
                                )}
                                {voiceListenStatusText && (
                                    <div className="flex items-center justify-between gap-2 text-xs px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-800 dark:text-emerald-200 leading-snug">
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
                                    <div className="text-xs px-3 py-1.5 rounded-xl bg-background/80 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 leading-snug">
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
                                    onClick={triggerManualDim}
                                    className="flex-1 py-3 px-3 rounded-xl bg-surface dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 text-xs font-medium text-content hover:border-primary transition-colors whitespace-nowrap"
                                    title="立即切換為 OLED 低耗電暗屏"
                                >
                                    🌙 變暗
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Compact Single-Card Safety Notice Footer */}
            <div className="shrink-0 w-full px-3.5 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-900 dark:text-amber-200/90 leading-snug">
                <span className="font-semibold">⚠️ 居家安全重要提醒（僅作輔助第二道防線）：</span>
                <span>
                    瀏覽器鎖屏或切換其他 App 可能暫停計時與 GPS（應用內切換頁籤不受影響）；瓦斯安全務必以<strong>爐具自動熄火裝置／實體定時器或系統時鐘</strong>為主。
                </span>
            </div>

            {/* 30-Voice Picker Modal for Cooking Guard */}
            {showVoicePicker && (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-label="選擇看火守護提醒人聲"
                    className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
                    onClick={() => setShowVoicePicker(false)}
                >
                    <div
                        className="w-full max-w-lg bg-surface border border-zinc-200 dark:border-zinc-700 rounded-2xl p-4 sm:p-5 shadow-2xl space-y-3.5"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-center justify-between gap-2 pb-2 border-b border-zinc-200 dark:border-zinc-800">
                            <div>
                                <h3 className="text-sm sm:text-base font-bold text-content flex items-center gap-1.5">
                                    <span>🗣️</span>
                                    <span>選擇「看火守護」提醒人聲</span>
                                </h3>
                                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                                    目前使用：{activeVoiceText}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setShowVoicePicker(false)}
                                aria-label="關閉"
                                className="p-1.5 rounded-lg text-zinc-500 hover:text-content hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors"
                            >
                                ✕
                            </button>
                        </div>

                        <div className="flex items-center justify-between gap-2 bg-background/70 border border-zinc-200 dark:border-zinc-800 rounded-xl px-3 py-2">
                            <span className="text-xs text-zinc-600 dark:text-zinc-300">
                                {selectedVoiceName ? '已為看火守護指定專屬聲線' : '目前跟隨「小家人」設定的聲線'}
                            </span>
                            {selectedVoiceName && (
                                <button
                                    type="button"
                                    onClick={() => saveSelectedVoiceName('')}
                                    className="px-2.5 py-1 rounded-md bg-zinc-200 dark:bg-zinc-800 hover:bg-amber-500/20 text-xs font-medium text-content transition-colors"
                                >
                                    🔗 改回跟隨小家人
                                </button>
                            )}
                        </div>

                        <VoicePickerGrid
                            selectedVoice={effectiveVoiceName}
                            onSelect={(voiceName) => saveSelectedVoiceName(voiceName)}
                            accent="amber"
                            columnsClass="grid-cols-2 sm:grid-cols-3"
                            maxHeightClass="max-h-60"
                        />

                        {previewVoiceNotice && (
                            <div className="text-xs px-3 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200">
                                {previewVoiceNotice}
                            </div>
                        )}

                        <div className="flex items-center justify-end gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                            <button
                                type="button"
                                onClick={handlePreviewXiaoJiaRenVoice}
                                disabled={isTestingVoice}
                                className="px-3.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-800 dark:text-amber-200 text-xs font-semibold transition-colors disabled:opacity-60"
                            >
                                {isTestingVoice ? '⏳ 試聽載入中...' : '🔊 試聽此人聲'}
                            </button>
                            <button
                                type="button"
                                onClick={() => setShowVoicePicker(false)}
                                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold shadow-sm transition-colors"
                            >
                                完成
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default CookingGuardView;
