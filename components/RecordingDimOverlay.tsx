import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import GasStoveFlame from './GasStoveFlame';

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
            <div className="w-full max-w-md mx-auto flex flex-col items-center text-center space-y-5">
                {variant === 'cooking' && <GasStoveFlame size="large" />}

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
