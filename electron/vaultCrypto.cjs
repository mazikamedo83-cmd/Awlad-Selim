const fs = require('node:fs');
const path = require('node:path');
const nodeCrypto = require('node:crypto');

const VAULT_PAYLOAD_FOLDERS = [
  'secure_vault',
  'snapshots',
  'offline_auth_session',
  'offline_auth_creds',
  'account_vault',
];

function createVaultError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function resolveClientVaultDir({ userDataPath, targetDataDir }) {
  const userDataDir = userDataPath ? path.resolve(userDataPath) : '';
  const dataParentDir = targetDataDir ? path.dirname(path.resolve(targetDataDir)) : '';

  // Electron safeStorage (Chromium OSCrypt) always derives its key from
  // app.getPath('userData')/Local State. Pairing offline_client with userData
  // prevents cross-directory decryption failures after productName migrations
  // (e.g. AWLAD SELIM -> TEJARTY STORE) without deleting legacy directories.
  const offlineClientDir = userDataDir
    ? path.join(userDataDir, 'offline_client')
    : dataParentDir
    ? path.join(dataParentDir, 'offline_client')
    : '';

  const candidateLegacyDir = dataParentDir ? path.join(dataParentDir, 'offline_client') : '';
  const legacyOfflineClientDir =
    candidateLegacyDir &&
    offlineClientDir &&
    path.resolve(candidateLegacyDir).toLowerCase() !== path.resolve(offlineClientDir).toLowerCase()
      ? candidateLegacyDir
      : '';

  return {
    offlineClientDir,
    legacyOfflineClientDir,
  };
}

function hasEncryptedPayloadFilesInDir(offlineClientDir) {
  if (!offlineClientDir || !fs.existsSync(offlineClientDir)) return false;
  for (const folder of VAULT_PAYLOAD_FOLDERS) {
    try {
      const dir = path.join(offlineClientDir, folder);
      if (fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith('.enc'))) {
        return true;
      }
    } catch {
      // ignore folder read error during read-only inspection
    }
  }
  return false;
}

function safeDecryptAndValidateKey({ encBuf, safeStorage }) {
  if (!Buffer.isBuffer(encBuf) || encBuf.length === 0) {
    throw createVaultError(
      'VAULT_KEY_EMPTY',
      'ملف مفتاح الخزنة المحمي (.vault.key.enc) فارغ (0 بايت). لم يتم حذفه أو استبداله لتفادي إتلاف البيانات الحالية.'
    );
  }
  let hex;
  try {
    hex = safeStorage.decryptString(encBuf);
  } catch (err) {
    throw createVaultError(
      'VAULT_KEY_DECRYPT_FAILED',
      `تعذر فك تشفير مفتاح الخزنة المحمي بـ safeStorage دون إتلاف البيانات الحالية: ${err?.message || String(err)}`
    );
  }
  const key = Buffer.from(String(hex || '').trim(), 'hex');
  if (key.length !== 32) {
    throw createVaultError(
      'VAULT_KEY_INVALID_LENGTH',
      'مفتاح الخزنة المحمي غير صالح الطول. تم إيقاف العملية لحماية البيانات دون حذف الملف الحالي.'
    );
  }
  return key;
}

function writeTempAndVerifyBeforeCommit({ encKeyPath, encrypted, expectedKey, safeStorage }) {
  if (!Buffer.isBuffer(encrypted) || encrypted.length === 0) {
    throw createVaultError(
      'VAULT_KEY_ENCRYPT_EMPTY',
      'أعاد safeStorage بيانات مشفرة فارغة عند حماية مفتاح الخزنة. تم إيقاف الحفظ لمنع إنشاء ملف تالف.'
    );
  }

  // 1. Verify roundtrip decryption in memory BEFORE touching the filesystem
  let memHex;
  try {
    memHex = safeStorage.decryptString(encrypted);
  } catch (err) {
    throw createVaultError(
      'VAULT_KEY_ROUNDTRIP_FAILED',
      `فشل التحقق من فك تشفير المفتاح بعد التشفير داخل safeStorage: ${err?.message || String(err)}`
    );
  }
  const memRecovered = Buffer.from(String(memHex || '').trim(), 'hex');
  if (memRecovered.length !== 32 || Buffer.compare(expectedKey, memRecovered) !== 0) {
    throw createVaultError(
      'VAULT_KEY_ROUNDTRIP_MISMATCH',
      'فشل التحقق من مطابقة المفتاح بعد التشفير.'
    );
  }

  // 2. Write durably (fsync) to an isolated temp file and verify read-back BEFORE rename
  const tmpEncPath = `${encKeyPath}.${process.pid}.${Date.now()}.tmp`;
  let fd = null;
  try {
    fd = fs.openSync(tmpEncPath, 'w', 0o600);
    fs.writeFileSync(fd, encrypted);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    const readBackBuf = fs.readFileSync(tmpEncPath);
    const readBackKey = safeDecryptAndValidateKey({ encBuf: readBackBuf, safeStorage });
    if (Buffer.compare(expectedKey, readBackKey) !== 0) {
      throw createVaultError(
        'VAULT_KEY_READBACK_MISMATCH',
        'فشل التحقق من مطابقة المفتاح بعد قراءة الملف المؤقت.'
      );
    }

    // 3. Final safety guard: NEVER overwrite an existing .vault.key.enc
    if (fs.existsSync(encKeyPath)) {
      throw createVaultError(
        'VAULT_KEY_ALREADY_EXISTS',
        'ملف مفتاح الخزنة المحمي موجود بالفعل. تم إلغاء الاستبدال لحماية البيانات الحالية.'
      );
    }

    fs.renameSync(tmpEncPath, encKeyPath);
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
    if (fs.existsSync(tmpEncPath)) {
      try {
        fs.unlinkSync(tmpEncPath);
      } catch {
        // ignore temp cleanup failure
      }
    }
  }
}

