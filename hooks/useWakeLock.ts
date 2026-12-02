import { useRef, useCallback, useEffect } from 'react';

/**
 * useWakeLock - 防止手機螢幕關閉導致錄音/語音中斷
 * 
 * 策略：
 * 1. Screen Wake Lock API (主要) — 保持螢幕常亮
 * 2. 靜音 Audio 播放 (備用) — 防止瀏覽器暫停 JavaScript
 */
export function useWakeLock() {
    const wakeLockRef = useRef<WakeLockSentinel | null>(null);
    const silentAudioRef = useRef<HTMLAudioElement | null>(null);
    const isActiveRef = useRef(false);

    const acquireScreenWakeLock = useCallback(async () => {
        if (!isActiveRef.current || document.visibilityState !== 'visible') return;
        if (!('wakeLock' in navigator) || wakeLockRef.current) return;

        try {
            const lock = await (navigator as any).wakeLock.request('screen');
            if (!isActiveRef.current) {
                lock.release().catch(() => {});
                return;
            }
            wakeLockRef.current = lock;
            console.log('[WakeLock] Screen Wake Lock acquired');

            lock.addEventListener('release', () => {
                // Must clear ref on release so visibilitychange can re-acquire later
                if (wakeLockRef.current === lock) {
                    wakeLockRef.current = null;
                }
                console.log('[WakeLock] Screen Wake Lock released');
                if (isActiveRef.current && document.visibilityState === 'visible') {
                    acquireScreenWakeLock();
                }
            });
        } catch (err) {
            console.warn('[WakeLock] Screen Wake Lock not available:', err);
        }
    }, []);

    const handleVisibilityChange = useCallback(() => {
        if (document.visibilityState === 'visible' && isActiveRef.current) {
            acquireScreenWakeLock();
            silentAudioRef.current?.play().catch(() => {});
        }
    }, [acquireScreenWakeLock]);

    // 請求 Wake Lock
    const requestWakeLock = useCallback(async () => {
        if (isActiveRef.current) return;
        isActiveRef.current = true;

        // 策略 1 (優先於 await，保留 iOS Safari 用戶手勢權限): 靜音 Audio 保活
        try {
            if (!silentAudioRef.current) {
                const audio = new Audio();
                const silentWav = createSilentWav();
                audio.src = URL.createObjectURL(new Blob([silentWav], { type: 'audio/wav' }));
                audio.loop = true;
                audio.setAttribute('playsinline', '');
                audio.volume = 0.001;
                silentAudioRef.current = audio;
            }
            const playPromise = silentAudioRef.current.play();
            if (playPromise && typeof playPromise.then === 'function') {
                playPromise
                    .then(() => console.log('[WakeLock] Silent audio playback started'))
                    .catch((err) => console.warn('[WakeLock] Silent audio fallback failed:', err));
            }
        } catch (err) {
            console.warn('[WakeLock] Silent audio fallback failed:', err);
        }

        // 策略 2: Media Session 標記為音訊進行中，降低行動裝置背景降頻休眠機率
        try {
            if ('mediaSession' in navigator) {
                if (typeof MediaMetadata !== 'undefined') {
                    navigator.mediaSession.metadata = new MediaMetadata({
                        title: 'MeetSec-AI 錄音／語音進行中',
                        artist: 'MeetSec-AI',
                    });
                }
                navigator.mediaSession.playbackState = 'playing';
            }
        } catch {
            // Ignore unsupported MediaSession metadata errors
        }

        // 策略 3: Screen Wake Lock API (保持螢幕常亮，防止自動休眠)
        await acquireScreenWakeLock();

        // 策略 4: 頁面重新可見／切回前景時自動重新取得 Wake Lock 與音訊保活
        document.addEventListener('visibilitychange', handleVisibilityChange);
        window.addEventListener('focus', handleVisibilityChange);
        window.addEventListener('pageshow', handleVisibilityChange);
    }, [acquireScreenWakeLock, handleVisibilityChange]);

    // 釋放 Wake Lock
    const releaseWakeLock = useCallback(() => {
        isActiveRef.current = false;

        if (wakeLockRef.current) {
            const lock = wakeLockRef.current;
            wakeLockRef.current = null;
            lock.release().catch(() => {});
            console.log('[WakeLock] Screen Wake Lock released manually');
        }

        if (silentAudioRef.current) {
            silentAudioRef.current.pause();
            silentAudioRef.current.currentTime = 0;
            console.log('[WakeLock] Silent audio stopped');
        }

        try {
            if ('mediaSession' in navigator) {
                navigator.mediaSession.playbackState = 'none';
            }
        } catch {
            // Ignore
        }

        document.removeEventListener('visibilitychange', handleVisibilityChange);
        window.removeEventListener('focus', handleVisibilityChange);
        window.removeEventListener('pageshow', handleVisibilityChange);
    }, [handleVisibilityChange]);

    // 組件卸載時清理
    useEffect(() => {
        return () => {
            releaseWakeLock();
            if (silentAudioRef.current) {
                const src = silentAudioRef.current.src;
                silentAudioRef.current = null;
                if (src.startsWith('blob:')) URL.revokeObjectURL(src);
            }
        };
    }, [releaseWakeLock]);

    return { requestWakeLock, releaseWakeLock };
}

/**
 * 產生最小的靜音 WAV 檔案 (44 bytes header + 2 seconds of silence)
 */
function createSilentWav(): ArrayBuffer {
    const sampleRate = 8000;
    const numChannels = 1;
    const bitsPerSample = 16;
    const duration = 2; // seconds
    const numSamples = sampleRate * duration;
    const dataSize = numSamples * numChannels * (bitsPerSample / 8);
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    // WAV Header
    writeString(view, 0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeString(view, 8, 'WAVE');
    writeString(view, 12, 'fmt ');
    view.setUint32(16, 16, true); // chunk size
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numChannels * (bitsPerSample / 8), true);
    view.setUint16(32, numChannels * (bitsPerSample / 8), true);
    view.setUint16(34, bitsPerSample, true);
    writeString(view, 36, 'data');
    view.setUint32(40, dataSize, true);
    // Data is already zeros (silence)

    return buffer;
}

function writeString(view: DataView, offset: number, str: string) {
    for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
    }
}
