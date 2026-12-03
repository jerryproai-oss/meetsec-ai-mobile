import React from 'react';
import { useApp } from '../contexts/AppContext';
import {
    COOK_TASK_PRESETS,
    formatCountdown,
    MOVEMENT_DISTANCE_OPTIONS,
    useCookingGuard,
} from '../contexts/CookingGuardContext';

const CookingGuardView: React.FC = () => {
    const { settings, updateSettings } = useApp();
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
                    <span>全域常駐安全守護</span>
                </div>
                <h2 className="text-xl sm:text-2xl font-bold text-content tracking-tight">煮食看火守護</h2>
                <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-400">
                    切去使用翻譯／會議／小家人聊天時仍會在背景持續倒數與偵測離家；切回本頁自動省電暗屏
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
                                        ? '未佔用其他語音功能時，可直接說出「我關火了」、「已關火」、「煮好了」或「解除警報」（含防回音保護）'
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
                                onClick={triggerManualDim}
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
                    1. 瀏覽器分頁若手動按電源鍵鎖屏或切換至其他 App，系統可能會休眠暫停計時與 GPS 追蹤；於本應用內切換其他分頁則可繼續在背景守護。
                </p>
                <p>
                    2. 瓦斯爐安全務必以<strong>爐具自動熄火裝置／實體定時器或手機系統內建「時鐘計時器」</strong>為主，切勿僅依賴單一網頁工具。
                </p>
            </div>
        </div>
    );
};

export default CookingGuardView;