/**
 * 100% read-only health check for the Electron safeStorage client vault.
 * Never creates directories, never provisions/rotates keys, and never deletes files.
 */
function inspectOfflineVaultHealth({
  offlineClientDir,
  safeStorage,
  userDataPath = '',
  legacyOfflineClientDir = '',
  appReady = true,
} = {}) {
  const legacyOfflineClientExists = Boolean(
    legacyOfflineClientDir && fs.existsSync(legacyOfflineClientDir)
  );
  const base = {
    offlineClientDir: offlineClientDir || null,
    userDataPath: userDataPath || null,
    legacyOfflineClientDir: legacyOfflineClientDir || null,
    legacyOfflineClientExists,
    keyExists: false,
    keySize: 0,
    hasLegacyKey: false,
    hasEncryptedPayloadFiles: hasEncryptedPayloadFilesInDir(offlineClientDir),
  };

  if (!offlineClientDir) {
    return {
      ...base,
      ok: false,
      code: 'VAULT_DIR_UNCONFIGURED',
      message: 'مجلد الخزنة الآمنة للعميل غير مهيأ.',
    };
  }

  if (!appReady) {
    return {
      ...base,
      ok: false,
      code: 'APP_NOT_READY',
      message: 'خدمة التشفير safeStorage غير جاهزة لأن التطبيق لم يكمل مرحلة التهيئة.',
    };
  }

  const canUseSafeStorage = Boolean(
    safeStorage &&
      typeof safeStorage.isEncryptionAvailable === 'function' &&
      safeStorage.isEncryptionAvailable()
  );
  if (!canUseSafeStorage) {
    return {
      ...base,
      ok: false,
      code: 'SAFE_STORAGE_UNAVAILABLE',
      message:
        'مخزن حماية نظام التشغيل (OS safeStorage) غير متاح. تم إيقاف التهيئة لمنع حفظ بيانات الدخول بدون تشفير.',
    };
  }

  const encKeyPath = path.join(offlineClientDir, '.vault.key.enc');
  const legacyKeyPath = path.join(offlineClientDir, '.vault.key');
  base.hasLegacyKey = fs.existsSync(legacyKeyPath);

  if (!fs.existsSync(encKeyPath)) {
    return {
      ...base,
      ok: true,
      code: 'OK',
      message: null,
    };
  }

  base.keyExists = true;
  let encBuf;
  try {
    const stat = fs.statSync(encKeyPath);
    base.keySize = stat.size;
    encBuf = fs.readFileSync(encKeyPath);
  } catch (err) {
    return {
      ...base,
      ok: false,
      code: 'VAULT_KEY_READ_FAILED',
      message: `تعذر قراءة ملف مفتاح الخزنة المحمي دون إتلافه: ${err?.message || String(err)}`,
    };
  }

  try {
    safeDecryptAndValidateKey({ encBuf, safeStorage });
    return {
      ...base,
      ok: true,
      code: 'OK',
      message: null,
    };
  } catch (err) {
    return {
      ...base,
      ok: false,
      code: err?.code || 'VAULT_KEY_DECRYPT_FAILED',
      message: err?.message || String(err),
    };
  }
}

