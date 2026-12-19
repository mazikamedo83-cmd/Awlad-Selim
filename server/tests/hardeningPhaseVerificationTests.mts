import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-hardening-verify-'));
process.env.TEJARTY_DATA_DIR = tempDir;
process.env.AWLAD_DATA_DIR = tempDir;
process.env.JWT_SECRET = 'tejarty_hardening_test_secret_2026_not_for_prod';

const require = createRequire(import.meta.url);
const { applyElectronRuntimeEnvironment } = require('../../electron/dataBootstrap.cjs');
const { openLocalSqlite } = require('../../electron/localSqlite.cjs');
const {
  startLanDiscoveryService,
  DISCOVERY_PROBE_MAGIC,
  TEJARTY_DISCOVERY_PROBE_MAGIC,
  DISCOVERY_ANNOUNCE_TYPE,
  TEJARTY_DISCOVERY_ANNOUNCE_TYPE,
} = await import('../discovery/lanDiscoveryService.js');
const {
  createPairingToken,
  verifyPairingSignature,
  claimPairingToken,
} = await import('../db/stores/connectionPairingStore.js');
const { parsePairingInput } = await import('../../src/services/discovery.ts');
const {
  exportLocalMigrationBundle,
  verifyLocalMigrationBundle,
  importLocalMigrationBundle,
  sha256Hex,
} = await import('../../src/services/androidMigrationBundle.ts');
const authStoreMod = (await import('../db/stores/authStore.js')) as any;
await authStoreMod.ensureStartupIdentitiesBackfilled?.().catch(() => {});

function sendUdpProbe(port: number, payload: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const client = dgram.createSocket('udp4');
    const timer = setTimeout(() => {
      client.close();
      reject(new Error('UDP probe timeout'));
    }, 3000);
    client.once('error', (err) => {
      clearTimeout(timer);
      client.close();
      reject(err);
    });
    client.once('message', (msg) => {
      clearTimeout(timer);
      client.close();
      try {
        resolve(JSON.parse(msg.toString('utf8')));
      } catch (e) {
        reject(e);
      }
    });
    const buf = Buffer.from(payload, 'utf8');
    client.send(buf, 0, buf.length, port, '127.0.0.1');
  });
}

function wrapSqliteEngineAsDriver(engine: any): import('../../src/services/sqliteDriver.ts').SqliteDriverAdapter {
  return {
    engineName: 'custom:sqlite',
    query: async (sql: string, params: any[] = []) => engine.query(sql, params),
    queryOne: async (sql: string, params: any[] = []) => engine.queryOne(sql, params),
    execute: async (sql: string, params: any[] = []) => engine.execute(sql, params),
    runTransaction: async (steps: any[]) => engine.runTransaction(steps),
    kvGet: async (ns: string, k: string) => engine.kvGet(ns, k),
    kvSet: async (ns: string, k: string, v: any) => engine.kvSet(ns, k, v),
    kvRemove: async (ns: string, k: string) => engine.kvRemove(ns, k),
    writeMedia: async (k: string, d: string) => engine.writeMedia(k, d),
    readMedia: async (k: string) => engine.readMedia(k),
    getDiagnostics: async () => engine.getDiagnostics(),
  };
}

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

const projectRoot = process.cwd();
let lanSrv: any = null;
let srcEngine: any = null;
let dstEngine: any = null;

console.log('=== TEJARTY STORE Hardening Phase Verification ===');

