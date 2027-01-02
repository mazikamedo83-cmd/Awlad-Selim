import { registerPlugin } from '@capacitor/core';
import { isNativeCapacitor } from './native';
import { tr } from '../i18n/translator';

interface NativeSecureVaultPlugin {
  getItem(options: { key: string }): Promise<{ value: string | null }>;
  setItem(options: { key: string; value: string }): Promise<void>;
  removeItem(options: { key: string }): Promise<void>;
}

const NativeSecureVault = registerPlugin<NativeSecureVaultPlugin>('SecureVault');

export interface ElectronSecureVaultHealth {
  ok: boolean;
  skipped?: boolean;
  code?: string;
  message?: string | null;
  keyExists?: boolean;
  keySize?: number;
  hasLegacyKey?: boolean;
  hasEncryptedPayloadFiles?: boolean;
  offlineClientDir?: string | null;
  userDataPath?: string | null;
  legacyOfflineClientDir?: string | null;
  legacyOfflineClientExists?: boolean;
}

interface ElectronSecureVaultBridge {
  getItem: (key: string) => Promise<{ ok: boolean; value: string | null; code?: string; error?: string }>;
  setItem: (key: string, value: string) => Promise<{ ok: boolean; code?: string; error?: string }>;
  removeItem: (key: string) => Promise<{ ok: boolean; code?: string; error?: string }>;
  checkHealth?: () => Promise<ElectronSecureVaultHealth>;
}

export async function checkElectronVaultHealth(): Promise<ElectronSecureVaultHealth> {
  const electronVault = getElectronSecureVaultBridge();
  if (!electronVault || typeof electronVault.checkHealth !== 'function') {
    return { ok: true, skipped: true, code: 'OK', message: null };
  }
  try {
    const res = await electronVault.checkHealth();
    if (!res || typeof res.ok !== 'boolean') {
      return {
        ok: false,
        code: 'VAULT_HEALTH_INVALID_RESPONSE',
        message: tr(
          'تعذر التحقق من جاهزية المخزن الآمن للنظام (safeStorage). تم إيقاف التهيئة لحماية البيانات.',
          'Could not verify OS secure vault (safeStorage) readiness. Setup stopped to protect data.'
        ),
      };
    }
    return res;
  } catch (err: any) {
    return {
      ok: false,
      code: err?.code || 'VAULT_HEALTH_CHECK_ERROR',
      message:
        err?.message ||
        tr(
          'تعذر فحص جاهزية المخزن الآمن للنظام (safeStorage).',
          'Failed to inspect OS secure vault (safeStorage) readiness.'
        ),
    };
  }
}

const VAULT_IDB_NAME = 'awlad_selim_secure_vault_v1';
const VAULT_IDB_VERSION = 1;
const STORE_KEYS = 'keys';
const STORE_SECRETS = 'secrets';
const MASTER_KEY_ID = 'master_aes_gcm_v1';

// Process-scoped in-memory store for Node test environments or when persistent crypto/IDB is absent
const memoryFallbackStore = new Map<string, string>();
let vaultIdbPromise: Promise<IDBDatabase | null> | null = null;

function getElectronSecureVaultBridge(): ElectronSecureVaultBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as any).awladDesktop?.secureVault;
  return bridge && typeof bridge.getItem === 'function' ? bridge : null;
}

function openVaultIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (vaultIdbPromise) return vaultIdbPromise;

  vaultIdbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(VAULT_IDB_NAME, VAULT_IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_KEYS)) {
          db.createObjectStore(STORE_KEYS);
        }
        if (!db.objectStoreNames.contains(STORE_SECRETS)) {
          db.createObjectStore(STORE_SECRETS);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  const pending = vaultIdbPromise;
  return pending.then((db) => {
    // Do not permanently cache a transient IndexedDB open failure. A later
    // operation must be able to retry without treating an unavailable vault
    // as an empty one (which could trigger credential/bootstrap resets).
    if (!db && vaultIdbPromise === pending) vaultIdbPromise = null;
    return db;
  });
}

