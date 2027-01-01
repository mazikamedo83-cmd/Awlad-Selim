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
import { getNativePlatform, isNativeCapacitor, isElectronDesktop } from './native';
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
  saveSendReceiveHistorySqlite,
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

function assertBrowserStorageFallbackAllowed(): void {
  // Native platforms must never silently downgrade from SQLite to browser stores.
  if (isElectronDesktop() || (isNativeCapacitor() && getNativePlatform() === 'android')) {
    throw new Error('Native SQLite is unavailable. Offline writes are blocked to prevent split or lost local data.');
  }
}

function assertBrowserStorageWriteAllowed(): void {
  assertBrowserStorageFallbackAllowed();
  // On the web, IndexedDB/localStorage are legacy migration sources only.
  // Never create new operational records there when persistent SQLite is unavailable.
  if (typeof window !== 'undefined' && getNativePlatform() === 'web') {
    throw new Error('Browser SQLite is unavailable. Legacy browser data remains readable, but new offline writes are blocked until SQLite is available.');
  }
}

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
  assertBrowserStorageWriteAllowed();
  try {
    const serialized = JSON.stringify(value === undefined ? null : value);
    if (typeof serialized !== 'string') {
      throw new Error('Local storage value could not be serialized');
    }
    localStorage.setItem(`${LS_FALLBACK_PREFIX}${fullKey}`, serialized);
  } catch (error) {
    // A fallback write is still a persistence operation; never acknowledge it
    // when quota, browser policy, or serialization prevented the data from landing.
    throw new Error('Local offline storage write failed', { cause: error });
  }
}

function lsRemove(fullKey: string): void {
  try {
    localStorage.removeItem(`${LS_FALLBACK_PREFIX}${fullKey}`);
  } catch (error) {
    throw new Error('Local offline storage delete failed', { cause: error });
  }
}

async function readLegacyIdbValue<T>(storeName: string, key: string): Promise<T | null> {
  const db = await openIdb();
  if (!db) return lsGet<T>(`${storeName}:${key}`);
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const request = tx.objectStore(storeName).get(key);
      request.onsuccess = () => resolve((request.result as T) ?? null);
      request.onerror = () => reject(request.error || new Error('Legacy IndexedDB read failed'));
      tx.onabort = () => reject(tx.error || new Error('Legacy IndexedDB read aborted'));
    } catch (error) {
      reject(error);
    }
  });
}

async function readLegacyStorageValue<T>(storeName: string, key: string): Promise<T | null> {
  const db = await openIdb();
  if (db) {
    const value = await new Promise<T | null>((resolve, reject) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const request = tx.objectStore(storeName).get(key);
        request.onsuccess = () => resolve((request.result as T) ?? null);
        request.onerror = () => reject(request.error || new Error('Legacy IndexedDB read failed'));
        tx.onabort = () => reject(tx.error || new Error('Legacy IndexedDB read aborted'));
      } catch (error) {
        reject(error);
      }
    });
    if (value !== null && value !== undefined) return value;
  }
  return lsGet<T>(`${storeName}:${key}`);
}

async function removeLegacyStorageValue(storeName: string, key: string): Promise<void> {
  const db = await openIdb();
  if (db) {
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Legacy IndexedDB cleanup failed'));
        tx.onabort = () => reject(tx.error || new Error('Legacy IndexedDB cleanup aborted'));
      } catch (error) {
        reject(error);
      }
    });
  }
  lsRemove(`${storeName}:${key}`);
}

async function idbGet<T>(storeName: string, key: string): Promise<T | null> {
  assertBrowserStorageFallbackAllowed();
  const db = await openIdb();
  if (!db) return lsGet<T>(`${storeName}:${key}`);
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error || new Error('IndexedDB read failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB read aborted'));
    } catch (error) {
      reject(error);
    }
  });
}

async function idbSet(storeName: string, key: string, value: any): Promise<void> {
  assertBrowserStorageWriteAllowed();
  const db = await openIdb();
  if (!db) {
    throw new Error('SQLite offline storage is unavailable; refusing to write operational data to legacy LocalStorage.');
  }
  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      store.put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB write aborted'));
    } catch (error) {
      reject(error);
    }
  });
}

