import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-pending-restock-'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.ALLOW_PRIVATE_LAN_BOOTSTRAP = 'false';
process.env.JWT_SECRET = 'test_jwt_secret_for_pending_customer_and_restock_dedup_2026';
for (const pgEnvKey of ['DATABASE_URL', 'PG_CONNECTION_STRING', 'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) {
  delete process.env[pgEnvKey];
}

const { createApiApp } = await import('../app.js');
const { initializeSchema, setInjectedPool, getPool } = await import('../db/postgres.js');
const { resetPgModeCache, isPgMode, CUSTOMER_DEFAULT_PERMISSIONS } = await import('../db/stores/mode.js');
const { readJsonDatabase, readJsonSessions, writeJsonDatabase, writeJsonSessions } = await import('../db/jsonLedger.js');
const { signJwt, sha256Hex } = await import('../utils/crypto.js');
const { ensureInstallationId } = await import('../db/stores/authStore.js');

function createPgMemPool() {
  const mem = newDb({ autoCreateForeignKeyIndices: true });
  const pg = mem.adapters.createPg();
  return new pg.Pool();
}

async function req(baseUrl, method, urlPath, { token = '', body = undefined } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, setCookie: res.headers.getSetCookie?.() || [] };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

async function runSuite(modeLabel, pgPool = null) {
  console.log(`\n=== Pending Customer & Restock Dedup Suite (${modeLabel}) ===`);
  if (pgPool) {
    setInjectedPool(pgPool);
    resetPgModeCache();
    const init = await initializeSchema(pgPool);
    assert.equal(init.success, true, init.error);
    assert.equal(await isPgMode(), true);
  } else {
    setInjectedPool(null);
    resetPgModeCache();
    fs.rmSync(tempDataDir, { recursive: true, force: true });
    fs.mkdirSync(tempDataDir, { recursive: true });
    assert.equal(await isPgMode(), false);
  }

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const boot = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: { fullName: 'مدير النظام', username: 'admin_pr', password: 'AdminPassword!123' },
    });
    assert.equal(boot.status, 201, JSON.stringify(boot.json));
    const adminLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'admin_pr', password: 'AdminPassword!123' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.accessToken;

    const whRes = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
      token: adminToken,
      body: { name: 'مخزن رئيسي', code: 'WH-PR-1', location: 'القاهرة', isDefault: true },
    });
    const whId = whRes.json.warehouse.id;
    const cbRes = await req(baseUrl, 'POST', '/api/admin/cashboxes', {
      token: adminToken,
      body: { name: 'خزينة رئيسية', openingBalance: 50000, isDefault: true },
    });
    const cbId = cbRes.json.cashbox.id;
    const supRes = await req(baseUrl, 'POST', '/api/admin/suppliers', {
      token: adminToken,
      body: { name: 'مورد تجريبي', phone: '01000099901' },
    });
    const supId = supRes.json.supplier.id;
    const prodRes = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        code: 'PRD-PR-1',
        name: 'منتج نفاد وعودة',
        category: 'مقرمشات',
        baseUnit: 'كرتونة',
        purchasePrice: 100,
        sellingPrice: 130,
        retailPrice: 140,
        minStockLevel: 2,
      },
    });
    const prodId = prodRes.json.product.id;

    let custUserId = '';
    let custId = '';
    let custToken = '';
    let custRefresh = '';
    let custBToken = '';

    await test(`[${modeLabel}] 1. Pending customer gets NO tokens, NO cookies, NO active session, preserved perms & 1:1 link`, async () => {
      const reg = await req(baseUrl, 'POST', '/api/auth/register', {
        body: {
          role: 'customer',
          fullName: 'عميل معلق اختبار',
          username: 'pending_cust_1',
          password: 'CustomerPassword!123',
          phone: '01055551111',
          address: 'طنطا',
        },
      });
      assert.equal(reg.status, 201, JSON.stringify(reg.json));
      assert.equal(reg.json.pendingActivation, true);
      assert.equal(reg.json.accountStatus, 'pending_activation');
      assert.equal(reg.json.accessToken, null);
      assert.equal(reg.json.refreshToken, null);
      assert.equal(reg.json.expiresIn, 0);
      assert.equal(
        reg.setCookie.some((c) => /access_token|refresh_token/i.test(c)),
        false,
        'Pending registration must NOT set auth cookies'
      );

      custUserId = reg.json.user.id;
      custId = reg.json.customerProfile.id;

      // Default customer permissions preserved
      for (const [k, v] of Object.entries(CUSTOMER_DEFAULT_PERMISSIONS)) {
        if (v === true) {
          assert.equal(reg.json.user.permissions?.[k], true, `Expected CUSTOMER_DEFAULT_PERMISSIONS.${k}=true`);
        }
      }

      if (pgPool) {
        const uRes = await getPool().query(`SELECT is_active FROM users WHERE id = $1`, [custUserId]);
        assert.equal(uRes.rows[0]?.is_active, false, 'PG users.is_active must be false while pending');
        const sRes = await getPool().query(`SELECT COUNT(*)::int AS cnt FROM user_sessions WHERE user_id = $1`, [custUserId]);
        assert.equal(sRes.rows[0]?.cnt, 0, 'PG user_sessions must have 0 rows for pending customer');
        const cRes = await getPool().query(`SELECT COUNT(*)::int AS cnt FROM customers WHERE user_id = $1`, [custUserId]);
        assert.equal(cRes.rows[0]?.cnt, 1, 'PG must keep strict 1:1 customer link');
      } else {
        const db = readJsonDatabase();
        const u = db.users.find((x) => x.id === custUserId);
        assert.equal(u?.isActive, false, 'JSON user.isActive must be false while pending');
        const sessions = readJsonSessions().filter((s) => s.userId === custUserId);
        assert.equal(sessions.length, 0, 'JSON sessions must have 0 rows for pending customer');
        assert.equal(db.customers.filter((c) => c.userId === custUserId).length, 1, 'JSON must keep strict 1:1 customer link');
      }

      // Direct login blocked before approval & still 0 sessions
      const blockedLogin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'pending_cust_1', password: 'CustomerPassword!123' },
      });
      assert.equal(blockedLogin.status, 403);
      assert.equal(blockedLogin.json.code, 'ACCOUNT_PENDING_ACTIVATION');
      assert.equal(Boolean(blockedLogin.json.accessToken), false);

      // Admin receives customer_registered in /api/notifications, NOT /api/admin/notifications
      const staffNotifs = await req(baseUrl, 'GET', '/api/notifications', { token: adminToken });
      assert.equal(staffNotifs.status, 200);
      assert.ok(
        (staffNotifs.json.notifications || []).some((n) => n.type === 'customer_registered' && n.entityId === custId),
        'customer_registered must appear in /api/notifications'
      );
      const adminNotifs = await req(baseUrl, 'GET', '/api/admin/notifications', { token: adminToken });
      assert.equal(adminNotifs.status, 200);
      assert.equal(
        (adminNotifs.json.notifications || []).filter((n) => n.type === 'customer_registered').length,
        0,
        'customer_registered must NOT pollute /api/admin/notifications'
      );
    });

    await test(`[${modeLabel}] 2. Legacy pending row with is_active=true + stale session is still blocked on login, refresh, and API`, async () => {
      const iid = await ensureInstallationId();
      const staleSid = `SES-STALE-${modeLabel.replace(/[^A-Z]/g, '')}`;
      const staleRefresh = `rft_stale_${Date.now()}`;
      const staleHash = sha256Hex(staleRefresh);
      const expiresAt = new Date(Date.now() + 86400_000).toISOString();

      if (pgPool) {
        await getPool().query(`UPDATE users SET is_active = TRUE WHERE id = $1`, [custUserId]);
        await getPool().query(
          `INSERT INTO user_sessions (id, user_id, refresh_token_hash, device_info, ip_address, expires_at, created_at)
           VALUES ($1, $2, $3, 'legacy', '127.0.0.1', $4, NOW())`,
          [staleSid, custUserId, staleHash, expiresAt]
        );
      } else {
        const db = readJsonDatabase();
        const u = db.users.find((x) => x.id === custUserId);
        u.isActive = true;
        writeJsonDatabase(db);
        const sessions = readJsonSessions();
        sessions.push({
          id: staleSid,
          userId: custUserId,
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

      const staleAccess = signJwt({ sub: custUserId, role: 'customer', sid: staleSid, iid, cid: custId }, 900);
      const blockedApi = await req(baseUrl, 'GET', '/api/products', { token: staleAccess });
      assert.equal(blockedApi.status, 401, 'Stale session for pending customer must be rejected on protected API');

      const blockedRefresh = await req(baseUrl, 'POST', '/api/auth/refresh', {
        body: { refreshToken: staleRefresh },
      });
      assert.equal(blockedRefresh.status, 403, 'Refresh for pending customer must be blocked');
      assert.equal(blockedRefresh.json.code, 'ACCOUNT_PENDING_ACTIVATION');

      const blockedLogin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'pending_cust_1', password: 'CustomerPassword!123' },
      });
      assert.equal(blockedLogin.status, 403);
      assert.equal(blockedLogin.json.code, 'ACCOUNT_PENDING_ACTIVATION');
    });

    await test(`[${modeLabel}] 3. Admin approval enables login, refresh, API; moving back to rejected revokes active sessions`, async () => {
      const act = await req(baseUrl, 'POST', `/api/customers/${custId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: 100, activationNotes: 'معتمد' },
      });
      assert.equal(act.status, 200);

      const okLogin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'pending_cust_1', password: 'CustomerPassword!123' },
      });
      assert.equal(okLogin.status, 200, JSON.stringify(okLogin.json));
      custToken = okLogin.json.accessToken;
      custRefresh = okLogin.json.refreshToken;
      assert.ok(custToken && custRefresh);

      const prods = await req(baseUrl, 'GET', '/api/products', { token: custToken });
      assert.equal(prods.status, 200);

      const ref = await req(baseUrl, 'POST', '/api/auth/refresh', { body: { refreshToken: custRefresh } });
      assert.equal(ref.status, 200);
      custToken = ref.json.accessToken;

      // Rejecting revokes active session immediately
      const rej = await req(baseUrl, 'POST', `/api/customers/${custId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'rejected', rejectionReason: 'اختبار إيقاف' },
      });
      assert.equal(rej.status, 200);
      const afterRej = await req(baseUrl, 'GET', '/api/products', { token: custToken });
      assert.equal(afterRej.status, 401);

      // Re-activate for restock cycle test
      assert.equal(
        (
          await req(baseUrl, 'POST', `/api/customers/${custId}/account-status`, {
            token: adminToken,
            body: { accountStatus: 'active', minOrderAmount: 100 },
          })
        ).status,
        200
      );
      custToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'pending_cust_1', password: 'CustomerPassword!123' },
        })
      ).json.accessToken;

      // Register & activate a non-subscribed second customer
      const regB = await req(baseUrl, 'POST', '/api/auth/register', {
        body: {
          role: 'customer',
          fullName: 'عميل غير مشترك',
          username: 'unsub_cust_2',
          password: 'CustomerPassword!123',
          phone: '01055552222',
        },
      });
      await req(baseUrl, 'POST', `/api/customers/${regB.json.customerProfile.id}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: 100 },
      });
      custBToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'unsub_cust_2', password: 'CustomerPassword!123' },
        })
      ).json.accessToken;
    });

    await test(`[${modeLabel}] 4. Back-in-stock dedup on confirm/retry/extra restock + fresh notification on new out-of-stock cycle`, async () => {
      // Customer A subscribes to availability alert; Customer B does NOT
      const sub1 = await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
        token: custToken,
        body: { productId: prodId, requestedQty: 3 },
      });
      assert.equal(sub1.status, 201);
      const reqId1 = sub1.json.request.id;

      // Draft purchase -> confirm -> exactly 1 notification
      const pur1 = (
        await req(baseUrl, 'POST', '/api/invoices/purchase', {
          token: adminToken,
          body: {
            supplierId: supId,
            warehouseId: whId,
            cashboxId: cbId,
            status: 'draft',
            paymentType: 'credit',
            paidAmount: 0,
            items: [{ productId: prodId, productName: 'منتج نفاد وعودة', unit: 'كرتونة', unitFactor: 1, quantity: 10, unitPrice: 100 }],
          },
        })
      ).json.invoice;
      assert.equal((await req(baseUrl, 'POST', `/api/invoices/${pur1.id}/confirm`, { token: adminToken })).status, 200);
      // Retry confirm -> 409, no duplicate
      assert.equal((await req(baseUrl, 'POST', `/api/invoices/${pur1.id}/confirm`, { token: adminToken })).status, 409);

      let adminNotifs = (await req(baseUrl, 'GET', '/api/admin/notifications', { token: adminToken })).json;
      assert.equal(adminNotifs.unreadCount, 1, 'Expected exactly 1 unread admin notification after first restock');
      const firstNotifId = adminNotifs.notifications[0].id;

      // Extra restock while still back_in_stock -> still 1 notification
      await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        body: {
          supplierId: supId,
          warehouseId: whId,
          cashboxId: cbId,
          status: 'confirmed',
          paymentType: 'credit',
          paidAmount: 0,
          items: [{ productId: prodId, productName: 'منتج نفاد وعودة', unit: 'كرتونة', unitFactor: 1, quantity: 5, unitPrice: 100 }],
        },
      });
      adminNotifs = (await req(baseUrl, 'GET', '/api/admin/notifications', { token: adminToken })).json;
      assert.equal(adminNotifs.notifications.filter((n) => n.entityId === prodId).length, 1);

      // Cycle 2: close old request, drop stock to 0, subscribe again, restock again
      await req(baseUrl, 'PATCH', `/api/storefront/admin/availability-requests/${reqId1}/status`, {
        token: adminToken,
        body: { status: 'closed', notes: 'تم إغلاق الدورة الأولى' },
      });
      const dropRes = await req(baseUrl, 'POST', '/api/inventory/adjust', {
        token: adminToken,
        body: { productId: prodId, warehouseId: whId, newQuantity: 0, reason: 'نفاد لدورة ثانية' },
      });
      assert.equal(dropRes.status, 200);

      const sub2 = await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
        token: custToken,
        body: { productId: prodId, requestedQty: 4 },
      });
      assert.equal(sub2.status, 201);

      const pur2 = await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        body: {
          supplierId: supId,
          warehouseId: whId,
          cashboxId: cbId,
          status: 'confirmed',
          paymentType: 'credit',
          paidAmount: 0,
          items: [{ productId: prodId, productName: 'منتج نفاد وعودة', unit: 'كرتونة', unitFactor: 1, quantity: 8, unitPrice: 100 }],
        },
      });
      assert.equal(pur2.status, 201);

      adminNotifs = (await req(baseUrl, 'GET', '/api/admin/notifications', { token: adminToken })).json;
      const prodNotifs = adminNotifs.notifications.filter((n) => n.type === 'product_back_in_stock' && n.entityId === prodId);
      assert.equal(prodNotifs.length, 2, 'New out-of-stock -> restock cycle must emit a fresh notification while keeping old one');
      assert.ok(prodNotifs.some((n) => n.id === firstNotifId), 'Old notification must never be deleted');

      // Only subscribed customer A sees the restock alert; unsubscribed customer B sees 0
      const mobA = (await req(baseUrl, 'GET', '/api/mobile/notifications', { token: custToken })).json;
      const mobB = (await req(baseUrl, 'GET', '/api/mobile/notifications', { token: custBToken })).json;
      assert.ok((mobA.notifications || []).some((n) => n.type === 'product_back_in_stock'));
      assert.equal((mobB.notifications || []).some((n) => n.type === 'product_back_in_stock'), false);
    });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

try {
  await runSuite('JSON_LEDGER');
  await runSuite('POSTGRES_PG_MEM', createPgMemPool());
  console.log(`\nALL PENDING CUSTOMER & RESTOCK DEDUP TESTS PASSED (${passed}/8)!\n`);
} finally {
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
