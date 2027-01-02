import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { newDb } from 'pg-mem';
import { installMemorySqliteTestDriver } from './helpers/sqliteMemoryTestAdapter.mts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..', '..');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_selim_critical_audit_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'test_jwt_secret_key_for_critical_audit_repair_2026_secure';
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

// Browser-like storage & window globals for testing frontend syncEngine / localDb / storefront utils
const memStorage = new Map<string, string>();
const localStorageMock = {
  getItem(key: string) {
    return memStorage.has(key) ? memStorage.get(key)! : null;
  },
  setItem(key: string, val: string) {
    memStorage.set(key, String(val));
  },
  removeItem(key: string) {
    memStorage.delete(key);
  },
  clear() {
    memStorage.clear();
  },
};

(globalThis as any).localStorage = localStorageMock;
(globalThis as any).window = {
  location: { origin: 'http://127.0.0.1:3000', protocol: 'http:' },
  localStorage: localStorageMock,
  addEventListener() {},
  removeEventListener() {},
};
Object.defineProperty(globalThis, 'navigator', {
  value: { onLine: true, userAgent: 'AwladSelimCriticalAuditSuite/3.0' },
  configurable: true,
});

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');

const { isProductAvailableForStorefront, getProductAvailableQtyClient } = await import(
  '../../src/utils/storefront.ts'
);
const { canUserAccessSync } = await import('../../src/utils/syncPermissions.ts');
const { saveStoredTokens, setConfiguredApiBaseUrl } = await import('../../src/services/api.ts');
const { localDb } = await import('../../src/services/localDb.ts');
const closeSqliteTestDriver = await installMemorySqliteTestDriver();
const { enqueueSyncOperation, flushAvailabilitySyncQueue } = await import('../../src/services/syncEngine.ts');

let totalPassed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    totalPassed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    throw err;
  }
}

async function req(baseUrl: string, method: string, urlPath: string, { token, body, headers = {} }: any = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const contentType = res.headers.get('content-type') || '';
  const json = contentType.includes('application/json') ? await res.json().catch(() => null) : null;
  return { status: res.status, json, res };
}

function createPgMemPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  const pgAdapter = db.adapters.createPg();
  const MemPool = pgAdapter.Pool;
  const memPool = new MemPool();
  return {
    async query(sql: string, params?: any[]) {
      return memPool.query(sql, params);
    },
    async connect() {
      const client = await memPool.connect();
      return {
        query(sql: string, params?: any[]) {
          return client.query(sql, params);
        },
        release() {
          client.release();
        },
      };
    },
  };
}

function setOnlineState(isOnline: boolean) {
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: isOnline, userAgent: 'AwladSelimCriticalAuditSuite/3.0' },
    configurable: true,
  });
}

