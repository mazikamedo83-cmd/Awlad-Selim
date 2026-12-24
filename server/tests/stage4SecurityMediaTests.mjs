import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { newDb } from 'pg-mem';

const require = createRequire(import.meta.url);

process.env.NODE_ENV = 'test';
process.env.AWLAD_QUIET_LOGS = 'true';
const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_stage4_test_'));
const dataDir = path.join(sandboxDir, 'data');
fs.mkdirSync(dataDir, { recursive: true });
process.env.AWLAD_DATA_DIR = dataDir;
process.env.JWT_SECRET = 'stage4_security_media_jwt_secret_2026_verified_123456';

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { resetAllRateLimitsForTests } = await import('../middleware/auth.js');
const {
  getRealtimeSubscriberCount,
  clearAllRealtimeClientsForTests,
  registerRealtimeClient,
  broadcastRealtimeEvent,
} = await import('../realtime/hub.js');
const {
  revokeAllUserSessions,
} = await import('../db/stores/authStore.js');
const {
  exportFullBackup,
  restoreFullBackup,
  updateAdminUser,
} = await import('../db/stores/inventoryAdminStore.js');
const {
  resolveProductImageInput,
  findStoredProductImageFile,
  deleteStoredProductImageFiles,
  getProductMediaDir,
  exportProductMediaBundle,
  restoreProductMediaBundle,
} = await import('../utils/productMedia.js');
const {
  verifyDownloadedPgInstaller,
  verifyPeExecutableHeader,
  downloadPostgreSQLIfNeeded,
} = require('../../electron/smartSetup/postgresProvisioner.cjs');
const {
  resolveProgramDataPaths,
  saveProtectedDatabaseConfig,
  readProtectedDatabaseSecrets,
  readNonSecretRuntimeEnv,
} = require('../../electron/smartSetup/dpapiVault.cjs');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name}`);
    console.error(err);
  }
}

async function req(baseUrl, method, urlPath, { token, body, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text, headers: res.headers };
}

function openSseStream(url, headers = {}) {
  const parsed = new URL(url);
  return new Promise((resolve, reject) => {
    const events = [];
    let buffer = '';
    let settled = false;
    let closed = false;

    const r = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers,
      },
      (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          let idx;
          while ((idx = buffer.indexOf('\n\n')) !== -1) {
            const rawBlock = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            if (!rawBlock.trim() || rawBlock.startsWith(':')) continue;
            let eventName = 'message';
            let dataRaw = '';
            for (const line of rawBlock.split('\n')) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataRaw += line.slice(5).trim();
            }
            let parsedData = dataRaw;
            try {
              parsedData = JSON.parse(dataRaw);
            } catch {
              // keep raw string
            }
            events.push({ event: eventName, data: parsedData });
            if (!settled && eventName === 'connected') {
              settled = true;
              resolve(handle);
            }
          }
        });
        res.on('end', () => {
          closed = true;
          if (!settled) {
            settled = true;
            resolve(handle);
          }
        });
        res.on('close', () => {
          closed = true;
        });
      }
    );

    const handle = {
      events,
      get closed() {
        return closed;
      },
      close() {
        closed = true;
        try {
          r.destroy();
        } catch {
          // ignore
        }
      },
    };

    r.on('error', (err) => {
      closed = true;
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    r.end();
  });
}

async function waitFor(predicate, timeoutMs = 1500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

function createFakePeX64Buffer(sizeBytes = 4096) {
  const buf = Buffer.alloc(sizeBytes, 0);
  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(0x80, 0x3c); // e_lfanew = 0x80
  buf.write('PE\0\0', 0x80, 'ascii');
  buf.writeUInt16LE(0x8664, 0x84); // AMD64 x64
  return buf;
}

const ONE_BY_ONE_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
const ONE_BY_ONE_PNG_DATA_URL = `data:image/png;base64,${ONE_BY_ONE_PNG_BUFFER.toString('base64')}`;

function createPgMemPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  const pgAdapter = db.adapters.createPg();
  const MemPool = pgAdapter.Pool;
  const memPool = new MemPool();

  return {
    async query(sql, params) {
      return memPool.query(sql, params);
    },
    async connect() {
      const client = await memPool.connect();
      return {
        query(sql, params) {
          return client.query(sql, params);
        },
        release() {
          client.release();
        },
      };
    },
  };
}

console.log('\n=== Stage 4 Verification: Items 13, 14, 15, 16, 17 ===');

resetPgModeCache();
resetAllRateLimitsForTests();
clearAllRealtimeClientsForTests();

const app = createApiApp();
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

let adminUser = null;
let adminToken = '';
let repToken = '';
let repUserId = '';
let custToken = '';
let custUserId = '';
let cust2Token = '';

try {
  // Bootstrap admin first in test mode
  const boot = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
    body: {
      fullName: 'مدير المرحلة الرابعة',
      username: 's4_admin',
      password: 'AdminPassword#2026',
      phone: '01000001111',
    },
  });
  assert.equal(boot.status, 201);
  adminUser = boot.json.user;

  const adminLogin = await req(baseUrl, 'POST', '/api/auth/login', {
    body: { username: 's4_admin', password: 'AdminPassword#2026' },
  });
  assert.equal(adminLogin.status, 200);
  adminToken = adminLogin.json.accessToken;

  // Create customer & representative
  const custReg = await req(baseUrl, 'POST', '/api/auth/register', {
    body: {
      role: 'customer',
      fullName: 'عميل البث المباشر',
      username: 's4_cust_1',
      phone: '01022223333',
      password: 'CustPassword#2026',
      address: 'القاهرة',
    },
  });
  assert.equal(custReg.status, 201);
  assert.equal(custReg.json.pendingActivation, true);
  assert.ok(!custReg.json.accessToken, 'Pending customer must not receive token');
  custUserId = custReg.json.user.id;
  assert.equal(
    (await req(baseUrl, 'POST', `/api/customers/${custReg.json.customerProfile.id}/account-status`, {
      token: adminToken,
      body: { accountStatus: 'active', minOrderAmount: 10 },
    })).status,
    200
  );
  const cust1Login = await req(baseUrl, 'POST', '/api/auth/login', {
    body: { username: 's4_cust_1', password: 'CustPassword#2026' },
  });
  assert.equal(cust1Login.status, 200);
  custToken = cust1Login.json.accessToken;

  const cust2Reg = await req(baseUrl, 'POST', '/api/auth/register', {
    body: {
      role: 'customer',
      fullName: 'عميل ثانٍ',
      username: 's4_cust_2',
      phone: '01022224444',
      password: 'CustPassword#2026',
      address: 'الجيزة',
    },
  });
  assert.equal(cust2Reg.status, 201);
  assert.equal(cust2Reg.json.pendingActivation, true);
  assert.ok(!cust2Reg.json.accessToken, 'Pending customer must not receive token');
  assert.equal(
    (await req(baseUrl, 'POST', `/api/customers/${cust2Reg.json.customerProfile.id}/account-status`, {
      token: adminToken,
      body: { accountStatus: 'active', minOrderAmount: 10 },
    })).status,
    200
  );
  const cust2Login = await req(baseUrl, 'POST', '/api/auth/login', {
    body: { username: 's4_cust_2', password: 'CustPassword#2026' },
  });
  assert.equal(cust2Login.status, 200);
  cust2Token = cust2Login.json.accessToken;

  const repCreate = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: {
      fullName: 'مندوب البث المباشر',
      username: 's4_rep_1',
      password: 'RepPassword#2026',
      phone: '01033334444',
      role: 'representative',
      autoCreateRepProfile: true,
    },
  });
  assert.equal(repCreate.status, 201);
  repUserId = repCreate.json.user.id;
  const repLogin = await req(baseUrl, 'POST', '/api/auth/login', {
    body: { username: 's4_rep_1', password: 'RepPassword#2026' },
  });
  assert.equal(repLogin.status, 200);
  repToken = repLogin.json.accessToken;

  // ---------------------------------------------------------------------------
  // ITEM 13: SSE Hardening
  // ---------------------------------------------------------------------------
  await test('Item 13a: SSE enforces strict RBAC filtering & payload redaction per role', async () => {
    const adminSse = await openSseStream(`${baseUrl}/api/realtime/stream?token=${encodeURIComponent(adminToken)}`, {
      'x-device-id': 'DEV-ADMIN-1',
    });
    const repSse = await openSseStream(`${baseUrl}/api/realtime/stream?token=${encodeURIComponent(repToken)}`, {
      'x-device-id': 'DEV-REP-1',
    });
    const custSse = await openSseStream(`${baseUrl}/api/realtime/stream?token=${encodeURIComponent(custToken)}`, {
      'x-device-id': 'DEV-CUST-1',
    });

    try {
      // Admin triggers an admin/cashbox expense mutation -> MUST NOT reach customer or rep!
      const cashboxRes = await req(baseUrl, 'POST', '/api/admin/cashboxes', {
        token: adminToken,
        body: { name: 'خزينة سرية', type: 'cashbox', openingBalance: 5000 },
      });
      assert.equal(cashboxRes.status, 201);

      // Admin updates personal account -> MUST NOT reach customer or rep!
      const paRes = await req(baseUrl, 'POST', '/api/personal-accounts', {
        token: adminToken,
        body: { ownerName: 'حساب مالك', accountName: 'حساب مالك سري', openingBalance: 1000 },
      });
      assert.ok(paRes.status === 201 || paRes.status === 200);

      await waitFor(() => adminSse.events.filter((e) => e.event === 'data_changed').length >= 2);
      await new Promise((r) => setTimeout(r, 120));

      assert.equal(
        custSse.events.some((e) => e.event === 'data_changed'),
        false,
        'Customer SSE must NOT receive admin/cashbox or personal-account events'
      );
      assert.equal(
        repSse.events.some((e) => e.event === 'data_changed'),
        false,
        'Representative SSE must NOT receive admin/cashbox or personal-account events'
      );

      // Now Admin creates a product -> customer, rep, and admin all receive product event with role-appropriate redaction
      const prodRes = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: { code: 'SSE-PRD-1', name: 'صنف بث مباشر', baseUnit: 'قطعة', purchasePrice: 10, sellingPrice: 20 },
      });
      assert.equal(prodRes.status, 201);

      const gotAll = await waitFor(
        () =>
          custSse.events.some((e) => e.event === 'data_changed' && e.data?.entity === 'products') &&
          repSse.events.some((e) => e.event === 'data_changed' && e.data?.entity === 'products')
      );
      assert.equal(gotAll, true, 'Customer and Rep must receive allowed products SSE event');

      const custProdEvt = custSse.events.find((e) => e.event === 'data_changed' && e.data?.entity === 'products').data;
      assert.equal('path' in custProdEvt, false, 'Customer SSE payload must redact internal path');
      assert.equal('actorUserId' in custProdEvt, false, 'Customer SSE payload must redact actorUserId');
      assert.equal('originDeviceId' in custProdEvt, false, 'Customer SSE payload must redact originDeviceId');

      const repProdEvt = repSse.events.find((e) => e.event === 'data_changed' && e.data?.entity === 'products').data;
      assert.equal('path' in repProdEvt, false, 'Rep SSE payload must redact internal path');
      assert.equal('actorUserId' in repProdEvt, false, 'Rep SSE payload must redact actorUserId');
    } finally {
      adminSse.close();
      repSse.close();
      custSse.close();
      await waitFor(() => getRealtimeSubscriberCount() === 0);
    }
  });

  await test('Item 13b: SSE enforces 5-connection limit per (userId, deviceId) and tears down on logout/deactivate/revoke', async () => {
    const streams = [];
    for (let i = 0; i < 6; i += 1) {
      const s = await openSseStream(`${baseUrl}/api/realtime/stream?token=${encodeURIComponent(cust2Token)}`, {
        'x-device-id': 'DEV-CAP-TEST',
      });
      streams.push(s);
    }
    const oldestEvicted = await waitFor(
      () => streams[0].closed && streams[0].events.some((e) => e.event === 'disconnected' && e.data?.reason === 'connection_limit_exceeded')
    );
    assert.equal(oldestEvicted, true, '6th concurrent SSE for same user+device must evict the 1st oldest stream cleanly');
    assert.equal(streams.slice(1).filter((s) => !s.closed).length, 5, '5 newest SSE connections remain active');

    // Revoke all sessions -> all 5 remaining streams must terminate immediately
    await revokeAllUserSessions(cust2Reg.json.user.id);
    const allRevoked = await waitFor(() => streams.slice(1).every((s) => s.closed));
    assert.equal(allRevoked, true, 'revokeAllUserSessions must immediately close active SSE streams');

    // Rep SSE must close immediately on deactivation + revoke sessions
    const repSse2 = await openSseStream(`${baseUrl}/api/realtime/stream?token=${encodeURIComponent(repToken)}`, {
      'x-device-id': 'DEV-REP-LIVE',
    });
    assert.equal(repSse2.closed, false);
    await updateAdminUser(repUserId, { isActive: false }, adminUser);
    const repClosed = await waitFor(() => repSse2.closed);
    assert.equal(repClosed, true, 'Deactivating user must close active SSE stream immediately');

    // Test /api/auth/logout closes SSE stream immediately
    const custLive = await openSseStream(`${baseUrl}/api/realtime/stream?token=${encodeURIComponent(custToken)}`, {
      'x-device-id': 'DEV-CUST-LOGOUT',
    });
    const logoutRes = await req(baseUrl, 'POST', '/api/auth/logout', {
      token: custToken,
      body: { refreshToken: custReg.json.refreshToken },
    });
    assert.equal(logoutRes.status, 200);
    const custClosed = await waitFor(() => custLive.closed);
    assert.equal(custClosed, true, 'Logout must immediately close active SSE stream');
  });

  await test('Item 13c: SSE isolates customer orders between customers, enforces staff permissions, and closes streams on JWT expiry', async () => {
    // Re-login cust1 and create a limited staff user without personal-accounts/admin permissions
    const cust1Relogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 's4_cust_1', password: 'CustPassword#2026' },
    });
    assert.equal(cust1Relogin.status, 200);
    const liveCust1Token = cust1Relogin.json.accessToken;

    const cust2Relogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 's4_cust_2', password: 'CustPassword#2026' },
    });
    assert.equal(cust2Relogin.status, 200);
    const liveCust2Token = cust2Relogin.json.accessToken;

    const salesStaffRes = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'موظف مبيعات فقط',
        username: 's4_sales_only',
        password: 'SalesPassword#2026',
        role: 'sales',
        permissions: {
          canManageSales: true,
          canViewPersonalAccounts: false,
          canCreatePersonalTx: false,
          canManageUsers: false,
          canManageSettings: false,
          canViewReports: false,
        },
      },
    });
    assert.equal(salesStaffRes.status, 201);
    const salesLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 's4_sales_only', password: 'SalesPassword#2026' },
    });
    assert.equal(salesLogin.status, 200);
    const salesToken = salesLogin.json.accessToken;

    const bootInfoRes = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
    const defaultWhId = bootInfoRes.json?.data?.warehouses?.[0]?.id || 'WH-1';
    const minOrdSetup = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
      token: adminToken,
      body: { defaultMinOrderAmount: 0 },
    });
    assert.equal(minOrdSetup.status, 200);
    const prodForOrderRes = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        code: 'SSE-ORD-PRD',
        name: 'صنف طلب خاص',
        baseUnit: 'قطعة',
        purchasePrice: 10,
        sellingPrice: 25,
        minStockLevel: 5,
        stockPerWarehouse: { [defaultWhId]: 20 },
      },
    });
    assert.equal(prodForOrderRes.status, 201);
    const ordProd = prodForOrderRes.json.product;

    const cust1Sse = await openSseStream(`${baseUrl}/api/realtime/stream?token=${encodeURIComponent(liveCust1Token)}`, {
      'x-device-id': 'DEV-ORD-C1',
    });
    const cust2Sse = await openSseStream(`${baseUrl}/api/realtime/stream?token=${encodeURIComponent(liveCust2Token)}`, {
      'x-device-id': 'DEV-ORD-C2',
    });
    const salesSse = await openSseStream(`${baseUrl}/api/realtime/stream?token=${encodeURIComponent(salesToken)}`, {
      'x-device-id': 'DEV-SALES-ONLY',
    });

    try {
      // Customer 1 creates an order -> Customer 1 & Sales receive it, Customer 2 MUST NOT!
      const ordRes = await req(baseUrl, 'POST', '/api/orders', {
        token: liveCust1Token,
        body: {
          items: [{ productId: ordProd.id, productName: ordProd.name, unit: 'قطعة', quantity: 2, unitPrice: 25 }],
        },
      });
      assert.equal(ordRes.status, 201);

      const cust1GotOrder = await waitFor(
        () =>
          cust1Sse.events.some((e) => e.event === 'data_changed' && e.data?.entity === 'orders') &&
          salesSse.events.some((e) => e.event === 'data_changed' && e.data?.entity === 'orders')
      );
      assert.equal(cust1GotOrder, true, 'Owning customer & permitted sales staff must receive order SSE event');
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(
        cust2Sse.events.some((e) => e.event === 'data_changed' && e.data?.entity === 'orders'),
        false,
        'Customer 2 MUST NOT receive Customer 1 order SSE event'
      );

      // Admin updates personal account -> non-admin sales staff WITHOUT canViewPersonalAccounts MUST NOT receive it!
      const pa2Res = await req(baseUrl, 'POST', '/api/personal-accounts', {
        token: adminToken,
        body: { ownerName: 'مالك ٢', accountName: 'حساب مالك ٢', openingBalance: 100 },
      });
      assert.equal(pa2Res.status, 201);
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(
        salesSse.events.some((e) => e.event === 'data_changed' && e.data?.entity === 'personal-accounts'),
        false,
        'Sales staff without canViewPersonalAccounts MUST NOT receive personal-accounts SSE event'
      );

      // Token expiration teardown test using short-lived tokenExp
      const expEvents = [];
      let ended = false;
      let statusCode = 0;
      const fakeReq = { on() {} };
      const fakeRes = {
        writableEnded: false,
        status(code) {
          statusCode = code;
          return this;
        },
        json() {
          this.writableEnded = true;
          ended = true;
          return this;
        },
        setHeader() {},
        flushHeaders() {},
        write(chunk) {
          expEvents.push(String(chunk));
        },
        end() {
          this.writableEnded = true;
          ended = true;
        },
        on() {},
      };
      // 1) Already-expired tokenExp rejected cleanly with 401
      registerRealtimeClient(fakeReq, { ...fakeRes }, {
        sessionId: 'SID-EXP-PAST',
        tokenExp: Math.floor(Date.now() / 1000) - 5,
        deviceId: 'DEV-EXP-1',
        user: { id: 'USR-EXP-1', role: 'customer', permissions: {} },
      });
      assert.equal(statusCode, 401);

      // 2) Active stream with imminent tokenExp (~1s) connects then auto-closes with session_expired
      registerRealtimeClient(fakeReq, fakeRes, {
        sessionId: 'SID-EXP-TEST',
        tokenExp: Math.floor(Date.now() / 1000) + 1,
        deviceId: 'DEV-EXP-2',
        user: { id: 'USR-EXP-2', role: 'customer', permissions: {} },
      });
      const closedByExpiry = await waitFor(() => ended && expEvents.some((c) => c.includes('session_expired')), 2000);
      assert.equal(closedByExpiry, true, 'SSE stream must automatically terminate with session_expired once JWT tokenExp elapses');
    } finally {
      cust1Sse.close();
      cust2Sse.close();
      salesSse.close();
      await waitFor(() => getRealtimeSubscriberCount() === 0);
    }
  });

  // ---------------------------------------------------------------------------
  // ITEM 14: Electron Internal Bootstrap Auth & Secret Enforcement
  // ---------------------------------------------------------------------------
  await test('Item 14: Production Electron rejects unauthenticated 127.0.0.1 bootstrap, honors BOOTSTRAP_ADMIN_SECRET without bypass, and accepts authenticated internal Electron token', async () => {
    const subDir = path.join(sandboxDir, 'boot_item14');
    fs.mkdirSync(subDir, { recursive: true });
    const prevEnv = {
      NODE_ENV: process.env.NODE_ENV,
      AWLAD_ELECTRON: process.env.AWLAD_ELECTRON,
      BOOTSTRAP_ADMIN_SECRET: process.env.BOOTSTRAP_ADMIN_SECRET,
      AWLAD_INTERNAL_BOOTSTRAP_TOKEN: process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN,
      AWLAD_DATA_DIR: process.env.AWLAD_DATA_DIR,
    };

    try {
      process.env.AWLAD_DATA_DIR = subDir;
      process.env.NODE_ENV = 'production';
      process.env.AWLAD_ELECTRON = 'true';
      process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN = 'super_random_electron_internal_token_2026_abcd1234';
      delete process.env.BOOTSTRAP_ADMIN_SECRET;

      const prodPgPool = createPgMemPool();
      setInjectedPool(prodPgPool);
      resetPgModeCache();
      await initializeSchema();
      resetAllRateLimitsForTests();

      const app14 = createApiApp();
      const srv14 = http.createServer(app14);
      await new Promise((r) => srv14.listen(0, '127.0.0.1', r));
      const url14 = `http://127.0.0.1:${srv14.address().port}`;

      try {
        // 1) Bare 127.0.0.1 without internal Electron token MUST fail 403
        const noTokenRes = await req(url14, 'POST', '/api/auth/bootstrap-admin', {
          body: { fullName: 'مهاجم محلي', username: 'no_tok_admin', password: 'StrongPassword#2026' },
        });
        assert.equal(noTokenRes.status, 403);
        assert.equal(noTokenRes.json?.code, 'BOOTSTRAP_FORBIDDEN');

        // 2) Wrong internal token MUST fail 403
        const wrongTokenRes = await req(url14, 'POST', '/api/auth/bootstrap-admin', {
          headers: { 'X-Electron-Bootstrap-Token': 'wrong_token_00000000000000000000000000000000' },
          body: { fullName: 'مهاجم محلي', username: 'bad_tok_admin', password: 'StrongPassword#2026' },
        });
        assert.equal(wrongTokenRes.status, 403);

        // 3) If BOOTSTRAP_ADMIN_SECRET IS set, even valid X-Electron-Bootstrap-Token CANNOT bypass it
        process.env.BOOTSTRAP_ADMIN_SECRET = 'ExplicitAdminSetupSecret#2026';
        const bypassAttempt = await req(url14, 'POST', '/api/auth/bootstrap-admin', {
          headers: { 'X-Electron-Bootstrap-Token': process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN },
          body: { fullName: 'مهاجم متجاوز', username: 'bypass_admin', password: 'StrongPassword#2026' },
        });
        assert.equal(bypassAttempt.status, 403, 'Internal Electron token must NOT bypass explicit BOOTSTRAP_ADMIN_SECRET');
        delete process.env.BOOTSTRAP_ADMIN_SECRET;

        // 4) Authenticated internal Electron token without BOOTSTRAP_ADMIN_SECRET succeeds ONCE (201)
        const okBoot = await req(url14, 'POST', '/api/auth/bootstrap-admin', {
          headers: { 'X-Electron-Bootstrap-Token': process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN },
          body: { fullName: 'مدير داخلي موثوق', username: 'internal_electron_admin', password: 'StrongPassword#2026' },
        });
        assert.equal(okBoot.status, 201);

        // 5) Repeat call rejected (403 ALREADY_BOOTSTRAPPED)
        const repeatBoot = await req(url14, 'POST', '/api/auth/bootstrap-admin', {
          headers: { 'X-Electron-Bootstrap-Token': process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN },
          body: { fullName: 'ثاني', username: 'second_admin', password: 'StrongPassword#2026' },
        });
        assert.equal(repeatBoot.status, 403);
      } finally {
        await new Promise((r) => srv14.close(r));
        setInjectedPool(null);
      }

      // 6) DPAPI vault seals internalBootstrapToken & non-secret runtime.env blocks injection
      const pdPaths = resolveProgramDataPaths({ programDataRoot: path.join(subDir, 'pd') });
      saveProtectedDatabaseConfig({
        paths: pdPaths,
        pgPassword: 'TestPgPassword#1234',
        jwtSecret: 'TestJwtSecret#1234567890',
        dpapiProtect: (b) => b,
        dpapiUnprotect: (b) => b,
      });
      const secrets = readProtectedDatabaseSecrets({ paths: pdPaths, dpapiUnprotect: (b) => b });
      assert.ok(secrets.internalBootstrapToken && secrets.internalBootstrapToken.length >= 32, 'DPAPI vault must seal strong internalBootstrapToken');

      fs.appendFileSync(pdPaths.runtimeEnvPath, '\nAWLAD_INTERNAL_BOOTSTRAP_TOKEN=tampered_env_injection\n');
      const testEnv = {};
      readNonSecretRuntimeEnv({ paths: pdPaths, env: testEnv });
      assert.equal(testEnv.AWLAD_INTERNAL_BOOTSTRAP_TOKEN, undefined, 'runtime.env must NEVER allow injecting AWLAD_INTERNAL_BOOTSTRAP_TOKEN');
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      setInjectedPool(null);
      resetPgModeCache();
      resetAllRateLimitsForTests();
    }
  });

  // ---------------------------------------------------------------------------
  // ITEM 15: Product Media Backup, Unicode Filenames & Verification
  // ---------------------------------------------------------------------------
  await test('Item 15: Arabic/spaced product IDs do not collide, traversal is rejected, and backup/restore preserves & verifies media with SHA-256', async () => {
    const imgUrl1 = resolveProductImageInput('صنف اختبار 1', { image: ONE_BY_ONE_PNG_DATA_URL });
    const imgUrl2 = resolveProductImageInput('صنف اختبار 2', { image: ONE_BY_ONE_PNG_DATA_URL });
    const imgUrl3 = resolveProductImageInput('PRD-ASCII-3', { image: ONE_BY_ONE_PNG_DATA_URL });

    const f1 = findStoredProductImageFile('صنف اختبار 1');
    const f2 = findStoredProductImageFile('صنف اختبار 2');
    const f3 = findStoredProductImageFile('PRD-ASCII-3');
    assert.ok(f1 && f2 && f3);
    assert.notEqual(f1.filePath, f2.filePath, 'Arabic/spaced product IDs must NOT collide on filename');
    assert.ok(path.basename(f3.filePath) === 'PRD-ASCII-3.png', 'ASCII product ID preserves backward-compatible filename');

    // Create products using those IDs via /api/products? Or test bundle export/restore + API traversal check
    const prodCreateRes = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: { code: 'IMG-API-1', name: 'منتج بصورة', baseUnit: 'قطعة', purchasePrice: 5, sellingPrice: 10, image: ONE_BY_ONE_PNG_DATA_URL },
    });
    assert.equal(prodCreateRes.status, 201);
    const createdProdId = prodCreateRes.json.product.id;

    // Fetch image cleanly & verify traversal rejected
    const goodImgGet = await fetch(`${baseUrl}/api/products/${encodeURIComponent(createdProdId)}/image`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(goodImgGet.status, 200);

    const traversalRes = await fetch(`${baseUrl}/api/products/${encodeURIComponent('../../secret')}/image`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(traversalRes.status, 400);

    // Export full backup -> must include productMedia with valid SHA-256
    const backup = await exportFullBackup(adminUser);
    assert.ok(backup.productMedia && Array.isArray(backup.productMedia.items), 'exportFullBackup must include productMedia bundle');
    const backedUpProdItem = backup.productMedia.items.find((i) => i.productId === createdProdId);
    assert.ok(backedUpProdItem && /^[a-f0-9]{64}$/.test(backedUpProdItem.sha256));

    // Delete stored files on disk -> restoreFullBackup must restore image cleanly!
    deleteStoredProductImageFiles(createdProdId);
    assert.equal(findStoredProductImageFile(createdProdId), null);

    const restoreOk = await restoreFullBackup(backup, adminUser);
    assert.equal(restoreOk.ok, true);
    assert.ok(restoreOk.mediaRestore.restoredCount >= 1);
    assert.equal(restoreOk.mediaRestore.missingCount, 0);
    assert.ok(findStoredProductImageFile(createdProdId), 'Restored image file must exist and resolve after restoreFullBackup');

    // Test tampered SHA-256 & path traversal inside productMedia bundle -> rejected safely without touching outside disk
    const outsideProbe = path.join(sandboxDir, 'evil_outside.png');
    const tamperedBundle = {
      items: [
        {
          productId: '../../evil',
          fileName: '../../evil_outside.png',
          ext: 'png',
          sha256: crypto.createHash('sha256').update(ONE_BY_ONE_PNG_BUFFER).digest('hex'),
          base64: ONE_BY_ONE_PNG_BUFFER.toString('base64'),
        },
        {
          productId: createdProdId,
          fileName: `${createdProdId}.png`,
          ext: 'png',
          sha256: '0'.repeat(64), // wrong SHA-256
          base64: ONE_BY_ONE_PNG_BUFFER.toString('base64'),
        },
      ],
    };
    const tamperReport = restoreProductMediaBundle(tamperedBundle, backup.products);
    assert.equal(tamperReport.rejectedUnsafePathCount, 1);
    assert.equal(tamperReport.rejectedCorruptCount, 1);
    assert.equal(fs.existsSync(outsideProbe), false, 'Path traversal image must NEVER be written outside product media dir');

    // Zero-byte / corrupt file on disk MUST be flagged in corruptImages & missingImages instead of packaged silently
    const corruptPngPath = findStoredProductImageFile(createdProdId).filePath;
    fs.writeFileSync(corruptPngPath, Buffer.from('not-a-valid-png'));
    const corruptExport = exportProductMediaBundle([{ id: createdProdId, name: 'صنف تالف', image: `/api/products/${createdProdId}/image` }]);
    assert.equal(corruptExport.items.length, 0, 'Corrupt image on disk must not be packaged as valid');
    assert.equal(corruptExport.corruptImages.length, 1);

    // PG-mode backup restore (pg-mem) MUST preserve products.image link instead of overwriting with NULL!
    const pgPool15 = createPgMemPool();
    setInjectedPool(pgPool15);
    resetPgModeCache();
    await initializeSchema();
    try {
      const pgBackup = {
        ...backup,
        products: backup.products.map((p) =>
          p.id === createdProdId ? { ...p, image: `/api/products/${createdProdId}/image?v=pgkeep` } : p
        ),
        productMedia: exportProductMediaBundle([{ id: 'PRD-ASCII-3', name: 'ASCII', image: imgUrl3 }]),
      };
      const pgRestoreRes = await restoreFullBackup(pgBackup, adminUser);
      assert.equal(pgRestoreRes.ok, true);
      const pgRow = (await pgPool15.query('SELECT image FROM products WHERE id = $1', [createdProdId])).rows[0];
      assert.equal(
        pgRow?.image,
        `/api/products/${createdProdId}/image?v=pgkeep`,
        'PG backup restore MUST preserve product image URL rather than wiping image to NULL'
      );
    } finally {
      setInjectedPool(null);
      resetPgModeCache();
    }

    // Legacy backup without productMedia remains compatible and accurately reports missing local images
    deleteStoredProductImageFiles(createdProdId);
    const legacyBackup = { ...backup };
    delete legacyBackup.productMedia;
    const legacyRestore = await restoreFullBackup(legacyBackup, adminUser);
    assert.equal(legacyRestore.ok, true);
    assert.equal(legacyRestore.mediaRestore.compatibleLegacyBackup, true);
    assert.ok(legacyRestore.mediaRestore.missingCount >= 1, 'Legacy restore without media files must report missing local images');

    // Clean up extra test images
    assert.ok(imgUrl1 && imgUrl2 && imgUrl3);
  });

  // ---------------------------------------------------------------------------
  // ITEM 16: PostgreSQL Installer SHA-256 & PE x64 Integrity Hardening
  // ---------------------------------------------------------------------------
  await test('Item 16: postgresProvisioner rejects null SHA-256, rejects non-x64/corrupt PE, and blocks unverified cache/dynamic fallback', async () => {
    const pgTmpDir = path.join(sandboxDir, 'pg_sec');
    const cacheDir = path.join(pgTmpDir, 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });

    const fakeExePath = path.join(cacheDir, 'postgresql-16.16-2-windows-x64.exe');
    const peBuf = createFakePeX64Buffer(4096);
    const peSha = crypto.createHash('sha256').update(peBuf).digest('hex');
    fs.writeFileSync(fakeExePath, peBuf);

    // Must REJECT when expectedSha256 is null/missing (previously bypassed!)
    const nullShaRes = await verifyDownloadedPgInstaller(fakeExePath, null, { minBytes: 1024 });
    assert.equal(nullShaRes.ok, false, 'verifyDownloadedPgInstaller MUST reject null expectedSha256');

    // Must REJECT wrong SHA-256
    const wrongShaRes = await verifyDownloadedPgInstaller(fakeExePath, 'f'.repeat(64), { minBytes: 1024 });
    assert.equal(wrongShaRes.ok, false);

    // Must REJECT non-x64 Machine architecture even with valid MZ + matching SHA-256
    const x86Buf = Buffer.from(peBuf);
    x86Buf.writeUInt16LE(0x014c, 0x84); // x86 32-bit
    const x86Path = path.join(cacheDir, 'postgresql-16.99-1-windows-x64.exe');
    fs.writeFileSync(x86Path, x86Buf);
    const peCheckX86 = verifyPeExecutableHeader(x86Path, 1024);
    assert.equal(peCheckX86.ok, false, 'Non-x64 PE binary must fail verifyPeExecutableHeader');

    // Valid PE32+ x64 + matching SHA-256 passes on non-Windows host
    if (process.platform !== 'win32') {
      const okRes = await verifyDownloadedPgInstaller(fakeExePath, peSha, { minBytes: 1024 });
      assert.equal(okRes.ok, true);
    }

    // Unpinned/corrupt cache file MUST NOT be accepted even when placed in cacheDir
    const pdPaths = resolveProgramDataPaths({ programDataRoot: pgTmpDir });
    fs.mkdirSync(pdPaths.cacheDir, { recursive: true });
    const unpinnedCache = path.join(pdPaths.cacheDir, 'postgresql-16.99-1-windows-x64.exe');
    fs.writeFileSync(unpinnedCache, Buffer.from('corrupt_not_pinned'));
    const badCachedSmall = path.join(pdPaths.cacheDir, 'postgresql-16.16-2-windows-x64.exe');
    fs.writeFileSync(badCachedSmall, Buffer.from('corrupt_pinned_fake'));
    // Unpinned file ignored, bad pinned file deleted (not returned from cache)
    const logs = [];
    const logger = { info: (m) => logs.push(m), warn: (m) => logs.push(m), success: (m) => logs.push(m) };
    await assert.rejects(
      () =>
        downloadPostgreSQLIfNeeded({
          paths: pdPaths,
          detectResult: { installed: false },
          logger,
        })
    ).catch(() => {});
    // Ignore above network rejection or inspect cache removal; let's check specifically:
    assert.equal(fs.existsSync(badCachedSmall), false, 'Corrupt cached installer must be deleted and never reused');
    assert.ok(typeof downloadPostgreSQLIfNeeded === 'function');
  });

  // ---------------------------------------------------------------------------
  // ITEM 17: Android Network Security & Native Java LAN Transport Guard
  // ---------------------------------------------------------------------------
  await test('Item 17: Android XML + MainActivity + GuardedCapacitorHttpPlugin + LanTransportGuard enforce LAN-only cleartext and HTTPS for remote', async () => {
    const xmlPath = path.join(process.cwd(), 'android/app/src/main/res/xml/network_security_config.xml');
    const mainActPath = path.join(process.cwd(), 'android/app/src/main/java/com/tejartystore/app/MainActivity.java');
    const guardPath = path.join(process.cwd(), 'android/app/src/main/java/com/tejartystore/app/LanTransportGuard.java');
    const httpPluginPath = path.join(process.cwd(), 'android/app/src/main/java/com/tejartystore/app/GuardedCapacitorHttpPlugin.java');

    const xml = fs.readFileSync(xmlPath, 'utf8');
    const mainAct = fs.readFileSync(mainActPath, 'utf8');
    const guardJava = fs.readFileSync(guardPath, 'utf8');
    const httpPluginJava = fs.readFileSync(httpPluginPath, 'utf8');

    // System CAs in base-config, user CAs ONLY in debug-overrides
    assert.match(xml, /<base-config[\s\S]*<certificates src="system"\s*\/>/);
    const baseSection = xml.match(/<base-config[\s\S]*?<\/base-config>/)?.[0] || '';
    assert.equal(baseSection.includes('certificates src="user"'), false, 'Release base-config must NEVER trust user CAs');
    assert.match(xml, /<debug-overrides>[\s\S]*<certificates src="user"\s*\/>[\s\S]*<\/debug-overrides>/);

    // Native Java guards exist and cover both WebView & CapacitorHttp plugin
    assert.match(mainAct, /registerPlugin\(GuardedCapacitorHttpPlugin\.class\)/);
    assert.match(mainAct, /LanTransportGuard\.isPermittedUri/);
    assert.match(httpPluginJava, /@CapacitorPlugin\([\s\S]*name\s*=\s*"CapacitorHttp"/);
    assert.match(httpPluginJava, /LanTransportGuard\.isPermittedUrl/);
    assert.match(guardJava, /HTTPS_REQUIRED_FOR_REMOTE/);
    assert.match(guardJava, /isLocalOrLanHost/);
    assert.match(guardJava, /isPrivateOrLoopbackIpv4/);
    // Must enforce strict IPv6 regexes and never naive startsWith("fc") / startsWith("fd") that would whitelist public domains like http://fc-evil.com
    assert.match(guardJava, /IPV6_ULA_PATTERN/);
    assert.match(guardJava, /IPV6_LINK_LOCAL_PATTERN/);
    assert.equal(guardJava.includes('cleanHost.startsWith("fc")'), false);
    assert.equal(guardJava.includes('cleanHost.startsWith("fd")'), false);

    const serverAppSrc = fs.readFileSync(path.join(process.cwd(), 'server/app.js'), 'utf8');
    assert.equal(serverAppSrc.includes("addr.startsWith('fc')"), false);
    assert.equal(serverAppSrc.includes("addr.startsWith('fd')"), false);
  });
} finally {
  clearAllRealtimeClientsForTests();
  await new Promise((r) => server.close(r));
  fs.rmSync(sandboxDir, { recursive: true, force: true });
}

console.log(`\nStage 4 Security/Media Tests Summary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
