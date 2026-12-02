import { useState, useRef, useCallback, useEffect } from 'react';
import { encodeWAVToBlob, encodeMP3 } from '../utils/audioUtils';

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
    const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
    const analyserRef = useRef<AnalyserNode | null>(null);

    const chunksRef = useRef<Blob[]>([]);
    const audioBuffersRef = useRef<Float32Array[]>([]); // For WAV/MP3 PCM data
    const startTimeRef = useRef<number>(0);
    const accumulatedMsRef = useRef<number>(0);
    const isPausedRef = useRef<boolean>(false);
    const timerIntervalRef = useRef<number>(0);
    const rafRef = useRef<number>(0);
    const sampleRateRef = useRef<number>(44100);
    const resolvedMimeTypeRef = useRef<string>('audio/webm');

    const formatRef = useRef<AudioFormat>('wav');

    const startRecording = useCallback(async (selectedDeviceId?: string, format: AudioFormat = 'wav') => {
        try {
            formatRef.current = format;
            isPausedRef.current = false;
            accumulatedMsRef.current = 0;
            setIsPaused(false);
            setBlob(null);
            setError(null);
            setDuration(0);
            chunksRef.current = [];
            audioBuffersRef.current = [];

            const stream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    deviceId: selectedDeviceId ? { exact: selectedDeviceId } : undefined,
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                }
            });

            streamRef.current = stream;
            audioContextRef.current = new AudioContext();
            const ctx = audioContextRef.current;
            sampleRateRef.current = ctx.sampleRate;

            if (ctx.state === 'suspended') {
                await ctx.resume();
            }

            const source = ctx.createMediaStreamSource(stream);
            sourceRef.current = source;

            // Analyser for Visualization
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            analyser.smoothingTimeConstant = 0.8;
            source.connect(analyser);
            analyserRef.current = analyser;

            if (format === 'wav' || format === 'mp3') {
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
                processor.connect(ctx.destination); // Creating a fake connection to keep it alive
            } else {
                // MediaRecorder (WebM or M4A)
                let mimeType = '';
                if (format === 'm4a') {
                    const m4aCandidates = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4'];
                    mimeType = m4aCandidates.find((t) => MediaRecorder.isTypeSupported(t)) || '';
                    if (!mimeType) {
                        stream.getTracks().forEach((t) => t.stop());
                        await ctx.close().catch(() => {});
                        audioContextRef.current = null;
                        setError('此瀏覽器不支援原生 M4A (audio/mp4) 錄音，請改選 WebM 或 MP3 格式。');
                        return;
                    }
                } else {
                    const webmCandidates = ['audio/webm;codecs=opus', 'audio/webm'];
                    mimeType = webmCandidates.find((t) => MediaRecorder.isTypeSupported(t)) || 'audio/webm';
                }

                resolvedMimeTypeRef.current = mimeType;
                const recorder = new MediaRecorder(stream, { mimeType });
                mediaRecorderRef.current = recorder;

                recorder.ondataavailable = (e) => {
                    if (e.data.size > 0) chunksRef.current.push(e.data);
                };

                recorder.start(100);
            }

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
            setError(err instanceof Error ? err.message : 'Failed to start recording');
        }
    }, [isRecording]);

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

        if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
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
        if (!isRecording) return;

        setIsProcessing(true);

        // Stop loops
        if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
        if (rafRef.current) cancelAnimationFrame(rafRef.current);

        // Stop Media Recorder (WebM / M4A) and wait for final data chunk
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
            const recorder = mediaRecorderRef.current;
            await new Promise<void>((resolve) => {
                const prevOnStop = recorder.onstop;
                recorder.onstop = (ev) => {
                    if (typeof prevOnStop === 'function') prevOnStop.call(recorder, ev);
                    resolve();
                };
                recorder.stop();
            });
            mediaRecorderRef.current = null;
        }

        // Stop ScriptProcessor (WAV / MP3)
        if (processorRef.current) {
            processorRef.current.disconnect();
            processorRef.current = null;
        }

        // Stop Stream
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(track => track.stop());
            streamRef.current = null;
        }

        // Close Audio Context
        if (audioContextRef.current) {
            await audioContextRef.current.close();
            audioContextRef.current = null;
        }

        analyserRef.current = null;
        isPausedRef.current = false;
        setIsPaused(false);
        setIsRecording(false);

        // Process Data
        try {
            if (formatRef.current === 'wav' || formatRef.current === 'mp3') {
                const buffers = audioBuffersRef.current;
                if (buffers.length === 0) {
                    setError("無法擷取音訊資料 (No audio data captured)");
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

                if (formatRef.current === 'wav') {
                    const wavBlob = encodeWAVToBlob(result, sampleRate);
                    setBlob(wavBlob);
                } else {
                    const mp3Blob = encodeMP3(result, sampleRate);
                    setBlob(mp3Blob);
                }
            } else {
                // WebM or M4A
                const mimeType = formatRef.current === 'm4a' ? 'audio/mp4' : resolvedMimeTypeRef.current || 'audio/webm';
                const finalBlob = new Blob(chunksRef.current, { type: mimeType });
                setBlob(finalBlob);
            }
        } catch (error) {
            console.error("Audio processing failed:", error);
            setError(`儲存失敗: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            setIsProcessing(false);
        }

    }, [isRecording]);

    // Cleanup on unmount
    useEffect(() => {
        return () => {
            if (streamRef.current) {
                streamRef.current.getTracks().forEach(track => track.stop());
            }
            if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
                audioContextRef.current.close().catch(console.error);
            }
            if (processorRef.current) {
                processorRef.current.disconnect();
            }
            if (rafRef.current) {
                cancelAnimationFrame(rafRef.current);
            }
            if (timerIntervalRef.current) {
                clearInterval(timerIntervalRef.current);
            }
        };
    }, []);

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