function ensureOfflineClientKey({ offlineClientDir, safeStorage }) {
  if (!offlineClientDir) return null;
  fs.mkdirSync(offlineClientDir, { recursive: true });
  const encKeyPath = path.join(offlineClientDir, '.vault.key.enc');
  const legacyKeyPath = path.join(offlineClientDir, '.vault.key');

  const canUseSafeStorage = Boolean(
    safeStorage &&
      typeof safeStorage.isEncryptionAvailable === 'function' &&
      safeStorage.isEncryptionAvailable()
  );

  if (!canUseSafeStorage) {
    throw createVaultError(
      'SAFE_STORAGE_UNAVAILABLE',
      'مخزن حماية نظام التشغيل (OS safeStorage) غير متاح. تم إيقاف تخزين بيانات الدخول الحساسة لحماية الحسابات ومنع الحفظ غير المشفر.'
    );
  }

  // 1. If encrypted master key exists, it MUST decrypt cleanly — NEVER silently overwrite or delete it
  if (fs.existsSync(encKeyPath)) {
    const encBuf = fs.readFileSync(encKeyPath);
    return safeDecryptAndValidateKey({ encBuf, safeStorage });
  }

  // 2. Migrate legacy .vault.key ONLY after verifying in-memory AND fsynced temp read-back before commit
  if (fs.existsSync(legacyKeyPath)) {
    const raw = fs.readFileSync(legacyKeyPath);
    if (raw.length !== 32) {
      throw createVaultError(
        'LEGACY_VAULT_KEY_INVALID',
        'ملف المفتاح القديم غير صالح. لم يتم حذفه لتفادي فقدان البيانات.'
      );
    }
    try {
      const encrypted = safeStorage.encryptString(raw.toString('hex'));
      writeTempAndVerifyBeforeCommit({
        encKeyPath,
        encrypted,
        expectedKey: raw,
        safeStorage,
      });
      fs.unlinkSync(legacyKeyPath);
      return raw;
    } catch (err) {
      throw createVaultError(
        err?.code || 'VAULT_KEY_MIGRATION_FAILED',
        `فشل ترحيل مفتاح الخزنة إلى مخزن نظام التشغيل الآمن (تم الإبقاء على الملف القديم دون حذف): ${err?.message || String(err)}`
      );
    }
  }

  // 3. Provision a brand-new 256-bit vault key protected exclusively via OS safeStorage (never plaintext)
  const key = nodeCrypto.randomBytes(32);
  try {
    const encrypted = safeStorage.encryptString(key.toString('hex'));
    writeTempAndVerifyBeforeCommit({
      encKeyPath,
      encrypted,
      expectedKey: key,
      safeStorage,
    });
    return key;
  } catch (err) {
    throw createVaultError(
      err?.code || 'VAULT_KEY_PROVISION_FAILED',
      `تعذر إنشاء وحفظ مفتاح الخزنة داخل safeStorage: ${err?.message || String(err)}`
    );
  }
}

function writeEncryptedOfflineFile({ offlineClientDir, safeStorage, filePath, plainBuffer }) {
  const key = ensureOfflineClientKey({ offlineClientDir, safeStorage });
  if (!key) throw createVaultError('VAULT_DIR_UNCONFIGURED', 'مجلد التخزين الآمن للعميل غير مهيأ.');
  const iv = nodeCrypto.randomBytes(12);
  const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainBuffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payload = Buffer.concat([Buffer.from('AWL1', 'ascii'), iv, tag, encrypted]);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  let fd = null;
  try {
    fd = fs.openSync(tmpPath, 'w', 0o600);
    fs.writeFileSync(fd, payload);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    // Authenticate and compare the exact temporary payload before replacing
    // any existing encrypted file. A successful write/fsync alone does not
    // prove that the ciphertext can be read back with the active vault key.
    const verifiedPlain = readEncryptedOfflineFile({
      offlineClientDir,
      safeStorage,
      filePath: tmpPath,
    });
    if (!Buffer.isBuffer(verifiedPlain) || !verifiedPlain.equals(plainBuffer)) {
      throw createVaultError(
        'VAULT_PAYLOAD_READBACK_MISMATCH',
        'فشل التحقق من مطابقة الملف المشفر بعد قراءته وفك تشفيره؛ لم يتم استبدال النسخة الحالية.'
      );
    }

    fs.renameSync(tmpPath, filePath);
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore temp cleanup failure
      }
    }
  }
}

function readEncryptedOfflineFile({ offlineClientDir, safeStorage, filePath }) {
  if (!fs.existsSync(filePath)) return null;
  const key = ensureOfflineClientKey({ offlineClientDir, safeStorage });
  if (!key) throw createVaultError('VAULT_DIR_UNCONFIGURED', 'مجلد التخزين الآمن للعميل غير مهيأ.');
  const raw = fs.readFileSync(filePath);
  if (raw.length < 32 || raw.subarray(0, 4).toString('ascii') !== 'AWL1') {
    throw createVaultError(
      'VAULT_PAYLOAD_CORRUPT',
      'صيغة ملف الخزنة المشفر غير صالحة أو تالفة.'
    );
  }
  const iv = raw.subarray(4, 16);
  const tag = raw.subarray(16, 32);
  const data = raw.subarray(32);
  const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

module.exports = {
  ensureOfflineClientKey,
  writeEncryptedOfflineFile,
  readEncryptedOfflineFile,
  inspectOfflineVaultHealth,
  resolveClientVaultDir,
};

