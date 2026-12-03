import { useState, useRef, useCallback, useEffect } from 'react';
import { encodeWAVToBlob, encodeMP3, requestMicrophoneStream, connectSilentAudioSink } from '../utils/audioUtils';
import { acquireMicLeaseReady, releaseMicLease, useMicLease } from '../utils/micCoordinator';

export interface RecorderState {
    isRecording: boolean;
    isPaused: boolean;
    duration: number; // in seconds
    volume: number; // 0-1
    frequencyData: Uint8Array;
    blob: Blob | null;
    error: string | null;
    isProcessing: boolean;
}

export type AudioFormat = 'wav' | 'webm' | 'mp3' | 'm4a';

export const useAudioRecorder = () => {
    const [isRecording, setIsRecording] = useState(false);
    useMicLease('standalone-recorder', isRecording);
    const [isPaused, setIsPaused] = useState(false);
    const [duration, setDuration] = useState(0);
    const [volume, setVolume] = useState(0);
    const [frequencyData, setFrequencyData] = useState<Uint8Array>(new Uint8Array(128));
    const [blob, setBlob] = useState<Blob | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [isProcessing, setIsProcessing] = useState(false);

    const streamRef = useRef<MediaStream | null>(null);
    const audioContextRef = useRef<AudioContext | null>(null);
    const mediaRecorderRef = useRef<MediaRecorder | null>(null);
    const processorRef = useRef<ScriptProcessorNode | null>(null);
    const silentSinkRef = useRef<GainNode | null>(null);
    const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
    const analyserRef = useRef<AnalyserNode | null>(null);

    const chunksRef = useRef<Blob[]>([]);
    const audioBuffersRef = useRef<Float32Array[]>([]); // For WAV/MP3 PCM data
    const startTimeRef = useRef<number>(0);
    const accumulatedMsRef = useRef<number>(0);
    const isPausedRef = useRef<boolean>(false);
    const isRecordingRef = useRef<boolean>(false);
    const isStoppingRef = useRef<boolean>(false);
    const visibilityCleanupRef = useRef<(() => void) | null>(null);
    const timerIntervalRef = useRef<number>(0);
    const rafRef = useRef<number>(0);
    const sampleRateRef = useRef<number>(44100);
    const resolvedMimeTypeRef = useRef<string>('audio/webm');

    const formatRef = useRef<AudioFormat>('m4a');

    const cleanupRecordingResources = useCallback(async (stopStream = true) => {
        if (timerIntervalRef.current) {
            clearInterval(timerIntervalRef.current);
            timerIntervalRef.current = 0;
        }
        if (rafRef.current) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = 0;
        }
        if (visibilityCleanupRef.current) {
            visibilityCleanupRef.current();
            visibilityCleanupRef.current = null;
        }
        if (sourceRef.current) {
            sourceRef.current.disconnect();
            sourceRef.current = null;
        }
        if (processorRef.current) {
            processorRef.current.disconnect();
            processorRef.current = null;
        }
        if (silentSinkRef.current) {
            silentSinkRef.current.disconnect();
            silentSinkRef.current = null;
        }
        if (stopStream && streamRef.current) {
            streamRef.current.getTracks().forEach(track => {
                track.onended = null;
                track.onmute = null;
                track.onunmute = null;
                track.stop();
            });
            streamRef.current = null;
        }
        if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
            audioContextRef.current.onstatechange = null;
            await audioContextRef.current.close().catch(() => {});
            audioContextRef.current = null;
        }
        analyserRef.current = null;
    }, []);

    const finalizeRecording = useCallback(async (interruptionMessage?: string) => {
        if (isStoppingRef.current) return;
        isStoppingRef.current = true;
        isRecordingRef.current = false;
        setIsProcessing(true);

        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
            const recorder = mediaRecorderRef.current;
            await new Promise<void>((resolve) => {
                const prevOnStop = recorder.onstop;
                recorder.onstop = (ev) => {
                    if (typeof prevOnStop === 'function') prevOnStop.call(recorder, ev);
                    resolve();
                };
                try {
                    recorder.stop();
                } catch {
                    resolve();
                }
            });
        }
        mediaRecorderRef.current = null;

        await cleanupRecordingResources(true);

        isPausedRef.current = false;
        setIsPaused(false);
        setIsRecording(false);

        try {
            if (formatRef.current === 'wav' || formatRef.current === 'mp3') {
                const buffers = audioBuffersRef.current;
                if (buffers.length === 0) {
                    setError(interruptionMessage || "無法擷取音訊資料 (No audio data captured)");
                    return;
                }

                const totalLength = buffers.reduce((acc, b) => acc + b.length, 0);
                const result = new Float32Array(totalLength);
                let offset = 0;
                for (const buf of buffers) {
                    result.set(buf, offset);
                    offset += buf.length;
                }

                const sampleRate = sampleRateRef.current;
                const finalBlob = formatRef.current === 'wav'
                    ? encodeWAVToBlob(result, sampleRate)
                    : encodeMP3(result, sampleRate);
                setBlob(finalBlob);
            } else {
                const chunks = chunksRef.current;
                if (chunks.length === 0) {
                    setError(interruptionMessage || "無法擷取音訊資料 (No audio data captured)");
                    return;
                }
                const mimeType = formatRef.current === 'm4a' ? 'audio/mp4' : resolvedMimeTypeRef.current || 'audio/webm';
                setBlob(new Blob(chunks, { type: mimeType }));
            }

            if (interruptionMessage) {
                setError(interruptionMessage);
            }
        } catch (err) {
            console.error("Audio processing failed:", err);
            setError(`儲存失敗: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            isStoppingRef.current = false;
            setIsProcessing(false);
        }
    }, [cleanupRecordingResources]);

    const startRecording = useCallback(async (selectedDeviceId?: string, format: AudioFormat = 'm4a') => {
        try {
            formatRef.current = format;
            isPausedRef.current = false;
            isStoppingRef.current = false;
            accumulatedMsRef.current = 0;
            setIsPaused(false);
            setBlob(null);
            setError(null);
            setDuration(0);
            chunksRef.current = [];
            audioBuffersRef.current = [];

            await acquireMicLeaseReady('standalone-recorder');
            const stream = await requestMicrophoneStream(selectedDeviceId);

            streamRef.current = stream;
            audioContextRef.current = new AudioContext();
            const ctx = audioContextRef.current;
            sampleRateRef.current = ctx.sampleRate;

            if (ctx.state === 'suspended') {
                await ctx.resume();
            }

            const tryResumeAudioPipeline = () => {
                if (!isRecordingRef.current || isPausedRef.current) return;
                if (audioContextRef.current && audioContextRef.current.state !== 'running' && audioContextRef.current.state !== 'closed') {
                    audioContextRef.current.resume().catch(() => {});
                }
                if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'paused') {
                    try {
                        mediaRecorderRef.current.resume();
                    } catch {
                        // Ignore resume error while OS still holds hardware mic
                    }
                }
            };

            ctx.onstatechange = () => {
                if (!isRecordingRef.current || isPausedRef.current) return;
                if (ctx.state !== 'running' && ctx.state !== 'closed' && document.visibilityState === 'visible') {
                    ctx.resume().catch(() => {});
                }
            };

            const onVisibility = () => {
                if (document.visibilityState === 'visible') {
                    tryResumeAudioPipeline();
                }
            };
            document.addEventListener('visibilitychange', onVisibility);
            window.addEventListener('focus', tryResumeAudioPipeline);
            visibilityCleanupRef.current = () => {
                document.removeEventListener('visibilitychange', onVisibility);
                window.removeEventListener('focus', tryResumeAudioPipeline);
            };

            const source = ctx.createMediaStreamSource(stream);
            sourceRef.current = source;

            // Analyser for Visualization
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            analyser.smoothingTimeConstant = 0.8;
            source.connect(analyser);
            analyserRef.current = analyser;

            const m4aSupported = format === 'm4a' && ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4'].some((t) => MediaRecorder.isTypeSupported(t));
            const effectiveFormat: AudioFormat = format === 'm4a' && !m4aSupported ? 'mp3' : format;
            formatRef.current = effectiveFormat;

            if (effectiveFormat === 'wav' || effectiveFormat === 'mp3') {
                // PCM Recording using ScriptProcessor (Legacy but works without extra files)
                const bufferSize = 4096;
                const processor = ctx.createScriptProcessor(bufferSize, 1, 1);
                processorRef.current = processor;

                processor.onaudioprocess = (e) => {
                    if (!processorRef.current || isPausedRef.current) return;
                    const inputData = e.inputBuffer.getChannelData(0);
                    audioBuffersRef.current.push(new Float32Array(inputData));
                };

                source.connect(processor);
                silentSinkRef.current = connectSilentAudioSink(ctx, processor);
            } else {
                // MediaRecorder (WebM or M4A)
                let mimeType = '';
                if (effectiveFormat === 'm4a') {
                    const m4aCandidates = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4'];
                    mimeType = m4aCandidates.find((t) => MediaRecorder.isTypeSupported(t)) || '';
                } else {
                    const webmCandidates = ['audio/webm;codecs=opus', 'audio/webm'];
                    mimeType = webmCandidates.find((t) => MediaRecorder.isTypeSupported(t)) || '';
                }

                const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
                resolvedMimeTypeRef.current = recorder.mimeType || mimeType || (effectiveFormat === 'm4a' ? 'audio/mp4' : 'audio/webm');
                mediaRecorderRef.current = recorder;

                recorder.ondataavailable = (e) => {
                    if (e.data.size > 0) chunksRef.current.push(e.data);
                };

                recorder.onstop = () => {
                    // Unexpected stop from OS (e.g. screen locked on iOS/Android) — preserve captured audio immediately
                    if (isRecordingRef.current && !isStoppingRef.current) {
                        finalizeRecording('偵測到手機螢幕關閉或系統中斷麥克風，已自動結束並保存先前錄製的音訊（手機瀏覽器錄音請保持螢幕開啟）。');
                    }
                };

                recorder.start(1000);
            }

            // Monitor microphone track lifecycle when mobile OS revokes audio on lock
            stream.getAudioTracks().forEach((track) => {
                track.onended = () => {
                    if (isRecordingRef.current && !isStoppingRef.current) {
                        finalizeRecording('偵測到麥克風音訊連線遭系統中止（螢幕鎖定或切換 App），已自動保存先前錄製內容。');
                    }
                };
                track.onunmute = () => {
                    tryResumeAudioPipeline();
                };
            });

            isRecordingRef.current = true;
            setIsRecording(true);
            startTimeRef.current = Date.now();

            // Timer
            timerIntervalRef.current = window.setInterval(() => {
                if (isPausedRef.current) return;
                const elapsedMs = accumulatedMsRef.current + (Date.now() - startTimeRef.current);
                setDuration(Math.floor(elapsedMs / 1000));
            }, 250);

            // Visualizer Loop
            const updateVisualizer = () => {
                if (!analyserRef.current) return;
                if (isPausedRef.current) {
                    setVolume(0);
                    setFrequencyData(new Uint8Array(analyser.frequencyBinCount));
                } else {
                    const dataArray = new Uint8Array(analyser.frequencyBinCount);
                    analyser.getByteFrequencyData(dataArray);

                    let sum = 0;
                    for (let i = 0; i < dataArray.length; i++) {
                        sum += dataArray[i];
                    }
                    const avg = sum / dataArray.length;

                    setVolume(avg / 255);
                    setFrequencyData(dataArray);
                }

                rafRef.current = requestAnimationFrame(updateVisualizer);
            };
            updateVisualizer();

        } catch (err) {
            console.error('Failed to start recording', err);
            releaseMicLease('standalone-recorder');
            await cleanupRecordingResources(true);
            isRecordingRef.current = false;
            setIsRecording(false);
            setError(err instanceof Error ? err.message : 'Failed to start recording');
        }
    }, [cleanupRecordingResources, finalizeRecording]);

    const pauseRecording = useCallback(() => {
        if (!isRecording || isPausedRef.current) return;

        isPausedRef.current = true;
        setIsPaused(true);
        accumulatedMsRef.current += Date.now() - startTimeRef.current;
        setDuration(Math.floor(accumulatedMsRef.current / 1000));

        if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
            mediaRecorderRef.current.pause();
        }
    }, [isRecording]);

    const resumeRecording = useCallback(async () => {
        if (!isRecording || !isPausedRef.current) return;

        if (audioContextRef.current && audioContextRef.current.state !== 'running' && audioContextRef.current.state !== 'closed') {
            await audioContextRef.current.resume().catch(() => {});
        }

        if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'paused') {
            mediaRecorderRef.current.resume();
        }

        startTimeRef.current = Date.now();
        isPausedRef.current = false;
        setIsPaused(false);
    }, [isRecording]);

    const stopRecording = useCallback(async () => {
        if (!isRecordingRef.current) return;
        await finalizeRecording();
    }, [finalizeRecording]);

    // Cleanup on unmount
    useEffect(() => {
        return () => {
            isRecordingRef.current = false;
            cleanupRecordingResources(true).catch(() => {});
        };
    }, [cleanupRecordingResources]);

    return {
        isRecording,
        isPaused,
        duration,
        volume,
        frequencyData,
        blob,
        error,
        isProcessing,
        startRecording,
        pauseRecording,
        resumeRecording,
        stopRecording
    };
};
