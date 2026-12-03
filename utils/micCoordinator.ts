import { useEffect } from 'react';

type Listener = (owners: string[]) => void;

const activeOwners = new Set<string>();
const listeners = new Set<Listener>();

const notify = () => {
    const snapshot = Array.from(activeOwners);
    listeners.forEach((fn) => fn(snapshot));
};

export const acquireMicLease = (owner: string): (() => void) => {
    if (!activeOwners.has(owner)) {
        activeOwners.add(owner);
        notify();
    }
    return () => releaseMicLease(owner);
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