async function idbRemove(storeName: string, key: string): Promise<void> {
  assertBrowserStorageFallbackAllowed();
  const db = await openIdb();
  if (db) {
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB delete failed'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB delete aborted'));
      } catch (error) {
        reject(error);
      }
    });
  }
  // Clear the legacy mirror only after the IndexedDB delete is confirmed.
  // Otherwise a failed primary delete could be followed by stale-value resurrection.
  lsRemove(`${storeName}:${key}`);
}

type LegacyBrowserMigrationResult = {
  migratedKv: number;
  migratedMedia: number;
  retainedMalformed: string[];
  errors: string[];
};

function legacyValuesEqual(left: unknown, right: unknown): boolean {
  if (typeof left === 'string' && typeof right === 'string') return left === right;
  try { return JSON.stringify(left) === JSON.stringify(right); } catch { return false; }
}

/**
 * One-way, verified migration of the old browser database into browser SQLite.
 * Each row is committed and read back before its legacy copy is deleted. A
 * failure leaves the unverified source untouched so the operation can resume.
 */
export async function migrateLegacyBrowserStorageToSqlite(): Promise<LegacyBrowserMigrationResult> {
  if (typeof window === 'undefined') {
    throw new Error('Legacy browser migration requires a browser storage runtime.');
  }
  const sqlite = getActiveSqliteDriver();
  if (!sqlite) throw new Error('Browser SQLite is unavailable; legacy data was not modified.');

  const result: LegacyBrowserMigrationResult = {
    migratedKv: 0,
    migratedMedia: 0,
    retainedMalformed: [],
    errors: [],
  };

  const migrateKv = async (key: string, value: unknown, source: string) => {
    const splitAt = key.indexOf('::');
    if (splitAt <= 0 || splitAt === key.length - 2) {
      result.errors.push(`Invalid legacy KV key: ${source}`);
      return;
    }
    const namespace = key.slice(0, splitAt);
    const itemKey = key.slice(splitAt + 2);
    try {
      const current = await sqlite.kvGet(namespace, itemKey);
      if (current === null || current === undefined) {
        await sqlite.kvSet(namespace, itemKey, value);
      }
      const verified = await sqlite.kvGet(namespace, itemKey);
      if (!legacyValuesEqual(verified, current === null || current === undefined ? value : current)) {
        throw new Error('SQLite KV read-back did not match');
      }
      if (source.startsWith('idb:')) {
        await removeLegacyStorageValue(STORE_KV, key);
      } else {
        localStorage.removeItem(source.slice(3));
      }
      result.migratedKv += 1;
    } catch (error) {
      result.errors.push(`KV ${source}: ${String(error)}`);
    }
  };

  const migrateMedia = async (key: string, value: unknown, source: string) => {
    if (typeof value !== 'string' || !value) {
      result.retainedMalformed.push(source);
      return;
    }
    try {
      const current = await sqlite.readMedia?.(key);
      if (!current) await sqlite.writeMedia?.(key, value);
      const verified = await sqlite.readMedia?.(key);
      if (verified !== value && verified !== current) throw new Error('SQLite media read-back did not match');
      if (source.startsWith('idb:')) {
        await removeLegacyStorageValue(STORE_MEDIA, key);
      } else {
        localStorage.removeItem(source.slice(3));
      }
      result.migratedMedia += 1;
    } catch (error) {
      result.errors.push(`Media ${source}: ${String(error)}`);
    }
  };

  const db = await openIdb();
  if (db) {
    for (const storeName of [STORE_KV, STORE_MEDIA]) {
      if (!db.objectStoreNames.contains(storeName)) continue;
      const entries = await new Promise<Array<{ key: IDBValidKey; value: unknown }>>((resolve, reject) => {
        try {
          const tx = db.transaction(storeName, 'readonly');
          const store = tx.objectStore(storeName);
          const keysRequest = store.getAllKeys();
          const valuesRequest = store.getAll();
          tx.oncomplete = () => resolve(keysRequest.result.map((key, index) => ({ key, value: valuesRequest.result[index] })));
          tx.onerror = () => reject(tx.error || new Error('Legacy IndexedDB enumeration failed'));
          tx.onabort = () => reject(tx.error || new Error('Legacy IndexedDB enumeration aborted'));
        } catch (error) { reject(error); }
      });
      for (const entry of entries) {
        const key = String(entry.key);
        if (storeName === STORE_KV) await migrateKv(key, entry.value, `idb:${storeName}:${key}`);
        else await migrateMedia(key, entry.value, `idb:${storeName}:${key}`);
      }
    }
  }

  const localKeys: string[] = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(LS_FALLBACK_PREFIX)) localKeys.push(key);
    }
  } catch (error) {
    result.errors.push(`LocalStorage enumeration: ${String(error)}`);
  }

  for (const fullKey of localKeys) {
    const encodedKey = fullKey.slice(LS_FALLBACK_PREFIX.length);
    let value: unknown;
    try {
      const raw = localStorage.getItem(fullKey);
      if (raw === null) continue;
      value = JSON.parse(raw);
    } catch {
      result.retainedMalformed.push(fullKey);
      continue;
    }
    if (encodedKey.startsWith('kv:')) {
      await migrateKv(encodedKey.slice(3), value, `ls:${fullKey}`);
    } else if (encodedKey.startsWith('media:')) {
      await migrateMedia(encodedKey.slice(6), value, `ls:${fullKey}`);
    } else {
      result.retainedMalformed.push(fullKey);
    }
  }

  return result;
}

