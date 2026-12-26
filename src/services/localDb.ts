import type {
  AdminNotificationItem,
  Customer,
  MarketingCatalogSnapshot,
  MobileConfig,
  Representative,
  SendReceiveHistoryEntry,
  StockAvailabilityRequest,
  StorefrontConfig,
  SyncConflictRecord,
  SyncDispatchBatch,
  SyncQueueItem,
  User,
} from '../types';
import type { DatabaseState } from './storage';
import { getActiveSqliteDriver } from './sqliteDriver';
import {
  appendSendReceiveHistorySqlite,
  commitOfflineOperationAndEntities,
  deleteOutboxOperationSqlite,
  getLocalSqliteDiagnostics,
  listConflictsSqlite,
  listDispatchBatchesSqlite,
  listOutboxOperationsSqlite,
  listSendReceiveHistorySqlite,
  putOutboxOperationSqlite,
  queryInvoicesLocal,
  saveConflictsSqlite,
  saveDispatchBatchesSqlite,
  saveOutboxOperationsSqlite,
  searchCustomersLocal,
  searchProductsLocal,
  syncSnapshotToNormalizedSqlite,
  type OfflineAtomicCommitPayload,
} from './sqliteRepository';

export interface LocalDbSnapshot {
  userId: string;
  scope: 'customer' | 'representative' | 'staff';
  serverOrigin: string;
  installationId?: string;
  cachedAt: string;
  serverTime?: string;
  lastDeltaSyncAt?: string;
  user: User;
  customerProfile?: Customer | null;
  representativeProfile?: Representative | null;
  mobileConfig?: MobileConfig;
  data: {
    dbState: DatabaseState;
    customerStatement: any | null;
    publishedStorefront?: StorefrontConfig | null;
    publishedMarketing?: MarketingCatalogSnapshot | null;
    customerFavorites?: string[];
    stockAvailabilityRequests?: StockAvailabilityRequest[];
    adminNotifications?: AdminNotificationItem[];
  };
}

const DB_NAME = 'awlad_selim_offline_db_v1';
const DB_VERSION = 1;
const STORE_KV = 'kv';
const STORE_MEDIA = 'media';

const LS_FALLBACK_PREFIX = 'awlad_selim_ldb_';

function getElectronOfflineBridge(): {
  get: (namespace: string, key: string) => Promise<{ ok: boolean; value: any }>;
  set: (namespace: string, key: string, value: any) => Promise<{ ok: boolean }>;
  remove: (namespace: string, key: string) => Promise<{ ok: boolean }>;
  writeMedia: (mediaKey: string, dataUrl: string) => Promise<{ ok: boolean }>;
  readMedia: (mediaKey: string) => Promise<{ ok: boolean; dataUrl: string | null }>;
} | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as any).awladDesktop?.offlineDb;
  return bridge && typeof bridge.get === 'function' ? bridge : null;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_KV)) {
          db.createObjectStore(STORE_KV);
        }
        if (!db.objectStoreNames.contains(STORE_MEDIA)) {
          db.createObjectStore(STORE_MEDIA);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

function lsGet<T>(fullKey: string): T | null {
  try {
    const raw = localStorage.getItem(`${LS_FALLBACK_PREFIX}${fullKey}`);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function lsSet(fullKey: string, value: any): void {
  try {
    localStorage.setItem(`${LS_FALLBACK_PREFIX}${fullKey}`, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

function lsRemove(fullKey: string): void {
  try {
    localStorage.removeItem(`${LS_FALLBACK_PREFIX}${fullKey}`);
  } catch {
    // ignore
  }
}

async function idbGet<T>(storeName: string, key: string): Promise<T | null> {
  const db = await openIdb();
  if (!db) return lsGet<T>(`${storeName}:${key}`);
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(lsGet<T>(`${storeName}:${key}`));
    } catch {
      resolve(lsGet<T>(`${storeName}:${key}`));
    }
  });
}

async function idbSet(storeName: string, key: string, value: any): Promise<void> {
  const db = await openIdb();
  if (!db) {
    lsSet(`${storeName}:${key}`, value);
    return;
  }
  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      store.put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB write transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB write transaction aborted'));
    } catch (error) {
      reject(error);
    }
  });
}

