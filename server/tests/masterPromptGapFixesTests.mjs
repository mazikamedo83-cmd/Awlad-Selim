import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newDb } from 'pg-mem';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_mp_gap_'));
process.env.AWLAD_DATA_DIR = tempRoot;
process.env.JWT_SECRET = 'test-secret-master-prompt-gap-fixes-1234567890';
process.env.NODE_ENV = 'test';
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
const { ensureInstallationId } = await import('../db/stores/authStore.js');

function listen(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function req(baseUrl, method, urlPath, { token, body, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

function createPgMemPool() {
  const mem = newDb({ autoCreateForeignKeyIndices: true });
  const pg = mem.adapters.createPg();
  return new pg.Pool();
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

async function runSuite(mode) {
  const label = mode === 'pg' ? 'POSTGRES_PG_MEM' : 'JSON_LEDGER';
  console.log(`\n=== Master Prompt Gap Fixes Suite (${label}) ===`);
  const tmpDir = fs.mkdtempSync(path.join(tempRoot, `run_${mode}_`));
  process.env.AWLAD_DATA_DIR = tmpDir;

  let server;
  let pool = null;
  try {
    if (mode === 'pg') {
      pool = createPgMemPool();
      setInjectedPool(pool);
      resetPgModeCache();
      await initializeSchema();
      await ensureInstallationId().catch(() => {});
    } else {
      setInjectedPool(null);
      resetPgModeCache();
      await ensureInstallationId().catch(() => {});
    }

    const app = createApiApp();
    const started = await listen(app);
    server = started.server;
    const baseUrl = started.baseUrl;

    // 1. Bootstrap admin
    const boot = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: {
        username: 'mp_admin',
        password: 'AdminPassword!123',
        fullName: 'مدير النظام الرئيسي',
      },
    });
    assert.equal(boot.status, 201, JSON.stringify(boot.json));
    const adminToken = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'mp_admin', password: 'AdminPassword!123' },
      })
    ).json.accessToken;
    assert.ok(adminToken);

    // Register two pending customers
    const regA = await req(baseUrl, 'POST', '/api/auth/register', {
      body: {
        role: 'customer',
        username: 'cust_min_a',
        password: 'CustomerPassword!123',
        fullName: 'محل النور',
        phone: '01011112222',
        shopName: 'سوبر ماركت النور',
        address: 'شارع الجمهورية',
      },
    });
    assert.equal(regA.status, 201, JSON.stringify(regA.json));
    const custAId = regA.json.customerProfile.id;

    const regB = await req(baseUrl, 'POST', '/api/auth/register', {
      body: {
        role: 'customer',
        username: 'cust_min_b',
        password: 'CustomerPassword!123',
        fullName: 'محل الهدى',
        phone: '01033334444',
        shopName: 'سوبر ماركت الهدى',
        address: 'شارع النصر',
      },
    });
    assert.equal(regB.status, 201, JSON.stringify(regB.json));
    const custBId = regB.json.customerProfile.id;

    await test(`[${label}] 1. Reject activation without mandatory minOrderAmount or <= 0`, async () => {
      const noMin = await req(baseUrl, 'POST', `/api/customers/${custAId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active' },
      });
      assert.equal(noMin.status, 400, JSON.stringify(noMin.json));
      assert.equal(noMin.json.code, 'MIN_ORDER_REQUIRED_FOR_ACTIVATION');

      const zeroMin = await req(baseUrl, 'POST', `/api/customers/${custAId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: 0 },
      });
      assert.equal(zeroMin.status, 400, JSON.stringify(zeroMin.json));
      assert.equal(zeroMin.json.code, 'MIN_ORDER_REQUIRED_FOR_ACTIVATION');

      const negMin = await req(baseUrl, 'POST', `/api/customers/${custAId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: -50 },
      });
      assert.equal(negMin.status, 400, JSON.stringify(negMin.json));
      assert.equal(negMin.json.code, 'MIN_ORDER_REQUIRED_FOR_ACTIVATION');
    });

    await test(`[${label}] 2. Independent mandatory minimums saved per customer on activation`, async () => {
      const actA = await req(baseUrl, 'POST', `/api/customers/${custAId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: 1000, notes: 'حد أ = 1000' },
      });
      assert.equal(actA.status, 200, JSON.stringify(actA.json));
      assert.equal(actA.json.customer.minOrderAmount, 1000);
      assert.equal(actA.json.minOrderPolicy?.effectiveMinAmount, 1000);

      const actB = await req(baseUrl, 'POST', `/api/customers/${custBId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: 2000, notes: 'حد ب = 2000' },
      });
      assert.equal(actB.status, 200, JSON.stringify(actB.json));
      assert.equal(actB.json.customer.minOrderAmount, 2000);
      assert.equal(actB.json.minOrderPolicy?.effectiveMinAmount, 2000);

      const reqs = await req(baseUrl, 'GET', '/api/customers/activation-requests?status=active', { token: adminToken });
      assert.equal(reqs.status, 200);
      const rowA = reqs.json.requests.find((r) => r.id === custAId);
      const rowB = reqs.json.requests.find((r) => r.id === custBId);
      assert.equal(rowA?.minOrderAmount, 1000);
      assert.equal(rowB?.minOrderAmount, 2000);

      // Suspend & reactivate without passing minOrderAmount keeps saved 1000
      const suspA = await req(baseUrl, 'POST', `/api/customers/${custAId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'suspended', reason: 'مراجعة مؤقتة' },
      });
      assert.equal(suspA.status, 200);
      const reactA = await req(baseUrl, 'POST', `/api/customers/${custAId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active' },
      });
      assert.equal(reactA.status, 200);
      assert.equal(reactA.json.customer.minOrderAmount, 1000);
    });

    // Seed product with stock
    const prodRes = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        name: 'كرتونة فلامنكو اختبار',
        baseUnit: 'كرتونة',
        purchasePrice: 80,
        sellingPrice: 100,
        wholesaleSellingPrice: 100,
        retailSellingPrice: 120,
        openingStock: 500,
      },
    });
    assert.equal(prodRes.status, 201, JSON.stringify(prodRes.json));
    const product = prodRes.json.product;
    const bootData = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
    const whId = bootData.json?.data?.warehouses?.[0]?.id || bootData.json?.warehouses?.[0]?.id;
    assert.ok(whId, 'Default warehouse must exist');
    const adjRes = await req(baseUrl, 'POST', '/api/inventory/adjust', {
      token: adminToken,
      body: {
        productId: product.id,
        warehouseId: whId,
        newQuantity: 500,
        reason: 'رصيد افتتاحي للاختبار',
      },
    });
    assert.equal(adjRes.status, 200, JSON.stringify(adjRes.json));

    await test(`[${label}] 3. Enforce sales invoice minimum = (items total - manual discount) and block draft confirm bypass`, async () => {
      // 1000 - 100 = 900 < 1000 -> REJECTED
      const fail900 = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: custAId,
          status: 'confirmed',
          paymentType: 'credit',
          saleChannel: 'wholesale',
          discountTotal: 100,
          minOrderAmount: 0, // spoofed bypass attempt
          items: [
            { productId: product.id, productName: product.name, unit: 'كرتونة', unitFactor: 1, quantity: 10, unitPrice: 100, discount: 0 },
          ],
        },
      });
      assert.equal(fail900.status, 400, JSON.stringify(fail900.json));
      assert.equal(fail900.json.code, 'MIN_ORDER_NOT_MET');
      assert.equal(fail900.json.details.minOrderAmount, 1000);
      assert.equal(fail900.json.details.currentOrderTotal, 900);
      assert.equal(fail900.json.details.remainingAmount, 100);

      // 1200 - 100 = 1100 >= 1000 -> ALLOWED
      const ok1100 = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: custAId,
          status: 'confirmed',
          paymentType: 'credit',
          saleChannel: 'wholesale',
          discountTotal: 100,
          items: [
            { productId: product.id, productName: product.name, unit: 'كرتونة', unitFactor: 1, quantity: 12, unitPrice: 100, discount: 0 },
          ],
        },
      });
      assert.equal(ok1100.status, 201, JSON.stringify(ok1100.json));

      // Draft below minimum allowed; confirming it MUST be rejected
      const draftRes = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: custAId,
          status: 'draft',
          paymentType: 'credit',
          saleChannel: 'wholesale',
          discountTotal: 0,
          items: [
            { productId: product.id, productName: product.name, unit: 'كرتونة', unitFactor: 1, quantity: 5, unitPrice: 100, discount: 0 },
          ],
        },
      });
      assert.equal(draftRes.status, 201, JSON.stringify(draftRes.json));
      const draftId = draftRes.json.invoice.id;

      const confirmFail = await req(baseUrl, 'POST', `/api/invoices/${draftId}/confirm`, {
        token: adminToken,
        body: {},
      });
      assert.equal(confirmFail.status, 400, JSON.stringify(confirmFail.json));
      assert.equal(confirmFail.json.code, 'MIN_ORDER_NOT_MET');

      // Customer B (2000) still enforces 2000 independently
      const failB = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: custBId,
          status: 'confirmed',
          paymentType: 'credit',
          saleChannel: 'wholesale',
          discountTotal: 0,
          items: [
            { productId: product.id, productName: product.name, unit: 'كرتونة', unitFactor: 1, quantity: 15, unitPrice: 100, discount: 0 },
          ],
        },
      });
      assert.equal(failB.status, 400, JSON.stringify(failB.json));
      assert.equal(failB.json.details.minOrderAmount, 2000);
      assert.equal(failB.json.details.remainingAmount, 500);
    });

    await test(`[${label}] 4. Editing Customer A minimum to 500 does not affect Customer B (2000)`, async () => {
      const updA = await req(baseUrl, 'PUT', `/api/storefront/admin/min-order/customers/${custAId}`, {
        token: adminToken,
        body: { minOrderAmount: 500, notes: 'تعديل عميل أ فقط' },
      });
      assert.equal(updA.status, 200);

      const okA500 = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: custAId,
          status: 'confirmed',
          paymentType: 'credit',
          saleChannel: 'wholesale',
          discountTotal: 0,
          items: [
            { productId: product.id, productName: product.name, unit: 'كرتونة', unitFactor: 1, quantity: 5, unitPrice: 100, discount: 0 },
          ],
        },
      });
      assert.equal(okA500.status, 201, JSON.stringify(okA500.json));

      const polB = await req(baseUrl, 'GET', `/api/storefront/min-order/me?customerId=${custBId}`, {
        token: adminToken,
      });
      assert.equal(polB.status, 200);
      assert.equal(polB.json.policy.effectiveMinAmount, 2000);
    });

    await test(`[${label}] 5. DualInvoicePrintModal hides grouped_detailed customer leak toggle`, async () => {
      const modalSrc = fs.readFileSync(path.resolve('src/components/common/DualInvoicePrintModal.tsx'), 'utf8');
      assert.equal(modalSrc.includes('dual-group-by-detailed'), false);
    });
  } finally {
    if (server) await closeServer(server);
    if (pool && typeof pool.end === 'function') await pool.end().catch(() => {});
    setInjectedPool(null);
    resetPgModeCache();
  }
}

try {
  await runSuite('json');
  await runSuite('pg');
  console.log(`\nALL MASTER PROMPT GAP FIXES TESTS PASSED (${passed}/${passed})!`);
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