let legacyBrowserMigrationPromise: Promise<void> | null = null;

async function ensureLegacyBrowserMigration(): Promise<void> {
  if (typeof window === 'undefined') return;
  if (legacyBrowserMigrationPromise) return legacyBrowserMigrationPromise;
  legacyBrowserMigrationPromise = migrateLegacyBrowserStorageToSqlite().then((result) => {
    if (result.retainedMalformed.length) {
      console.warn('[TEJARTY] Legacy browser records retained for recovery:', result.retainedMalformed);
    }
    if (result.errors.length) {
      throw new Error(`Legacy browser migration incomplete: ${result.errors.join('; ')}`);
    }
  }).catch((error) => {
    legacyBrowserMigrationPromise = null;
    throw error;
  });
  return legacyBrowserMigrationPromise;
}

export async function getKV<T = any>(namespace: string, key: string): Promise<T | null> {
  await ensureLegacyBrowserMigration();
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    try {
      const val = await sqlite.kvGet<T>(namespace, key);
      if (val !== undefined && val !== null) {
        return val;
      }
      // SQLite has no row: import a legacy browser copy exactly once. A
      // successful SQLite write is required before the old copy is removed.
      const legacy = await readLegacyStorageValue<T>(STORE_KV, `${namespace}::${key}`);
      if (legacy !== null && legacy !== undefined) {
        await sqlite.kvSet(namespace, key, legacy);
        await removeLegacyStorageValue(STORE_KV, `${namespace}::${key}`);
        return legacy;
      }
      return null;
    } catch (error) {
      // An available SQLite driver is authoritative; do not hide read/write
      // failures by falling through to a potentially stale legacy copy.
      throw error;
    }
  }
  const electronDb = getElectronOfflineBridge();
  if (electronDb) {
    // When the Electron bridge exists it is the active desktop persistence
    // source. A failed read must not fall through to an older IndexedDB copy,
    // which could resurrect data that was already deleted or superseded.
    const res = await electronDb.get(namespace, key);
    if (!res?.ok) {
      throw new Error('Electron offline KV read failed');
    }
    // Electron's desktop bridge is the authoritative SQLite store. A missing key is null, not a reason to resurrect an IndexedDB copy.
    return (res.value ?? null) as T | null;
  }
  throw new Error('SQLite offline storage is unavailable; legacy IndexedDB data was preserved and not used as a fallback.');
}

