import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface RecordingDimOverlayProps {
    /** Whether recording/live capture is actively running */
    isActive: boolean;
    /** Seconds of inactivity before dimming (0 disables auto-dim) */
    delaySeconds: number;
    /** Elapsed or remaining duration formatted string (e.g. 00:01:24) */
    durationText: string;
    /** Visible status label in dimmed state */
    statusLabel: string;
    /** Optional secondary status text in dimmed state */
    subtitle?: string;
    /** Allow auto-dim timer on desktop viewports as well (default false, mobile/touch only) */
    autoDimOnDesktop?: boolean;
    /** Increment this counter to trigger immediate dim manually */
    manualDimSignal?: number;
    /** Visual style variant: calm dot for audio recording, or live burning flame for Cooking Guard */
    variant?: 'recording' | 'cooking';
}

/**
 * Low-power OLED screen-dimming overlay for mobile/tablet recordings and standalone guard timers.
 * Keeps browser foreground & Wake Lock active while reducing pixel luminance
 * to near-black yet readable minimum.
 */
const RecordingDimOverlay: React.FC<RecordingDimOverlayProps> = ({
    isActive,
    delaySeconds,
    durationText,
    statusLabel,
    subtitle = '🌙 省電低亮度顯示中（持續收音不鎖屏）',
    autoDimOnDesktop = false,
    manualDimSignal = 0,
    variant = 'recording',
}) => {
    const [isDimmed, setIsDimmed] = useState(false);
    const timeoutRef = useRef<number | null>(null);
    const prevManualSignalRef = useRef(manualDimSignal);

    const clearTimer = () => {
        if (timeoutRef.current !== null) {
            window.clearTimeout(timeoutRef.current);
            timeoutRef.current = null;
        }
    };

    // Trigger immediate manual dim when requested
    useEffect(() => {
        if (manualDimSignal !== prevManualSignalRef.current) {
            prevManualSignalRef.current = manualDimSignal;
            if (isActive) {
                clearTimer();
                setIsDimmed(true);
            }
        }
    }, [manualDimSignal, isActive]);

    // Auto-dim inactivity timer while recording is active (restricted to mobile/tablet touch viewports so desktop workflows are never interrupted)
    useEffect(() => {
        if (!isActive) {
            clearTimer();
            setIsDimmed(false);
            return;
        }

        const isMobileOrTouch =
            window.innerWidth < 1024 ||
            window.matchMedia?.('(pointer: coarse)')?.matches === true;

        if (isDimmed || delaySeconds <= 0 || (!isMobileOrTouch && !autoDimOnDesktop)) {
            clearTimer();
            return;
        }

        const scheduleDim = () => {
            clearTimer();
            timeoutRef.current = window.setTimeout(() => {
                setIsDimmed(true);
            }, delaySeconds * 1000);
        };

        scheduleDim();

        const handleUserActivity = () => {
            scheduleDim();
        };

        window.addEventListener('pointerdown', handleUserActivity, { passive: true });
        window.addEventListener('keydown', handleUserActivity, { passive: true });
        window.addEventListener('input', handleUserActivity, { passive: true });

        return () => {
            clearTimer();
            window.removeEventListener('pointerdown', handleUserActivity);
            window.removeEventListener('keydown', handleUserActivity);
            window.removeEventListener('input', handleUserActivity);
        };
    }, [isActive, isDimmed, delaySeconds, autoDimOnDesktop]);

    if (!isActive || !isDimmed) return null;

    const handleWake = (e: React.SyntheticEvent) => {
        // Consume the tap so underlying Stop/Pause controls aren't triggered accidentally
        e.preventDefault();
        e.stopPropagation();
        setIsDimmed(false);
    };

    const overlayNode = (
        <div
            role="button"
            tabIndex={0}
            aria-label="省電暗屏模式中，輕觸螢幕喚醒"
            onClick={handleWake}
            onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') {
                    handleWake(e);
                }
            }}
            className="fixed inset-0 z-[999] bg-black/95 flex flex-col items-center justify-center px-6 text-center select-none cursor-pointer animate-fade-in"
            style={{ backgroundColor: 'rgba(0, 0, 0, 0.96)' }}
        >
            {variant === 'cooking' && (
                <style>{`
                    @keyframes cookFlameOuter {
                        0% { transform: scaleY(0.94) scaleX(1.02) skewX(-2deg); opacity: 0.85; }
                        50% { transform: scaleY(1.06) scaleX(0.96) skewX(2.5deg); opacity: 1; }
                        100% { transform: scaleY(0.97) scaleX(1.03) skewX(-1.5deg); opacity: 0.9; }
                    }
                    @keyframes cookFlameInner {
                        0% { transform: scaleY(1.04) scaleX(0.95) skewX(2deg); }
                        50% { transform: scaleY(0.9) scaleX(1.05) skewX(-2.5deg); }
                        100% { transform: scaleY(1.08) scaleX(0.97) skewX(1.5deg); }
                    }
                    @keyframes cookFlameSpark {
                        0% { transform: translateY(0px) scale(0.9); opacity: 0; }
                        20% { opacity: 0.9; }
                        100% { transform: translateY(-28px) scale(0.35); opacity: 0; }
                    }
                    @keyframes cookGlowPulse {
                        0%, 100% { opacity: 0.35; transform: scale(0.96); }
                        50% { opacity: 0.65; transform: scale(1.08); }
                    }
                `}</style>
            )}

            <div className="w-full max-w-md mx-auto flex flex-col items-center text-center space-y-5">
                {variant === 'cooking' && (
                    <div className="relative w-44 h-52 sm:w-56 sm:h-64 flex items-center justify-center" aria-hidden="true">
                        {/* Subtle OLED-friendly burner glow beneath flame */}
                        <div
                            className="absolute bottom-3 w-32 h-12 sm:w-40 sm:h-14 rounded-full bg-orange-500/35 blur-xl"
                            style={{ animation: 'cookGlowPulse 1.8s ease-in-out infinite' }}
                        />
                        <svg
                            viewBox="0 0 100 120"
                            className="w-40 h-48 sm:w-52 sm:h-60 overflow-visible drop-shadow-[0_0_20px_rgba(249,115,22,0.5)]"
                        >
                            <defs>
                                <linearGradient id="cookOuterGrad" x1="50%" y1="100%" x2="50%" y2="0%">
                                    <stop offset="0%" stopColor="#dc2626" />
                                    <stop offset="55%" stopColor="#f97316" />
                                    <stop offset="100%" stopColor="#fbbf24" />
                                </linearGradient>
                                <linearGradient id="cookInnerGrad" x1="50%" y1="100%" x2="50%" y2="0%">
                                    <stop offset="0%" stopColor="#ea580c" />
                                    <stop offset="50%" stopColor="#facc15" />
                                    <stop offset="100%" stopColor="#fef08a" />
                                </linearGradient>
                            </defs>

                            {/* Gas stove base ring highlight */}
                            <ellipse cx="50" cy="108" rx="22" ry="4" fill="#38bdf8" opacity="0.28" />

                            {/* Floating warm sparks */}
                            <circle
                                cx="36"
                                cy="42"
                                r="2"
                                fill="#fbbf24"
                                style={{ animation: 'cookFlameSpark 2.1s ease-out infinite' }}
                            />
                            <circle
                                cx="62"
                                cy="36"
                                r="1.7"
                                fill="#fb923c"
                                style={{ animation: 'cookFlameSpark 2.6s ease-out 0.7s infinite' }}
                            />
                            <circle
                                cx="49"
                                cy="28"
                                r="1.5"
                                fill="#fde047"
                                style={{ animation: 'cookFlameSpark 1.9s ease-out 1.2s infinite' }}
                            />

                            {/* Outer flame */}
                            <path
                                d="M50 14 C64 34, 82 54, 78 82 C75 98, 64 108, 50 108 C36 108, 25 98, 22 82 C18 54, 36 34, 50 14 Z"
                                fill="url(#cookOuterGrad)"
                                opacity="0.88"
                                style={{
                                    transformOrigin: '50px 108px',
                                    animation: 'cookFlameOuter 1.35s ease-in-out infinite alternate',
                                }}
                            />

                            {/* Inner bright core flame */}
                            <path
                                d="M50 42 C58 56, 68 68, 65 88 C63 99, 57 106, 50 106 C43 106, 37 99, 35 88 C32 68, 42 56, 50 42 Z"
                                fill="url(#cookInnerGrad)"
                                opacity="0.92"
                                style={{
                                    transformOrigin: '50px 106px',
                                    animation: 'cookFlameInner 0.95s ease-in-out infinite alternate',
                                }}
                            />

                            {/* Stove blue gas root */}
                            <path
                                d="M40 105 C44 96, 56 96, 60 105 C56 108, 44 108, 40 105 Z"
                                fill="#60a5fa"
                                opacity="0.55"
                            />
                        </svg>
                    </div>
                )}

                <div className="opacity-65 space-y-4 flex flex-col items-center">
                    <div className="inline-flex items-center justify-center gap-2 px-3 py-1 rounded-full border border-zinc-800 bg-zinc-950/80">
                        <span className={`w-2 h-2 rounded-full animate-pulse ${variant === 'cooking' ? 'bg-amber-500' : 'bg-red-700'}`} />
                        <span className="text-xs font-medium text-zinc-400 tracking-wide">{statusLabel}</span>
                    </div>

                    <div className={`font-mono font-semibold tabular-nums tracking-wider ${variant === 'cooking' ? 'text-5xl sm:text-6xl text-amber-300/85' : 'text-4xl text-zinc-400'}`}>
                        {durationText}
                    </div>

                    <div className="pt-3 space-y-1">
                        <p className="text-xs text-zinc-500">{subtitle}</p>
                        <p className="text-xs text-zinc-600">輕觸螢幕任一處即可恢復顯示</p>
                    </div>
                </div>
            </div>
        </div>
    );

    return typeof document !== 'undefined' ? createPortal(overlayNode, document.body) : overlayNode;
};

export default RecordingDimOverlay;