async function idbVaultGet<T>(storeName: string, key: string): Promise<T | null> {
  const db = await openVaultIdb();
  if (!db) throw new SecureVaultError(tr('تعذر فتح مخزن التشفير المحلي.', 'Could not open the local encryption vault.'));
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      let result: T | null = null;
      let requestSucceeded = false;
      req.onsuccess = () => {
        result = (req.result as T) ?? null;
        requestSucceeded = true;
      };
      req.onerror = () => reject(req.error || new SecureVaultError('Secure vault read failed'));
      tx.oncomplete = () => {
        if (!requestSucceeded) {
          reject(new SecureVaultError('Secure vault read completed without a result'));
          return;
        }
        resolve(result);
      };
      tx.onerror = () => reject(tx.error || new SecureVaultError('Secure vault read transaction failed'));
      tx.onabort = () => reject(tx.error || new SecureVaultError('Secure vault read aborted'));
    } catch (error) {
      reject(error);
    }
  });
}

async function idbVaultSet(storeName: string, key: string, value: unknown): Promise<boolean> {
  const db = await openVaultIdb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value, key);
      tx.oncomplete = () => resolve(true);
      // IndexedDB may abort a transaction without a useful request-level error.
      // Treat both terminal failure events as a failed durable write.
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbVaultRemove(storeName: string, key: string): Promise<boolean> {
  const db = await openVaultIdb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function getOrCreateWebCryptoKey(): Promise<CryptoKey | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  const db = await openVaultIdb();
  if (!db) return null;

  try {
    const existing = await idbVaultGet<CryptoKey>(STORE_KEYS, MASTER_KEY_ID);
    if (existing) return existing;

    const generated = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
    const saved = await idbVaultSet(STORE_KEYS, MASTER_KEY_ID, generated);
    return saved ? generated : null;
  } catch {
    return null;
  }
}

export class SecureVaultError extends Error {
  code: string;
  constructor(message: string, code = 'SECURE_VAULT_UNAVAILABLE') {
    super(message);
    this.name = 'SecureVaultError';
    this.code = code;
  }
}

interface EncryptedVaultEnvelope {
  v: 1;
  iv: number[];
  ct: number[];
}

function isHeadlessNonIdbTestEnv(): boolean {
  return typeof indexedDB === 'undefined';
}

async function sealWebSecret(key: string, jsonStr: string): Promise<void> {
  if (isHeadlessNonIdbTestEnv()) {
    memoryFallbackStore.set(key, jsonStr);
    return;
  }

  const db = await openVaultIdb();
  if (!db) {
    throw new SecureVaultError(tr('تعذر فتح قاعدة التشفير المحلية للمتصفح لحماية البيانات الحساسة.', 'Could not open local browser encryption database to protect sensitive data.'));
  }

  const cryptoKey = await getOrCreateWebCryptoKey();
  if (!cryptoKey || typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new SecureVaultError(
      tr('تشفير WebCrypto AES-GCM غير متاح في هذه البيئة؛ يُمنع حفظ البيانات الحساسة بدون تشفير.', 'WebCrypto AES-GCM encryption is unavailable in this environment; saving sensitive data unencrypted is prohibited.')
    );
  }

  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const encoded = new TextEncoder().encode(jsonStr);
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer },
    cryptoKey,
    encoded
  );
  const payload: EncryptedVaultEnvelope = {
    v: 1,
    iv: Array.from(iv),
    ct: Array.from(new Uint8Array(cipherBuf)),
  };
  const saved = await idbVaultSet(STORE_SECRETS, key, payload);
  if (!saved) {
    throw new SecureVaultError(tr('فشل حفظ البيانات المشفرة في المخزن المحلي.', 'Failed to save encrypted data in local storage.'));
  }
}

