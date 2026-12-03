import React, { useEffect, useRef, useState } from 'react';
import { acquireMicLeaseReady, releaseMicLease, useMicLease } from '../utils/micCoordinator';

const MicrophoneTester: React.FC<{ onClose: () => void }> = ({ onClose }) => {
    const [permissionState, setPermissionState] = useState<PermissionState | 'unknown' | 'prompt'>('unknown');
    const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
    const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
    const [volume, setVolume] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [isTesting, setIsTesting] = useState(false);

    // Playback test
    const [isRecording, setIsRecording] = useState(false);
    useMicLease('mic-tester', isTesting || isRecording);
    const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
    const mediaRecorderRef = useRef<MediaRecorder | null>(null);
    const chunksRef = useRef<Blob[]>([]);

    const audioContextRef = useRef<AudioContext | null>(null);
    const analyserRef = useRef<AnalyserNode | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const rafRef = useRef<number>(0);

    // Initial permission check (Chrome specific for now)
    useEffect(() => {
        if (navigator.permissions && navigator.permissions.query) {
            navigator.permissions.query({ name: 'microphone' as PermissionName })
                .then(currentPermission => {
                    setPermissionState(currentPermission.state);
                    currentPermission.onchange = () => {
                        setPermissionState(currentPermission.state);
                    };
                })
                .catch(() => setPermissionState('unknown'));
        }

        // Enumerate devices regardless
        getDevices();
        navigator.mediaDevices.addEventListener('devicechange', getDevices);
        return () => navigator.mediaDevices.removeEventListener('devicechange', getDevices);
    }, []);

    const getDevices = async () => {
        try {
            const devs = await navigator.mediaDevices.enumerateDevices();
            const inputs = devs.filter(d => d.kind === 'audioinput');
            setDevices(inputs);
            if (inputs.length > 0 && !selectedDeviceId) {
                // Try to find default or first
                const def = inputs.find(d => d.deviceId === 'default');
                setSelectedDeviceId(def ? def.deviceId : inputs[0].deviceId);
            }
        } catch (e) {
            console.error("Failed to enumerate devices", e);
        }
    };

    const startTest = async () => {
        stopTest();
        setError(null);
        setIsTesting(true);

        try {
            await acquireMicLeaseReady('mic-tester');
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    deviceId: selectedDeviceId ? { exact: selectedDeviceId } : undefined,
                    echoCancellation: true
                }
            });

            streamRef.current = stream;
            setPermissionState('granted');

            const ctx = new AudioContext();
            audioContextRef.current = ctx;
            const source = ctx.createMediaStreamSource(stream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            source.connect(analyser);
            analyserRef.current = analyser;

            const updateVolume = () => {
                const dataArray = new Uint8Array(analyser.frequencyBinCount);
                analyser.getByteFrequencyData(dataArray);

                let sum = 0;
                for (let i = 0; i < dataArray.length; i++) sum += dataArray[i];
                const avg = sum / dataArray.length;
                setVolume(avg / 255);

                rafRef.current = requestAnimationFrame(updateVolume);
            };
            updateVolume();

        } catch (err: any) {
            console.error("Mic test failed", err);
            releaseMicLease('mic-tester');
            setError(err.message || "Failed to access microphone");
            setPermissionState('denied');
            setIsTesting(false);
        }
    };

    const stopTest = () => {
        releaseMicLease('mic-tester');
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(t => t.stop());
            streamRef.current = null;
        }
        if (audioContextRef.current) {
            audioContextRef.current.close();
            audioContextRef.current = null;
        }
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        setIsTesting(false);
        setVolume(0);
    };

    // Recorder Test
    const startRecordTest = async () => {
        setRecordedBlob(null);
        if (!streamRef.current) {
            await startTest();
            // Wait a bit?
            await new Promise(r => setTimeout(r, 200));
        }

        if (!streamRef.current) return; // Should allow error if failed

        try {
            chunksRef.current = [];
            const recorder = new MediaRecorder(streamRef.current);
            mediaRecorderRef.current = recorder;

            recorder.ondataavailable = e => {
                if (e.data.size > 0) chunksRef.current.push(e.data);
            };

            recorder.onstop = () => {
                const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
                setRecordedBlob(blob);
            };

            recorder.start();
            setIsRecording(true);

            // Auto stop after 5 seconds
            setTimeout(() => {
                if (mediaRecorderRef.current?.state === 'recording') {
                    stopRecordTest();
                }
            }, 5000);

        } catch (e: any) {
            setError("Recording failed: " + e.message);
        }
    };

    const stopRecordTest = () => {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
            mediaRecorderRef.current.stop();
        }
        setIsRecording(false);
    };

    useEffect(() => {
        return () => {
            stopTest();
        };
    }, []);

    return (
        <div role="dialog" aria-modal="true" aria-labelledby="mic-test-title" className="fixed inset-0 bg-black/75 z-50 flex items-center justify-center p-4 backdrop-blur-sm animate-fade-in">
            <div className="bg-surface border border-zinc-200 dark:border-zinc-700 rounded-2xl w-full max-w-md shadow-2xl overflow-hidden flex flex-col max-h-[90dvh]">
                <div className="p-4 border-b border-zinc-200 dark:border-zinc-700 flex justify-between items-center bg-zinc-100/80 dark:bg-zinc-800/80">
                    <h3 id="mic-test-title" className="font-bold text-content flex items-center gap-2">
                        <svg className="w-5 h-5 text-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" /></svg>
                        麥克風測試 (Microphone Check)
                    </h3>
                    <button onClick={onClose} aria-label="關閉麥克風測試" className="p-1 rounded-lg text-zinc-600 dark:text-zinc-400 hover:text-content hover:bg-zinc-200/70 dark:hover:bg-zinc-700/70 transition-colors">
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                    </button>
                </div>

                <div className="p-6 overflow-y-auto space-y-6">
                    {/* 1. Permission Status */}
                    <div className="flex items-center justify-between p-3 bg-zinc-100/80 dark:bg-zinc-800/60 rounded-xl border border-zinc-200 dark:border-zinc-700">
                        <span className="text-sm text-zinc-700 dark:text-zinc-300 font-medium">權限狀態 (Permission)</span>
                        <span className={`text-xs font-bold px-2.5 py-1 rounded-md ${permissionState === 'granted' ? 'bg-green-500/15 text-green-700 dark:text-green-300' :
                                permissionState === 'denied' ? 'bg-red-500/15 text-red-700 dark:text-red-300' :
                                    'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            }`}>
                            {permissionState === 'granted' ? '已允許 (Granted)' :
                                permissionState === 'denied' ? '被拒絕 (Denied)' : '未確認 (Unknown)'}
                        </span>
                    </div>

                    {/* 2. Device Selection */}
                    <div className="space-y-2">
                        <label htmlFor="mic-test-device" className="text-sm font-medium text-zinc-700 dark:text-zinc-300 block">選擇裝置 (Select Device)</label>
                        <select
                            id="mic-test-device"
                            value={selectedDeviceId}
                            onChange={(e) => {
                                setSelectedDeviceId(e.target.value);
                                setIsTesting(false); // Restart test on change
                            }}
                            className="w-full bg-background dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-600 rounded-xl px-3 py-2 text-content text-sm focus:border-primary outline-none"
                        >
                            {devices.length === 0 && <option value="">未偵測到裝置 (No devices)</option>}
                            {devices.map(d => (
                                <option key={d.deviceId} value={d.deviceId}>{d.label || `Device ${d.deviceId.slice(0, 5)}...`}</option>
                            ))}
                        </select>
                    </div>

                    {/* 3. Visualizer */}
                    <div className="space-y-2">
                        <div className="flex justify-between items-center">
                            <span className="text-sm font-medium text-zinc-700 dark:text-zinc-300">訊號檢測 (Signal Level)</span>
                            <button
                                onClick={isTesting ? stopTest : startTest}
                                className={`text-xs font-semibold px-3.5 py-1.5 rounded-full transition-colors ${isTesting ? 'bg-zinc-200 dark:bg-zinc-700 text-content' : 'bg-primary text-white hover:bg-primary/90'
                                    }`}
                            >
                                {isTesting ? '停止檢測' : '開始檢測'}
                            </button>
                        </div>
                        <div className="h-6 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden border border-zinc-300 dark:border-zinc-700 relative">
                            {/* Background grid */}
                            <div className="absolute inset-0 flex">
                                {[...Array(10)].map((_, i) => (
                                    <div key={i} className="flex-1 border-r border-zinc-400/30 dark:border-zinc-600/30 h-full last:border-0"></div>
                                ))}
                            </div>
                            <div
                                className="h-full bg-gradient-to-r from-green-500 to-red-500 transition-all duration-100 ease-out"
                                style={{ width: `${Math.min(100, volume * 300)}%` }} // Boost visual gain
                            />
                        </div>
                        <p className="text-xs text-zinc-600 dark:text-zinc-400 text-right">請對著麥克風說話，確認綠條有跳動</p>
                    </div>

                    {/* 4. Record Test */}
                    <div className="pt-4 border-t border-zinc-200 dark:border-zinc-800 space-y-4">
                        <h4 className="text-sm font-semibold text-content">錄音測試 (Sound Check)</h4>
                        <div className="flex gap-4 items-center">
                            {!isRecording ? (
                                <button
                                    onClick={startRecordTest}
                                    className="flex-1 py-2.5 bg-zinc-200 dark:bg-zinc-700 hover:bg-zinc-300 dark:hover:bg-zinc-600 rounded-xl text-content text-sm font-medium transition-colors flex items-center justify-center gap-2"
                                >
                                    <div className="w-3 h-3 rounded-full bg-red-500"></div>
                                    測試錄音 (5秒)
                                </button>
                            ) : (
                                <button
                                    onClick={stopRecordTest}
                                    className="flex-1 py-2.5 bg-red-500/15 text-red-700 dark:text-red-300 border border-red-500/50 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 animate-pulse"
                                >
                                    <div className="w-3 h-3 rounded bg-current"></div>
                                    停止測試
                                </button>
                            )}
                        </div>

                        {recordedBlob && !isRecording && (
                            <div className="bg-zinc-100 dark:bg-zinc-800 rounded-xl p-3 animate-fade-in-up border border-zinc-200 dark:border-zinc-700">
                                <p className="text-xs text-zinc-600 dark:text-zinc-300 mb-2">試聽剛才的錄音：</p>
                                <audio controls src={URL.createObjectURL(recordedBlob)} className="w-full h-8" />
                            </div>
                        )}
                    </div>

                    {error && (
                        <div role="alert" className="p-3 bg-red-500/15 border border-red-500/40 rounded-xl text-sm text-red-700 dark:text-red-200">
                            錯誤: {error}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default MicrophoneTester;