export async function setKV<T = any>(namespace: string, key: string, value: T): Promise<void> {
  await ensureLegacyBrowserMigration();
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    // SQLite is authoritative when available. Surface write failures instead of
    // reporting success after only a legacy mirror or browser fallback write.
    await sqlite.kvSet(namespace, key, value);
    // Retire any older browser copy after SQLite commits; otherwise a later
    // SQLite delete could resurrect this stale value.
    await removeLegacyStorageValue(STORE_KV, `${namespace}::${key}`);
  }
  const electronDb = getElectronOfflineBridge();
  if (electronDb) {
    if (sqlite) {
      // SQLite is authoritative; Electron KV is only a legacy mirror.
      await electronDb.set(namespace, key, value).catch(() => {});
    } else {
      // Without SQLite, Electron KV is the first read source and must not fail silently.
      const result = await electronDb.set(namespace, key, value);
      if (!result?.ok) throw new Error('Electron offline KV write failed');
      return;
    }
  }
  if (!sqlite && !electronDb) {
    throw new Error('SQLite offline storage is unavailable; refusing to write operational data to IndexedDB.');
  }
}

export async function removeKV(namespace: string, key: string): Promise<void> {
  await ensureLegacyBrowserMigration();
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    // Do not let a failed authoritative delete leave a stale value readable.
    await sqlite.kvRemove(namespace, key);
    // Clear old copies after the authoritative delete so they cannot be re-imported.
    await removeLegacyStorageValue(STORE_KV, `${namespace}::${key}`);
  }
  const electronDb = getElectronOfflineBridge();
  if (electronDb) {
    if (sqlite) {
      // SQLite is authoritative; Electron KV is only a legacy mirror.
      await electronDb.remove(namespace, key).catch(() => {});
    } else {
      const result = await electronDb.remove(namespace, key);
      if (!result?.ok) throw new Error('Electron offline KV delete failed');
      return;
    }
  }
  // Legacy browser stores are touched only when no authoritative native/SQLite
  // backend handled this delete. Calling idbRemove on native platforms is
  // intentionally forbidden because it would turn a successful SQLite delete
  // into a reported failure.
  if (!sqlite && !electronDb) {
    throw new Error('SQLite offline storage is unavailable; refusing to delete operational data through a legacy IndexedDB fallback.');
  }
}

export async function getMeta<T = any>(key: string): Promise<T | null> {
  return getKV<T>('meta', key);
}

export async function setMeta<T = any>(key: string, value: T): Promise<void> {
  return setKV('meta', key, value);
}

const snapshotLocks = new Map<string, Promise<void>>();

async function withSnapshotLock<T>(userId: string, task: () => Promise<T>): Promise<T> {
  const previous = snapshotLocks.get(userId) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  snapshotLocks.set(userId, current);
  await previous.catch(() => {});
  try {
    return await task();
  } finally {
    release();
    if (snapshotLocks.get(userId) === current) snapshotLocks.delete(userId);
  }
}

export async function getSnapshot(userId: string): Promise<LocalDbSnapshot | null> {
  if (!userId) return null;
  return withSnapshotLock(userId, async () => {
    const snapshot = await getKV<LocalDbSnapshot>('snapshots', userId);
    if (!snapshot?.data?.dbState) return snapshot;

    // A previous interrupted normalization is retried from the durable snapshot.
    const pending = await getKV<{ cachedAt?: string }>('snapshot_normalization_pending', userId);
    if (pending && pending.cachedAt === snapshot.cachedAt) {
      const normalized = await syncSnapshotToNormalizedSqlite(snapshot.data.dbState);
      if (normalized) await removeKV('snapshot_normalization_pending', userId);
    }
    return snapshot;
  });
}

export async function saveSnapshot(snapshot: LocalDbSnapshot): Promise<void> {
  if (!snapshot?.userId) return;
  await withSnapshotLock(snapshot.userId, async () => {
    if (snapshot.data?.dbState) {
      // Write the target version first. A crash before the snapshot write leaves
      // a marker that cannot accidentally replay the previous snapshot version.
      await setKV('snapshot_normalization_pending', snapshot.userId, { cachedAt: snapshot.cachedAt });
    }
    await setKV('snapshots', snapshot.userId, snapshot);
    if (snapshot.data?.dbState) {
      // If the process stops between chunks, getSnapshot replays this exact version.
      const normalized = await syncSnapshotToNormalizedSqlite(snapshot.data.dbState);
      if (normalized) await removeKV('snapshot_normalization_pending', snapshot.userId);
    }
  });
}

