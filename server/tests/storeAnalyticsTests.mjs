import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_selim_analytics_test_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'test_jwt_secret_key_for_store_analytics_stage4_2026_secure';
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
const { writeJsonDatabase, createEmptyDatabaseState } = await import('../db/jsonLedger.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');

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
  const contentType = res.headers.get('content-type') || '';
  const json = contentType.includes('application/json') ? await res.json().catch(() => null) : null;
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

function addDaysYmd(ymd, delta) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

async function runModeSuite(modeLabel, pgPool = null) {
  console.log(`\n=== Stage 4 Real Store Analytics (${modeLabel}) ===`);
  if (pgPool) {
    setInjectedPool(pgPool);
    resetPgModeCache();
    const init = await initializeSchema(pgPool);
    assert.equal(init.success, true, init.error || 'PG-mem init failed');
  } else {
    setInjectedPool(null);
    resetPgModeCache();
    writeJsonDatabase(createEmptyDatabaseState());
  }

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: { fullName: 'مدير التحليلات', username: 'analytics_admin', password: 'StrongPassword!2026' },
    });
    const adminToken = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'analytics_admin', password: 'StrongPassword!2026' },
      })
    ).json.accessToken;

    const bootData = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const whId = bootData.warehouses[0].id;
    const cbId = bootData.cashboxes[0].id;
    await req(baseUrl, 'PUT', '/api/admin/settings', {
      token: adminToken,
      body: { mobileConfig: { allowCustomerPriceView: true, enableCustomerApp: true } },
    });
    const minOrdSetup = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
      token: adminToken,
      body: { defaultMinOrderAmount: 0 },
    });
    assert.equal(minOrdSetup.status, 200);

    // Empty database check: strictly no mock/dummy data!
    await test('1. Empty store returns zeroed KPIs, hasData=false, and empty rankings (zero mock data)', async () => {
      const emptyRes = await req(baseUrl, 'GET', '/api/reports/store-analytics', { token: adminToken });
      assert.equal(emptyRes.status, 200);
      const a = emptyRes.json.analytics;
      assert.equal(a.hasData, false);
      assert.equal(a.summary.confirmedInvoicesCount, 0);
      assert.equal(a.summary.netRevenue, 0);
      assert.equal(a.summary.netProfit, 0);
      assert.deepEqual(a.bestSellers, []);
      assert.deepEqual(a.mostRequested, []);
      assert.deepEqual(a.fastestGrowing, []);
      assert.deepEqual(a.bestSellersByCollection, []);
      assert.deepEqual(a.bestSellersByBrand, []);
      assert.deepEqual(a.newArrivals, []);
    });

    // Seed Brands, Collections, Products, Customers
    const brSnacksRes = await req(baseUrl, 'POST', '/api/marketing/brands', {
      token: adminToken,
      body: { name: 'تايجر شيبسي' },
    });
    const brPepsiRes = await req(baseUrl, 'POST', '/api/marketing/brands', {
      token: adminToken,
      body: { name: 'بيبسي' },
    });
    const brandTiger = brSnacksRes.json.brand;
    const brandPepsi = brPepsiRes.json.brand;

    const pTiger = (
      await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          code: 'AN-1',
          name: 'شيبسي تايجر عائلي',
          category: 'السناكس',
          brandId: brandTiger.id,
          brand: brandTiger.name,
          baseUnit: 'قطعة',
          purchasePrice: 50,
          sellingPrice: 70,
          wholesaleSellingPrice: 70,
          retailSellingPrice: 90,
          units: [{ id: 'u_ctn', name: 'كرتونة', conversionFactor: 10, purchasePrice: 500, sellingPrice: 680, wholesaleSellingPrice: 680, retailSellingPrice: 880 }],
          stockPerWarehouse: { [whId]: 200 },
          status: 'active',
        },
      })
    ).json.product;

    const pPepsi = (
      await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          code: 'AN-2',
          name: 'بيبسي 1 لتر',
          category: 'مشروبات',
          brandId: brandPepsi.id,
          brand: brandPepsi.name,
          baseUnit: 'زجاجة',
          purchasePrice: 15,
          sellingPrice: 20,
          wholesaleSellingPrice: 20,
          retailSellingPrice: 25,
          stockPerWarehouse: { [whId]: 200 },
          status: 'active',
        },
      })
    ).json.product;

    const pOreo = (
      await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          code: 'AN-3',
          name: 'أوريو بسكويت',
          category: 'بسكويت',
          brandId: brandTiger.id,
          brand: brandTiger.name,
          baseUnit: 'باكو',
          purchasePrice: 8,
          sellingPrice: 10,
          wholesaleSellingPrice: 10,
          retailSellingPrice: 14,
          stockPerWarehouse: { [whId]: 200 },
          status: 'active',
        },
      })
    ).json.product;

    const colSnacks = (
      await req(baseUrl, 'POST', '/api/marketing/collections', {
        token: adminToken,
        body: { name: 'السناكس', productIds: [pTiger.id, pOreo.id] },
      })
    ).json.collection;
    const colDrinks = (
      await req(baseUrl, 'POST', '/api/marketing/collections', {
        token: adminToken,
        body: { name: 'مشروبات', productIds: [pPepsi.id] },
      })
    ).json.collection;

    const custW = (
      await req(baseUrl, 'POST', '/api/customers', {
        token: adminToken,
        body: { code: 'ACW-1', name: 'تاجر جملة النيل', phone: '01000011111', defaultSaleChannel: 'wholesale' },
      })
    ).json.customer;
    const custR = (
      await req(baseUrl, 'POST', '/api/customers', {
        token: adminToken,
        body: { code: 'ACR-1', name: 'عميل قطاعي سارة', phone: '01000022222', defaultSaleChannel: 'retail' },
      })
    ).json.customer;

    await req(baseUrl, 'POST', `/api/customers/${custW.id}/link-user`, {
      token: adminToken,
      body: { createUser: { username: 'an_cust_w', password: 'StrongPassword!1' } },
    });
    await req(baseUrl, 'POST', `/api/customers/${custR.id}/link-user`, {
      token: adminToken,
      body: { createUser: { username: 'an_cust_r', password: 'StrongPassword!2' } },
    });
    const custWToken = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'an_cust_w', password: 'StrongPassword!1' } })).json.accessToken;
    const custRToken = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'an_cust_r', password: 'StrongPassword!2' } })).json.accessToken;

    // Create Marketing Manager (canManageMarketing=true, canViewReports=false) to verify RBAC COGS redaction
    const mktUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'مسؤول تسويق',
        username: 'mkt_viewer',
        password: 'StrongPassword!3',
        role: 'sales',
        permissions: { canView: true, canManageMarketing: true, canViewReports: false },
      },
    });
    assert.equal(mktUserRes.status, 201);
    const mktToken = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'mkt_viewer', password: 'StrongPassword!3' } })).json.accessToken;

    // Create Offers:
    // Offer 1: Retail 10% on Tiger (100 - 10% on 90 -> 81)
    const offDiscount = (
      await req(baseUrl, 'POST', '/api/marketing/offers', {
        token: adminToken,
        body: {
          title: 'خصم قطاعي تايجر 10%',
          offerType: 'single_product',
          discountType: 'percent',
          discountValue: 10,
          saleChannel: 'retail',
          targetProductIds: [pTiger.id],
          isActive: true,
          isPublished: true,
          status: 'published',
        },
      })
    ).json.offer;

    // Offer 2: Wholesale Buy 5 Oreo, Get 2 Free Gift
    const offGift = (
      await req(baseUrl, 'POST', '/api/marketing/offers', {
        token: adminToken,
        body: {
          title: 'اشتري 5 أوريو واحصل على 2 مجانا',
          offerType: 'buy_x_get_y',
          discountType: 'buy_x_get_y',
          buyQty: 5,
          getQty: 2,
          saleChannel: 'wholesale',
          targetProductIds: [pOreo.id],
          isActive: true,
          isPublished: true,
          status: 'published',
        },
      })
    ).json.offer;

    // Date windows: Current 10-day window [curFrom..today], Previous 10-day window [prevFrom..prevTo]
    const today = new Date().toISOString().slice(0, 10);
    const curFrom = addDaysYmd(today, -9);
    const prevTo = addDaysYmd(curFrom, -1);
    const prevFrom = addDaysYmd(prevTo, -9);

    // Seed PREVIOUS period sales:
    // - 1 wholesale invoice with 20x pPepsi (date = prevFrom + 1)
    // - 1 wholesale invoice with 10x pTiger (date = prevFrom + 2)
    const prevInv1 = await req(baseUrl, 'POST', '/api/invoices/sales', {
      token: adminToken,
      body: {
        type: 'sales',
        date: addDaysYmd(prevFrom, 1),
        customerId: custW.id,
        warehouseId: whId,
        cashboxId: cbId,
        paymentType: 'cash',
        saleChannel: 'wholesale',
        items: [{ productId: pPepsi.id, unit: 'زجاجة', unitFactor: 1, quantity: 20, unitPrice: 20 }],
      },
    });
    assert.equal(prevInv1.status, 201);

    const prevInv2 = await req(baseUrl, 'POST', '/api/invoices/sales', {
      token: adminToken,
      body: {
        type: 'sales',
        date: addDaysYmd(prevFrom, 2),
        customerId: custW.id,
        warehouseId: whId,
        cashboxId: cbId,
        paymentType: 'cash',
        saleChannel: 'wholesale',
        items: [{ productId: pTiger.id, unit: 'قطعة', unitFactor: 1, quantity: 10, unitPrice: 70 }],
      },
    });
    assert.equal(prevInv2.status, 201);

    // Seed CURRENT period sales & orders:
    // Order A (Wholesale, Offer 2 Free Gift): 5x pOreo (10 each = 50) + 2 free gift (COGS 2*8 = 16, paid COGS 5*8 = 40 -> total COGS = 56)
    const ordGift = (
      await req(baseUrl, 'POST', '/api/orders', {
        token: custWToken,
        body: { items: [{ productId: pOreo.id, unit: 'باكو', quantity: 5 }] },
      })
    ).json.order;
    await req(baseUrl, 'POST', `/api/orders/${ordGift.id}/approve`, { token: adminToken, body: {} });
    const convGift = await req(baseUrl, 'POST', `/api/orders/${ordGift.id}/convert-to-invoice`, {
      token: adminToken,
      body: { warehouseId: whId, cashboxId: cbId, paymentType: 'cash', status: 'confirmed' },
    });
    assert.equal(convGift.status, 201);

    // Order B (Retail, Offer 1 10% off Tiger): 5x pTiger (regular 90, 10% off -> 81 each = 405; offerDiscount = 45; COGS = 5*50 = 250)
    const ordRetail = (
      await req(baseUrl, 'POST', '/api/orders', {
        token: custRToken,
        body: { items: [{ productId: pTiger.id, unit: 'قطعة', quantity: 5 }] },
      })
    ).json.order;
    await req(baseUrl, 'POST', `/api/orders/${ordRetail.id}/approve`, { token: adminToken, body: {} });
    const convRetail = await req(baseUrl, 'POST', `/api/orders/${ordRetail.id}/convert-to-invoice`, {
      token: adminToken,
      body: { warehouseId: whId, cashboxId: cbId, paymentType: 'cash', status: 'confirmed' },
    });
    assert.equal(convRetail.status, 201);

    // Direct wholesale invoice #3 (1 carton = 10x pTiger at 680 + 40x pPepsi at 20 -> gross 1480; COGS 10*50 + 40*15 = 1100)
    const curInvTigerCarton = (
      await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          type: 'sales',
          date: today,
          customerId: custW.id,
          warehouseId: whId,
          cashboxId: cbId,
          paymentType: 'cash',
          saleChannel: 'wholesale',
          items: [
            { productId: pTiger.id, unit: 'كرتونة', unitFactor: 10, quantity: 1, unitPrice: 680 },
            { productId: pPepsi.id, unit: 'زجاجة', unitFactor: 1, quantity: 40, unitPrice: 20 },
          ],
        },
      })
    ).json.invoice;

    // Direct wholesale invoice #4 for pPepsi alone (30x pPepsi = 600; COGS 30*15 = 450)
    await req(baseUrl, 'POST', '/api/invoices/sales', {
      token: adminToken,
      body: {
        type: 'sales',
        date: today,
        customerId: custW.id,
        warehouseId: whId,
        cashboxId: cbId,
        paymentType: 'cash',
        saleChannel: 'wholesale',
        items: [{ productId: pPepsi.id, unit: 'زجاجة', unitFactor: 1, quantity: 30, unitPrice: 20 }],
      },
    });

    // Direct wholesale invoice #5 for pPepsi alone (5x pPepsi = 100; COGS 5*15 = 75), PLUS a FULL sales return on it!
    const invPepsiToReturn = (
      await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          type: 'sales',
          date: today,
          customerId: custW.id,
          warehouseId: whId,
          cashboxId: cbId,
          paymentType: 'cash',
          saleChannel: 'wholesale',
          items: [{ productId: pPepsi.id, unit: 'زجاجة', unitFactor: 1, quantity: 5, unitPrice: 20 }],
        },
      })
    ).json.invoice;

    // Partial return on curInvTigerCarton for 15x pPepsi? Wait: curInvTigerCarton had 40x pPepsi, let's return 10x pPepsi + full 5x pPepsi on invPepsiToReturn
    const retRes1 = await req(baseUrl, 'POST', '/api/invoices/returns', {
      token: adminToken,
      body: {
        type: 'sales_return',
        originalInvoiceId: invPepsiToReturn.id,
        date: today,
        refundType: 'cash',
        cashboxId: cbId,
        items: [{ productId: pPepsi.id, unit: 'زجاجة', unitFactor: 1, quantity: 5, unitPrice: 20 }],
      },
    });
    assert.equal(retRes1.status, 201);

    const retRes2 = await req(baseUrl, 'POST', '/api/invoices/returns', {
      token: adminToken,
      body: {
        type: 'sales_return',
        originalInvoiceId: curInvTigerCarton.id,
        date: today,
        refundType: 'cash',
        cashboxId: cbId,
        items: [{ productId: pPepsi.id, unit: 'زجاجة', unitFactor: 1, quantity: 10, unitPrice: 20 }],
      },
    });
    assert.equal(retRes2.status, 201);

    // Check summary math for current period [curFrom..today]:
    // Gross paid sales before discounts:
    //   Order A (wholesale): 5*10 = 50 (plus 2 free gift, regularUnitPrice=0 on gift/free gift item excluded from gross paid)
    //   Order B (retail): 5*90 = 450 regular -> 405 net (discount 45)
    //   Inv #3 (wholesale): 680 + 800 = 1480
    //   Inv #4 (wholesale): 600
    //   Inv #5 (wholesale): 100
    // Total grossSalesBeforeDiscounts = 50 + 450 + 1480 + 600 + 100 = 2680
    // Total Discounts = 45
    // Total Returns = 100 + 200 = 300
    // Net Revenue = (50 + 405 + 1480 + 600 + 100) - 300 = 2635 - 300 = 2335
    // Paid COGS = (5*8=40) + (5*50=250) + (10*50 + 40*15 = 1100) + (30*15 = 450) + (5*15 = 75) = 1915
    // Free Gift Cost = 2*8 = 16
    // Returned COGS = (5+10)*15 = 225
    // Net COGS = 1915 + 16 - 225 = 1706
    // Net Profit = 2335 - 1706 = 629!

    await test('2. Net quantities after returns, distinct invoice counts, COGS, Free Gift Cost, Discounts, and Net Profit match to the cent', async () => {
      const res = await req(
        baseUrl,
        'GET',
        `/api/reports/store-analytics?dateFrom=${curFrom}&dateTo=${today}`,
        { token: adminToken }
      );
      assert.equal(res.status, 200);
      const a = res.json.analytics;
      assert.equal(a.hasData, true);
      assert.equal(a.summary.confirmedInvoicesCount, 5);
      assert.equal(a.summary.returnsCount, 2);
      assert.equal(a.summary.grossSalesBeforeDiscounts, 2680);
      assert.equal(a.summary.totalDiscounts, 45);
      assert.equal(a.summary.returnsTotal, 300);
      assert.equal(a.summary.netRevenue, 2335);
      assert.equal(a.summary.freeGiftCost, 16);
      assert.equal(a.summary.freeGiftBaseQty, 2);
      assert.equal(a.summary.netCogs, 1706);
      assert.equal(a.summary.netProfit, 629);

      // Net Sold Base Qty:
      // pPepsi: (40 + 30 + 5) - (5 + 10) = 60 -> #1 Best Seller!
      // pTiger: 5 (retail) + 10 (carton wholesale) = 15 -> #2 Best Seller!
      // pOreo: 5 paid (+ 2 gift) -> 5 paid netSoldBaseQty, 7 netTotalBaseQty -> #3!
      assert.equal(a.bestSellers[0].productId, pPepsi.id);
      assert.equal(a.bestSellers[0].netSoldBaseQty, 60);
      assert.equal(a.bestSellers[1].productId, pTiger.id);
      assert.equal(a.bestSellers[1].netSoldBaseQty, 15);
      assert.equal(a.bestSellers[2].productId, pOreo.id);
      assert.equal(a.bestSellers[2].netSoldBaseQty, 5);
      assert.equal(a.bestSellers[2].netTotalBaseQty, 7);

      // Most requested by distinct net invoice count:
      // pPepsi had 3 invoices (#3, #4, #5), #5 was 100% returned -> netInvoiceCount = 2, confirmedInvoiceCount = 3
      // pTiger had 2 invoices (#OrderB, #3) -> netInvoiceCount = 2 (tie broken by net qty -> pPepsi #1, pTiger #2)
      const pepsiReq = a.mostRequested.find((r) => r.productId === pPepsi.id);
      assert.equal(pepsiReq.confirmedInvoiceCount, 3);
      assert.equal(pepsiReq.netInvoiceCount, 2);
    });

    await test('3. Period-over-period growth (fastestGrowing), bySection, byBrand, and newArrivals are real and accurate', async () => {
      const res = await req(
        baseUrl,
        'GET',
        `/api/reports/store-analytics?dateFrom=${curFrom}&dateTo=${today}`,
        { token: adminToken }
      );
      const a = res.json.analytics;
      assert.equal(a.filters.hasComparisonPeriod, true);
      // Previous period had: pPepsi = 20, pTiger = 10, pOreo = 0
      // Current period has:  pPepsi = 60 (+200%!), pTiger = 15 (+50%!), pOreo = 5 paid (new in period)
      const fgPepsi = a.fastestGrowing.find((x) => x.productId === pPepsi.id);
      const fgTiger = a.fastestGrowing.find((x) => x.productId === pTiger.id);
      const fgOreo = a.fastestGrowing.find((x) => x.productId === pOreo.id);
      assert.equal(fgPepsi.previousNetSoldBaseQty, 20);
      assert.equal(fgPepsi.growthDeltaQty, 40);
      assert.equal(fgPepsi.growthPercent, 200);
      assert.equal(fgTiger.previousNetSoldBaseQty, 10);
      assert.equal(fgTiger.growthPercent, 50);
      assert.equal(fgOreo.isNewGrowthInPeriod, true);
      assert.equal(fgOreo.growthPercent, null); // honest null instead of fake %

      // Fastest growing order: measured % growth sorted DESC -> pPepsi (200%) > pTiger (50%)
      assert.equal(a.fastestGrowing[0].productId, pPepsi.id);
      assert.equal(a.fastestGrowing[1].productId, pTiger.id);

      // By Collection & Brand
      const snacksBucket = a.bestSellersByCollection.find((c) => c.collectionId === colSnacks.id);
      const drinksBucket = a.bestSellersByCollection.find((c) => c.collectionId === colDrinks.id);
      assert.ok(snacksBucket && drinksBucket);
      assert.equal(snacksBucket.topProducts[0].productId, pTiger.id);
      assert.equal(drinksBucket.topProducts[0].productId, pPepsi.id);

      const tigerBrandBucket = a.bestSellersByBrand.find((b) => b.brandId === brandTiger.id);
      assert.ok(tigerBrandBucket);
      assert.equal(tigerBrandBucket.topProducts[0].productId, pTiger.id);

      // New Arrivals contains all 3 real active products with real stock & revenue
      assert.equal(a.newArrivals.length, 3);
    });

    await test('4. Wholesale vs Retail channel split & offer performance reports are exact', async () => {
      const resAll = await req(
        baseUrl,
        'GET',
        `/api/reports/store-analytics?dateFrom=${curFrom}&dateTo=${today}`,
        { token: adminToken }
      );
      const { wholesale, retail } = resAll.json.analytics.channelBreakdown;
      // Retail had Order B only: 405 net revenue, 45 discount, 250 net COGS, 155 net profit
      assert.equal(retail.confirmedInvoicesCount, 1);
      assert.equal(retail.netRevenue, 405);
      assert.equal(retail.totalDiscounts, 45);
      assert.equal(retail.netCogs, 250);
      assert.equal(retail.netProfit, 155);

      // Wholesale: 2335 - 405 = 1930 net revenue, 16 free gift cost, 1706 - 250 = 1456 net COGS, 474 net profit
      assert.equal(wholesale.confirmedInvoicesCount, 4);
      assert.equal(wholesale.netRevenue, 1930);
      assert.equal(wholesale.freeGiftCost, 16);
      assert.equal(wholesale.netCogs, 1456);
      assert.equal(wholesale.netProfit, 474);

      // Filtering by retail returns only retail numbers & retail offers
      const resRetOnly = await req(
        baseUrl,
        'GET',
        `/api/reports/store-analytics?dateFrom=${curFrom}&dateTo=${today}&saleChannel=retail`,
        { token: adminToken }
      );
      assert.equal(resRetOnly.json.analytics.summary.netRevenue, 405);
      assert.equal(resRetOnly.json.analytics.bestSellers.length, 1);
      assert.equal(resRetOnly.json.analytics.bestSellers[0].productId, pTiger.id);

      // Offer Performance
      const offers = resAll.json.analytics.offerPerformance;
      const perfDiscount = offers.find((o) => o.offerId === offDiscount.id);
      const perfGift = offers.find((o) => o.offerId === offGift.id);
      assert.equal(perfDiscount.invoicedCount, 1);
      assert.equal(perfDiscount.retailInvoicedCount, 1);
      assert.equal(perfDiscount.discountGiven, 45);
      assert.equal(perfDiscount.appliedRedemptionsCount, 1);
      assert.equal(perfGift.invoicedCount, 1);
      assert.equal(perfGift.wholesaleInvoicedCount, 1);
      assert.equal(perfGift.freeGiftUnits, 2);
      assert.equal(perfGift.freeGiftCost, 16);
    });

    await test('5. Auto-refresh after new invoice confirmation + published catalog rankings + RBAC security', async () => {
      // RBAC: Customer gets 403
      const custRes = await req(baseUrl, 'GET', '/api/reports/store-analytics', { token: custWToken });
      assert.equal(custRes.status, 403);

      // RBAC: Marketing manager without canViewReports can view analytics quantities/revenue, NEVER COGS/Profit
      const mktRes = await req(
        baseUrl,
        'GET',
        `/api/reports/store-analytics?dateFrom=${curFrom}&dateTo=${today}`,
        { token: mktToken }
      );
      assert.equal(mktRes.status, 200);
      assert.equal(mktRes.json.analytics.canViewFinancialProfit, false);
      assert.equal(mktRes.json.analytics.summary.netProfit, undefined);
      assert.equal(mktRes.json.analytics.summary.netCogs, undefined);
      assert.equal(mktRes.json.analytics.summary.freeGiftCost, undefined);

      // Check published storefront catalog before new mega sale
      const pubBefore = await req(baseUrl, 'GET', '/api/marketing/published', { token: custWToken });
      assert.equal(pubBefore.status, 200);
      assert.equal(pubBefore.json.marketing.bestSellerProductIds[0], pPepsi.id);
      const verBefore = pubBefore.json.version;

      // Confirm a huge sale on Oreo (100x) -> Oreo immediately jumps to #1 best seller and bumps catalog version!
      const megaOreo = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          type: 'sales',
          date: today,
          customerId: custW.id,
          warehouseId: whId,
          cashboxId: cbId,
          paymentType: 'cash',
          saleChannel: 'wholesale',
          items: [{ productId: pOreo.id, unit: 'باكو', unitFactor: 1, quantity: 100, unitPrice: 10 }],
        },
      });
      assert.equal(megaOreo.status, 201);

      const analyticsAfter = await req(
        baseUrl,
        'GET',
        `/api/reports/store-analytics?dateFrom=${curFrom}&dateTo=${today}`,
        { token: adminToken }
      );
      assert.equal(analyticsAfter.json.analytics.bestSellers[0].productId, pOreo.id);
      assert.equal(analyticsAfter.json.analytics.bestSellers[0].netSoldBaseQty, 105);

      const pubAfter = await req(baseUrl, 'GET', '/api/marketing/published', { token: custWToken });
      assert.equal(pubAfter.json.marketing.bestSellerProductIds[0], pOreo.id);
      assert.notEqual(pubAfter.json.version, verBefore);
      // Customer catalog never leaks profit or COGS
      assert.equal(pubAfter.json.marketing.summary, undefined);
    });

    await test('6. Independent GET /api/marketing/offers-report enforces auth/RBAC, returns full offer breakdown & reconciles returns without double-counting', async () => {
      // Unauthenticated -> 401
      const unauth = await req(baseUrl, 'GET', '/api/marketing/offers-report');
      assert.equal(unauth.status, 401);

      // Customer -> 403
      const custRes = await req(baseUrl, 'GET', '/api/marketing/offers-report', { token: custWToken });
      assert.equal(custRes.status, 403);

      // Admin -> 200 with full financial & breakdown fields
      const adminRes = await req(
        baseUrl,
        'GET',
        `/api/marketing/offers-report?dateFrom=${curFrom}&dateTo=${today}`,
        { token: adminToken }
      );
      assert.equal(adminRes.status, 200);
      assert.equal(adminRes.json.ok, true);
      const adminReport = adminRes.json.report;
      assert.ok(adminReport, 'report payload missing');
      assert.equal(adminReport.canViewFinancialProfit, true);
      assert.ok(Array.isArray(adminReport.offers));

      const discountRow = adminReport.offers.find((o) => o.offerId === offDiscount.id);
      const giftRow = adminReport.offers.find((o) => o.offerId === offGift.id);
      assert.ok(discountRow, 'Discount offer row missing');
      assert.ok(giftRow, 'Gift offer row missing');

      // Offer 1 (10% retail Tiger): 5 * 81 = 405 revenue, 45 savings, 250 cost, 155 actual profit
      assert.equal(discountRow.validityStatus, 'active');
      assert.equal(discountRow.usageCount, 1);
      assert.equal(discountRow.invoicedCount, 1);
      assert.equal(discountRow.netRevenueOnOffer, 405);
      assert.equal(discountRow.customerSavings, 45);
      assert.equal(discountRow.totalCost, 250);
      assert.equal(discountRow.actualProfit, 155);
      assert.ok(Array.isArray(discountRow.itemsSold) && discountRow.itemsSold.length >= 1);
      assert.ok(Array.isArray(discountRow.customers) && discountRow.customers.length === 1);
      assert.ok(Array.isArray(discountRow.invoices) && discountRow.invoices.length === 1);

      // Offer 2 (Buy 5 Oreo, Get 2 Free Gift): 50 revenue, 56 cost (5*8 + 2*8), -6 profit, 2 free gift units
      assert.equal(giftRow.validityStatus, 'active');
      assert.equal(giftRow.invoicedCount, 1);
      assert.equal(giftRow.netRevenueOnOffer, 50);
      assert.equal(giftRow.freeGiftUnits, 2);
      assert.equal(giftRow.totalCost, 56);
      assert.equal(giftRow.actualProfit, -6);
      assert.ok(giftRow.customerSavings >= 20, 'Free gift retail value must count toward customer savings');
      assert.ok(Array.isArray(giftRow.itemsSold) && giftRow.itemsSold.length >= 1);
      assert.ok(Array.isArray(giftRow.representatives));

      // Marketing viewer without canViewReports -> 200 with cost/profit strictly redacted
      const mktRes = await req(
        baseUrl,
        'GET',
        `/api/marketing/offers-report?dateFrom=${curFrom}&dateTo=${today}`,
        { token: mktToken }
      );
      assert.equal(mktRes.status, 200);
      const mktReport = mktRes.json.report;
      assert.equal(mktReport.canViewFinancialProfit, false);
      const mktDiscount = mktReport.offers.find((o) => o.offerId === offDiscount.id);
      assert.equal(mktDiscount.totalCost, undefined);
      assert.equal(mktDiscount.actualProfit, undefined);
      assert.equal(mktDiscount.profitMarginPct, undefined);
      assert.equal(mktDiscount.returnedCogsOnOfferInvoices, undefined);
      if (Array.isArray(mktDiscount.itemsSold) && mktDiscount.itemsSold[0]) {
        assert.equal(mktDiscount.itemsSold[0].cost, undefined);
      }
      if (Array.isArray(mktDiscount.invoices) && mktDiscount.invoices[0]) {
        assert.equal(mktDiscount.invoices[0].invoiceCost, undefined);
      }
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

await runModeSuite('JSON Ledger', null);
await runModeSuite('PostgreSQL pg-mem', createPgMemPool());

console.log(`\nALL STAGE 4 REAL STORE ANALYTICS TESTS PASSED (${passed} checks)!`);