async function idbRemove(storeName: string, key: string): Promise<void> {
  const db = await openIdb();
  if (!db) {
    lsRemove(`${storeName}:${key}`);
    return;
  }
  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => {
        lsRemove(`${storeName}:${key}`);
        resolve();
      };
      tx.onerror = () => reject(tx.error || new Error('IndexedDB delete transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB delete transaction aborted'));
    } catch (error) {
      reject(error);
    }
  });
}

export async function getKV<T = any>(namespace: string, key: string): Promise<T | null> {
  // Read from exactly one authoritative backend. Falling through after a successful
  // "not found" (or a backend error) can resurrect stale values from an older store.
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    return sqlite.kvGet<T>(namespace, key);
  }

  const electronDb = getElectronOfflineBridge();
  if (electronDb) {
    const res = await electronDb.get(namespace, key);
    if (!res?.ok) {
      throw new Error('Electron offline database rejected the key/value read');
    }
    return res.value === undefined || res.value === null ? null : res.value as T;
  }

  return idbGet<T>(STORE_KV, `${namespace}::${key}`);
}

export async function setKV<T = any>(namespace: string, key: string, value: T): Promise<void> {
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    // SQLite is the configured durable store; never hide a failed write.
    await sqlite.kvSet(namespace, key, value);
    return;
  }

  const electronDb = getElectronOfflineBridge();
  if (electronDb) {
    const result = await electronDb.set(namespace, key, value);
    if (!result?.ok) throw new Error('Electron offline database rejected the key/value write');
    return;
  }

  await idbSet(STORE_KV, namespace + '::' + key, value);
}

export async function removeKV(namespace: string, key: string): Promise<void> {
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    // Avoid an IndexedDB-only fallback: a stale SQLite value would still win on reads.
    await sqlite.kvRemove(namespace, key);
    return;
  }

  const electronDb = getElectronOfflineBridge();
  if (electronDb) {
    const result = await electronDb.remove(namespace, key);
    if (!result?.ok) throw new Error('Electron offline database rejected the key/value removal');
    return;
  }

  await idbRemove(STORE_KV, namespace + '::' + key);
}

export async function getMeta<T = any>(key: string): Promise<T | null> {
  return getKV<T>('meta', key);
}

export async function setMeta<T = any>(key: string, value: T): Promise<void> {
  return setKV('meta', key, value);
}

export async function getSnapshot(userId: string): Promise<LocalDbSnapshot | null> {
  if (!userId) return null;
  return getKV<LocalDbSnapshot>('snapshots', userId);
}

export async function saveSnapshot(snapshot: LocalDbSnapshot): Promise<void> {
  if (!snapshot?.userId) return;
  await setKV('snapshots', snapshot.userId, snapshot);
  if (snapshot.data?.dbState) {
    await syncSnapshotToNormalizedSqlite(snapshot.data.dbState).catch(() => {});
  }
}

export async function listSyncQueue(userId: string): Promise<SyncQueueItem[]> {
  if (!userId) return [];
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    try {
      const sqlRows = await listOutboxOperationsSqlite(userId);
      if (sqlRows.length > 0) {
        return sqlRows;
      }
      // Transparent one-time migration from legacy KV if SQLite outbox is empty
      const legacy = await getKV<SyncQueueItem[]>('sync_queue', userId);
      if (Array.isArray(legacy) && legacy.length > 0) {
        await saveOutboxOperationsSqlite(userId, legacy);
        return [...legacy].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
      }
      return [];
    } catch {
      // fallback below
    }
  }
  const items = await getKV<SyncQueueItem[]>('sync_queue', userId);
  if (!Array.isArray(items)) return [];
  return [...items].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