async function clearMigratedKvCopies(namespace: string, userId: string): Promise<void> {
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    // Remove the legacy KV copy only after the normalized outbox migration committed.
    await sqlite.kvRemove(namespace, userId);
  }
  const electronDb = getElectronOfflineBridge();
  if (electronDb) {
    const result = await electronDb.remove(namespace, userId);
    if (!result?.ok) throw new Error('Could not clear migrated legacy sync queue from Electron storage');
  }
  // This cleanup is post-commit legacy maintenance, not a browser fallback
  // write. Use the migration-only remover so native SQLite platforms do not
  // trip the guard that correctly blocks ordinary IndexedDB operations.
  await removeLegacyStorageValue(STORE_KV, `${namespace}::${userId}`);
}

const syncQueueFallbackLocks = new Map<string, Promise<void>>();

function shouldReplaceSyncQueueItem(existing: SyncQueueItem | undefined, incoming: SyncQueueItem): boolean {
  if (!existing) return true;
  const existingUpdatedAt = String(existing.updatedAt || existing.createdAt || '');
  const incomingUpdatedAt = String(incoming.updatedAt || incoming.createdAt || '');
  if (incomingUpdatedAt > existingUpdatedAt) return true;
  if (incomingUpdatedAt < existingUpdatedAt) return false;
  const rank: Record<string, number> = { local: 0, pending: 1, syncing: 2, failed: 3, needs_review: 4, synced: 5 };
  return (rank[incoming.status] ?? 0) > (rank[existing.status] ?? 0);
}

async function withSyncQueueFallbackLock<T>(userId: string, task: () => Promise<T>): Promise<T> {
  const key = String(userId);
  const previous = syncQueueFallbackLocks.get(key) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.catch(() => undefined).then(() => current);
  syncQueueFallbackLocks.set(key, tail);
  await previous.catch(() => undefined);
  try {
    return await task();
  } finally {
    release();
    if (syncQueueFallbackLocks.get(key) === tail) syncQueueFallbackLocks.delete(key);
  }
}

export async function listSyncQueue(userId: string): Promise<SyncQueueItem[]> {
  if (!userId) return [];
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    const sqlRows = await listOutboxOperationsSqlite(userId);
    if (sqlRows.length > 0) {
      return sqlRows;
    }
    // Transparent one-time migration from legacy KV if SQLite outbox is empty.
    // If SQLite is available but fails, propagate the error: silently reading KV
    // would hide a broken authoritative local outbox and can resurrect stale work.
    const legacy = await getKV<SyncQueueItem[]>('sync_queue', userId);
    if (Array.isArray(legacy) && legacy.length > 0) {
      await saveOutboxOperationsSqlite(userId, legacy);
      // Leaving the old snapshot behind would resurrect already-synced work
      // if pruning later makes the authoritative SQLite outbox empty.
      await clearMigratedKvCopies('sync_queue', userId);
      return [...legacy].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    }
    return [];
  }
  const items = await getKV<SyncQueueItem[]>('sync_queue', userId);
  if (!Array.isArray(items)) return [];
  return [...items].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

export async function saveSyncQueue(userId: string, queue: SyncQueueItem[]): Promise<void> {
  if (!userId) return;
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    await saveOutboxOperationsSqlite(userId, queue);
    return;
  }
  await withSyncQueueFallbackLock(userId, async () => {
    const current = await listSyncQueue(userId);
    const merged = new Map<string, SyncQueueItem>();
    for (const item of current) merged.set(item.operationId, item);
    for (const item of queue) {
      const existing = merged.get(item.operationId);
      if (shouldReplaceSyncQueueItem(existing, item)) {
        merged.set(item.operationId, item);
      }
    }
    // A stale snapshot must not erase pending, retrying, conflicted, or
    // dispatch-held work that was enqueued after that snapshot was read.
    const combined = [...merged.values()];
    const nonSyncedOrBatched = combined.filter(
      (q) => q.status !== 'synced' || q.holdForDispatchBatch || q.dispatchBatchId
    );
    const recentRegularSynced = combined
      .filter((q) => q.status === 'synced' && !q.holdForDispatchBatch && !q.dispatchBatchId)
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
      .slice(-40);
    await setKV('sync_queue', userId, [...nonSyncedOrBatched, ...recentRegularSynced]);
  });
}

