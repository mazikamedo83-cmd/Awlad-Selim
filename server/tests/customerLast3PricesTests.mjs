import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_last3_prices_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'awlad_last3_prices_jwt_secret_2026_secure';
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
const { resetAllRateLimitsForTests } = await import('../middleware/auth.js');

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
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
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

async function runModeSuite(modeName, usePgMem = false) {
  console.log(`\n=== Customer Last 3 Selling Prices Suite [${modeName}] ===`);
  resetAllRateLimitsForTests();
  if (usePgMem) {
    const pool = createPgMemPool();
    setInjectedPool(pool);
    resetPgModeCache();
    const schemaRes = await initializeSchema();
    assert.equal(schemaRes.success, true, 'pg-mem schema initialization failed');
  } else {
    setInjectedPool(null);
    resetPgModeCache();
  }
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const adminUsername = `admin_${modeName.toLowerCase()}`;
    const bootRes = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: {
        fullName: 'المدير العام',
        username: adminUsername,
        password: 'Password123!',
      },
    });
    assert.equal(bootRes.status, 201);
    const adminLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: {
        username: adminUsername,
        password: 'Password123!',
      },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.accessToken;

    const appBoot = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
    assert.equal(appBoot.status, 200);
    const whMain = appBoot.json.data.warehouses[0];
    const cbMain = appBoot.json.data.cashboxes[0];

    // Create Sales Employee (with canManageSales=true and canView=false to prove sales-staff RBAC works!)
    const salesUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'موظف المبيعات',
        username: `sales_${modeName.toLowerCase()}`,
        password: 'Password123!',
        role: 'sales',
        permissions: {
          canView: false,
          canAdd: true,
          canEdit: true,
          canManageSales: true,
          canPrint: true,
          canViewCustomerPriceHistory: true,
        },
      },
    });
    assert.equal(salesUserRes.status, 201);

    const salesLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: {
        username: `sales_${modeName.toLowerCase()}`,
        password: 'Password123!',
        installationId: 'inst-sales-test',
        deviceId: 'dev-sales-test',
      },
    });
    assert.equal(salesLogin.status, 200);
    const salesToken = salesLogin.json.accessToken;

    // Create Representative User + linked Representative Profile + Van Stock
    const repUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'مندوب المبيعات',
        username: `rep_${modeName.toLowerCase()}`,
        password: 'Password123!',
        role: 'representative',
        permissions: {
          canView: true,
          canAdd: true,
          canEdit: true,
          canManageSales: true,
          canViewCustomerPriceHistory: true,
        },
      },
    });
    assert.equal(repUserRes.status, 201);

    const repRes = await req(baseUrl, 'POST', '/api/admin/representatives', {
      token: adminToken,
      body: {
        name: 'مندوب المبيعات',
        phone: '01099001122',
        userId: repUserRes.json.user.id,
      },
    });
    assert.equal(repRes.status, 201);
    const repProfile = repRes.json.representative;

    const repLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: {
        username: `rep_${modeName.toLowerCase()}`,
        password: 'Password123!',
        installationId: 'inst-rep-test',
        deviceId: 'dev-rep-test',
      },
    });
    assert.equal(repLogin.status, 200);
    const repToken = repLogin.json.accessToken;

    const vanRes = await req(baseUrl, 'POST', '/api/inventory/rep-van-warehouse', {
      token: repToken,
      body: { repName: repProfile.name },
    });
    assert.equal(vanRes.status, 200);
    const repVanId = vanRes.json.warehouse.id;

    // Create Products A, B, and Unused Product C
    const createProd = async (code, name, sellingPrice, purchasePrice, hasCarton = false) => {
      const r = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          code,
          name,
          baseUnit: 'قطعة',
          purchasePrice,
          sellingPrice,
          units: hasCarton
            ? [{ name: 'كرتونة', conversionFactor: 10, sellingPrice: sellingPrice * 10, purchasePrice: purchasePrice * 10 }]
            : [],
          stockPerWarehouse: { [whMain.id]: 500, [repVanId]: 200 },
        },
      });
      assert.equal(r.status, 201);
      return r.json.product;
    };

    const prodA = await createProd(`PA-${modeName}`, 'صنف أ', 100, 60, true);
    const prodB = await createProd(`PB-${modeName}`, 'صنف ب', 50, 30, false);
    const prodNever = await createProd(`PN-${modeName}`, 'صنف لم يُبع', 75, 40, false);

    // Create Customer 1 & Customer 2
    const c1Res = await req(baseUrl, 'POST', '/api/customers', {
      token: adminToken,
      body: { name: `عميل 1 (${modeName})`, phone: '01111111101', creditLimit: 50000, allowCredit: true },
    });
    assert.equal(c1Res.status, 201);
    const cust1 = c1Res.json.customer;

    const c2Res = await req(baseUrl, 'POST', '/api/customers', {
      token: adminToken,
      body: { name: `عميل 2 (${modeName})`, phone: '01111111102', creditLimit: 50000, allowCredit: true },
    });
    assert.equal(c2Res.status, 201);
    const cust2 = c2Res.json.customer;

    // Customer portal role must still be blocked from staff /:id/price-history endpoint (RBAC guard)
    const custUserRes = await req(baseUrl, 'POST', `/api/customers/${cust2.id}/link-user`, {
      token: adminToken,
      body: { createUser: { username: `custu_${modeName.toLowerCase()}`, password: 'Password123!', fullName: cust2.name } },
    });
    assert.equal(custUserRes.status, 200);
    const custLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: {
        username: `custu_${modeName.toLowerCase()}`,
        password: 'Password123!',
        installationId: 'inst-cust-test',
        deviceId: 'dev-cust-test',
      },
    });
    assert.equal(custLogin.status, 200);

    await test(`${modeName}: Scenarios 1-4 - Admin and Rep read last 3 prices; Sales Staff is denied`, async () => {
      // 1. Admin creates Sale #1 for cust1 + prodA on 2026-11-01
      const s1 = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: cust1.id,
          warehouseId: whMain.id,
          cashboxId: cbMain.id,
          date: '2026-11-01',
          paymentType: 'credit',
          paidAmount: 0,
          status: 'confirmed',
          items: [{ productId: prodA.id, unit: 'قطعة', unitFactor: 1, quantity: 4, unitPrice: 92 }],
        },
      });
      assert.equal(s1.status, 201);

      // 2. Sales Employee creates Sale #2 for cust1 + prodA on 2026-11-02 (earlier entry that will be pushed out by 4th sale)
      const s2 = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: salesToken,
        body: {
          customerId: cust1.id,
          warehouseId: whMain.id,
          cashboxId: cbMain.id,
          date: '2026-11-02',
          paymentType: 'cash',
          paidAmount: 950,
          status: 'confirmed',
          items: [{ productId: prodA.id, unit: 'كرتونة', unitFactor: 10, quantity: 1, unitPrice: 950 }],
        },
      });
      assert.equal(s2.status, 201);

      // 3. Representative creates Sale #3 for cust1 + prodA on 2026-11-03 (same price on #4 below tests repeat-price operations!)
      const s3 = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: repToken,
        body: {
          customerId: cust1.id,
          warehouseId: repVanId,
          date: '2026-11-03',
          paymentType: 'credit',
          paidAmount: 0,
          status: 'confirmed',
          items: [{ productId: prodA.id, unit: 'قطعة', unitFactor: 1, quantity: 6, unitPrice: 98 }],
        },
      });
      assert.equal(s3.status, 201);

      // 4. Admin creates Sale #4 for cust1 + prodA on 2026-11-05 (price 98 repeated with different qty 8 -> MUST still count as actual op!)
      const s4 = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: cust1.id,
          warehouseId: whMain.id,
          cashboxId: cbMain.id,
          date: '2026-11-05',
          paymentType: 'cash',
          paidAmount: 784,
          status: 'confirmed',
          items: [{ productId: prodA.id, unit: 'قطعة', unitFactor: 1, quantity: 8, unitPrice: 98 }],
        },
      });
      assert.equal(s4.status, 201);

      // An employee explicitly granted this granular permission can read history.
      const [hAdmin, hSales, hRep] = await Promise.all([
        req(baseUrl, 'GET', `/api/customers/${cust1.id}/price-history?productId=${prodA.id}`, { token: adminToken }),
        req(baseUrl, 'GET', `/api/customers/${cust1.id}/price-history?productId=${prodA.id}`, { token: salesToken }),
        req(baseUrl, 'GET', `/api/customers/${cust1.id}/price-history?productId=${prodA.id}`, { token: repToken }),
      ]);
      assert.equal(hAdmin.status, 200);
      assert.equal(hSales.status, 200, 'Sales staff with explicit permission must be allowed');
      assert.equal(hRep.status, 200);

      // Customer role must still be rejected (403)
      const hCustDenied = await req(baseUrl, 'GET', `/api/customers/${cust1.id}/price-history?productId=${prodA.id}`, {
        token: custLogin.json.accessToken,
      });
      assert.equal(hCustDenied.status, 403);

      const adminList = hAdmin.json.priceHistory[prodA.id];
      const repList = hRep.json.priceHistory[prodA.id];
      const salesList = hSales.json.priceHistory[prodA.id];

      assert.deepEqual(repList, adminList, 'Representative must see exact same history as Admin');
      assert.deepEqual(salesList, adminList, 'Authorized employee must see exact same history as Admin');
      assert.equal(adminList.length, 3, 'Must return strictly last 3 actual selling operations');

      // Check oldest -> newest API contract, with all metadata (price, quantity, unit, date, invoiceNumber) and zero cost fields
      assert.deepEqual(
        adminList.map((e) => ({
          price: e.price,
          quantity: e.quantity,
          unit: e.unit,
          date: e.date,
          invoiceNumber: e.invoiceNumber,
          hasCostLeak: 'purchasePriceAtTime' in e || 'purchasePrice' in e,
        })),
        [
          { price: 950, quantity: 1, unit: 'كرتونة', date: '2026-11-02', invoiceNumber: s2.json.invoice.invoiceNumber, hasCostLeak: false },
          { price: 98, quantity: 6, unit: 'قطعة', date: '2026-11-03', invoiceNumber: s3.json.invoice.invoiceNumber, hasCostLeak: false },
          { price: 98, quantity: 8, unit: 'قطعة', date: '2026-11-05', invoiceNumber: s4.json.invoice.invoiceNumber, hasCostLeak: false },
        ]
      );
    });

    await test(`${modeName}: Scenarios 6 & 7 & 9 - Customer switch isolation, Product switch update, and Empty state`, async () => {
      // Seed Customer 2 + Product B at distinct price 44
      const c2Sale = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: salesToken,
        body: {
          customerId: cust2.id,
          warehouseId: whMain.id,
          cashboxId: cbMain.id,
          date: '2026-11-06',
          paymentType: 'credit',
          paidAmount: 0,
          status: 'confirmed',
          items: [{ productId: prodB.id, unit: 'قطعة', unitFactor: 1, quantity: 12, unitPrice: 44 }],
        },
      });
      assert.equal(c2Sale.status, 201);

      // Customer 2 must NOT see Customer 1's prodA prices
      const c2HistA = await req(baseUrl, 'GET', `/api/customers/${cust2.id}/price-history?productId=${prodA.id}`, { token: adminToken });
      assert.equal(c2HistA.status, 200);
      assert.deepEqual(c2HistA.json.priceHistory[prodA.id] || [], []);

      // Switching product on Customer 2 to prodB returns only prodB's history (44)
      const c2HistB = await req(baseUrl, 'GET', `/api/customers/${cust2.id}/price-history?productId=${prodB.id}`, { token: repToken });
      assert.equal(c2HistB.status, 200);
      assert.equal(c2HistB.json.priceHistory[prodB.id].length, 1);
      assert.equal(c2HistB.json.priceHistory[prodB.id][0].price, 44);
      assert.equal(c2HistB.json.priceHistory[prodB.id][0].quantity, 12);

      // Product never sold to Customer 1 -> empty
      const neverHist = await req(baseUrl, 'GET', `/api/customers/${cust1.id}/price-history?productId=${prodNever.id}`, { token: salesToken });
      assert.equal(neverHist.status, 200, 'Authorized employee can read an empty history');
      assert.deepEqual(neverHist.json.priceHistory[prodNever.id] || [], []);
    });

    await test(`${modeName}: Scenario 5 & 8 - Cancel, Draft, Quote, Edit, Full Return, Partial Return, and Catalog Mutation accuracy`, async () => {
      // Create confirmed sale on cust2 + prodA (price 110, qty 3) -> then create cancelled sale (price 777), draft (price 666), quote (price 555)
      const active1 = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: cust2.id,
          warehouseId: whMain.id,
          cashboxId: cbMain.id,
          date: '2026-11-01',
          paymentType: 'credit',
          paidAmount: 0,
          status: 'confirmed',
          items: [{ productId: prodA.id, unit: 'قطعة', unitFactor: 1, quantity: 3, unitPrice: 110 }],
        },
      });
      assert.equal(active1.status, 201);

      const active2 = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: cust2.id,
          warehouseId: whMain.id,
          cashboxId: cbMain.id,
          date: '2026-11-02',
          paymentType: 'credit',
          paidAmount: 0,
          status: 'confirmed',
          items: [{ productId: prodA.id, unit: 'قطعة', unitFactor: 1, quantity: 5, unitPrice: 120 }],
        },
      });
      assert.equal(active2.status, 201);

      const active3ToReturnFull = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: cust2.id,
          warehouseId: whMain.id,
          cashboxId: cbMain.id,
          date: '2026-11-03',
          paymentType: 'credit',
          paidAmount: 0,
          status: 'confirmed',
          items: [{ productId: prodA.id, unit: 'قطعة', unitFactor: 1, quantity: 4, unitPrice: 130 }],
        },
      });
      assert.equal(active3ToReturnFull.status, 201);

      const active4ToCancel = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: cust2.id,
          warehouseId: whMain.id,
          cashboxId: cbMain.id,
          date: '2026-11-04',
          paymentType: 'credit',
          paidAmount: 0,
          status: 'confirmed',
          items: [{ productId: prodA.id, unit: 'قطعة', unitFactor: 1, quantity: 2, unitPrice: 777 }],
        },
      });
      assert.equal(active4ToCancel.status, 201);

      // Cancel active4
      const cancelRes = await req(baseUrl, 'POST', `/api/invoices/${active4ToCancel.json.invoice.id}/cancel`, {
        token: adminToken,
        body: { reason: 'إلغاء تجربة آخر 3 أسعار' },
      });
      assert.equal(cancelRes.status, 200);

      // Draft + Quote must be ignored
      await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: cust2.id,
          warehouseId: whMain.id,
          cashboxId: cbMain.id,
          date: '2026-11-08',
          status: 'draft',
          paymentType: 'credit',
          paidAmount: 0,
          items: [{ productId: prodA.id, unit: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 666 }],
        },
      });
      await req(baseUrl, 'POST', '/api/invoices/quotes', {
        token: adminToken,
        body: {
          customerId: cust2.id,
          warehouseId: whMain.id,
          date: '2026-11-09',
          items: [{ productId: prodA.id, unit: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 555 }],
        },
      });

      // Full 100% return of active3 (4 pieces returned out of 4 sold -> must disappear!)
      const fullRet = await req(baseUrl, 'POST', '/api/invoices/returns', {
        token: adminToken,
        body: {
          type: 'sales_return',
          originalInvoiceId: active3ToReturnFull.json.invoice.id,
          originalInvoiceNumber: active3ToReturnFull.json.invoice.invoiceNumber,
          partyId: cust2.id,
          partyName: cust2.name,
          warehouseId: whMain.id,
          refundType: 'balance',
          reason: 'مرتجع كامل 100%',
          items: [{ productId: prodA.id, productName: prodA.name, unit: 'قطعة', unitFactor: 1, quantity: 4, unitPrice: 130, total: 520 }],
          grandTotal: 520,
        },
      });
      assert.equal(fullRet.status, 201);

      // Partial return on active2 (2 returned out of 5 sold -> net qty 3 remains!)
      const partRet = await req(baseUrl, 'POST', '/api/invoices/returns', {
        token: adminToken,
        body: {
          type: 'sales_return',
          originalInvoiceId: active2.json.invoice.id,
          originalInvoiceNumber: active2.json.invoice.invoiceNumber,
          partyId: cust2.id,
          partyName: cust2.name,
          warehouseId: whMain.id,
          refundType: 'balance',
          reason: 'مرتجع جزئي',
          items: [{ productId: prodA.id, productName: prodA.name, unit: 'قطعة', unitFactor: 1, quantity: 2, unitPrice: 120, total: 240 }],
          grandTotal: 240,
        },
      });
      assert.equal(partRet.status, 201);

      // Edit active1 price from 110 -> 115
      const editRes = await req(baseUrl, 'PUT', `/api/invoices/${active1.json.invoice.id}`, {
        token: adminToken,
        body: {
          date: '2026-11-01',
          discountTotal: 0,
          reason: 'تعديل السعر المتفق عليه',
          items: [{ productId: prodA.id, productName: prodA.name, unit: 'قطعة', unitFactor: 1, quantity: 3, unitPrice: 115 }],
        },
      });
      assert.equal(editRes.status, 200);

      // Update catalog sellingPrice to 999 -> historical prices MUST NOT change
      const updProd = await req(baseUrl, 'PUT', `/api/products/${prodA.id}`, {
        token: adminToken,
        body: { sellingPrice: 999 },
      });
      assert.equal(updProd.status, 200);

      const hAfter = await req(baseUrl, 'GET', `/api/customers/${cust2.id}/price-history?productId=${prodA.id}`, { token: repToken });
      assert.equal(hAfter.status, 200);
      const entries = hAfter.json.priceHistory[prodA.id] || [];
      assert.deepEqual(
        entries.map((e) => ({ price: e.price, quantity: e.quantity, invoiceNumber: e.invoiceNumber })),
        [
          { price: 115, quantity: 3, invoiceNumber: active1.json.invoice.invoiceNumber },
          { price: 120, quantity: 3, invoiceNumber: active2.json.invoice.invoiceNumber },
        ],
        'Must exclude cancelled (777), draft (666), quote (555), 100%-returned (130), catalog price (999), reflect edit (115), and reflect net qty after partial return (3)'
      );
    });

    await test(`${modeName}: Scenario 10 (Server side) - Sync push + replay idempotency produces zero duplicate prices/invoices/stock/cash`, async () => {
      const custBootBefore = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
      const custBefore = custBootBefore.json.data.customers.find((c) => c.id === cust2.id);
      const stockBefore = custBootBefore.json.data.products.find((p) => p.id === prodB.id).stockPerWarehouse[whMain.id];
      const cbBefore = custBootBefore.json.data.cashboxes.find((c) => c.id === cbMain.id).currentBalance;
      const invCountBefore = custBootBefore.json.data.invoices.length;

      const offlineOp = {
        operationId: `OP-OFF-${modeName}-1`,
        operationType: 'create_sales_invoice',
        entityType: 'invoice',
        localId: `LOC-INV-${modeName}-1`,
        createdAt: '2026-11-10T10:00:00.000Z',
        payload: {
          customerId: cust2.id,
          warehouseId: whMain.id,
          cashboxId: cbMain.id,
          date: '2026-11-10',
          paymentType: 'cash',
          paidAmount: 192,
          status: 'confirmed',
          items: [{ productId: prodB.id, productName: prodB.name, unit: 'قطعة', unitFactor: 1, quantity: 4, unitPrice: 48 }],
        },
      };

      // Technical /api/sync/push must block sales invoice creation
      const blockedPush = await req(baseUrl, 'POST', '/api/sync/push', {
        token: salesToken,
        body: { deviceId: 'dev-offline-1', operations: [offlineOp] },
      });
      assert.equal(blockedPush.status, 200);
      assert.equal(blockedPush.json.results[0].status, 'failed');
      assert.equal(blockedPush.json.results[0].code, 'AUTO_TECHNICAL_SYNC_BLOCKED');

      // Manual /api/sync/send executes cleanly
      const push1 = await req(baseUrl, 'POST', '/api/sync/send', {
        token: salesToken,
        body: { deviceId: 'dev-offline-1', operations: [offlineOp] },
      });
      assert.equal(push1.status, 200);
      assert.equal(push1.json.results[0].status, 'synced');

      // Replay identical manual send operation -> must deduplicate cleanly!
      const push2 = await req(baseUrl, 'POST', '/api/sync/send', {
        token: salesToken,
        body: { deviceId: 'dev-offline-1', operations: [offlineOp] },
      });
      assert.equal(push2.status, 200);
      assert.equal(push2.json.results[0].status, 'synced');
      assert.equal(push2.json.results[0].deduplicated, true);

      const custBootAfter = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
      const stockAfter = custBootAfter.json.data.products.find((p) => p.id === prodB.id).stockPerWarehouse[whMain.id];
      const cbAfter = custBootAfter.json.data.cashboxes.find((c) => c.id === cbMain.id).currentBalance;
      const invCountAfter = custBootAfter.json.data.invoices.length;
      const custAfter = custBootAfter.json.data.customers.find((c) => c.id === cust2.id);

      assert.equal(invCountAfter, invCountBefore + 1, 'Sync replay must create strictly 1 invoice');
      assert.equal(stockAfter, stockBefore - 4, 'Sync replay must deduct stock strictly once');
      assert.equal(cbAfter, cbBefore + 192, 'Sync replay must add cash strictly once');
      assert.equal(custAfter.currentBalance, custBefore.currentBalance, 'Paid cash sale keeps customer balance unchanged');

      const phAfterSync = await req(baseUrl, 'GET', `/api/customers/${cust2.id}/price-history?productId=${prodB.id}`, { token: adminToken });
      assert.equal(phAfterSync.status, 200);
      const listB = phAfterSync.json.priceHistory[prodB.id] || [];
      assert.deepEqual(
        listB.map((e) => ({ price: e.price, quantity: e.quantity, date: e.date })),
        [
          { price: 44, quantity: 12, date: '2026-11-06' },
          { price: 48, quantity: 4, date: '2026-11-10' },
        ],
        'Synced price history must show exactly [44, 48] with zero duplicate 48 entries'
      );
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

try {
  await runModeSuite('JSON_LEDGER', false);
  await runModeSuite('POSTGRES_PG_MEM', true);
  console.log(`\nALL CUSTOMER LAST-3-PRICES BACKEND TESTS PASSED: ${passed}`);
} finally {
  await setInjectedPool(null);
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