try {
  // 1. Windows task & env compatibility
  await test('1. Windows task wake prefers TEJARTY_STORE_Central_Server with AWLAD_SELIM_Central_Server fallback', () => {
    const mainSrc = fs.readFileSync(path.join(projectRoot, 'electron', 'main.cjs'), 'utf8');
    const tejIdx = mainSrc.indexOf("'TEJARTY_STORE_Central_Server'");
    const legIdx = mainSrc.indexOf("'AWLAD_SELIM_Central_Server'");
    assert.ok(tejIdx > 0 && legIdx > tejIdx, 'TEJARTY_STORE_Central_Server must precede legacy fallback');
    assert.ok(mainSrc.includes('TEJARTY_APP_DATA_ROOT'));
    assert.ok(mainSrc.includes('AWLAD_APP_DATA_ROOT'));
  });

  await test('2. applyElectronRuntimeEnvironment mirrors TEJARTY_* and legacy AWLAD_* flags', () => {
    const mockEnv: Record<string, string> = {};
    applyElectronRuntimeEnvironment({
      isPackaged: true,
      targetDataDir: '/mock/data',
      envFilePath: '/mock/.env',
      env: mockEnv,
    });
    assert.equal(mockEnv.TEJARTY_ELECTRON, 'true');
    assert.equal(mockEnv.AWLAD_ELECTRON, 'true');
    assert.equal(mockEnv.TEJARTY_IS_PACKAGED, 'true');
    assert.equal(mockEnv.AWLAD_IS_PACKAGED, 'true');
    assert.equal(mockEnv.TEJARTY_REQUIRE_POSTGRES, 'true');
    assert.equal(mockEnv.AWLAD_REQUIRE_POSTGRES, 'true');
    assert.equal(mockEnv.TEJARTY_DATA_DIR, '/mock/data');
    assert.equal(mockEnv.AWLAD_DATA_DIR, '/mock/data');
    assert.equal(mockEnv.TEJARTY_ENV_FILE, '/mock/.env');
    assert.equal(mockEnv.AWLAD_ENV_FILE, '/mock/.env');
    assert.equal(mockEnv.NODE_ENV, 'production');
  });

  // 2. Dual LAN discovery (live UDP + Android Java contract checks)
  lanSrv = await (startLanDiscoveryService as any)({
    httpPort: 3456,
    udpPort: 0,
    mdnsEnabled: false,
    beaconIntervalMs: 0,
    getServerMeta: async () => ({ serverId: 'SRV-HARDEN-1', companyName: 'تجارتي ستور' }),
  });

  await test('3. LAN Discovery answers both TEJARTY_DISCOVER_V1 and legacy AWLAD_SELIM_DISCOVER_V1 probes', async () => {
    const status = lanSrv.getStatus();
    assert.equal(status.udpActive, true);

    const tejResp = await sendUdpProbe(
      status.udpPort,
      JSON.stringify({ type: TEJARTY_DISCOVERY_PROBE_MAGIC, requestId: 'req-tej-1' })
    );
    assert.equal(tejResp.type, TEJARTY_DISCOVERY_ANNOUNCE_TYPE);
    assert.equal(tejResp.service, 'TEJARTY STORE Enterprise Server');
    assert.equal(tejResp.legacyService, 'AWLAD SELIM Enterprise Server');
    assert.equal(tejResp.requestId, 'req-tej-1');
    assert.ok(tejResp.announceTypes.includes(TEJARTY_DISCOVERY_ANNOUNCE_TYPE));
    assert.ok(tejResp.announceTypes.includes(DISCOVERY_ANNOUNCE_TYPE));

    const legResp = await sendUdpProbe(
      status.udpPort,
      JSON.stringify({ type: DISCOVERY_PROBE_MAGIC, requestId: 'req-leg-1' })
    );
    assert.equal(legResp.type, DISCOVERY_ANNOUNCE_TYPE);
    assert.equal(legResp.service, 'TEJARTY STORE Enterprise Server');
    assert.equal(legResp.legacyService, 'AWLAD SELIM Enterprise Server');
    assert.equal(legResp.requestId, 'req-leg-1');
  });

  await test('4. Android LanTransportGuard.java & LanDiscoveryPlugin.java support both TEJARTY and legacy protocols', () => {
    const guardSrc = fs.readFileSync(
      path.join(projectRoot, 'android/app/src/main/java/com/tejartystore/app/LanTransportGuard.java'),
      'utf8'
    );
    assert.ok(guardSrc.includes('"tejarty-store-server"'));
    assert.ok(guardSrc.includes('"awlad-selim-server"'));

    const discSrc = fs.readFileSync(
      path.join(projectRoot, 'android/app/src/main/java/com/tejartystore/app/LanDiscoveryPlugin.java'),
      'utf8'
    );
    for (const marker of [
      '"_tejarty._tcp."',
      '"_awladselim._tcp."',
      '"TEJARTY_DISCOVER_V1"',
      '"AWLAD_SELIM_DISCOVER_V1"',
      '"TEJARTY_ANNOUNCE_V1"',
      '"AWLAD_SELIM_ANNOUNCE_V1"',
      '"TEJARTY STORE Enterprise Server"',
      '"AWLAD SELIM Enterprise Server"',
    ]) {
      assert.ok(discSrc.includes(marker), `LanDiscoveryPlugin.java missing ${marker}`);
    }
  });

  // 3. QR & Deep Link Pairing (new tejarty:// + legacy awladselim:// + strict signature enforcement)
  await test('5. Pairing issues tejarty:// deepLinkUrl & legacy awladselim:// with strict per-profile HMAC verification', async () => {
    const created = await (createPairingToken as any)(
      {
        connectionMode: 'lan',
        serverBaseUrl: 'http://192.168.1.50:3000',
        ttlMinutes: 30,
        singleUse: false,
      },
      { id: 'USR-ADMIN-TEST', fullName: 'مدير اختبار' }
    );

    assert.ok(created.deepLinkUrl.startsWith('tejarty://pair?app=tejarty_store&'));
    assert.ok(created.legacyDeepLinkUrl.startsWith('awladselim://pair?'));

    const parsedNewLink = parsePairingInput(created.deepLinkUrl);
    assert.ok(parsedNewLink, 'tejarty:// deep link must parse cleanly');
    assert.equal(parsedNewLink!.scheme, 'tejarty');
    assert.equal(parsedNewLink!.app, 'tejarty_store');
    assert.equal(parsedNewLink!.v, 2);

    const parsedOldLink = parsePairingInput(created.legacyDeepLinkUrl);
    assert.ok(parsedOldLink, 'awladselim:// deep link must parse cleanly');
    assert.equal(parsedOldLink!.scheme, 'awladselim');
    assert.equal(parsedOldLink!.v, 2);

    const parsedNewQr = parsePairingInput(created.tejartyQrPayload);
    const parsedOldQr = parsePairingInput(created.qrPayload);
    assert.equal(parsedNewQr?.app, 'tejarty_store');
    assert.equal(parsedOldQr?.app, 'awlad_selim');

    // Cross-profile signature MUST fail strictly
    const tejartyQr = JSON.parse(created.tejartyQrPayload);
    assert.equal(
      verifyPairingSignature(
        {
          token: tejartyQr.token,
          serverUrl: tejartyQr.serverUrl,
          port: tejartyQr.port,
          serverId: tejartyQr.serverId,
          ts: tejartyQr.ts,
        },
        tejartyQr.sig,
        'awlad_selim'
      ),
      false,
      'tejarty_store signature MUST NOT validate under legacy awlad_selim profile'
    );

    // Server-side pairing MUST accept valid new tejarty_store token AND reject tampered profile/signature
    const mismatchedSchemeUrl = created.deepLinkUrl.replace('tejarty://', 'awladselim://');
    assert.equal(parsePairingInput(mismatchedSchemeUrl), null, 'Mismatched app/scheme must be rejected by parser');

    await assert.rejects(
      () =>
        claimPairingToken({
          token: tejartyQr.token,
          app: 'tejarty_store',
          scheme: 'awladselim',
          v: 2,
          sig: tejartyQr.sig,
          ts: tejartyQr.ts,
          qrServerUrl: tejartyQr.serverUrl,
          qrPort: tejartyQr.port,
          deviceId: 'DEV-BAD-1',
          deviceName: 'Bad Device',
        }),
      /تناقض|INVALID_QR_FORMAT/i
    );

    await assert.rejects(
      () =>
        claimPairingToken({
          token: tejartyQr.token,
          app: 'tejarty_store',
          scheme: 'tejarty',
          v: 2,
          sig: '',
          ts: tejartyQr.ts,
          qrServerUrl: tejartyQr.serverUrl,
          qrPort: tejartyQr.port,
          deviceId: 'DEV-NOSIG-1',
          deviceName: 'NoSig Device',
        }),
      /يفتقد التوقيع|INVALID_QR_SIGNATURE/i
    );

    // Valid new tejarty_store claim MUST succeed
    const claimedNew = await claimPairingToken({
      token: tejartyQr.token,
      app: 'tejarty_store',
      scheme: 'tejarty',
      v: 2,
      sig: tejartyQr.sig,
      ts: tejartyQr.ts,
      qrServerUrl: tejartyQr.serverUrl,
      qrPort: tejartyQr.port,
      deviceId: 'DEV-TEJARTY-OK-1',
      deviceName: 'Tejarty Valid Device',
    });
    assert.equal(claimedNew.ok, true);

    // Valid legacy awlad_selim claim MUST also succeed
    const legacyQr = JSON.parse(created.qrPayload);
    const claimedOld = await claimPairingToken({
      token: legacyQr.token,
      app: 'awlad_selim',
      scheme: 'awladselim',
      v: 2,
      sig: legacyQr.sig,
      ts: legacyQr.ts,
      qrServerUrl: legacyQr.serverUrl,
      qrPort: legacyQr.port,
      deviceId: 'DEV-LEGACY-OK-1',
      deviceName: 'Legacy Valid Device',
    });
    assert.equal(claimedOld.ok, true);
  });

  // 4. Android Local SQLite Migration Export/Import (real node:sqlite!)
  await test('6. Android local migration exports/verifies/imports SQLite & pending outbox with zero secrets & zero data loss', async () => {
    const srcDbPath = path.join(tempDir, 'src_legacy.sqlite');
    const dstDbPath = path.join(tempDir, 'dst_tejarty.sqlite');
    srcEngine = openLocalSqlite({ dbPath: srcDbPath, backupsDir: path.join(tempDir, 'src_bk') });
    dstEngine = openLocalSqlite({ dbPath: dstDbPath, backupsDir: path.join(tempDir, 'dst_bk') });

    const srcDriver = wrapSqliteEngineAsDriver(srcEngine);
    const dstDriver = wrapSqliteEngineAsDriver(dstEngine);

    // Seed source DB with business data + 3 pending/failed ops (incl. held dispatch batch) + 1 synced + forbidden secrets
    await srcDriver.execute(
      `INSERT INTO products (id, code, name, selling_price, status, version, updated_at) VALUES (?, ?, ?, ?, 'active', 1, ?)`,
      ['PRD-1', 'P001', 'سكر أبيض اختبار', 45.5, '2026-12-19T10:00:00Z']
    );
    await srcDriver.execute(
      `INSERT INTO customers (id, code, name, current_balance, status, version, updated_at) VALUES (?, ?, ?, ?, 'active', 1, ?)`,
      ['CUS-1', 'C001', 'عميل اختبار الترحيل', 1200, '2026-12-19T10:00:00Z']
    );
    await srcDriver.execute(
      `INSERT INTO sync_outbox (operation_id, user_id, device_id, operation_type, entity_type, payload_json, status, hold_for_dispatch_batch, attempts, created_at, updated_at)
       VALUES (?, 'U1', 'DEV-SRC', 'create_sale_invoice', 'invoice', '{"total":1200}', 'pending', 1, 0, '2026-12-19T10:01:00Z', '2026-12-19T10:01:00Z')`,
      ['OP-SRC-PENDING-HELD-1']
    );
    await srcDriver.execute(
      `INSERT INTO sync_outbox (operation_id, user_id, device_id, operation_type, entity_type, payload_json, status, hold_for_dispatch_batch, attempts, created_at, updated_at)
       VALUES (?, 'U1', 'DEV-SRC', 'create_customer', 'customer', '{"name":"عميل جديد"}', 'pending', 0, 1, '2026-12-19T10:02:00Z', '2026-12-19T10:02:00Z')`,
      ['OP-SRC-PENDING-GEN-2']
    );
    await srcDriver.execute(
      `INSERT INTO sync_outbox (operation_id, user_id, device_id, operation_type, entity_type, payload_json, status, hold_for_dispatch_batch, attempts, created_at, updated_at)
       VALUES (?, 'U1', 'DEV-SRC', 'create_collection', 'transaction', '{"amount":500}', 'failed', 1, 2, '2026-12-19T10:03:00Z', '2026-12-19T10:03:00Z')`,
      ['OP-SRC-FAILED-HELD-3']
    );
    await srcDriver.execute(
      `INSERT INTO sync_outbox (operation_id, user_id, device_id, operation_type, entity_type, payload_json, status, hold_for_dispatch_batch, attempts, created_at, updated_at)
       VALUES (?, 'U1', 'DEV-SRC', 'update_customer', 'customer', '{}', 'synced', 0, 1, '2026-12-19T10:00:00Z', '2026-12-19T10:00:30Z')`,
      ['OP-SRC-SYNCED-4']
    );

    // Seed non-secret preference AND forbidden secret entries in kv_store
    await srcDriver.kvSet('ui_prefs', 'language', 'ar');
    await srcDriver.kvSet('secure_vault', 'master_key_blob', 'MUST_NOT_EXPORT');
    await srcDriver.kvSet('auth', 'access_token', 'fake_jwt_access_token_must_strip');
    await srcDriver.kvSet('auth', 'refresh_token', 'fake_refresh_must_strip');
    await srcDriver.kvSet('keystore', 'awlad_selim_vault_master_v1', 'fake_key');

    const { bundle, json } = await exportLocalMigrationBundle({
      driver: srcDriver,
      sourceAppId: 'com.awladselim.erp',
      sourceDeviceId: 'DEV-SRC-01',
      nonSecretSettings: { theme: 'dark', jwt_secret: 'MUST_BE_STRIPPED', printerWidth: '80mm' },
    });

    assert.equal(bundle.reauthRequired, true);
    assert.equal(bundle.counts.pendingOutboxCount, 3);
    assert.equal(bundle.counts.outboxTotal, 4);
    assert.equal(bundle.counts.skippedSecretKvCount, 4);
    assert.equal(bundle.payload.nonSecretSettings.jwt_secret, undefined);
    assert.equal(bundle.payload.nonSecretSettings.theme, 'dark');
    assert.ok(!json.includes('MUST_NOT_EXPORT'));
    assert.ok(!json.includes('fake_jwt_access_token_must_strip'));
    assert.ok(!json.includes('MUST_BE_STRIPPED'));

    // Tamper check MUST fail
    const tampered = json.replace('سكر أبيض اختبار', 'سكر مزور');
    const tamperedCheck = await verifyLocalMigrationBundle(tampered);
    assert.equal(tamperedCheck.valid, false);
    assert.match(tamperedCheck.error || '', /SHA-256 checksum mismatch/);

    // Secret-injection check MUST fail even if hash is recomputed
    const injectedObj = JSON.parse(json);
    injectedObj.payload.tables.kv_store.push({
      namespace: 'auth',
      key: 'access_token',
      value_json: '"injected"',
      updated_at: '2026-12-19T10:05:00Z',
    });
    const secretCheck = await verifyLocalMigrationBundle(JSON.stringify(injectedObj));
    assert.equal(secretCheck.valid, false);
    assert.match(secretCheck.error || '', /forbidden auth\/Keystore secret/i);

    // Seed target DB with 1 pre-existing pending op to prove non-destructive merge
    await dstDriver.execute(
      `INSERT INTO sync_outbox (operation_id, user_id, device_id, operation_type, entity_type, payload_json, status, hold_for_dispatch_batch, attempts, created_at, updated_at)
       VALUES (?, 'U1', 'DEV-DST', 'create_expense', 'transaction', '{"amount":50}', 'pending', 0, 0, '2026-12-19T11:00:00Z', '2026-12-19T11:00:00Z')`,
      ['OP-DST-EXISTING-1']
    );

    const importRes = await importLocalMigrationBundle({ driver: dstDriver, rawJson: json });
    assert.equal(importRes.ok, true);
    assert.equal(importRes.reauthRequired, true);
    assert.equal(importRes.sourcePendingOutboxCount, 3);
    assert.equal(importRes.targetPendingOutboxBefore, 1);
    assert.equal(importRes.targetPendingOutboxAfter, 4);
    assert.equal(importRes.verifiedPendingOperationIds, 3);

    // Confirm EVERY row & op exists in target DB
    const dstProd = (await dstDriver.queryOne(`SELECT * FROM products WHERE id = 'PRD-1'`)) as any;
    assert.equal(dstProd?.name, 'سكر أبيض اختبار');
    const dstCust = (await dstDriver.queryOne(`SELECT * FROM customers WHERE id = 'CUS-1'`)) as any;
    assert.equal(Number(dstCust?.current_balance), 1200);

    const dstOps = (await dstDriver.query(`SELECT operation_id, status FROM sync_outbox`)) as any[];
    const dstOpIds = new Set(dstOps.map((o: any) => o.operation_id));
    for (const expectedId of [
      'OP-SRC-PENDING-HELD-1',
      'OP-SRC-PENDING-GEN-2',
      'OP-SRC-FAILED-HELD-3',
      'OP-SRC-SYNCED-4',
      'OP-DST-EXISTING-1',
    ]) {
      assert.ok(dstOpIds.has(expectedId), `Missing expected op in target SQLite: ${expectedId}`);
    }

    const metaRow = (await dstDriver.queryOne(`SELECT value_json FROM meta WHERE key = 'last_local_migration_import'`)) as any;
    assert.equal(JSON.parse(metaRow.value_json).reauthRequired, true);

    const dstKvSecrets = (await dstDriver.query(`SELECT * FROM kv_store WHERE namespace IN ('secure_vault', 'auth', 'keystore')`)) as any[];
    assert.equal(dstKvSecrets.length, 0, 'Zero secrets may exist in target kv_store after import');

    // Quick sanity on sha256Hex utility
    assert.equal((await sha256Hex('tejarty')).length, 64);
  });

  console.log(`HARDENING VERIFICATION PASSED (${passed}/${passed})`);
} finally {
  if (lanSrv) await lanSrv.close().catch(() => {});
  if (srcEngine) try { srcEngine.close(); } catch {}
  if (dstEngine) try { dstEngine.close(); } catch {}
  fs.rmSync(tempDir, { recursive: true, force: true });
}