export async function putSyncOperation(item: SyncQueueItem): Promise<void> {
  if (!item?.userId || !item?.operationId) return;
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    await putOutboxOperationSqlite(item);
    return;
  }
  await withSyncQueueFallbackLock(item.userId, async () => {
    const current = await listSyncQueue(item.userId);
    const idx = current.findIndex((q) => q.operationId === item.operationId);
    if (idx >= 0) {
      const existing = current[idx];
      if (shouldReplaceSyncQueueItem(existing, item)) {
        current[idx] = item;
      }
    } else {
      current.push(item);
    }
    const nonSyncedOrBatched = current.filter((q) => q.status !== 'synced' || q.holdForDispatchBatch || q.dispatchBatchId);
    const recentRegularSynced = current
      .filter((q) => q.status === 'synced' && !q.holdForDispatchBatch && !q.dispatchBatchId)
      .slice(-40);
    await setKV('sync_queue', item.userId, [...nonSyncedOrBatched, ...recentRegularSynced]);
  });
}

export async function deleteSyncOperation(userId: string, operationId: string): Promise<void> {
  if (!userId || !operationId) return;
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    await deleteOutboxOperationSqlite(userId, operationId);
    return;
  }
  await withSyncQueueFallbackLock(userId, async () => {
    const current = await listSyncQueue(userId);
    const next = current.filter((q) => q.operationId !== operationId);
    const nonSyncedOrBatched = next.filter((q) => q.status !== 'synced' || q.holdForDispatchBatch || q.dispatchBatchId);
    const recentRegularSynced = next
      .filter((q) => q.status === 'synced' && !q.holdForDispatchBatch && !q.dispatchBatchId)
      .slice(-40);
    await setKV('sync_queue', userId, [...nonSyncedOrBatched, ...recentRegularSynced]);
  });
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
  const hasEntityChanges = Boolean(
    payload?.products?.length ||
    payload?.deletedProductIds?.length ||
    payload?.customers?.length ||
    payload?.suppliers?.length ||
    payload?.cashboxes?.length ||
    payload?.warehouses?.length ||
    payload?.invoices?.length ||
    payload?.deletedInvoiceIds?.length ||
    payload?.returns?.length ||
    payload?.financialTransactions?.length ||
    payload?.expenseIncomes?.length ||
    payload?.stockMovements?.length
  );
  if (hasEntityChanges) {
    // Never claim an atomic offline commit when the active adapter cannot
    // transact the entity snapshot together with its outbox operation.
    throw new Error('Atomic offline entity commit requires an active SQLite transaction driver');
  }
  if (payload?.operation) {
    await putSyncOperation(payload.operation);
  }
}

export async function listConflicts(userId: string): Promise<SyncConflictRecord[]> {
  if (!userId) return [];
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    const rows = await listConflictsSqlite(userId);
    if (rows.length > 0) return rows;
    // One-time legacy migration is allowed only after a successful empty SQLite read.
    const legacy = await getKV<SyncConflictRecord[]>('conflicts', userId);
    if (Array.isArray(legacy) && legacy.length > 0) {
      await saveConflictsSqlite(userId, legacy);
      await clearMigratedKvCopies('conflicts', userId);
      return legacy;
    }
    return [];
  }
  const list = await getKV<SyncConflictRecord[]>('conflicts', userId);
  return Array.isArray(list) ? list : [];
}

export async function saveConflicts(userId: string, conflicts: SyncConflictRecord[]): Promise<void> {
  if (!userId) return;
  const clean = Array.isArray(conflicts) ? conflicts : [];
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    await saveConflictsSqlite(userId, clean);
    return;
  }
  await setKV('conflicts', userId, clean);
}

