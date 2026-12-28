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

    await test(`[${label}] 1. Default policy is customer-only with no global threshold`, async () => {
      const admin = await req(baseUrl, 'GET', '/api/storefront/admin/min-order', { token: adminToken });
      assert.equal(admin.status, 200);
      assert.equal(Number(admin.json.defaultMinOrderAmount), 0);
      assert.equal(admin.json.isEnabled, true);
      assert.equal(admin.json.scopeMode, 'selected_only');

      const duplicateCustomer = await req(baseUrl, 'POST', '/api/customers', {
        token: adminToken,
        body: { code: 'MOM-DUP-PHONE', name: 'عميل برقم مكرر', phone: '01011110001', address: 'القاهرة' },
      });
      assert.equal(duplicateCustomer.status, 409);
      assert.equal(duplicateCustomer.json.code, 'DUPLICATE_CUSTOMER_PHONE');
      const invalidCustomerPhone = await req(baseUrl, 'POST', '/api/customers', {
        token: adminToken,
        body: { code: 'MOM-BAD-PHONE', name: 'عميل برقم غير صالح', phone: '0101111000', address: 'القاهرة' },
      });
      assert.equal(invalidCustomerPhone.status, 400);
      assert.equal(invalidCustomerPhone.json.code, 'INVALID_PHONE_FORMAT');

      const firstPhoneUser = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: { fullName: 'مستخدم برقم فريد', username: 'mom_phone_unique_1', password: 'StrongPassword!2026', role: 'sales', phone: '01011110009' },
      });
      assert.ok([200, 201].includes(firstPhoneUser.status), JSON.stringify(firstPhoneUser.json));
      const duplicatePhoneUser = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: { fullName: 'مستخدم برقم مكرر', username: 'mom_phone_unique_2', password: 'StrongPassword!2026', role: 'representative', phone: '+20 101 111 0009' },
      });
      assert.equal(duplicatePhoneUser.status, 409);
      assert.equal(duplicatePhoneUser.json.code, 'DUPLICATE_PHONE');
      const invalidUserPhone = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: { fullName: 'مستخدم برقم غير صالح', username: 'mom_phone_bad', password: 'StrongPassword!2026', role: 'sales', phone: '0101111000' },
      });
      assert.equal(invalidUserPhone.status, 400);
      assert.equal(invalidUserPhone.json.code, 'INVALID_PHONE_FORMAT');

      const policyA = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: cA.token });
      assert.equal(policyA.status, 200);
      assert.equal(policyA.json.policy.applies, false);
      assert.equal(policyA.json.policy.effectiveMinAmount, 0);

      const smallOrder = await req(baseUrl, 'POST', '/api/orders', {
        token: cA.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 2 }] },
      });
      assert.equal(smallOrder.status, 201, JSON.stringify(smallOrder.json));
    });

    await test(`[${label}] 2. Explicit customer override applies only to its customer and is preserved`, async () => {
      const setA = await req(baseUrl, 'PUT', `/api/storefront/admin/min-order/customers/${cA.customer.id}`, {
        token: adminToken,
        body: { minOrderAmount: 1500, notes: 'حد خاص لعميل أ' },
      });
      assert.equal(setA.status, 200, JSON.stringify(setA.json));

      const policyA = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: cA.token });
      assert.equal(policyA.json.policy.applies, true);
      assert.equal(policyA.json.policy.effectiveMinAmount, 1500);
      assert.equal(policyA.json.policy.source, 'customer_override');

      const blocked = await req(baseUrl, 'POST', '/api/orders', {
        token: cA.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 5 }] },
      });
      assert.equal(blocked.status, 400);
      assert.equal(blocked.json.code, 'MIN_ORDER_NOT_MET');
      assert.equal(blocked.json.details.remainingAmount, 1000);

      const allowed = await req(baseUrl, 'POST', '/api/orders', {
        token: cA.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 15 }] },
      });
      assert.equal(allowed.status, 201, JSON.stringify(allowed.json));

      const policyB = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: cB.token });
      assert.equal(policyB.json.policy.applies, false);
      assert.equal(policyB.json.policy.effectiveMinAmount, 0);
      const smallB = await req(baseUrl, 'POST', '/api/orders', {
        token: cB.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 2 }] },
      });
      assert.equal(smallB.status, 201, JSON.stringify(smallB.json));
    });

    await test(`[${label}] 3. Sales invoice minimum is checked against net total after manual discount`, async () => {
      const belowNet = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          type: 'sales',
          date: '2026-12-22',
          warehouseId: whId,
          customerId: cA.customer.id,
          paymentType: 'credit',
          cashboxId,
          paidAmount: 0,
          discountTotal: 200,
          items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 16, unitPrice: 100 }],
        },
      });
      assert.equal(belowNet.status, 400, JSON.stringify(belowNet.json));
      assert.equal(belowNet.json.code, 'MIN_ORDER_NOT_MET');
      assert.equal(belowNet.json.details.currentOrderTotal, 1400);
      assert.equal(belowNet.json.details.minOrderAmount, 1500);
      assert.equal(belowNet.json.details.remainingAmount, 100);

      const exactNet = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          type: 'sales',
          date: '2026-12-22',
          warehouseId: whId,
          customerId: cA.customer.id,
          paymentType: 'credit',
          cashboxId,
          paidAmount: 0,
          discountTotal: 100,
          items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 16, unitPrice: 100 }],
        },
      });
      assert.ok([200, 201].includes(exactNet.status), JSON.stringify(exactNet.json));
    });

    await test(`[${label}] 4. Exemption, permissions, sync visibility, and customer-isolated realtime updates`, async () => {
      const ex = await req(baseUrl, 'PUT', `/api/storefront/admin/min-order/customers/${cA.customer.id}/flags`, {
        token: adminToken,
        body: { isExempt: true, notes: 'عميل مستثنى' },
      });
      assert.equal(ex.status, 200, JSON.stringify(ex.json));
      const policyA = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: cA.token });
      assert.equal(policyA.json.policy.applies, false);
      assert.equal(policyA.json.policy.isExempt, true);

      const allowedSmall = await req(baseUrl, 'POST', '/api/orders', {
        token: cA.token,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 1 }] },
      });
      assert.equal(allowedSmall.status, 201, JSON.stringify(allowedSmall.json));

      for (const token of [cA.token, repToken]) {
        const forbidden = await req(baseUrl, 'PUT', `/api/storefront/admin/min-order/customers/${cA.customer.id}`, {
          token,
          body: { minOrderAmount: 2500 },
        });
        assert.equal(forbidden.status, 403);
      }

      const pull = await req(baseUrl, 'GET', '/api/sync/pull', { token: cA.token });
      assert.equal(pull.status, 200);
      assert.equal(pull.json.minOrderPolicy?.isExempt, true);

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
    });

    await test(`[${label}] 5. Global minimum policy cannot be re-enabled or changed`, async () => {
      const amount = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
        token: adminToken,
        body: { defaultMinOrderAmount: 900 },
      });
      assert.equal(amount.status, 400);
      assert.equal(amount.json.code, 'GLOBAL_MIN_ORDER_DISABLED');

      const disable = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
        token: adminToken,
        body: { isEnabled: false },
      });
      assert.equal(disable.status, 400);
      assert.equal(disable.json.code, 'CUSTOMER_ONLY_MIN_ORDER_POLICY');

      const broadScope = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
        token: adminToken,
        body: { scopeMode: 'all' },
      });
      assert.equal(broadScope.status, 400);
      assert.equal(broadScope.json.code, 'CUSTOMER_ONLY_MIN_ORDER_POLICY');

      const admin = await req(baseUrl, 'GET', '/api/storefront/admin/min-order', { token: adminToken });
      assert.equal(Number(admin.json.defaultMinOrderAmount), 0);
      assert.equal(admin.json.isEnabled, true);
      assert.equal(admin.json.scopeMode, 'selected_only');
      const actions = new Set((admin.json.auditLogs || []).map((entry) => entry.action));
      assert.ok(actions.has('set_override'));
      assert.ok(actions.has('set_exempt'));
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