async function unsealWebSecret(key: string): Promise<string | null> {
  if (isHeadlessNonIdbTestEnv()) {
    return memoryFallbackStore.get(key) ?? null;
  }

  const db = await openVaultIdb();
  if (!db) throw new SecureVaultError(tr('تعذر فتح مخزن التشفير المحلي؛ لم يتم اعتبار البيانات السرية مفقودة.', 'Could not open the local encryption vault; stored secrets were not treated as missing.'));

  const stored = await idbVaultGet<EncryptedVaultEnvelope>(STORE_SECRETS, key);
  if (!stored) return null;

  if (stored.v === 1 && Array.isArray(stored.iv) && Array.isArray(stored.ct)) {
    const cryptoKey = await getOrCreateWebCryptoKey();
    if (!cryptoKey) throw new SecureVaultError(tr('تعذر استعادة مفتاح تشفير المخزن المحلي.', 'Could not restore the local vault encryption key.'));
    try {
      const iv = new Uint8Array(stored.iv);
      const ct = new Uint8Array(stored.ct);
      const plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer },
        cryptoKey,
        ct
      );
      return new TextDecoder().decode(plainBuf);
    } catch (error) {
      throw new SecureVaultError(
        tr('تعذر فك تشفير البيانات السرية؛ لم يتم اعتبارها غير موجودة.', 'Could not decrypt the stored secret; it was not treated as missing.'),
        'SECURE_VAULT_DECRYPT_FAILED'
      );
    }
  }

  throw new SecureVaultError('Stored secure-vault payload is malformed', 'SECURE_VAULT_PAYLOAD_INVALID');
}

export async function sealJson(key: string, value: unknown): Promise<void> {
  const jsonStr = JSON.stringify(value);
  const electronVault = getElectronSecureVaultBridge();
  if (electronVault) {
    let res: { ok: boolean; error?: string } | null = null;
    try {
      res = await electronVault.setItem(key, jsonStr);
    } catch (err: any) {
      throw new SecureVaultError(
        err?.message || tr('فشل الوصول إلى المخزن الآمن لنظام التشغيل (safeStorage). يرجى إعادة المحاولة.', 'Failed to access OS secure vault (safeStorage). Please try again.'),
        'ELECTRON_VAULT_ERROR'
      );
    }
    if (!res?.ok) {
      throw new SecureVaultError(
        (res as any)?.error || tr('تعذر حفظ البيانات داخل المخزن الآمن لنظام التشغيل (safeStorage).', 'Could not save data inside OS secure vault (safeStorage).'),
        (res as any)?.code || 'ELECTRON_VAULT_ERROR'
      );
    }
    return;
  }

  if (isNativeCapacitor()) {
    try {
      await NativeSecureVault.setItem({ key, value: jsonStr });
      return;
    } catch (err: any) {
      throw new SecureVaultError(
        err?.message || tr('فشل الحفظ داخل المخزن الآمن الأصلي للجهاز (Keystore/Keychain).', 'Failed to save inside native device secure vault (Keystore/Keychain).'),
        'NATIVE_VAULT_ERROR'
      );
    }
  }

  await sealWebSecret(key, jsonStr);
}

export async function unsealJson<T = unknown>(key: string): Promise<T | null> {
  let raw: string | null = null;

  const electronVault = getElectronSecureVaultBridge();
  if (electronVault) {
    const res = await electronVault.getItem(key);
    if (!res?.ok) {
      throw new SecureVaultError(
        (res as any)?.error || tr('فشل قراءة المخزن الآمن لنظام التشغيل (safeStorage).', 'Failed to read OS secure vault (safeStorage).'),
        (res as any)?.code || 'ELECTRON_VAULT_ERROR'
      );
    }
    raw = typeof res.value === 'string' ? res.value : null;
  } else if (isNativeCapacitor()) {
    try {
      const res = await NativeSecureVault.getItem({ key });
      raw = typeof res?.value === 'string' ? res.value : null;
    } catch (err: any) {
      throw new SecureVaultError(
        err?.message || tr('فشل قراءة المخزن الآمن الأصلي للجهاز (Keystore/Keychain).', 'Failed to read native device secure vault (Keystore/Keychain).'),
        'NATIVE_VAULT_ERROR'
      );
    }
  } else {
    raw = await unsealWebSecret(key);
  }

  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function removeSealedKey(key: string): Promise<void> {
  memoryFallbackStore.delete(key);

  const electronVault = getElectronSecureVaultBridge();
  if (electronVault) {
    await electronVault.removeItem(key);
    return;
  }

  if (isNativeCapacitor()) {
    await NativeSecureVault.removeItem({ key });
    return;
  }

  const removed = await idbVaultRemove(STORE_SECRETS, key);
  if (!removed) throw new SecureVaultError(tr('فشل حذف البيانات من مخزن التشفير المحلي.', 'Failed to remove data from the local encryption vault.'));
}