export async function listDispatchBatches(userId: string): Promise<SyncDispatchBatch[]> {
  if (!userId) return [];
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    const rows = await listDispatchBatchesSqlite(userId);
    if (rows.length > 0) return [...rows].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    // One-time legacy migration is allowed only after a successful empty SQLite read.
    const legacy = await getKV<SyncDispatchBatch[]>('dispatch_batches', userId);
    if (Array.isArray(legacy) && legacy.length > 0) {
      await saveDispatchBatchesSqlite(userId, legacy);
      await clearMigratedKvCopies('dispatch_batches', userId);
      return [...legacy].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    }
    return [];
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
    await saveDispatchBatchesSqlite(userId, clean);
    return;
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
  await ensureLegacyBrowserMigration();
  if (!mediaKey || !dataUrl) return;
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    // An active SQLite adapter is authoritative. Missing media support is a
    // hard capability error, never permission to split writes into legacy stores.
    if (!sqlite.writeMedia) throw new Error('Active SQLite driver does not support media writes');
    await sqlite.writeMedia(mediaKey, dataUrl);
    // Retire legacy media only after the authoritative SQLite write succeeds.
    await removeLegacyStorageValue(STORE_MEDIA, mediaKey);
    return;
  }
  const electronDb = getElectronOfflineBridge();
  if (electronDb) {
    const result = await electronDb.writeMedia(mediaKey, dataUrl);
    if (!result?.ok) throw new Error('Electron offline media write failed');
    return;
  }
  throw new Error('SQLite offline media storage is unavailable; refusing to write media to IndexedDB.');
}

export async function readMedia(mediaKey: string): Promise<string | null> {
  await ensureLegacyBrowserMigration();
  if (!mediaKey) return null;
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    if (!sqlite.readMedia) throw new Error('Active SQLite driver does not support media reads');
    // SQLite is authoritative. A missing row may be copied from legacy stores;
    // legacy data remains intact until a separate verified cleanup migration.
    const value = await sqlite.readMedia(mediaKey);
    if (value) return value;

    const electronDb = getElectronOfflineBridge();
    if (electronDb) {
      const legacy = await electronDb.readMedia(mediaKey);
      if (!legacy?.ok) throw new Error('Electron legacy media read failed');
      if (legacy.dataUrl) {
        if (!sqlite.writeMedia) throw new Error('Active SQLite driver cannot migrate legacy media');
        await sqlite.writeMedia(mediaKey, legacy.dataUrl);
        return legacy.dataUrl;
      }
    }

    const legacyIdbValue = await readLegacyIdbValue<string>(STORE_MEDIA, mediaKey);
    if (legacyIdbValue) {
      if (!sqlite.writeMedia) throw new Error('Active SQLite driver cannot migrate legacy media');
      await sqlite.writeMedia(mediaKey, legacyIdbValue);
      // Remove the old browser copy without invoking native fallback guards.
      await removeLegacyStorageValue(STORE_MEDIA, mediaKey);
      return legacyIdbValue;
    }
    return null;
  }

  const electronDb = getElectronOfflineBridge();
  if (electronDb) {
    const res = await electronDb.readMedia(mediaKey);
    if (!res?.ok) throw new Error('Electron offline media read failed');
    return res.dataUrl || null;
  }
  throw new Error('SQLite offline media storage is unavailable; legacy IndexedDB media was preserved and not used as a fallback.');
}

export async function listSendReceiveHistory(userId: string): Promise<SendReceiveHistoryEntry[]> {
  if (!userId) return [];
  const sqlite = getActiveSqliteDriver();
  if (sqlite) {
    const rows = await listSendReceiveHistorySqlite(userId);
    if (rows.length > 0) return [...rows].sort((a, b) => String(b.finishedAt || '').localeCompare(String(a.finishedAt || '')));
    // One-time legacy migration is allowed only after a successful empty SQLite read.
    const legacy = await getKV<SendReceiveHistoryEntry[]>('send_receive_history', userId);
    if (Array.isArray(legacy) && legacy.length > 0) {
      await saveSendReceiveHistorySqlite(userId, legacy);
      await clearMigratedKvCopies('send_receive_history', userId);
      return [...legacy]
        .sort((a, b) => String(b.finishedAt || '').localeCompare(String(a.finishedAt || '')))
        .slice(0, 100);
    }
    return [];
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
    return await appendSendReceiveHistorySqlite(userId, entry);
  }
  const current = await listSendReceiveHistory(userId);
  const next = [entry, ...current.filter((e) => e.id !== entry.id)].slice(0, 100);
  await setKV('send_receive_history', userId, next);
  return next;
}

export const localDb = {
  getKV,
  migrateLegacyBrowserStorageToSqlite,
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