export async function saveSyncQueue(userId: string, queue: SyncQueueItem[]): Promise<void> {
  if (!userId) return;
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    try {
      await saveOutboxOperationsSqlite(userId, queue);
      return;
    } catch {
      // fallback to KV
    }
  }
  const nonSyncedOrBatched = queue.filter((q) => q.status !== 'synced' || q.holdForDispatchBatch || q.dispatchBatchId);
  const recentRegularSynced = queue
    .filter((q) => q.status === 'synced' && !q.holdForDispatchBatch && !q.dispatchBatchId)
    .slice(-40);
  await setKV('sync_queue', userId, [...nonSyncedOrBatched, ...recentRegularSynced]);
}

export async function putSyncOperation(item: SyncQueueItem): Promise<void> {
  if (!item?.userId || !item?.operationId) return;
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    try {
      await putOutboxOperationSqlite(item);
      return;
    } catch {
      // fallback to KV
    }
  }
  const current = await listSyncQueue(item.userId);
  const idx = current.findIndex((q) => q.operationId === item.operationId);
  if (idx >= 0) {
    current[idx] = item;
  } else {
    current.push(item);
  }
  await saveSyncQueue(item.userId, current);
}

export async function deleteSyncOperation(userId: string, operationId: string): Promise<void> {
  if (!userId || !operationId) return;
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    try {
      await deleteOutboxOperationSqlite(userId, operationId);
      return;
    } catch {
      // fallback to KV
    }
  }
  const current = await listSyncQueue(userId);
  await saveSyncQueue(
    userId,
    current.filter((q) => q.operationId !== operationId)
  );
}

export async function commitOfflineAtomic(payload: OfflineAtomicCommitPayload): Promise<void> {
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    const committed = await commitOfflineOperationAndEntities(payload);
    if (!committed) {
      throw new Error('SQLite atomic offline commit did not execute');
    }
    return;
  }
  if (payload?.operation) {
    await putSyncOperation(payload.operation);
  }
}

export async function listConflicts(userId: string): Promise<SyncConflictRecord[]> {
  if (!userId) return [];
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    try {
      const rows = await listConflictsSqlite(userId);
      if (rows.length > 0) return rows;
      const legacy = await getKV<SyncConflictRecord[]>('conflicts', userId);
      if (Array.isArray(legacy) && legacy.length > 0) {
        await saveConflictsSqlite(userId, legacy);
        return legacy;
      }
      return [];
    } catch {
      // fallback
    }
  }
  const list = await getKV<SyncConflictRecord[]>('conflicts', userId);
  return Array.isArray(list) ? list : [];
}

export async function saveConflicts(userId: string, conflicts: SyncConflictRecord[]): Promise<void> {
  if (!userId) return;
  const clean = Array.isArray(conflicts) ? conflicts : [];
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    try {
      await saveConflictsSqlite(userId, clean);
      return;
    } catch {
      // fallback
    }
  }
  await setKV('conflicts', userId, clean);
}

export async function listDispatchBatches(userId: string): Promise<SyncDispatchBatch[]> {
  if (!userId) return [];
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    try {
      const rows = await listDispatchBatchesSqlite(userId);
      if (rows.length > 0) return rows;
      const legacy = await getKV<SyncDispatchBatch[]>('dispatch_batches', userId);
      if (Array.isArray(legacy) && legacy.length > 0) {
        await saveDispatchBatchesSqlite(userId, legacy);
        return [...legacy].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      }
      return [];
    } catch {
      // fallback
    }
  }
  const list = await getKV<SyncDispatchBatch[]>('dispatch_batches', userId);
  if (!Array.isArray(list)) return [];
  return [...list].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export async function saveDispatchBatches(userId: string, batches: SyncDispatchBatch[]): Promise<void> {
  if (!userId) return;
  const clean = Array.isArray(batches) ? batches : [];
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    try {
      await saveDispatchBatchesSqlite(userId, clean);
      return;
    } catch {
      // fallback
    }
  }
  await setKV('dispatch_batches', userId, clean);
}

