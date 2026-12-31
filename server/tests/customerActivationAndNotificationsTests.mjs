import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_cust_activation_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'customer_activation_notifications_test_secret_2026';

for (const pgEnvKey of [
  'DATABASE_URL',
  'PG_CONNECTION_STRING',
  'PGHOST',
  'PGPORT',
  'PGUSER',
  'PGPASSWORD',
  'PGDATABASE',
  'DB_HOST',
  'DB_PORT',
  'DB_USER',
  'DB_PASSWORD',
  'DB_NAME',
]) {
  delete process.env[pgEnvKey];
}

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema, getPool } = await import('../db/postgres.js');
const { resetPgModeCache, isPgMode } = await import('../db/stores/mode.js');
const { readJsonDatabase, writeJsonDatabase, readJsonSessions, writeJsonSessions } = await import('../db/jsonLedger.js');
const { signJwt, sha256Hex } = await import('../utils/crypto.js');
const { ensureInstallationId } = await import('../db/stores/authStore.js');
const { shouldDeliverRealtimeEvent } = await import('../realtime/hub.js');

let passed = 0;
async function test(name, fn) {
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

async function req(baseUrl, method, urlPath, { token, body, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json, setCookie: res.headers.getSetCookie?.() || [] };
}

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

function startMockFcmServer() {
  const received = [];
  const server = http.createServer((reqObj, resObj) => {
    let raw = '';
    reqObj.on('data', (chunk) => {
      raw += chunk;
    });
    reqObj.on('end', () => {
      try {
        received.push({
          auth: reqObj.headers.authorization || '',
          body: JSON.parse(raw || '{}'),
        });
      } catch {
        received.push({ auth: reqObj.headers.authorization || '', raw });
      }
      resObj.writeHead(200, { 'Content-Type': 'application/json' });
      resObj.end(JSON.stringify({ success: 1, failure: 0 }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}/fcm/send`,
        received,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

async function runModeSuite(label) {
  console.log(`\n=== ${label} ===`);
  const usePg = await isPgMode();
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const mockFcm = await startMockFcmServer();

  try {
    let adminToken = '';
    let whId = '';
    let prodId = '';
    let custAToken = '';
    let custAUserId = '';
    let custAId = '';
    let custBToken = '';
    let custBUserId = '';
    let custBId = '';
    let orderId = '';
    let custARegNotifId = '';

    await test(`[${label}] Setup admin, warehouse, cashbox, and product`, async () => {
      const boot = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
        body: { fullName: 'مدير التفعيل', username: 'act_admin', password: 'AdminStrongPassword!99' },
      });
      assert.equal(boot.status, 201);
      adminToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'act_admin', password: 'AdminStrongPassword!99' },
        })
      ).json.accessToken;
      assert.ok(adminToken);

      const wh = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
        token: adminToken,
        body: { name: 'المخزن الرئيسي', code: 'WH-ACT', isDefault: true },
      });
      assert.equal(wh.status, 201);
      whId = wh.json.warehouse.id;

      const prod = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'زيت تجارتي 1 لتر',
          code: 'ACT-PRD-1',
          barcode: '622000111001',
          category: 'زيوت',
          baseUnit: 'كرتونة',
          purchasePrice: 100,
          sellingPrice: 150,
          wholesaleSellingPrice: 140,
          retailSellingPrice: 160,
          wholesaleVisible: true,
          retailVisible: true,
          stockPerWarehouse: { [whId]: 50 },
        },
      });
      assert.equal(prod.status, 201);
      prodId = prod.json.product.id;
    });

    await test(`[${label}] 1. Customer registers -> pending_activation, NO tokens/cookies/sessions, duplicate phone rejected`, async () => {
      delete process.env.FCM_SERVER_KEY;
      const reg = await req(baseUrl, 'POST', '/api/auth/register', {
        body: {
          role: 'customer',
          fullName: 'أحمد عميل جديد',
          phone: '01012345678',
          username: 'cust_act_a',
          password: 'CustomerPassword!123',
          shopName: 'سوبر ماركت أحمد',
          address: 'شارع النيل',
        },
      });
      assert.equal(reg.status, 201, JSON.stringify(reg.json));
      assert.equal(reg.json.pendingActivation, true);
      assert.equal(reg.json.accountStatus, 'pending_activation');
      assert.equal(reg.json.accessToken, null, 'Pending customer MUST NOT receive accessToken');
      assert.equal(reg.json.refreshToken, null, 'Pending customer MUST NOT receive refreshToken');
      assert.equal(reg.json.expiresIn, 0);
      assert.equal(
        reg.setCookie.some((c) => /access_token|refresh_token/i.test(c)),
        false,
        'Pending customer registration MUST NOT set auth cookies'
      );
      custAUserId = reg.json.user.id;
      custAId = reg.json.customerProfile.id;

      if (usePg) {
        const uRes = await getPool().query(`SELECT is_active FROM users WHERE id = $1`, [custAUserId]);
        assert.equal(uRes.rows[0]?.is_active, false);
        const sRes = await getPool().query(`SELECT COUNT(*)::int AS cnt FROM user_sessions WHERE user_id = $1`, [custAUserId]);
        assert.equal(sRes.rows[0]?.cnt, 0);
      } else {
        const db = readJsonDatabase();
        assert.equal(db.users.find((u) => u.id === custAUserId)?.isActive, false);
        assert.equal(readJsonSessions().filter((s) => s.userId === custAUserId).length, 0);
      }

      // Duplicate phone rejected 409
      const dup = await req(baseUrl, 'POST', '/api/auth/register', {
        body: {
          role: 'customer',
          fullName: 'عميل مكرر',
          phone: '01012345678',
          username: 'cust_act_dup',
          password: 'CustomerPassword!123',
        },
      });
      assert.equal(dup.status, 409);

      // Register second customer B for isolation checks (also strictly pending with no tokens)
      const regB = await req(baseUrl, 'POST', '/api/auth/register', {
        body: {
          role: 'customer',
          fullName: 'محمود عميل ثاني',
          phone: '01122334455',
          username: 'cust_act_b',
          password: 'CustomerPassword!123',
        },
      });
      assert.equal(regB.status, 201);
      assert.equal(regB.json.accessToken, null);
      assert.equal(regB.json.refreshToken, null);
      custBUserId = regB.json.user.id;
      custBId = regB.json.customerProfile.id;
    });

    await test(`[${label}] 2. Pending customer cannot bypass via direct login, refresh, or stale session`, async () => {
      const login = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'cust_act_a', password: 'CustomerPassword!123' },
      });
      assert.equal(login.status, 403, JSON.stringify(login.json));
      assert.equal(login.json.code, 'ACCOUNT_PENDING_ACTIVATION');
      assert.equal(Boolean(login.json.accessToken), false);

      // Simulate legacy DB row where is_active=true while account_status is still pending_activation
      const iid = await ensureInstallationId();
      const staleSid = `SES-ACT-STALE-${usePg ? 'PG' : 'JS'}`;
      const staleRefresh = `rft_act_stale_${Date.now()}`;
      const staleHash = sha256Hex(staleRefresh);
      const expiresAt = new Date(Date.now() + 86400_000).toISOString();

      if (usePg) {
        await getPool().query(`UPDATE users SET is_active = TRUE WHERE id = $1`, [custAUserId]);
        await getPool().query(
          `INSERT INTO user_sessions (id, user_id, refresh_token_hash, device_info, ip_address, expires_at, created_at)
           VALUES ($1, $2, $3, 'legacy', '127.0.0.1', $4, NOW())`,
          [staleSid, custAUserId, staleHash, expiresAt]
        );
      } else {
        const db = readJsonDatabase();
        db.users.find((u) => u.id === custAUserId).isActive = true;
        writeJsonDatabase(db);
        const sessions = readJsonSessions();
        sessions.push({
          id: staleSid,
          userId: custAUserId,
          installationId: iid,
          refreshTokenHash: staleHash,
          deviceInfo: 'legacy',
          ipAddress: '127.0.0.1',
          expiresAt,
          revokedAt: null,
          createdAt: new Date().toISOString(),
        });
        writeJsonSessions(sessions);
      }

      const staleAccess = signJwt({ sub: custAUserId, role: 'customer', sid: staleSid, iid, cid: custAId }, 900);
      assert.equal((await req(baseUrl, 'GET', '/api/customers/me', { token: staleAccess })).status, 401);
      assert.equal((await req(baseUrl, 'GET', '/api/products', { token: staleAccess })).status, 401);
      assert.equal(
        (
          await req(baseUrl, 'POST', '/api/orders', {
            token: staleAccess,
            body: { items: [{ productId: prodId, unit: 'كرتونة', unitFactor: 1, quantity: 2 }] },
          })
        ).status,
        401
      );

      const refBlocked = await req(baseUrl, 'POST', '/api/auth/refresh', { body: { refreshToken: staleRefresh } });
      assert.equal(refBlocked.status, 403);
      assert.equal(refBlocked.json.code, 'ACCOUNT_PENDING_ACTIVATION');

      const loginLegacy = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'cust_act_a', password: 'CustomerPassword!123' },
      });
      assert.equal(loginLegacy.status, 403);
      assert.equal(loginLegacy.json.code, 'ACCOUNT_PENDING_ACTIVATION');
    });

    await test(`[${label}] 3. Admin receives persistent customer_registered notification (not in admin_notifications)`, async () => {
      const notifs = await req(baseUrl, 'GET', '/api/notifications', { token: adminToken });
      assert.equal(notifs.status, 200);
      const regAlert = (notifs.json.notifications || []).find(
        (n) => n.type === 'customer_registered' && n.entityId === custAId
      );
      assert.ok(regAlert, 'Admin should receive customer_registered alert');
      custARegNotifId = regAlert.id;

      const pendingList = await req(baseUrl, 'GET', '/api/customers/activation-requests?status=pending', { token: adminToken });
      assert.equal(pendingList.status, 200);
      assert.ok(
        (pendingList.json.requests || []).some((customer) => customer.id === custAId),
        'Every newly registered pending customer must appear in the activation requests list'
      );

      const admStockNotifs = await req(baseUrl, 'GET', '/api/admin/notifications', { token: adminToken });
      assert.equal(admStockNotifs.status, 200);
      assert.equal(
        (admStockNotifs.json.notifications || []).filter((n) => n.type === 'customer_registered').length,
        0
      );
    });

    await test(`[${label}] 4. Admin approval enables customer login, catalog access, and welcome notifications`, async () => {
      const actA = await req(baseUrl, 'POST', `/api/customers/${custAId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: 100, notes: 'تفعيل أولي' },
      });
      assert.equal(actA.status, 200);

      const loginA = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'cust_act_a', password: 'CustomerPassword!123' },
      });
      assert.equal(loginA.status, 200, JSON.stringify(loginA.json));
      assert.ok(loginA.json.accessToken);
      custAToken = loginA.json.accessToken;

      const actB = await req(baseUrl, 'POST', `/api/customers/${custBId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: 100, notes: 'تفعيل للاختبار المعزول' },
      });
      assert.equal(actB.status, 200);
      custBToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'cust_act_b', password: 'CustomerPassword!123' },
        })
      ).json.accessToken;
      assert.ok(custBToken);

      const me = await req(baseUrl, 'GET', '/api/customers/me', { token: custAToken });
      assert.equal(me.status, 200);
      assert.equal(me.json.customer.accountStatus, 'active');

      const prods = await req(baseUrl, 'GET', '/api/products', { token: custAToken });
      assert.equal(prods.status, 200);
      assert.ok(Array.isArray(prods.json.products) && prods.json.products.length > 0);

      const custNotifs = await req(baseUrl, 'GET', '/api/notifications', { token: custAToken });
      assert.ok(
        (custNotifs.json.notifications || []).some((n) => n.type === 'registration_received'),
        'Customer should receive registration_received alert'
      );
      assert.ok(
        (custNotifs.json.notifications || []).some((n) => n.type === 'account_activated'),
        'Customer should receive account_activated alert'
      );
    });

    await test(`[${label}] 5. Customer support contact request increments count & alerts admin`, async () => {
      const cr = await req(baseUrl, 'POST', '/api/customers/me/contact-request', {
        token: custAToken,
        body: { message: 'برجاء تفعيل حسابي سريعاً' },
      });
      assert.equal(cr.status, 201, JSON.stringify(cr.json));
      assert.equal(cr.json.contactRequestCount, 1);

      const actList = await req(baseUrl, 'GET', '/api/customers/activation-requests', {
        token: adminToken,
      });
      assert.equal(actList.status, 200);
      const row = (actList.json.requests || []).find((r) => r.id === custAId);
      assert.ok(row);
      assert.equal(row.contactRequestCount, 1);

      const adminNotifs = await req(baseUrl, 'GET', '/api/notifications', { token: adminToken });
      assert.ok(
        (adminNotifs.json.notifications || []).some(
          (n) => n.type === 'customer_contact_request' && n.entityId === custAId
        ),
        'Admin should receive customer_contact_request alert'
      );
    });

    await test(`[${label}] 6. Security: Customer cannot self-activate or access admin activation/delivery APIs`, async () => {
      const selfEdit = await req(baseUrl, 'PUT', '/api/customers/me', {
        token: custAToken,
        body: { accountStatus: 'active', minOrderAmount: 100 },
      });
      assert.equal(selfEdit.status, 403);
      assert.equal(selfEdit.json.code, 'FORBIDDEN_CUSTOMER_FIELD_EDIT');

      const selfAct = await req(baseUrl, 'POST', `/api/customers/${custAId}/account-status`, {
        token: custAToken,
        body: { accountStatus: 'active', minOrderAmount: 100 },
      });
      assert.equal(selfAct.status, 403);

      const actReq = await req(baseUrl, 'GET', '/api/customers/activation-requests', { token: custAToken });
      assert.equal(actReq.status, 403);

      const dlvReq = await req(baseUrl, 'GET', `/api/notifications/deliveries/${custARegNotifId}`, {
        token: custAToken,
      });
      assert.equal(dlvReq.status, 403);

      // Customer B cannot read Customer A's notification
      const custANotifs = await req(baseUrl, 'GET', '/api/notifications', { token: custAToken });
      const firstANotifId = custANotifs.json.notifications[0].id;
      const crossRead = await req(baseUrl, 'POST', `/api/notifications/${firstANotifId}/read`, {
        token: custBToken,
      });
      assert.equal(crossRead.status, 403);
    });

    await test(`[${label}] 7. Push device registry masks token, rejection revokes session & blocks login/orders, reactivation restores access & sends FCM`, async () => {
      const devReg = await req(baseUrl, 'POST', '/api/notifications/devices', {
        token: custAToken,
        body: {
          deviceId: 'android-dev-001',
          pushToken: 'fcm_super_secret_device_token_1234567890',
          platform: 'android',
          pushProvider: 'fcm',
          deviceName: 'Samsung A54',
          appVersion: '3.0.0',
        },
      });
      assert.equal(devReg.status, 201, JSON.stringify(devReg.json));
      assert.equal(devReg.json.device.pushToken, undefined, 'Raw pushToken MUST never be exposed');
      assert.ok(String(devReg.json.device.pushTokenMasked || '').includes('...'));

      const devList = await req(baseUrl, 'GET', '/api/notifications/devices', { token: custAToken });
      assert.equal(devList.status, 200);
      assert.equal(devList.json.devices[0].pushToken, undefined);

      // Reject without reason fails 400
      const badRej = await req(baseUrl, 'POST', `/api/customers/${custAId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'rejected' },
      });
      assert.equal(badRej.status, 400);

      // Reject WITH reason while FCM_SERVER_KEY is unset -> skipped_not_configured logged AND session revoked immediately
      delete process.env.FCM_SERVER_KEY;
      const rej = await req(baseUrl, 'POST', `/api/customers/${custAId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'rejected', reason: 'البيانات غير مكتملة' },
      });
      assert.equal(rej.status, 200);
      assert.equal(rej.json.customer.accountStatus, 'rejected');
      assert.equal(rej.json.customer.rejectionReason, 'البيانات غير مكتملة');

      // Existing session revoked immediately -> 401 on protected API, 403 ACCOUNT_REJECTED on login
      const rejOrd = await req(baseUrl, 'POST', '/api/orders', {
        token: custAToken,
        body: { items: [{ productId: prodId, unit: 'كرتونة', unitFactor: 1, quantity: 1 }] },
      });
      assert.equal(rejOrd.status, 401);

      const rejLogin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'cust_act_a', password: 'CustomerPassword!123' },
      });
      assert.equal(rejLogin.status, 403);
      assert.equal(rejLogin.json.code, 'ACCOUNT_REJECTED');

      // Now configure mock FCM endpoint & re-activate customer -> push status MUST be 'sent'
      process.env.FCM_SERVER_KEY = 'mock_fcm_key_for_test';
      process.env.FCM_LEGACY_ENDPOINT = mockFcm.url;
      const act = await req(baseUrl, 'POST', `/api/customers/${custAId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: 100, notes: 'تم التحقق والتفعيل' },
      });
      assert.equal(act.status, 200);
      assert.equal(act.json.customer.accountStatus, 'active');

      // Log in again after reactivation
      const reLogin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'cust_act_a', password: 'CustomerPassword!123' },
      });
      assert.equal(reLogin.status, 200);
      custAToken = reLogin.json.accessToken;

      const custNotifsRej = await req(baseUrl, 'GET', '/api/notifications', { token: custAToken });
      const rejNotif = custNotifsRej.json.notifications.find((n) => n.type === 'account_rejected');
      assert.ok(rejNotif, 'Customer should keep account_rejected history alert');
      assert.ok(rejNotif.body.includes('البيانات غير مكتملة'));

      const dlvUnconf = await req(baseUrl, 'GET', `/api/notifications/deliveries/${rejNotif.id}`, {
        token: adminToken,
      });
      assert.equal(dlvUnconf.status, 200);
      assert.ok(
        dlvUnconf.json.deliveries.some((d) => d.channel === 'push_fcm' && d.status === 'skipped_not_configured'),
        `Expected skipped_not_configured delivery log, got ${JSON.stringify(dlvUnconf.json.deliveries)}`
      );

      const actNotif = custNotifsRej.json.notifications.find((n) => n.type === 'account_activated');
      assert.ok(actNotif, 'Customer should receive account_activated alert');
      assert.ok(mockFcm.received.length >= 1, 'Mock FCM server should receive push payload on reactivation');

      const dlvSent = await req(baseUrl, 'GET', `/api/notifications/deliveries/${actNotif.id}`, {
        token: adminToken,
      });
      assert.ok(dlvSent.json.deliveries.some((d) => d.channel === 'push_fcm' && d.status === 'sent'));
    });

    await test(`[${label}] 8 & 9 & 10. Activated customer places order -> admin & customer alerts -> approve/review updates`, async () => {
      const ord = await req(baseUrl, 'POST', '/api/orders', {
        token: custAToken,
        body: {
          items: [{ productId: prodId, unit: 'كرتونة', unitFactor: 1, quantity: 12 }],
          notes: 'طلب بعد التفعيل',
        },
      });
      assert.equal(ord.status, 201, JSON.stringify(ord.json));
      orderId = ord.json.order.id;

      const adminNotifs = await req(baseUrl, 'GET', '/api/notifications', { token: adminToken });
      assert.ok(
        adminNotifs.json.notifications.some((n) => n.type === 'new_customer_order' && n.entityId === orderId),
        'Admin should receive new_customer_order notification'
      );

      const custNotifs = await req(baseUrl, 'GET', '/api/notifications', { token: custAToken });
      assert.ok(
        custNotifs.json.notifications.some((n) => n.type === 'order_received' && n.entityId === orderId),
        'Customer should receive order_received notification'
      );

      // Admin approves order
      const appOrd = await req(baseUrl, 'POST', `/api/orders/${orderId}/approve`, {
        token: adminToken,
        body: { notes: 'تم قبول الطلب' },
      });
      assert.equal(appOrd.status, 200, JSON.stringify(appOrd.json));

      const custNotifsAfter = await req(baseUrl, 'GET', '/api/notifications', { token: custAToken });
      assert.ok(
        custNotifsAfter.json.notifications.some((n) => n.type === 'order_approved' && n.entityId === orderId),
        'Customer should receive order_approved notification'
      );
    });

    await test(`[${label}] 11. Read/read-all persistence & suspended customer revokes active session + blocks login`, async () => {
      const before = await req(baseUrl, 'GET', '/api/notifications', { token: custAToken });
      assert.ok(before.json.unreadCount > 0);
      const oneId = before.json.notifications[0].id;

      const readOne = await req(baseUrl, 'POST', `/api/notifications/${oneId}/read`, { token: custAToken });
      assert.equal(readOne.status, 200);
      assert.equal(readOne.json.notification.isRead, true);

      const readAll = await req(baseUrl, 'POST', '/api/notifications/read-all', { token: custAToken });
      assert.equal(readAll.status, 200);

      const after = await req(baseUrl, 'GET', '/api/notifications', { token: custAToken });
      assert.equal(after.json.unreadCount, 0);

      // Suspend customer B -> existing token revoked immediately (401) & login blocked (403 ACCOUNT_SUSPENDED)
      const susp = await req(baseUrl, 'POST', `/api/customers/${custBId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'suspended', reason: 'مخالفة الشروط' },
      });
      assert.equal(susp.status, 200);

      const apiSusp = await req(baseUrl, 'GET', '/api/products', { token: custBToken });
      assert.equal(apiSusp.status, 401);

      const loginSusp = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'cust_act_b', password: 'CustomerPassword!123' },
      });
      assert.equal(loginSusp.status, 403);
      assert.equal(loginSusp.json.code, 'ACCOUNT_SUSPENDED');
    });

    await test(`[${label}] 12. Real-time SSE isolation for notifications & account_status`, async () => {
      const clientA = { userId: custAUserId, role: 'customer', customerId: custAId };
      const clientB = { userId: custBUserId, role: 'customer', customerId: custBId };
      const clientAdmin = { userId: 'USR-ADMIN-TEST', role: 'admin', customerId: '' };

      const statusEvt = {
        type: 'account_status_changed',
        entity: 'account_status',
        method: 'POST',
        path: '/api/customers/me',
        targetUserId: custAUserId,
        targetCustomerId: custAId,
      };
      const notifEvt = {
        type: 'notification_created',
        entity: 'notifications',
        method: 'POST',
        path: '/api/notifications',
        targetUserId: custAUserId,
        targetCustomerId: custAId,
      };
      const adminNotifEvt = {
        type: 'notification_created',
        entity: 'notifications',
        method: 'POST',
        path: '/api/admin/notifications',
        targetUserId: '',
        targetCustomerId: '',
      };

      assert.equal(shouldDeliverRealtimeEvent(clientA, statusEvt), true, 'Customer A MUST receive own account_status');
      assert.equal(shouldDeliverRealtimeEvent(clientB, statusEvt), false, 'Customer B MUST NOT receive Customer A account_status');
      assert.equal(shouldDeliverRealtimeEvent(clientA, notifEvt), true, 'Customer A MUST receive own notifications');
      assert.equal(shouldDeliverRealtimeEvent(clientB, notifEvt), false, 'Customer B MUST NOT receive Customer A notifications');
      assert.equal(shouldDeliverRealtimeEvent(clientAdmin, adminNotifEvt), true, 'Admin MUST receive admin notification events');
      assert.equal(shouldDeliverRealtimeEvent(clientA, adminNotifEvt), false, 'Customer A MUST NOT receive admin notification events');
    });
  } finally {
    delete process.env.FCM_SERVER_KEY;
    delete process.env.FCM_LEGACY_ENDPOINT;
    await mockFcm.close();
    await new Promise((r) => server.close(r));
  }
}

try {
  // Run JSON mode first
  setInjectedPool(null);
  resetPgModeCache();
  assert.equal(await isPgMode(), false);
  await runModeSuite('JSON Mode');

  // Run PostgreSQL (pg-mem) mode second
  const memPool = createPgMemPool();
  setInjectedPool(memPool);
  await initializeSchema(memPool);
  resetPgModeCache();
  assert.equal(await isPgMode(), true);
  await runModeSuite('PostgreSQL (pg-mem) Mode');

  console.log(`\nALL ${passed} TESTS PASSED SUCCESSFULLY!`);
} finally {
  setInjectedPool(null);
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
