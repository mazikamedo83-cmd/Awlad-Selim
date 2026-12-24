import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_min_order_modes_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'min_order_modes_comprehensive_test_secret_2026';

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
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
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

async function req(baseUrl, method, urlPath, { token, body } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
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

async function runSuite(label) {
  console.log(`\n=== ${label} ===`);
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Bootstrap admin
    const boot = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: { fullName: 'مدير النظام', username: 'mom_admin', password: 'StrongPassword!2026' },
    });
    assert.ok([200, 201].includes(boot.status));
    const adminToken = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'mom_admin', password: 'StrongPassword!2026' },
      })
    ).json.accessToken;

    const bootData = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const whId = bootData.warehouses[0].id;
    const cashboxId = bootData.cashboxes[0].id;

    await req(baseUrl, 'PUT', '/api/admin/settings', {
      token: adminToken,
      body: { mobileConfig: { allowCustomerPriceView: true, enableCustomerApp: true } },
    });

    // Rep user (must get 403 on all min-order admin routes)
    await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'مندوب',
        username: 'mom_rep',
        password: 'StrongPassword!2026',
        role: 'representative',
        permissions: { canManageSettings: true },
      },
    });
    const repToken = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'mom_rep', password: 'StrongPassword!2026' },
      })
    ).json.accessToken;

    // Product priced at 100 EGP/unit
    const prodRes = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        code: `MOM-P-${Date.now()}`,
        name: 'صنف 100 جنيه',
        category: 'عام',
        baseUnit: 'قطعة',
        purchasePrice: 60,
        sellingPrice: 100,
        wholesaleSellingPrice: 100,
        retailSellingPrice: 100,
        stockPerWarehouse: { [whId]: 5000 },
        status: 'active',
      },
    });
    assert.equal(prodRes.status, 201, JSON.stringify(prodRes.json));
    const p1 = prodRes.json.product;

    async function createCust(code, name, phone, username) {
      const cRes = await req(baseUrl, 'POST', '/api/customers', {
        token: adminToken,
        body: {
          code,
          name,
          phone,
          address: 'القاهرة',
          defaultSaleChannel: 'wholesale',
          openingBalance: 100,
          currentBalance: 100,
        },
      });
      assert.equal(cRes.status, 201, JSON.stringify(cRes.json));
      const customer = cRes.json.customer;
      const link = await req(baseUrl, 'POST', `/api/customers/${customer.id}/link-user`, {
        token: adminToken,
        body: { createUser: { username, password: 'CustPassword!2026' } },
      });
      assert.ok([200, 201].includes(link.status), JSON.stringify(link.json));
      const login = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username, password: 'CustPassword!2026' },
      });
      assert.equal(login.status, 200);
      return { customer, token: login.json.accessToken };
    }

    const cA = await createCust('MOMA', 'عميل أ', '01011110001', 'mom_ca');
    const cB = await createCust('MOMB', 'عميل ب', '01011110002', 'mom_cb');
    const cC = await createCust('MOMC', 'عميل ج', '01011110003', 'mom_cc');

    await test(`[${label}] 1. Mode "all" (default): enforces 1500 EGP on all customers`, async () => {
      const admin = await req(baseUrl, 'GET', '/api/storefront/admin/min-order', { token: adminToken });
      assert.equal(admin.status, 200);
      assert.equal(admin.json.isEnabled, true);
      assert.equal(admin.json.scopeMode, 'all');
      assert.equal(admin.json.defaultMinOrderAmount, 1500);

      // Below minimum (500 EGP) -> rejected
      const rFail = await req(baseUrl, 'POST', '/api/orders', {
        token: cA.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 5 }] },
      });
      assert.equal(rFail.status, 400);
      assert.equal(rFail.json.code, 'MIN_ORDER_NOT_MET');
      assert.equal(rFail.json.details.remainingAmount, 1000);

      // Exact minimum (1500 EGP) -> accepted
      const rOk = await req(baseUrl, 'POST', '/api/orders', {
        token: cA.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 15 }] },
      });
      assert.equal(rOk.status, 201, JSON.stringify(rOk.json));
    });

    await test(`[${label}] 2. Disabling system allows orders below minimum for everyone; re-enabling enforces again`, async () => {
      const off = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
        token: adminToken,
        body: { isEnabled: false },
      });
      assert.equal(off.status, 200, JSON.stringify(off.json));
      assert.equal(off.json.isEnabled, false);

      const pol = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: cA.token });
      assert.equal(pol.json.policy.applies, false);
      assert.equal(pol.json.policy.isEnabled, false);

      // Small order (200 EGP) allowed while disabled
      const rAllow = await req(baseUrl, 'POST', '/api/orders', {
        token: cA.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 2 }] },
      });
      assert.equal(rAllow.status, 201, JSON.stringify(rAllow.json));

      // Re-enable
      const on = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
        token: adminToken,
        body: { isEnabled: true },
      });
      assert.equal(on.status, 200);
      assert.equal(on.json.isEnabled, true);

      const rBlock = await req(baseUrl, 'POST', '/api/orders', {
        token: cA.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 2 }] },
      });
      assert.equal(rBlock.status, 400);
      assert.equal(rBlock.json.code, 'MIN_ORDER_NOT_MET');
    });

    await test(`[${label}] 3. Mode "selected_only": enforces only on selected customers`, async () => {
      const modeRes = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
        token: adminToken,
        body: { scopeMode: 'selected_only' },
      });
      assert.equal(modeRes.status, 200);
      assert.equal(modeRes.json.scopeMode, 'selected_only');

      // Select only cA and cB via bulk-flags
      const sel = await req(baseUrl, 'POST', '/api/storefront/admin/min-order/customers/bulk-flags', {
        token: adminToken,
        body: { customerIds: [cA.customer.id, cB.customer.id], isTargeted: true },
      });
      assert.equal(sel.status, 200, JSON.stringify(sel.json));
      assert.equal(sel.json.updatedCount, 2);

      // cA (selected) blocked below 1500
      const rA = await req(baseUrl, 'POST', '/api/orders', {
        token: cA.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 3 }] },
      });
      assert.equal(rA.status, 400);
      assert.equal(rA.json.code, 'MIN_ORDER_NOT_MET');

      // cC (NOT selected) allowed below 1500
      const polC = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: cC.token });
      assert.equal(polC.json.policy.applies, false);
      assert.equal(polC.json.policy.reason, 'not_in_selected_scope');
      const rC = await req(baseUrl, 'POST', '/api/orders', {
        token: cC.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 3 }] },
      });
      assert.equal(rC.status, 201, JSON.stringify(rC.json));
    });

    await test(`[${label}] 4. Mode "all_except_excluded": enforces on all except exempted customers`, async () => {
      await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
        token: adminToken,
        body: { scopeMode: 'all_except_excluded' },
      });

      // Exempt cB individually
      const ex = await req(baseUrl, 'PUT', `/api/storefront/admin/min-order/customers/${cB.customer.id}/flags`, {
        token: adminToken,
        body: { isExempt: true, notes: 'عميل مستثنى' },
      });
      assert.equal(ex.status, 200, JSON.stringify(ex.json));

      // cB (exempt) orders 200 EGP -> accepted
      const polB = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: cB.token });
      assert.equal(polB.json.policy.applies, false);
      assert.equal(polB.json.policy.isExempt, true);
      const rB = await req(baseUrl, 'POST', '/api/orders', {
        token: cB.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 2 }] },
      });
      assert.equal(rB.status, 201, JSON.stringify(rB.json));

      // cC (NOT exempt) orders 200 EGP -> rejected
      const rC = await req(baseUrl, 'POST', '/api/orders', {
        token: cC.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 2 }] },
      });
      assert.equal(rC.status, 400);
      assert.equal(rC.json.code, 'MIN_ORDER_NOT_MET');
    });

    await test(`[${label}] 5. Custom limit per customer & modifying global limit after saving`, async () => {
      // Custom 2500 EGP for cA
      const setA = await req(baseUrl, 'PUT', `/api/storefront/admin/min-order/customers/${cA.customer.id}`, {
        token: adminToken,
        body: { minOrderAmount: 2500, notes: 'حد خاص لعميل أ' },
      });
      assert.equal(setA.status, 200, JSON.stringify(setA.json));

      // Change global limit to 900 EGP
      const updGlobal = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
        token: adminToken,
        body: { defaultMinOrderAmount: 900 },
      });
      assert.equal(updGlobal.status, 200);
      assert.equal(updGlobal.json.defaultMinOrderAmount, 900);

      // cC now follows new 900 EGP limit
      const rC800 = await req(baseUrl, 'POST', '/api/orders', {
        token: cC.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 8 }] },
      });
      assert.equal(rC800.status, 400);
      assert.equal(rC800.json.details.minOrderAmount, 900);
      assert.equal(rC800.json.details.remainingAmount, 100);

      const rC900 = await req(baseUrl, 'POST', '/api/orders', {
        token: cC.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 9 }] },
      });
      assert.equal(rC900.status, 201, JSON.stringify(rC900.json));

      // cA still enforces custom 2500 EGP
      const rA2000 = await req(baseUrl, 'POST', '/api/orders', {
        token: cA.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 20 }] },
      });
      assert.equal(rA2000.status, 400);
      assert.equal(rA2000.json.details.minOrderAmount, 2500);
      assert.equal(rA2000.json.details.remainingAmount, 500);

      const rA2500 = await req(baseUrl, 'POST', '/api/orders', {
        token: cA.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 25 }] },
      });
      assert.equal(rA2500.status, 201, JSON.stringify(rA2500.json));

      // cB remains exempt
      const polB = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: cB.token });
      assert.equal(polB.json.policy.applies, false);
      assert.equal(polB.json.policy.isExempt, true);
    });

    await test(`[${label}] 6. API bypass impossible, RBAC enforced, sync/pull includes minOrderPolicy, SSE isolated`, async () => {
      // Forged bypass fields ignored
      const bypass = await req(baseUrl, 'POST', '/api/orders', {
        token: cA.token,
        body: {
          items: [{ productId: p1.id, unit: 'قطعة', quantity: 1, unitPrice: 99999 }],
          grandTotal: 99999,
          minOrderAmount: 0,
          isExempt: true,
          isEnabled: false,
        },
      });
      assert.equal(bypass.status, 400);
      assert.equal(bypass.json.code, 'MIN_ORDER_NOT_MET');
      assert.equal(bypass.json.details.currentOrderTotal, 100);
      assert.equal(bypass.json.details.minOrderAmount, 2500);

      // Customer & rep blocked on new admin flag endpoints
      for (const tok of [cA.token, repToken]) {
        const f1 = await req(baseUrl, 'PUT', `/api/storefront/admin/min-order/customers/${cA.customer.id}/flags`, {
          token: tok,
          body: { isExempt: true },
        });
        assert.equal(f1.status, 403);
        const f2 = await req(baseUrl, 'POST', '/api/storefront/admin/min-order/customers/bulk-flags', {
          token: tok,
          body: { customerIds: [cA.customer.id], isExempt: true },
        });
        assert.equal(f2.status, 403);
      }

      // Customer GET /api/sync/pull includes live minOrderPolicy
      const pull = await req(baseUrl, 'GET', '/api/sync/pull', { token: cA.token });
      assert.equal(pull.status, 200);
      assert.equal(pull.json.minOrderPolicy?.effectiveMinAmount, 2500);
      assert.equal(pull.json.minOrderPolicy?.applies, true);

      // SSE event isolation for min_order_settings
      const clientA = { role: 'customer', customerId: cA.customer.id, userId: 'uA', closed: false, tokenExpMs: Date.now() + 60000 };
      const clientB = { role: 'customer', customerId: cB.customer.id, userId: 'uB', closed: false, tokenExpMs: Date.now() + 60000 };
      assert.equal(
        shouldDeliverRealtimeEvent(clientA, { entity: 'min_order_settings', path: '/api/storefront/admin/min-order/customers/x/flags', targetCustomerId: cA.customer.id }),
        true
      );
      assert.equal(
        shouldDeliverRealtimeEvent(clientB, { entity: 'min_order_settings', path: '/api/storefront/admin/min-order/customers/x/flags', targetCustomerId: cA.customer.id }),
        false
      );
      assert.equal(
        shouldDeliverRealtimeEvent(clientB, { entity: 'min_order_settings', path: '/api/storefront/admin/min-order/global' }),
        true
      );

      // Confirmed sales invoice below customer's explicit custom minimum (2500 EGP) MUST be rejected per Master Prompt Section 7
      const invBlocked = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          type: 'sales',
          date: '2026-12-22',
          warehouseId: whId,
          customerId: cA.customer.id,
          paymentType: 'credit',
          cashboxId,
          items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 100 }],
        },
      });
      assert.equal(invBlocked.status, 400, JSON.stringify(invBlocked.json));
      assert.equal(invBlocked.json.code, 'MIN_ORDER_NOT_MET');
      assert.equal(invBlocked.json.details.minOrderAmount, 2500);
      assert.equal(invBlocked.json.details.remainingAmount, 2400);
    });

    await test(`[${label}] 7. Invalid scopeMode rejected & audit log records new actions`, async () => {
      const bad = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
        token: adminToken,
        body: { scopeMode: 'invalid_mode' },
      });
      assert.equal(bad.status, 400);
      assert.equal(bad.json.code, 'INVALID_SCOPE_MODE');

      const admin = await req(baseUrl, 'GET', '/api/storefront/admin/min-order', { token: adminToken });
      const actions = new Set((admin.json.auditLogs || []).map((l) => l.action));
      assert.ok(actions.has('set_enabled'), 'Expected set_enabled in audit logs');
      assert.ok(actions.has('set_scope_mode'), 'Expected set_scope_mode in audit logs');
      assert.ok(actions.has('bulk_targeted'), 'Expected bulk_targeted in audit logs');
      assert.ok(actions.has('set_exempt'), 'Expected set_exempt in audit logs');
      assert.ok(actions.has('set_override'), 'Expected set_override in audit logs');
      assert.ok(actions.has('set_global'), 'Expected set_global in audit logs');
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

try {
  // JSON mode
  setInjectedPool(null);
  resetPgModeCache();
  await runSuite('JSON Mode');

  // PostgreSQL (pg-mem) mode
  const memPool = createPgMemPool();
  const initRes = await initializeSchema(memPool);
  assert.equal(initRes.success, true, initRes.error || 'PG schema init failed');
  setInjectedPool(memPool);
  resetPgModeCache();
  await runSuite('PostgreSQL (pg-mem) Mode');

  console.log(`\nALL ${passed} MIN ORDER MODES COMPREHENSIVE TESTS PASSED.`);
} finally {
  setInjectedPool(null);
  resetPgModeCache();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