export async function putDispatchBatch(userId: string, batch: SyncDispatchBatch): Promise<void> {
  if (!userId || !batch?.id) return;
  const current = await listDispatchBatches(userId);
  const idx = current.findIndex(
    (b) => b.id === batch.id || (batch.clientBatchUuid && b.clientBatchUuid === batch.clientBatchUuid)
  );
  if (idx >= 0) {
    current[idx] = batch;
  } else {
    current.unshift(batch);
  }
  await saveDispatchBatches(userId, current);
}

export async function writeMedia(mediaKey: string, dataUrl: string): Promise<void> {
  if (!mediaKey || !dataUrl) return;
  const sqlite = getActiveSqliteDriver();
  if (sqlite?.writeMedia) {
    // SQLite is authoritative when configured. Surface failures instead of silently
    // reporting a successful save while the media was not persisted.
    await sqlite.writeMedia(mediaKey, dataUrl);
    return;
  }
  const electronDb = getElectronOfflineBridge();
  if (electronDb) {
    await electronDb.writeMedia(mediaKey, dataUrl).catch(() => {});
  }
  await idbSet(STORE_MEDIA, mediaKey, dataUrl);
}

export async function readMedia(mediaKey: string): Promise<string | null> {
  if (!mediaKey) return null;
  const sqlite = getActiveSqliteDriver();
  if (sqlite?.readMedia) {
    // Do not resurrect stale IndexedDB/Electron media when SQLite is authoritative.
    // A missing row is a real miss; adapter failures must remain visible to callers.
    return await sqlite.readMedia(mediaKey);
  }
  const electronDb = getElectronOfflineBridge();
  if (electronDb) {
    try {
      const res = await electronDb.readMedia(mediaKey);
      if (res?.ok && res.dataUrl) return res.dataUrl;
    } catch {
      // fall through
    }
  }
  return idbGet<string>(STORE_MEDIA, mediaKey);
}

export async function listSendReceiveHistory(userId: string): Promise<SendReceiveHistoryEntry[]> {
  if (!userId) return [];
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    try {
      const rows = await listSendReceiveHistorySqlite(userId);
      if (rows.length > 0) return rows;
      const legacy = await getKV<SendReceiveHistoryEntry[]>('send_receive_history', userId);
      if (Array.isArray(legacy) && legacy.length > 0) {
        for (const item of legacy) {
          await appendSendReceiveHistorySqlite(userId, item);
        }
        return [...legacy].sort((a, b) => String(b.finishedAt || '').localeCompare(String(a.finishedAt || '')));
      }
      return [];
    } catch {
      // fallback
    }
  }
  const list = await getKV<SendReceiveHistoryEntry[]>('send_receive_history', userId);
  if (!Array.isArray(list)) return [];
  return [...list].sort((a, b) => String(b.finishedAt || '').localeCompare(String(a.finishedAt || '')));
}

export async function appendSendReceiveHistory(
  userId: string,
  entry: SendReceiveHistoryEntry
): Promise<SendReceiveHistoryEntry[]> {
  if (!userId || !entry?.id) return [];
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    try {
      return await appendSendReceiveHistorySqlite(userId, entry);
    } catch {
      // fallback
    }
  }
  const current = await listSendReceiveHistory(userId);
  const next = [entry, ...current.filter((e) => e.id !== entry.id)].slice(0, 100);
  await setKV('send_receive_history', userId, next);
  return next;
}

export const localDb = {
  getKV,
  setKV,
  removeKV,
  getMeta,
  setMeta,
  getSnapshot,
  saveSnapshot,
  listSyncQueue,
  saveSyncQueue,
  putSyncOperation,
  deleteSyncOperation,
  commitOfflineAtomic,
  listConflicts,
  saveConflicts,
  listDispatchBatches,
  saveDispatchBatches,
  putDispatchBatch,
  listSendReceiveHistory,
  appendSendReceiveHistory,
  writeMedia,
  readMedia,
  searchProductsLocal,
  searchCustomersLocal,
  queryInvoicesLocal,
  getLocalSqliteDiagnostics,
};
