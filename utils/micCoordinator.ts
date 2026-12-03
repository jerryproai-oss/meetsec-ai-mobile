import { useEffect } from 'react';

type Listener = (owners: string[]) => void;

const activeOwners = new Set<string>();
const listeners = new Set<Listener>();
let backgroundMicHold = false;

const notify = () => {
    const snapshot = Array.from(activeOwners);
    listeners.forEach((fn) => fn(snapshot));
};

export const setBackgroundMicHold = (active: boolean): void => {
    backgroundMicHold = active;
};

export const acquireMicLease = (owner: string): (() => void) => {
    if (!activeOwners.has(owner)) {
        activeOwners.add(owner);
        notify();
    }
    return () => releaseMicLease(owner);
};

/**
 * Acquires the mic lease and, if a background voice recognizer (such as Cooking Guard)
 * was actively holding the OS microphone, waits briefly for SpeechRecognition.abort()
 * to finish releasing the hardware audio device before getUserMedia() runs.
 */
export const acquireMicLeaseReady = async (owner: string, settleMs = 240): Promise<void> => {
    const hadBackgroundHold = backgroundMicHold;
    acquireMicLease(owner);
    if (hadBackgroundHold) {
        await new Promise((resolve) => setTimeout(resolve, settleMs));
    }
};

export const releaseMicLease = (owner: string): void => {
    if (activeOwners.delete(owner)) {
        notify();
    }
};

export const getActiveMicOwners = (): string[] => Array.from(activeOwners);

export const subscribeMicLeases = (listener: Listener): (() => void) => {
    listeners.add(listener);
    listener(getActiveMicOwners());
    return () => {
        listeners.delete(listener);
    };
};

/**
 * Automatically acquires a shared microphone lease while `isActive` is true,
 * allowing background features like Cooking Guard voice-dismiss to pause cleanly.
 */
export const useMicLease = (owner: string, isActive: boolean): void => {
    useEffect(() => {
        if (!isActive) {
            releaseMicLease(owner);
            return;
        }
        acquireMicLease(owner);
        return () => {
            releaseMicLease(owner);
        };
    }, [owner, isActive]);
};
