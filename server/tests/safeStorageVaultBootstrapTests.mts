import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  ensureOfflineClientKey,
  writeEncryptedOfflineFile,
  readEncryptedOfflineFile,
  inspectOfflineVaultHealth,
  resolveClientVaultDir,
} = require('../../electron/vaultCrypto.cjs');

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    throw err;
  }
}

const makeGoodSafeStorage = () => ({
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(`enc:${s}`, 'utf8'),
  decryptString: (buf: Buffer) => {
    const str = buf.toString('utf8');
    if (!str.startsWith('enc:')) {
      throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString');
    }
    return str.slice(4);
  },
});

console.log('\n=== TEJARTY STORE safeStorage Vault & Admin Bootstrap Safety Tests ===');

await test('1. Fresh install provisions .vault.key.enc cleanly with zero leftover .tmp files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_ss_fresh_'));
  try {
    const safeStorage = makeGoodSafeStorage();
    const healthBefore = inspectOfflineVaultHealth({
      offlineClientDir: tmpDir,
      safeStorage,
      userDataPath: tmpDir,
      appReady: true,
    });
    assert.equal(healthBefore.ok, true);
    assert.equal(healthBefore.keyExists, false);
    assert.equal(fs.existsSync(path.join(tmpDir, '.vault.key.enc')), false, 'Health check must be strictly read-only');

    const payloadPath = path.join(tmpDir, 'secure_vault', 'auth_tokens_v1.enc');
    writeEncryptedOfflineFile({
      offlineClientDir: tmpDir,
      safeStorage,
      filePath: payloadPath,
      plainBuffer: Buffer.from('{"accessToken":"ok"}', 'utf8'),
    });

    const files = fs.readdirSync(tmpDir);
    assert.equal(files.includes('.vault.key.enc'), true);
    assert.equal(files.includes('.vault.key'), false, 'Must NEVER create plaintext .vault.key');
    assert.equal(files.some((f) => f.endsWith('.tmp')), false, 'Must leave zero .tmp files');

    const dec = readEncryptedOfflineFile({ offlineClientDir: tmpDir, safeStorage, filePath: payloadPath });
    assert.equal(dec?.toString('utf8'), '{"accessToken":"ok"}');

    const healthAfter = inspectOfflineVaultHealth({
      offlineClientDir: tmpDir,
      safeStorage,
      userDataPath: tmpDir,
      appReady: true,
    });
    assert.equal(healthAfter.ok, true);
    assert.equal(healthAfter.keyExists, true);
    assert.equal(healthAfter.hasEncryptedPayloadFiles, true);
    assert.ok(healthAfter.keySize > 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await test('2. Empty or throwing encryptString leaves NO .vault.key.enc and NO .tmp file', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_ss_encfail_'));
  try {
    assert.throws(
      () =>
        ensureOfflineClientKey({
          offlineClientDir: tmpDir,
          safeStorage: {
            isEncryptionAvailable: () => true,
            encryptString: () => Buffer.alloc(0),
            decryptString: () => '',
          },
        }),
      (err: any) => err?.code === 'VAULT_KEY_ENCRYPT_EMPTY'
    );
    assert.equal(fs.existsSync(path.join(tmpDir, '.vault.key.enc')), false);
    assert.equal(fs.readdirSync(tmpDir).some((f) => f.endsWith('.tmp')), false);

    assert.throws(
      () =>
        ensureOfflineClientKey({
          offlineClientDir: tmpDir,
          safeStorage: {
            isEncryptionAvailable: () => true,
            encryptString: () => {
              throw new Error('OSCRYPT_FAIL');
            },
            decryptString: () => '',
          },
        }),
      /OSCRYPT_FAIL/
    );
    assert.equal(fs.existsSync(path.join(tmpDir, '.vault.key.enc')), false);
    assert.equal(fs.readdirSync(tmpDir).some((f) => f.endsWith('.tmp')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await test('3. Failed roundtrip decryptString on first-time provisioning NEVER commits corrupt .vault.key.enc', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_ss_rtfail_'));
  try {
    assert.throws(
      () =>
        ensureOfflineClientKey({
          offlineClientDir: tmpDir,
          safeStorage: {
            isEncryptionAvailable: () => true,
            encryptString: (s: string) => Buffer.from(`enc:${s}`),
            decryptString: () => {
              throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString');
            },
          },
        }),
      (err: any) => err?.code === 'VAULT_KEY_ROUNDTRIP_FAILED'
    );
    assert.equal(
      fs.existsSync(path.join(tmpDir, '.vault.key.enc')),
      false,
      'Must NOT commit an unreadable .vault.key.enc on first-time provisioning'
    );
    assert.equal(fs.readdirSync(tmpDir).some((f) => f.endsWith('.tmp')), false);

    // Next attempt with working safeStorage MUST succeed cleanly without permanent lock
    const key = ensureOfflineClientKey({ offlineClientDir: tmpDir, safeStorage: makeGoodSafeStorage() });
    assert.equal(key.length, 32);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await test('4. Failed legacy .vault.key migration preserves .vault.key and leaves NO corrupt .vault.key.enc', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_ss_migfail_'));
  try {
    const legacyPath = path.join(tmpDir, '.vault.key');
    const encPath = path.join(tmpDir, '.vault.key.enc');
    const legacyRaw = Buffer.from('aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899', 'hex');
    fs.writeFileSync(legacyPath, legacyRaw);

    let decryptCalls = 0;
    assert.throws(
      () =>
        ensureOfflineClientKey({
          offlineClientDir: tmpDir,
          safeStorage: {
            isEncryptionAvailable: () => true,
            encryptString: (s: string) => Buffer.from(`enc:${s}`),
            decryptString: (buf: Buffer) => {
              decryptCalls++;
              // Fail specifically on the disk read-back step (2nd decryptString call)
              if (decryptCalls === 2) {
                throw new Error('READBACK_FAIL');
              }
              return buf.toString('utf8').replace(/^enc:/, '');
            },
          },
        }),
      /READBACK_FAIL/
    );
    assert.equal(fs.existsSync(legacyPath), true, 'Legacy key MUST be preserved');
    assert.deepEqual(fs.readFileSync(legacyPath), legacyRaw);
    assert.equal(fs.existsSync(encPath), false, 'Broken .vault.key.enc MUST NOT be committed');
    assert.equal(fs.readdirSync(tmpDir).some((f) => f.endsWith('.tmp')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await test('5. Existing 0-byte, unreadable, and wrong-length .vault.key.enc are NEVER deleted or overwritten', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_ss_preserve_'));
  try {
    const encPath = path.join(tmpDir, '.vault.key.enc');
    const payloadDir = path.join(tmpDir, 'secure_vault');
    fs.mkdirSync(payloadDir, { recursive: true });
    fs.writeFileSync(path.join(payloadDir, 'auth_tokens_v1.enc'), Buffer.from('AWL1dummy'));
    const safeStorage = makeGoodSafeStorage();

    // Case A: 0-byte file
    fs.writeFileSync(encPath, Buffer.alloc(0));
    const hEmpty = inspectOfflineVaultHealth({ offlineClientDir: tmpDir, safeStorage, appReady: true });
    assert.equal(hEmpty.ok, false);
    assert.equal(hEmpty.code, 'VAULT_KEY_EMPTY');
    assert.equal(hEmpty.hasEncryptedPayloadFiles, true);
    assert.throws(() => ensureOfflineClientKey({ offlineClientDir: tmpDir, safeStorage }), (e: any) => e?.code === 'VAULT_KEY_EMPTY');
    assert.equal(fs.existsSync(encPath), true);
    assert.equal(fs.statSync(encPath).size, 0);

    // Case B: Unreadable ciphertext from another Windows user / Local State
    const foreignBlob = Buffer.from('foreign-user-dpapi-ciphertext');
    fs.writeFileSync(encPath, foreignBlob);
    const hDecrypt = inspectOfflineVaultHealth({ offlineClientDir: tmpDir, safeStorage, appReady: true });
    assert.equal(hDecrypt.ok, false);
    assert.equal(hDecrypt.code, 'VAULT_KEY_DECRYPT_FAILED');
    assert.throws(
      () => ensureOfflineClientKey({ offlineClientDir: tmpDir, safeStorage }),
      (e: any) => e?.code === 'VAULT_KEY_DECRYPT_FAILED'
    );
    assert.deepEqual(fs.readFileSync(encPath), foreignBlob, 'Must NEVER overwrite unreadable key');

    // Case C: Wrong key length after decryption
    fs.writeFileSync(encPath, Buffer.from('enc:deadbeef', 'utf8'));
    const hLen = inspectOfflineVaultHealth({ offlineClientDir: tmpDir, safeStorage, appReady: true });
    assert.equal(hLen.ok, false);
    assert.equal(hLen.code, 'VAULT_KEY_INVALID_LENGTH');
    assert.throws(
      () => ensureOfflineClientKey({ offlineClientDir: tmpDir, safeStorage }),
      (e: any) => e?.code === 'VAULT_KEY_INVALID_LENGTH'
    );
    assert.equal(fs.readFileSync(encPath).toString('utf8'), 'enc:deadbeef');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await test('6. inspectOfflineVaultHealth stays read-only when appReady=false or safeStorage unavailable', () => {
  const nonExistentDir = path.join(os.tmpdir(), `tejarty_ss_ro_${Date.now()}_${process.pid}`);
  const hNotReady = inspectOfflineVaultHealth({
    offlineClientDir: nonExistentDir,
    safeStorage: makeGoodSafeStorage(),
    appReady: false,
  });
  assert.equal(hNotReady.ok, false);
  assert.equal(hNotReady.code, 'APP_NOT_READY');
  assert.equal(fs.existsSync(nonExistentDir), false, 'Health check must NEVER create directories');

  const hUnavailable = inspectOfflineVaultHealth({
    offlineClientDir: nonExistentDir,
    safeStorage: { isEncryptionAvailable: () => false },
    appReady: true,
  });
  assert.equal(hUnavailable.ok, false);
  assert.equal(hUnavailable.code, 'SAFE_STORAGE_UNAVAILABLE');
  assert.equal(fs.existsSync(nonExistentDir), false, 'Health check must NEVER create directories');
});

await test('7. resolveClientVaultDir binds offlineClientDir to userData (fixes AWLAD SELIM -> TEJARTY STORE mismatch)', () => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_ss_appdata_'));
  try {
    const legacyDir = path.join(appDataRoot, 'AWLAD SELIM');
    const legacyDataDir = path.join(legacyDir, 'data');
    const legacyVaultDir = path.join(legacyDir, 'offline_client');
    const newUserDataDir = path.join(appDataRoot, 'TEJARTY STORE');

    fs.mkdirSync(legacyVaultDir, { recursive: true });
    fs.writeFileSync(path.join(legacyVaultDir, '.vault.key.enc'), Buffer.from('legacy-awlad-selim-key'));

    const resolved = resolveClientVaultDir({
      userDataPath: newUserDataDir,
      targetDataDir: legacyDataDir,
    });

    assert.equal(resolved.offlineClientDir, path.join(newUserDataDir, 'offline_client'));
    assert.equal(resolved.legacyOfflineClientDir, legacyVaultDir);
    assert.equal(
      fs.existsSync(path.join(legacyVaultDir, '.vault.key.enc')),
      true,
      'Legacy AWLAD SELIM vault key MUST remain untouched on disk'
    );

    const h = inspectOfflineVaultHealth({
      offlineClientDir: resolved.offlineClientDir,
      safeStorage: makeGoodSafeStorage(),
      userDataPath: newUserDataDir,
      legacyOfflineClientDir: resolved.legacyOfflineClientDir,
      appReady: true,
    });
    assert.equal(h.ok, true, 'New TEJARTY STORE vault paired with its own userData must be healthy');
    assert.equal(h.legacyOfflineClientExists, true);
  } finally {
    fs.rmSync(appDataRoot, { recursive: true, force: true });
  }
});

await test('8. Wiring checks across electron/main.cjs, electron/preload.cjs, and src/context/AuthContext.tsx', () => {
  const mainSrc = fs.readFileSync(path.resolve('electron/main.cjs'), 'utf8');
  const preloadSrc = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
  const authCtxSrc = fs.readFileSync(path.resolve('src/context/AuthContext.tsx'), 'utf8');

  assert.ok(mainSrc.includes('resolveClientVaultDir('), 'main.cjs must use resolveClientVaultDir');
  assert.ok(mainSrc.includes("handleMainIpc('awlad:secure-vault-health'"), 'main.cjs must register awlad:secure-vault-health through the guarded IPC wrapper');
  assert.ok(preloadSrc.includes("awlad:secure-vault-health"), 'preload.cjs must expose checkHealth IPC');
  assert.ok(authCtxSrc.includes('await checkElectronVaultHealth()'), 'AuthContext must run preflight vault health check');
  assert.ok(
    authCtxSrc.indexOf('checkElectronVaultHealth()') < authCtxSrc.indexOf('window.awladDesktop.bootstrapAdmin(payload)'),
    'Preflight vault check MUST execute BEFORE bootstrapAdmin mutates PostgreSQL'
  );
  assert.ok(authCtxSrc.includes("code: 'VAULT_ERROR_AFTER_BOOTSTRAP'"), 'AuthContext must report split-brain vault failure honestly');
});

await test('9. Encrypted vault payload is authenticated and compared on temporary-file read-back before rename', () => {
  const vaultSrc = fs.readFileSync(path.resolve('electron/vaultCrypto.cjs'), 'utf8');
  const writeStart = vaultSrc.indexOf('function writeEncryptedOfflineFile(');
  const writeEnd = vaultSrc.indexOf('function readEncryptedOfflineFile(', writeStart);
  assert.ok(writeStart >= 0 && writeEnd > writeStart, 'Encrypted file writer must exist');
  const writeBlock = vaultSrc.slice(writeStart, writeEnd);
  const verifyAt = writeBlock.indexOf('const verifiedPlain = readEncryptedOfflineFile(');
  const compareAt = writeBlock.indexOf('verifiedPlain.equals(plainBuffer)');
  const renameAt = writeBlock.indexOf('fs.renameSync(tmpPath, filePath)');
  assert.ok(verifyAt >= 0, 'Temporary encrypted payload must be decrypted before commit');
  assert.ok(compareAt > verifyAt, 'Decrypted temporary payload must match the original bytes');
  assert.ok(renameAt > compareAt, 'Existing encrypted file is not replaced until read-back verification succeeds');
  assert.ok(writeBlock.includes('VAULT_PAYLOAD_READBACK_MISMATCH'));
});

console.log(`\nSAFE_STORAGE_VAULT_BOOTSTRAP_TESTS_DONE: ${passed} passed\n`);