async function runBackendSuite(modeLabel: string, pgPool: any = null) {
  console.log(`\n=== Critical Audit Repair Verification Suite (${modeLabel}) ===`);
  memStorage.clear();
  setOnlineState(true);

  if (pgPool) {
    setInjectedPool(pgPool);
    resetPgModeCache();
    const init = await initializeSchema();
    assert.equal(init.success, true, init.error || 'PG-mem schema init failed');
  } else {
    setInjectedPool(null);
    resetPgModeCache();
  }

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  setConfiguredApiBaseUrl(baseUrl);

  try {
    // Setup actors: Admin, Rep, 2 Customers, Supplier, Warehouse
    const bootRes = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: { fullName: 'مدير التدقيق', username: 'audit_admin', password: 'StrongPassword!2026' },
    });
    assert.equal(bootRes.status, 201);

    const adminLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'audit_admin', password: 'StrongPassword!2026' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.accessToken;

    const minOrdSetup = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
      token: adminToken,
      body: { defaultMinOrderAmount: 0 },
    });
    assert.equal(minOrdSetup.status, 200);

    const bootData = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const whMainId = bootData.warehouses[0].id;
    const cashboxMainId = bootData.cashboxes[0].id;

    // Representative user
    const repCreateUser = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        username: 'audit_rep',
        fullName: 'مندوب المبيعات',
        password: 'StrongPassword!2026',
        role: 'representative',
      },
    });
    assert.equal(repCreateUser.status, 201);
    const repUserId = repCreateUser.json.user.id;
    await req(baseUrl, 'POST', '/api/admin/representatives', {
      token: adminToken,
      body: { name: 'مندوب المبيعات', phone: '01011223344', userId: repUserId },
    });
    const repLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'audit_rep', password: 'StrongPassword!2026' },
    });
    const repToken = repLogin.json.accessToken;

    // Supplier
    const supRes = await req(baseUrl, 'POST', '/api/admin/suppliers', {
      token: adminToken,
      body: { name: 'شركة التوريد الرئيسية', phone: '01055566677' },
    });
    assert.equal(supRes.status, 201);
    const supplierId = supRes.json.supplier.id;

    // Customers + Users (creating customer user auto-links a customer profile with phone)
    const u1Res = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        username: 'audit_cust1',
        fullName: 'أحمد محمد',
        phone: '01010001001',
        password: 'StrongPassword!2026',
        role: 'customer',
      },
    });
    assert.equal(u1Res.status, 201);
    const cust1User = u1Res.json.user;
    const cust1Login = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'audit_cust1', password: 'StrongPassword!2026' },
    });
    const cust1Token = cust1Login.json.accessToken;
    const cust1RefreshToken = cust1Login.json.refreshToken;
    const cust1Me = await req(baseUrl, 'GET', '/api/customers/me', { token: cust1Token });
    assert.equal(cust1Me.status, 200);
    const cust1 = cust1Me.json.customer;

    const u2Res = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        username: 'audit_cust2',
        fullName: 'سارة علي',
        phone: '01020002002',
        password: 'StrongPassword!2026',
        role: 'customer',
      },
    });
    assert.equal(u2Res.status, 201);
    const cust2Login = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'audit_cust2', password: 'StrongPassword!2026' },
    });
    const cust2Token = cust2Login.json.accessToken;
    const cust2Me = await req(baseUrl, 'GET', '/api/customers/me', { token: cust2Token });
    assert.equal(cust2Me.status, 200);
    const cust2 = cust2Me.json.customer;

    // Create 4 products representing all required threshold cases
    const createProd = async (name: string, code: string, stock: number, minStockLevel: number) => {
      const r = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          code,
          name,
          brand: 'شركة تايجر العالمية',
          category: 'سناكس ومقرمشات',
          baseUnit: 'كرتونة',
          purchasePrice: 80,
          sellingPrice: 100,
          minStockLevel,
          stockPerWarehouse: { [whMainId]: stock },
        },
      });
      assert.equal(r.status, 201, r.json?.error || `Failed creating ${name}`);
      return r.json.product;
    };

    const prodOk = await createProd('شيبسي متاح 20', 'PRD-OK-20', 20, 5);
    const prodAtMin = await createProd('بسكويت عند الحد 5', 'PRD-MIN-5', 5, 5);
    const prodBelowMin = await createProd('عصير أقل من الحد 2', 'PRD-LOW-2', 2, 5);
    const prodZero = await createProd('مياه نفذت 0', 'PRD-ZERO-0', 0, 5);
    const prodRestockTarget = await createProd('تايجر بالجبنة', 'PRD-RESTOCK', 3, 5);

    await test(`${modeLabel} | Problem 1: Stock=20 min=5 allows order, draft invoice, confirmed invoice & edit`, async () => {
      // Customer order succeeds for qty 2
      const ord = await req(baseUrl, 'POST', '/api/orders', {
        token: cust1Token,
        body: {
          customerId: cust1.id,
          items: [{ productId: prodOk.id, productName: prodOk.name, unitName: 'كرتونة', unitFactor: 1, quantity: 2, unitPrice: 100 }],
          idempotencyKey: `ord-ok-${modeLabel}`,
        },
      });
      assert.equal(ord.status, 201, ord.json?.error);

      // Draft invoice succeeds for qty 2
      const draftInv = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: cust1.id,
          warehouseId: whMainId,
          status: 'draft',
          items: [{ productId: prodOk.id, unitName: 'كرتونة', unitFactor: 1, quantity: 2, unitPrice: 100 }],
          idempotencyKey: `inv-draft-ok-${modeLabel}`,
        },
      });
      assert.equal(draftInv.status, 201, draftInv.json?.error);

      // Edit draft invoice cleanly to qty 3
      const editOk = await req(baseUrl, 'PUT', `/api/invoices/${draftInv.json.invoice.id}`, {
        token: adminToken,
        body: {
          items: [{ productId: prodOk.id, unitName: 'كرتونة', unitFactor: 1, quantity: 3, unitPrice: 100 }],
        },
      });
      assert.equal(editOk.status, 200, editOk.json?.error);

      // Confirmed invoice succeeds for qty 3
      const confInv = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: cust1.id,
          warehouseId: whMainId,
          status: 'confirmed',
          paidAmount: 0,
          cashboxId: cashboxMainId,
          items: [{ productId: prodOk.id, unitName: 'كرتونة', unitFactor: 1, quantity: 3, unitPrice: 100 }],
          idempotencyKey: `inv-conf-ok-${modeLabel}`,
        },
      });
      assert.equal(confInv.status, 201, confInv.json?.error);
    });

    for (const [label, targetProd] of [
      ['stock=5 min=5', prodAtMin],
      ['stock=2 min=5', prodBelowMin],
      ['stock=0 min=5', prodZero],
    ] as const) {
      await test(`${modeLabel} | Problem 1: ${label} blocked across order, draft invoice, confirmed invoice & edit`, async () => {
        const ord = await req(baseUrl, 'POST', '/api/orders', {
          token: cust1Token,
          body: {
            customerId: cust1.id,
            items: [{ productId: targetProd.id, productName: targetProd.name, unitName: 'كرتونة', unitFactor: 1, quantity: 1, unitPrice: 100 }],
            idempotencyKey: `ord-blk-${targetProd.id}`,
          },
        });
        assert.equal(ord.status, 409, `Expected 409 order rejection for ${label}, got ${ord.status}`);

        const draft = await req(baseUrl, 'POST', '/api/invoices/sales', {
          token: adminToken,
          body: {
            customerId: cust1.id,
            warehouseId: whMainId,
            status: 'draft',
            items: [{ productId: targetProd.id, unitName: 'كرتونة', unitFactor: 1, quantity: 1, unitPrice: 100 }],
            idempotencyKey: `inv-draft-blk-${targetProd.id}`,
          },
        });
        assert.equal(draft.status, 409, `Expected 409 draft invoice rejection for ${label}, got ${draft.status}`);

        const conf = await req(baseUrl, 'POST', '/api/invoices/sales', {
          token: adminToken,
          body: {
            customerId: cust1.id,
            warehouseId: whMainId,
            status: 'confirmed',
            paidAmount: 0,
            cashboxId: cashboxMainId,
            items: [{ productId: targetProd.id, unitName: 'كرتونة', unitFactor: 1, quantity: 1, unitPrice: 100 }],
            idempotencyKey: `inv-conf-blk-${targetProd.id}`,
          },
        });
        assert.equal(conf.status, 409, `Expected 409 confirmed invoice rejection for ${label}, got ${conf.status}`);
      });
    }

    await test(`${modeLabel} | Problem 1: Editing an existing sales invoice to include unavailable product is blocked`, async () => {
      const cleanDraft = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: cust1.id,
          warehouseId: whMainId,
          status: 'draft',
          items: [{ productId: prodOk.id, unitName: 'كرتونة', unitFactor: 1, quantity: 1, unitPrice: 100 }],
          idempotencyKey: `inv-edit-base-${modeLabel}`,
        },
      });
      assert.equal(cleanDraft.status, 201);

      const badEdit = await req(baseUrl, 'PUT', `/api/invoices/${cleanDraft.json.invoice.id}`, {
        token: adminToken,
        body: {
          items: [{ productId: prodAtMin.id, unitName: 'كرتونة', unitFactor: 1, quantity: 1, unitPrice: 100 }],
        },
      });
      assert.equal(badEdit.status, 409);
      assert.equal(badEdit.json?.code, 'PRODUCT_UNAVAILABLE');
    });

    await test(`${modeLabel} | Problem 1: Concurrency race prevents overselling last remaining stock`, async () => {
      // Create a fresh product with stock=10, min=2 -> sellableQty is 10 (> 2)
      const raceProd = await createProd('صنف التزامن', 'PRD-RACE-10', 10, 2);

      // Two simultaneous orders each requesting 7 units (total 14 > 10)
      const [o1, o2] = await Promise.all([
        req(baseUrl, 'POST', '/api/orders', {
          token: cust1Token,
          body: {
            customerId: cust1.id,
            items: [{ productId: raceProd.id, productName: raceProd.name, unitName: 'كرتونة', unitFactor: 1, quantity: 7, unitPrice: 100 }],
            idempotencyKey: `race-ord-1-${modeLabel}`,
          },
        }),
        req(baseUrl, 'POST', '/api/orders', {
          token: cust2Token,
          body: {
            customerId: cust2.id,
            items: [{ productId: raceProd.id, productName: raceProd.name, unitName: 'كرتونة', unitFactor: 1, quantity: 7, unitPrice: 100 }],
            idempotencyKey: `race-ord-2-${modeLabel}`,
          },
        }),
      ]);

      const statuses = [o1.status, o2.status].sort();
      assert.deepEqual(statuses, [201, 409], `Concurrent orders should produce 201 + 409, got ${statuses}`);

      // Also test two simultaneous confirmed invoices for a separate product (stock=10, min=2)
      const raceProdInv = await createProd('صنف تزامن الفواتير', 'PRD-RACE-INV-10', 10, 2);
      const [i1, i2] = await Promise.all([
        req(baseUrl, 'POST', '/api/invoices/sales', {
          token: adminToken,
          body: {
            customerId: cust1.id,
            warehouseId: whMainId,
            status: 'confirmed',
            paidAmount: 0,
            cashboxId: cashboxMainId,
            items: [{ productId: raceProdInv.id, unitName: 'كرتونة', unitFactor: 1, quantity: 7, unitPrice: 100 }],
            idempotencyKey: `race-inv-1-${modeLabel}`,
          },
        }),
        req(baseUrl, 'POST', '/api/invoices/sales', {
          token: adminToken,
          body: {
            customerId: cust2.id,
            warehouseId: whMainId,
            status: 'confirmed',
            paidAmount: 0,
            cashboxId: cashboxMainId,
            items: [{ productId: raceProdInv.id, unitName: 'كرتونة', unitFactor: 1, quantity: 7, unitPrice: 100 }],
            idempotencyKey: `race-inv-2-${modeLabel}`,
          },
        }),
      ]);
      const invStatuses = [i1.status, i2.status].sort();
      assert.deepEqual(invStatuses, [201, 409], `Concurrent invoices should produce 201 + 409, got ${invStatuses}`);

      // Verify exact final stock of raceProdInv === 3 (deducted once, never negative or double-deducted)
      const invBoot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      const updatedRaceProd = invBoot.products.find((p: any) => p.id === raceProdInv.id);
      assert.equal(Number(updatedRaceProd.stockPerWarehouse[whMainId]), 3);
    });

    await test(`${modeLabel} | Problem 2: Restock admin notifications include all 10 fields, multi-customer sum, zero duplicates & RBAC isolation`, async () => {
      // Customer 1 requests 10 units & Customer 2 requests 8 units of prodRestockTarget (currently stock=3, min=5)
      const r1 = await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
        token: cust1Token,
        body: { productId: prodRestockTarget.id, requestedQty: 10, idempotencyKey: `av-c1-${modeLabel}` },
      });
      assert.equal(r1.status, 201);

      const r2 = await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
        token: cust2Token,
        body: { productId: prodRestockTarget.id, requestedQty: 8, idempotencyKey: `av-c2-${modeLabel}` },
      });
      assert.equal(r2.status, 201);

      // Restock prodRestockTarget by +22 (stock 3 -> 25, min 5) via purchase invoice
      const pur1 = await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        body: {
          supplierId,
          warehouseId: whMainId,
          status: 'confirmed',
          paidAmount: 0,
          cashboxId: cashboxMainId,
          items: [{ productId: prodRestockTarget.id, unitName: 'كرتونة', unitFactor: 1, quantity: 22, unitPrice: 80 }],
          idempotencyKey: `pur-restock-1-${modeLabel}`,
        },
      });
      assert.equal(pur1.status, 201, pur1.json?.error);

      const adminNotifsRes = await req(baseUrl, 'GET', '/api/admin/notifications', { token: adminToken });
      assert.equal(adminNotifsRes.status, 200);
      const restockNotifs = adminNotifsRes.json.notifications.filter(
        (n: any) => n.type === 'product_back_in_stock' && n.entityId === prodRestockTarget.id
      );
      assert.equal(restockNotifs.length, 1, 'Expected exactly 1 back-in-stock notification');
      const m = restockNotifs[0].metadata;
      assert.equal(m.productName, 'تايجر بالجبنة');
      assert.equal(m.brand, 'شركة تايجر العالمية');
      assert.equal(m.category, 'سناكس ومقرمشات');
      assert.equal(m.customerName, 'أحمد محمد');
      assert.equal(m.customerPhone, '01010001001');
      assert.equal(m.requestedQty, 10);
      assert.equal(m.totalRequestedQty, 18);
      assert.equal(m.availableQty, 25);
      assert.ok(Boolean(m.requestDate), 'requestDate must be populated');
      assert.equal(m.requestStatus, 'في انتظار معالجة المسؤول');
      assert.equal(m.requests.length, 2);
      assert.deepEqual(
        m.requests.map((x: any) => x.requestedQty),
        [10, 8]
      );

      // Second purchase invoice must NOT duplicate notification when no new open requests arrived
      const pur2 = await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        body: {
          supplierId,
          warehouseId: whMainId,
          status: 'confirmed',
          paidAmount: 0,
          cashboxId: cashboxMainId,
          items: [{ productId: prodRestockTarget.id, unitName: 'كرتونة', unitFactor: 1, quantity: 5, unitPrice: 80 }],
          idempotencyKey: `pur-restock-2-${modeLabel}`,
        },
      });
      assert.equal(pur2.status, 201);
      const adminNotifsAfter = await req(baseUrl, 'GET', '/api/admin/notifications', { token: adminToken });
      const restockNotifsAfter = adminNotifsAfter.json.notifications.filter(
        (n: any) => n.type === 'product_back_in_stock' && n.entityId === prodRestockTarget.id
      );
      assert.equal(restockNotifsAfter.length, 1, 'Second restock must not duplicate notification');

      // Mobile notifications RBAC check:
      const mobAdmin = await req(baseUrl, 'GET', '/api/mobile/notifications', { token: adminToken });
      assert.equal(mobAdmin.status, 200);
      assert.ok(mobAdmin.json.notifications.some((n: any) => n.type === 'product_back_in_stock' && n.metadata?.totalRequestedQty === 18));

      const mobCust1 = await req(baseUrl, 'GET', '/api/mobile/notifications', { token: cust1Token });
      assert.equal(mobCust1.status, 200);
      const cust1Notifs = mobCust1.json.notifications.filter((n: any) => n.type === 'product_back_in_stock');
      assert.equal(cust1Notifs.length, 1);
      assert.equal(cust1Notifs[0].metadata?.requestedQty, 10);
      assert.equal(cust1Notifs[0].metadata?.totalRequestedQty, undefined, 'Customer must NOT receive admin aggregate / other customer PII');
      assert.ok(!JSON.stringify(mobCust1.json).includes('سارة علي'), 'Customer 1 must NEVER see Customer 2 name');

      const mobRep = await req(baseUrl, 'GET', '/api/mobile/notifications', { token: repToken });
      assert.equal(mobRep.status, 200);
      assert.equal(
        mobRep.json.notifications.some((n: any) => n.type === 'product_back_in_stock'),
        false,
        'Representative must NOT see admin restock/customer notifications'
      );

      // Customer blocked from admin notification routes
      const unauthAdminNotifs = await req(baseUrl, 'GET', '/api/admin/notifications', { token: cust1Token });
      assert.equal(unauthAdminNotifs.status, 403);
    });

    await test(`${modeLabel} | Problem 3: Customer offline availability request persists across reload, auto-syncs idempotently on reconnect, zero invoices/stock/balance side effects, and customer has no sync perms`, async () => {
      assert.equal(canUserAccessSync(cust1User), false);

      // Customer cannot call staff sync routes
      const forbiddenDisp = await req(baseUrl, 'GET', '/api/sync/dispatches', { token: cust1Token });
      assert.equal(forbiddenDisp.status, 403);
      const forbiddenPreview = await req(baseUrl, 'GET', '/api/sync/receive-preview', { token: cust1Token });
      assert.equal(forbiddenPreview.status, 403);

      // Fresh unavailable product for offline request test
      const offProd = await createProd('منتج أوفلاين 1', 'PRD-OFF-1', 1, 5);

      const invBefore = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      const invoicesCountBefore = invBefore.invoices.length;
      const movementsCountBefore = invBefore.stockMovements.length;
      const custBalanceBefore = Number(invBefore.customers.find((c: any) => c.id === cust1.id).currentBalance);

      // 1. Go offline and enqueue availability request locally
      saveStoredTokens({ accessToken: cust1Token, refreshToken: cust1RefreshToken });
      setOnlineState(false);

      const queuedOp = await enqueueSyncOperation({
        operationId: `OP-OFF-TEST-${modeLabel}`,
        userId: cust1User.id,
        operationType: 'create_availability_request',
        entityType: 'availability_request',
        entityId: offProd.id,
        localId: `LOC-AVR-OFF-${modeLabel}`,
        summaryAr: `طلب توفير الصنف: ${offProd.name}`,
        payload: {
          productId: offProd.id,
          productName: offProd.name,
          customerId: cust1.id,
          customerName: cust1.name,
          customerPhone: cust1.phone,
          requestedQty: 7,
          notes: 'حفظ بدون إنترنت',
        },
      });
      assert.equal(queuedOp.status, 'pending');

      // While offline, flush does NOT send or falsely confirm
      const offlineFlushRes = await flushAvailabilitySyncQueue({ userId: cust1User.id, ignoreBackoff: true });
      assert.equal(offlineFlushRes.serverReachable, false);
      assert.equal(offlineFlushRes.syncedCount, 0);
      assert.equal(offlineFlushRes.remainingCount, 1);

      // 2. Simulate closing and reopening the app (reading from localDb storage directly)
      const reloadedQueue = await localDb.listSyncQueue(cust1User.id);
      assert.equal(reloadedQueue.length, 1);
      assert.equal(reloadedQueue[0].operationId, queuedOp.operationId);
      assert.equal(reloadedQueue[0].payload.requestedQty, 7);
      assert.equal(reloadedQueue[0].status, 'pending');

      // 3. Reconnect -> auto-flush pushes to server and marks synced upon ACK
      setOnlineState(true);
      const onlineFlushRes = await flushAvailabilitySyncQueue({ userId: cust1User.id, ignoreBackoff: true });
      assert.equal(onlineFlushRes.ok, true, onlineFlushRes.error);
      assert.equal(onlineFlushRes.serverReachable, true);
      assert.equal(onlineFlushRes.syncedCount, 1);
      assert.equal(onlineFlushRes.remainingCount, 0);
      assert.equal(onlineFlushRes.syncedResults[0].request.requestedQty, 7);
      assert.equal(onlineFlushRes.syncedResults[0].request.status, 'new');

      // 4. Subsequent flush must NOT resend already confirmed operation
      const secondFlushRes = await flushAvailabilitySyncQueue({ userId: cust1User.id, ignoreBackoff: true });
      assert.equal(secondFlushRes.syncedCount, 0);
      assert.equal(secondFlushRes.remainingCount, 0);

      // 5. Replaying exact same operationId on /api/sync/push deduplicates cleanly
      const replayPush = await req(baseUrl, 'POST', '/api/sync/push', {
        token: cust1Token,
        body: { operations: [queuedOp] },
      });
      assert.equal(replayPush.status, 200);
      assert.equal(replayPush.json.results[0].status, 'synced');
      assert.equal(replayPush.json.results[0].deduplicated, true);

      // Verify exactly 1 record exists for offProd on server
      const custReqs = await req(baseUrl, 'GET', `/api/storefront/availability-requests?productId=${offProd.id}`, {
        token: cust1Token,
      });
      assert.equal(custReqs.json.requests.length, 1);
      assert.equal(custReqs.json.requests[0].requestedQty, 7);

      // Verify ZERO invoices, ZERO stock movements, ZERO balance change created
      const invAfter = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(invAfter.invoices.length, invoicesCountBefore);
      assert.equal(invAfter.stockMovements.length, movementsCountBefore);
      assert.equal(Number(invAfter.customers.find((c: any) => c.id === cust1.id).currentBalance), custBalanceBefore);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

await test('Frontend storefront availability helpers enforce stock > minStockLevel', () => {
  const whs: any[] = [{ id: 'W1', name: 'رئيسي', code: 'W1', status: 'active' }];
  const makeProd = (qty: number, min: number): any => ({
    id: `P-${qty}-${min}`,
    name: 'Test',
    code: 'T1',
    baseUnit: 'قطعة',
    minStockLevel: min,
    status: 'active',
    stockPerWarehouse: { W1: qty },
  });

  assert.equal(isProductAvailableForStorefront(makeProd(20, 5), whs), true);
  assert.equal(getProductAvailableQtyClient(makeProd(20, 5), whs), 20);
  assert.equal(isProductAvailableForStorefront(makeProd(5, 5), whs), false);
  assert.equal(isProductAvailableForStorefront(makeProd(2, 5), whs), false);
  assert.equal(isProductAvailableForStorefront(makeProd(0, 5), whs), false);
});

const testTargetPlatform = (process.env.AWLAD_TEST_TARGET || 'all').trim().toLowerCase();
const isMobileTestTarget = testTargetPlatform === 'android' || testTargetPlatform === 'mobile' || testTargetPlatform === 'ios';

if (!isMobileTestTarget) {
  await test('Problem 4: Windows NSIS installer script & Electron config valid and non-destructive', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
    assert.equal(pkg.build?.nsis?.include, 'build/installer.nsh');
    assert.equal(pkg.build?.nsis?.deleteAppDataOnUninstall, false);

    const nshPath = path.join(projectRoot, 'build', 'installer.nsh');
    assert.ok(fs.existsSync(nshPath), 'build/installer.nsh must exist');
    const nshContent = fs.readFileSync(nshPath, 'utf8');
    assert.ok(nshContent.includes('!macro preInit'));
    assert.ok(nshContent.includes('!macro customInstall'));
    assert.ok(nshContent.includes('!macro customUnInstall'));
    assert.ok(nshContent.includes('central DockHosting API'));
    assert.equal(nshContent.includes('--smart-setup --installer'), false, 'Cloud-client installer must not launch local PostgreSQL setup');
    assert.equal(/(^|[^$])\$_(?:\.|[A-Za-z0-9_]*)/.test(nshContent), false);
    assert.ok(!/RMDir\s+\/r\s+["']?\$APPDATA/i.test(nshContent));
    assert.ok(!/RMDir\s+\/r\s+["']?\$ProgramData/i.test(nshContent));
    assert.ok(fs.existsSync(path.join(projectRoot, 'build', 'icon.ico')));
    assert.ok(fs.existsSync(path.join(projectRoot, 'build', 'icon.png')));
  });
}

try {
  // PostgreSQL is the only supported server database mode.
  await runBackendSuite('POSTGRES_PG_MEM', createPgMemPool());
  console.log(`\nALL CRITICAL AUDIT REPAIR TESTS PASSED (${totalPassed} suites)!`);
} finally {
  setInjectedPool(null);
  resetPgModeCache();
  closeSqliteTestDriver();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
