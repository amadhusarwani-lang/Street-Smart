import type { OfflineRegionPack, PublicReport, UserProfile } from '../types/navigation';

const DB_NAME = 'lumina_offline_db';
const DB_VERSION = 1;
const STORE_REGIONS = 'regions';
const STORE_OUTBOX = 'pending_reports';
const STORE_PROFILES = 'profiles';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this environment.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_REGIONS)) {
        db.createObjectStore(STORE_REGIONS, { keyPath: 'region.id' });
      }
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        db.createObjectStore(STORE_OUTBOX, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_PROFILES)) {
        db.createObjectStore(STORE_PROFILES, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveOfflineRegionPack(pack: OfflineRegionPack): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_REGIONS, 'readwrite');
    tx.objectStore(STORE_REGIONS).put(pack);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getOfflineRegionPacks(): Promise<OfflineRegionPack[]> {
  try {
    const db = await openDb();
    return await new Promise<OfflineRegionPack[]>((resolve, reject) => {
      const tx = db.transaction(STORE_REGIONS, 'readonly');
      const req = tx.objectStore(STORE_REGIONS).getAll();
      req.onsuccess = () => resolve((req.result as OfflineRegionPack[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function deleteOfflineRegionPack(regionId: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_REGIONS, 'readwrite');
    tx.objectStore(STORE_REGIONS).delete(regionId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function queueOfflineReport(report: PublicReport): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    tx.objectStore(STORE_OUTBOX).put({ ...report, pendingSync: true });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getPendingOfflineReports(): Promise<PublicReport[]> {
  try {
    const db = await openDb();
    return await new Promise<PublicReport[]>((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, 'readonly');
      const req = tx.objectStore(STORE_OUTBOX).getAll();
      req.onsuccess = () => resolve((req.result as PublicReport[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function clearPendingOfflineReports(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    const store = tx.objectStore(STORE_OUTBOX);
    for (const id of ids) store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function cacheProfilesOffline(profiles: UserProfile[]): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PROFILES, 'readwrite');
      const store = tx.objectStore(STORE_PROFILES);
      store.clear();
      for (const p of profiles) store.put(p);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore cache write errors in restricted contexts
  }
}

export async function getCachedProfilesOffline(): Promise<UserProfile[]> {
  try {
    const db = await openDb();
    return await new Promise<UserProfile[]>((resolve, reject) => {
      const tx = db.transaction(STORE_PROFILES, 'readonly');
      const req = tx.objectStore(STORE_PROFILES).getAll();
      req.onsuccess = () => resolve((req.result as UserProfile[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}
