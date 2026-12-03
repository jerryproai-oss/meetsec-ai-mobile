const DB_NAME = 'xiaojiaren_voice_cache_v1';
const STORE_NAME = 'clips';
const DB_VERSION = 1;
const MAX_CACHED_CLIPS = 45;

interface CachedVoiceRecord {
    key: string;
    pcmBuffer: ArrayBuffer;
    updatedAt: number;
}

// Fast synchronous L1 in-memory cache backed by persistent L2 IndexedDB
const memoryPcmCache = new Map<string, Uint8Array>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

const openVoiceDb = (): Promise<IDBDatabase | null> => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
        return Promise.resolve(null);
    }
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve) => {
        try {
            const req = window.indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    db.createObjectStore(STORE_NAME, { keyPath: 'key' });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
            req.onblocked = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
    return dbPromise;
};

const pruneOldEntriesIfNeeded = (db: IDBDatabase): void => {
    try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const getAllReq = store.getAll();
        getAllReq.onsuccess = () => {
            const records = (getAllReq.result as CachedVoiceRecord[]) || [];
            if (records.length <= MAX_CACHED_CLIPS) return;
            records.sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
            const excess = records.length - MAX_CACHED_CLIPS;
            for (let i = 0; i < excess; i += 1) {
                const victimKey = records[i]?.key;
                if (victimKey) {
                    store.delete(victimKey);
                    memoryPcmCache.delete(victimKey);
                }
            }
        };
    } catch {
        // Ignore prune errors silently
    }
};

export const getCachedVoicePcm = async (cacheKey: string): Promise<Uint8Array | null> => {
    const memHit = memoryPcmCache.get(cacheKey);
    if (memHit && memHit.byteLength >= 3200) {
        return memHit;
    }

    const db = await openVoiceDb();
    if (!db) return null;

    return new Promise((resolve) => {
        try {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const store = tx.objectStore(STORE_NAME);
            const req = store.get(cacheKey);
            req.onsuccess = () => {
                const record = req.result as CachedVoiceRecord | undefined;
                if (record?.pcmBuffer && record.pcmBuffer.byteLength >= 3200) {
                    const bytes = new Uint8Array(record.pcmBuffer);
                    memoryPcmCache.set(cacheKey, bytes);
                    resolve(bytes);
                } else {
                    resolve(null);
                }
            };
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
};

export const setCachedVoicePcm = async (cacheKey: string, pcm: Uint8Array): Promise<void> => {
    if (!pcm || pcm.byteLength < 3200) return;
    memoryPcmCache.set(cacheKey, pcm);

    const db = await openVoiceDb();
    if (!db) return;

    await new Promise<void>((resolve) => {
        try {
            const exactCopy = pcm.slice().buffer;
            const record: CachedVoiceRecord = {
                key: cacheKey,
                pcmBuffer: exactCopy,
                updatedAt: Date.now(),
            };
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            store.put(record);
            tx.oncomplete = () => {
                pruneOldEntriesIfNeeded(db);
                resolve();
            };
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();
        } catch {
            resolve();
        }
    });
};
