import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_selim_ecomm_test_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'test_jwt_secret_key_for_ecommerce_offers_invoices_2026_secure';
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

// ---------------------------------------------------------------------------
// 1. Safe non-destructive pre-v27 PG migration verification
// ---------------------------------------------------------------------------
await test('0. Pre-v27 PG migration adds new tables/columns without modifying existing balances, stock, or invoices', async () => {
  const schemaSql = fs.readFileSync(path.join(process.cwd(), 'server', 'db', 'schema.sql'), 'utf8');
  const v27Marker = '-- 64.';
  const cutIdx = schemaSql.indexOf(v27Marker);
  assert.ok(cutIdx > 0, 'schema.sql must contain Section 64 marker');

  const preV27Sql = schemaSql
    .slice(0, cutIdx)
    .replace(/DO \$\$[\s\S]*?\$\$;/g, '');

  const memPool = createPgMemPool();
  await memPool.query(preV27Sql);

  await memPool.query(
    `INSERT INTO customers (id, code, name, current_balance, opening_balance) VALUES ('CUST-PRE', 'CP-1', 'عميل ما قبل التطوير', 1500.75, 1500.75)`
  );
  await memPool.query(`INSERT INTO warehouses (id, code, name, is_default) VALUES ('WH-PRE', 'WP-1', 'مخزن رئيسي', TRUE)`);
  await memPool.query(`INSERT INTO cashboxes (id, name, current_balance, is_default) VALUES ('CB-PRE', 'خزينة', 2000, TRUE)`);
  await memPool.query(
    `INSERT INTO products (id, code, name, category, base_unit, purchase_price, selling_price, stock_per_warehouse)
     VALUES ('PRD-PRE', 'PP-1', 'منتج قديم', 'عام', 'قطعة', 40, 55, '{"WH-PRE": 25}'::jsonb)`
  );
  await memPool.query(
    `INSERT INTO invoices (id, invoice_number, type, date, warehouse_id, warehouse_name, customer_id, payment_type, cashbox_id, subtotal, grand_total, remaining_amount, created_by)
     VALUES ('INV-PRE', 'INV-2026-0001', 'sales', '2026-03-01', 'WH-PRE', 'مخزن رئيسي', 'CUST-PRE', 'credit', 'CB-PRE', 550, 550, 550, 'admin')`
  );

  const init = await initializeSchema(memPool);
  assert.equal(init.success, true, init.error || 'v27 upgrade failed');

  const custCheck = (await memPool.query(`SELECT current_balance, default_sale_channel FROM customers WHERE id = 'CUST-PRE'`)).rows[0];
  assert.equal(Number(custCheck.current_balance), 1500.75);
  assert.ok(custCheck.default_sale_channel === 'wholesale' || custCheck.default_sale_channel === null);

  const prodCheck = (await memPool.query(`SELECT selling_price, wholesale_selling_price, retail_selling_price, stock_per_warehouse FROM products WHERE id = 'PRD-PRE'`)).rows[0];
  assert.equal(Number(prodCheck.selling_price), 55);
  assert.equal(Number(prodCheck.stock_per_warehouse['WH-PRE']), 25);

  const invCheck = (await memPool.query(`SELECT grand_total, remaining_amount, sale_channel FROM invoices WHERE id = 'INV-PRE'`)).rows[0];
  assert.equal(Number(invCheck.grand_total), 550);
  assert.equal(Number(invCheck.remaining_amount), 550);
  assert.ok(invCheck.sale_channel === 'wholesale' || invCheck.sale_channel === null);

  await memPool.query(`INSERT INTO customers (id, code, name) VALUES ('CUST-POST', 'CP-2', 'عميل جديد')`);
  const postCustCheck = (await memPool.query(`SELECT default_sale_channel FROM customers WHERE id = 'CUST-POST'`)).rows[0];
  assert.equal(postCustCheck.default_sale_channel, 'wholesale');

  const redemptionsCheck = await memPool.query(`SELECT COUNT(*) AS cnt FROM offer_redemptions`);
  assert.equal(Number(redemptionsCheck.rows[0].cnt), 0);
});

async function runModeSuite(modeLabel, pgPool = null) {
  console.log(`\n=== E-Commerce Pricing, Channels, Bundles, Gifts, Quota & Atomic Invoicing (${modeLabel}) ===`);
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
      body: { fullName: 'مدير التجارة', username: 'ecomm_admin', password: 'StrongPassword!2026' },
    });
    const adminLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'ecomm_admin', password: 'StrongPassword!2026' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.accessToken;

    const bootData = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const whMainId = bootData.warehouses[0].id;
    const cashboxMainId = bootData.cashboxes[0].id;

    const enablePriceView = await req(baseUrl, 'PUT', '/api/admin/settings', {
      token: adminToken,
      body: { mobileConfig: { allowCustomerPriceView: true, enableCustomerApp: true } },
    });
    assert.equal(enablePriceView.status, 200);

    // Explicitly set global min order to 0 for this fixture suite (dedicated tests enforce 1500 default)
    const disableMinOrder = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
      token: adminToken,
      body: { defaultMinOrderAmount: 0 },
    });
    assert.equal(disableMinOrder.status, 200);

    // Seed 3 products with distinct wholesale/retail prices & units
    const p1Res = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        code: 'EC-1',
        barcode: '622111001',
        name: 'شيبسي تايجر عائلي',
        category: 'سناكس',
        baseUnit: 'قطعة',
        purchasePrice: 60,
        sellingPrice: 80,
        wholesaleSellingPrice: 80,
        retailSellingPrice: 100,
        isFeatured: true,
        wholesaleTiers: [{ id: 't1', name: 'جملة 5+', minQty: 5, unitName: 'قطعة', price: 75 }],
        units: [
          {
            id: 'u_ec1_ctn',
            name: 'كرتونة',
            conversionFactor: 10,
            purchasePrice: 600,
            sellingPrice: 780,
            wholesaleSellingPrice: 780,
            retailSellingPrice: 950,
          },
        ],
        stockPerWarehouse: { [whMainId]: 50 },
        status: 'active',
      },
    });
    assert.equal(p1Res.status, 201);
    const p1 = p1Res.json.product;

    const p2Res = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        code: 'EC-2',
        barcode: '622111002',
        name: 'بيبسي 1 لتر',
        category: 'مشروبات',
        baseUnit: 'زجاجة',
        purchasePrice: 15,
        sellingPrice: 20,
        wholesaleSellingPrice: 20,
        retailSellingPrice: 25,
        stockPerWarehouse: { [whMainId]: 40 },
        status: 'active',
      },
    });
    assert.equal(p2Res.status, 201);
    const p2 = p2Res.json.product;

    const p3Res = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        code: 'EC-3',
        barcode: '622111003',
        name: 'بسكويت أوريو',
        category: 'بسكويت',
        baseUnit: 'باكو',
        purchasePrice: 8,
        sellingPrice: 10,
        wholesaleSellingPrice: 10,
        retailSellingPrice: 14,
        stockPerWarehouse: { [whMainId]: 10 },
        status: 'active',
      },
    });
    assert.equal(p3Res.status, 201);
    const p3 = p3Res.json.product;

    // Seed wholesale customer (with lower historical wholesale price) & retail customer
    const cWholesaleRes = await req(baseUrl, 'POST', '/api/customers', {
      token: adminToken,
      body: {
        code: 'CW-1',
        name: 'تاجر جملة الأمل',
        phone: '01010101001',
        address: 'الجيزة',
        defaultSaleChannel: 'wholesale',
        openingBalance: 100,
        currentBalance: 100,
        priceHistory: { [p1.id]: [{ price: 78, unit: 'قطعة', date: '2026-02-01' }] },
      },
    });
    assert.equal(cWholesaleRes.status, 201);
    const custWholesale = cWholesaleRes.json.customer;

    const cRetailRes = await req(baseUrl, 'POST', '/api/customers', {
      token: adminToken,
      body: {
        code: 'CR-1',
        name: 'عميل قطاعي كريم',
        phone: '01010101002',
        address: 'القاهرة',
        defaultSaleChannel: 'retail',
        openingBalance: 0,
        priceHistory: { [p1.id]: [{ price: 70, unit: 'قطعة', date: '2026-02-01' }] },
      },
    });
    assert.equal(cRetailRes.status, 201);
    const custRetail = cRetailRes.json.customer;

    await req(baseUrl, 'POST', `/api/customers/${custWholesale.id}/link-user`, {
      token: adminToken,
      body: { createUser: { username: 'cust_wholesale', password: 'StrongPassword!1' } },
    });
    await req(baseUrl, 'POST', `/api/customers/${custRetail.id}/link-user`, {
      token: adminToken,
      body: { createUser: { username: 'cust_retail', password: 'StrongPassword!2' } },
    });
    const tokenWholesale = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'cust_wholesale', password: 'StrongPassword!1' } })).json.accessToken;
    const tokenRetail = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'cust_retail', password: 'StrongPassword!2' } })).json.accessToken;

    await test('1. Channel pricing isolation (wholesale vs retail) + published marketing channel map & banner metadata', async () => {
      // Create wholesale-only percent offer (10%) on p1
      const offWh = await req(baseUrl, 'POST', '/api/marketing/offers', {
        token: adminToken,
        body: {
          title: 'خصم جملة تايجر 10%',
          offerType: 'single_product',
          discountType: 'percent',
          discountValue: 10,
          applyToPricing: true,
          saleChannel: 'wholesale',
          targetProductIds: [p1.id],
          isActive: true,
          isPublished: true,
          status: 'published',
        },
      });
      assert.equal(offWh.status, 201);

      // Create retail-only fixed_price offer (92) on p1
      const offRet = await req(baseUrl, 'POST', '/api/marketing/offers', {
        token: adminToken,
        body: {
          title: 'سعر قطاعي خاص 92',
          offerType: 'single_product',
          discountType: 'fixed_price',
          offerPrice: 92,
          applyToPricing: true,
          saleChannel: 'retail',
          targetProductIds: [p1.id],
          isActive: true,
          isPublished: true,
          status: 'published',
        },
      });
      assert.equal(offRet.status, 201);

      // Create banner with placement & badge metadata
      const banRes = await req(baseUrl, 'POST', '/api/marketing/banners', {
        token: adminToken,
        body: {
          title: 'عروض الأسبوع',
          targetType: 'offers',
          placement: 'home_mid',
          badgeText: 'خصم حتى 40%',
          ctaText: 'اكتشف العروض',
          accentTheme: 'amber_red',
        },
      });
      assert.equal(banRes.status, 201);
      assert.equal(banRes.json.banner.placement, 'home_mid');
      assert.equal(banRes.json.banner.badgeText, 'خصم حتى 40%');

      const pubWh = await req(baseUrl, 'GET', '/api/marketing/published', { token: tokenWholesale });
      assert.equal(pubWh.status, 200);
      assert.equal(pubWh.json.marketing.defaultSaleChannel, 'wholesale');
      const p1PriceWh = pubWh.json.marketing.productPricingById[p1.id];
      // Wholesale uses customer priceHistory (78) with 10% wholesale discount -> 70.2
      assert.equal(p1PriceWh.wholesale.regularPrice, 78);
      assert.equal(p1PriceWh.wholesale.effectivePrice, 70.2);
      // Retail view in catalog ignores wholesale tiers/priceHistory and uses retailSellingPrice 100 -> 92
      assert.equal(p1PriceWh.retail.regularPrice, 100);
      assert.equal(p1PriceWh.retail.effectivePrice, 92);

      // Preview cart on wholesale vs retail verifies tiers & history don't bleed into retail
      const prevWh = await req(baseUrl, 'POST', '/api/marketing/preview-cart', {
        token: tokenWholesale,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 5 }] },
      });
      assert.equal(prevWh.status, 200);
      assert.equal(prevWh.json.preview.saleChannel, 'wholesale');
      // 5 qty hits tier 75 (< 78), 10% wholesale offer -> 67.5 * 5 = 337.5
      assert.equal(prevWh.json.preview.items[0].regularUnitPrice, 75);
      assert.equal(prevWh.json.preview.grandTotal, 337.5);

      const prevRet = await req(baseUrl, 'POST', '/api/marketing/preview-cart', {
        token: tokenRetail,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 5 }] },
      });
      assert.equal(prevRet.status, 200);
      assert.equal(prevRet.json.preview.saleChannel, 'retail');
      // Retail ignores wholesale tiers & history -> base 100, retail offer 92 -> 92 * 5 = 460
      assert.equal(prevRet.json.preview.items[0].regularUnitPrice, 100);
      assert.equal(prevRet.json.preview.grandTotal, 460);

      // Delete those 2 offers to keep clean slate for bundle/gift/quota tests
      await req(baseUrl, 'DELETE', `/api/marketing/offers/${offWh.json.offer.id}`, { token: adminToken });
      await req(baseUrl, 'DELETE', `/api/marketing/offers/${offRet.json.offer.id}`, { token: adminToken });
    });

    await test('2. Bundle offer calculates complete sets cleanly without double discounting leftover qty', async () => {
      // Bundle: 2x p1 (80 each = 160) + 1x p2 (20 each = 20) = 180 regular -> bundle fixed_price 150 (discount 30 per set)
      const bundleRes = await req(baseUrl, 'POST', '/api/marketing/offers', {
        token: adminToken,
        body: {
          title: 'باقة السناكس والمشروبات',
          offerType: 'bundle',
          discountType: 'fixed_price',
          offerPrice: 150,
          saleChannel: 'wholesale',
          bundleItems: [
            { productId: p1.id, unit: 'قطعة', quantity: 2 },
            { productId: p2.id, unit: 'زجاجة', quantity: 1 },
          ],
          priority: 20,
          isActive: true,
          isPublished: true,
          status: 'published',
        },
      });
      assert.equal(bundleRes.status, 201);
      const bundleId = bundleRes.json.offer.id;
      assert.equal(bundleRes.json.offer.allowRepeat, false, 'Bundle repetition must default to disabled');
      assert.equal(bundleRes.json.offer.maxRepeatsPerInvoice, 1, 'Default bundle cap must be one set');

      // Also add a 10% p1 single offer to prove bundled quantities of p1 are NOT double discounted
      const extraP1Offer = await req(baseUrl, 'POST', '/api/marketing/offers', {
        token: adminToken,
        body: {
          title: 'خصم 10% على الفردي',
          offerType: 'single_product',
          discountType: 'percent',
          discountValue: 10,
          saleChannel: 'wholesale',
          targetProductIds: [p1.id],
          priority: 5,
          isActive: true,
          isPublished: true,
          status: 'published',
        },
      });
      assert.equal(extraP1Offer.status, 201);

      // Cart has 3x p1 (custWholesale regular = 78 -> 2 bundled + 1 leftover) and 1x p2 (20 -> 1 bundled)
      // Bundle regular = 2*78 + 1*20 = 176 -> bundle target 150 => bundle discount = 26
      // Leftover 1x p1 gets 10% of 78 = 7.8 => leftover net = 70.2
      // Grand total = 150 + 70.2 = 220.2
      const prev = await req(baseUrl, 'POST', '/api/marketing/preview-cart', {
        token: tokenWholesale,
        body: {
          items: [
            { productId: p1.id, unit: 'قطعة', quantity: 3 },
            { productId: p2.id, unit: 'زجاجة', quantity: 1 },
          ],
        },
      });
      assert.equal(prev.status, 200);
      assert.equal(prev.json.preview.subtotalBeforeDiscount, 254); // 3*78 + 20
      assert.equal(prev.json.preview.offerDiscountTotal, 33.8); // 26 + 7.8
      assert.equal(prev.json.preview.grandTotal, 220.2);

      await req(baseUrl, 'DELETE', `/api/marketing/offers/${extraP1Offer.json.offer.id}`, { token: adminToken });

      // One bundle set is applied; leftover quantity uses the 5-unit tier price (75), not historical unit price (78).
      const defaultSingleSet = await req(baseUrl, 'POST', '/api/marketing/preview-cart', {
        token: tokenWholesale,
        body: {
          items: [
            { productId: p1.id, unit: 'قطعة', quantity: 5 },
            { productId: p2.id, unit: 'زجاجة', quantity: 2 },
          ],
        },
      });
      assert.equal(defaultSingleSet.status, 200);
      assert.equal(defaultSingleSet.json.preview.grandTotal, 395);

      // Admin may explicitly allow repetition and cap it at two sets per invoice.
      const repeatUpdate = await req(baseUrl, 'PUT', `/api/marketing/offers/${bundleId}`, {
        token: adminToken,
        body: { allowRepeat: true, maxRepeatsPerInvoice: 2 },
      });
      assert.ok([200, 201].includes(repeatUpdate.status), JSON.stringify(repeatUpdate.json));
      assert.equal(repeatUpdate.json.offer?.allowRepeat, true, 'Admin repeat opt-in must persist on the saved bundle');
      assert.equal(repeatUpdate.json.offer?.maxRepeatsPerInvoice, 2, 'Saved bundle repeat cap must be two');

      const twoSets = await req(baseUrl, 'POST', '/api/marketing/preview-cart', {
        token: tokenWholesale,
        body: {
          items: [
            { productId: p1.id, unit: 'قطعة', quantity: 5 },
            { productId: p2.id, unit: 'زجاجة', quantity: 2 },
          ],
        },
      });
      assert.equal(twoSets.status, 200);
      assert.equal(twoSets.json.preview.grandTotal, 375, 'Two 150 EGP bundle sets plus the one remaining p1 unit at its 75 EGP tier price must be charged');

      const cappedSets = await req(baseUrl, 'POST', '/api/marketing/preview-cart', {
        token: tokenWholesale,
        body: {
          items: [
            { productId: p1.id, unit: 'قطعة', quantity: 8 },
            { productId: p2.id, unit: 'زجاجة', quantity: 4 },
          ],
        },
      });
      assert.equal(cappedSets.status, 200);
      // Two 150 EGP bundle sets plus four leftover p1 units at the applicable 75 EGP tier and two p2 units at 20 EGP each = 640.
      assert.equal(cappedSets.json.preview.grandTotal, 640, 'Two bundle sets plus all remaining quantities must use their applicable tier prices');

      await req(baseUrl, 'DELETE', `/api/marketing/offers/${bundleId}`, { token: adminToken });
    });

    await test('3. Buy X Get Y free gift creates separate isFreeGift row, validates total stock (paid + gift), and deducts stock once with COGS', async () => {
      // Offer: buy 4x p3 (stock=10), get 2 free p3
      const giftOfferRes = await req(baseUrl, 'POST', '/api/marketing/offers', {
        token: adminToken,
        body: {
          title: 'اشتري 4 اوريو واحصل على 2 هدية',
          offerType: 'buy_x_get_y',
          discountType: 'buy_x_get_y',
          buyQty: 4,
          getQty: 2,
          saleChannel: 'wholesale',
          targetProductIds: [p3.id],
          isActive: true,
          isPublished: true,
          status: 'published',
        },
      });
      assert.equal(giftOfferRes.status, 201);
      const giftOfferId = giftOfferRes.json.offer.id;

      // Preview 8x p3 -> earns 4 free (8 + 4 = 12 > stock 10)
      const prev8 = await req(baseUrl, 'POST', '/api/marketing/preview-cart', {
        token: tokenWholesale,
        body: { items: [{ productId: p3.id, unit: 'باكو', quantity: 8 }] },
      });
      assert.equal(prev8.status, 200);
      assert.equal(prev8.json.preview.freeGiftItems.length, 1);
      assert.equal(prev8.json.preview.freeGiftItems[0].quantity, 4);
      assert.equal(prev8.json.preview.freeGiftItems[0].unitPrice, 0);
      assert.equal(prev8.json.preview.freeGiftItems[0].isFreeGift, true);
      assert.equal(prev8.json.preview.grandTotal, 80); // 8 * 10, 4 free

      // Creating order for 8x p3 MUST fail INSUFFICIENT_STOCK because 8 paid + 4 gift = 12 > 10!
      const overOrder = await req(baseUrl, 'POST', '/api/orders', {
        token: tokenWholesale,
        body: { items: [{ productId: p3.id, unit: 'باكو', quantity: 8 }] },
      });
      assert.equal(overOrder.status, 409);
      assert.equal(overOrder.json.code, 'INSUFFICIENT_AVAILABLE_STOCK');

      // Now order 4x p3 + 2 free = 6 total <= 10 -> succeeds!
      const okOrderRes = await req(baseUrl, 'POST', '/api/orders', {
        token: tokenWholesale,
        body: { items: [{ productId: p3.id, unit: 'باكو', quantity: 4 }] },
      });
      assert.equal(okOrderRes.status, 201);
      const giftOrd = okOrderRes.json.order;
      assert.equal(giftOrd.items.length, 2);
      const giftRow = giftOrd.items.find((i) => i.isFreeGift);
      assert.ok(giftRow, 'Order must contain explicit free gift row');
      assert.equal(giftRow.quantity, 2);
      assert.equal(giftRow.unitPrice, 0);
      assert.equal(giftRow.giftSourceOfferId, giftOfferId);
      assert.equal(giftOrd.totalAmount, 40);
      // Security: customer order never exposes purchasePriceAtTime
      assert.equal(giftRow.purchasePriceAtTime, undefined);

      // Simulate stock dropping from 10 -> 5 via inventory adjustment before approval (4 + 2 = 6 > 5)
      const adjDownRes = await req(baseUrl, 'POST', '/api/inventory/adjust', {
        token: adminToken,
        body: {
          productId: p3.id,
          warehouseId: whMainId,
          newQuantity: 5,
          reason: 'تلف قبل الاعتماد',
        },
      });
      assert.equal(adjDownRes.status, 200);

      const staleApprove = await req(baseUrl, 'POST', `/api/orders/${giftOrd.id}/approve`, {
        token: adminToken,
        body: {},
      });
      assert.equal(staleApprove.status, 409);
      assert.equal(staleApprove.json.code, 'INSUFFICIENT_AVAILABLE_STOCK');

      // Restore stock back to 10 before approving and converting
      const restockRes = await req(baseUrl, 'POST', '/api/inventory/adjust', {
        token: adminToken,
        body: {
          productId: p3.id,
          warehouseId: whMainId,
          newQuantity: 10,
          reason: 'توريد تعويضي',
        },
      });
      assert.equal(restockRes.status, 200);

      const appGift = await req(baseUrl, 'POST', `/api/orders/${giftOrd.id}/approve`, {
        token: adminToken,
        body: {},
      });
      assert.equal(appGift.status, 200);

      // Convert gift order to confirmed invoice atomically (with concurrent duplicate call!)
      const [conv1, conv2] = await Promise.all([
        req(baseUrl, 'POST', `/api/orders/${giftOrd.id}/convert-to-invoice`, {
          token: adminToken,
          headers: { 'Idempotency-Key': 'gift-conv-key-1' },
          body: { warehouseId: whMainId, cashboxId: cashboxMainId, paymentType: 'credit', status: 'confirmed' },
        }),
        req(baseUrl, 'POST', `/api/orders/${giftOrd.id}/convert-to-invoice`, {
          token: adminToken,
          headers: { 'Idempotency-Key': 'gift-conv-key-1' },
          body: { warehouseId: whMainId, cashboxId: cashboxMainId, paymentType: 'credit', status: 'confirmed' },
        }),
      ]);
      const statuses = [conv1.status, conv2.status].sort();
      assert.equal(statuses[1], 201);
      assert.ok(statuses[0] === 200 || statuses[0] === 201 || statuses[0] === 409);

      const invCreated = (conv1.status === 201 ? conv1 : conv2).json.invoice;
      assert.equal(invCreated.grandTotal, 40);
      assert.equal(invCreated.items.length, 2);
      const invGiftItem = invCreated.items.find((i) => i.isFreeGift);
      assert.ok(invGiftItem);
      assert.equal(invGiftItem.quantity, 2);
      assert.equal(invGiftItem.unitPrice, 0);
      assert.equal(invGiftItem.purchasePriceAtTime, 8, 'COGS must be recorded for free gifts');

      // Second call with DIFFERENT idempotencyKey must be rejected with 409 ORDER_ALREADY_INVOICED
      const secondConv = await req(baseUrl, 'POST', `/api/orders/${giftOrd.id}/convert-to-invoice`, {
        token: adminToken,
        headers: { 'Idempotency-Key': 'gift-conv-key-DIFFERENT' },
        body: { warehouseId: whMainId, cashboxId: cashboxMainId, paymentType: 'credit' },
      });
      assert.equal(secondConv.status, 409);
      assert.equal(secondConv.json.code, 'ORDER_ALREADY_INVOICED');

      const bootCheck = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      const p3After = bootCheck.products.find((x) => x.id === p3.id);
      const whCustAfter = bootCheck.customers.find((c) => c.id === custWholesale.id);
      // 10 - (4 paid + 2 free gift) = 4
      assert.equal(p3After.stockPerWarehouse[whMainId], 4, 'Stock deducted once for both paid + gift');
      // 100 initial + 40 invoice = 140
      assert.equal(whCustAfter.currentBalance, 140);

      await req(baseUrl, 'DELETE', `/api/marketing/offers/${giftOfferId}`, { token: adminToken });
    });

    await test('4. cart_total discount + usage quotas (maxTotalUses, maxUsesPerCustomer) + cancellation frees quota + conflict policies', async () => {
      // Offer A: cart_total min 200 -> 30 off, maxTotalUses = 1, maxUsesPerCustomer = 1, priority = 10
      const cartOfferRes = await req(baseUrl, 'POST', '/api/marketing/offers', {
        token: adminToken,
        body: {
          title: 'خصم سلة 30 ج فوق 200',
          offerType: 'cart_total',
          discountType: 'fixed_amount',
          discountValue: 30,
          minCartTotal: 200,
          saleChannel: 'retail',
          maxTotalUses: 1,
          maxUsesPerCustomer: 1,
          priority: 10,
          isActive: true,
          isPublished: true,
          status: 'published',
        },
      });
      assert.equal(cartOfferRes.status, 201);
      const cartOfferId = cartOfferRes.json.offer.id;

      // Below threshold: 1x p1 retail = 100 (< 200) -> no cart discount
      const belowPrev = await req(baseUrl, 'POST', '/api/marketing/preview-cart', {
        token: tokenRetail,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 1 }] },
      });
      assert.equal(belowPrev.json.preview.cartOfferDiscount, 0);
      assert.equal(belowPrev.json.preview.grandTotal, 100);

      // Above threshold: 2x p1 retail + 2x p2 retail = 200 + 50 = 250 -> 30 off = 220
      const abovePrev = await req(baseUrl, 'POST', '/api/marketing/preview-cart', {
        token: tokenRetail,
        body: {
          items: [
            { productId: p1.id, unit: 'قطعة', quantity: 2 },
            { productId: p2.id, unit: 'زجاجة', quantity: 2 },
          ],
        },
      });
      assert.equal(abovePrev.json.preview.cartOfferId, cartOfferId);
      assert.equal(abovePrev.json.preview.cartOfferDiscount, 30);
      assert.equal(abovePrev.json.preview.grandTotal, 220);

      // Place order #1 -> consumes quota 1/1
      const ord1Res = await req(baseUrl, 'POST', '/api/orders', {
        token: tokenRetail,
        body: {
          items: [
            { productId: p1.id, unit: 'قطعة', quantity: 2 },
            { productId: p2.id, unit: 'زجاجة', quantity: 2 },
          ],
        },
      });
      assert.equal(ord1Res.status, 201);
      const ord1 = ord1Res.json.order;
      assert.equal(ord1.cartOfferDiscount, 30);
      assert.equal(ord1.totalAmount, 220);

      // Order #2 preview while quota is 1/1 exhausted -> cart discount skipped!
      const exhaustedPrev = await req(baseUrl, 'POST', '/api/marketing/preview-cart', {
        token: tokenRetail,
        body: {
          items: [
            { productId: p1.id, unit: 'قطعة', quantity: 2 },
            { productId: p2.id, unit: 'زجاجة', quantity: 2 },
          ],
        },
      });
      assert.equal(exhaustedPrev.json.preview.cartOfferDiscount, 0);
      assert.equal(exhaustedPrev.json.preview.grandTotal, 250);
      assert.ok((exhaustedPrev.json.preview.skippedOffersDueToLimit || []).some((s) => s.offerId === cartOfferId));

      // Cancel Order #1 -> frees quota back to 0/1!
      const cancelOrd1 = await req(baseUrl, 'POST', `/api/orders/${ord1.id}/cancel`, {
        token: tokenRetail,
        body: { reason: 'تغيير رأي' },
      });
      assert.equal(cancelOrd1.status, 200);

      // Now Order #3 gets the cartOffer again, approves, converts to invoice with cartOfferDiscount preserved!
      const ord3Res = await req(baseUrl, 'POST', '/api/orders', {
        token: tokenRetail,
        body: {
          items: [
            { productId: p1.id, unit: 'قطعة', quantity: 2 },
            { productId: p2.id, unit: 'زجاجة', quantity: 2 },
          ],
        },
      });
      assert.equal(ord3Res.status, 201);
      const ord3 = ord3Res.json.order;
      assert.equal(ord3.cartOfferDiscount, 30);
      assert.equal(ord3.totalAmount, 220);

      await req(baseUrl, 'POST', `/api/orders/${ord3.id}/approve`, { token: adminToken, body: {} });
      const convOrd3 = await req(baseUrl, 'POST', `/api/orders/${ord3.id}/convert-to-invoice`, {
        token: adminToken,
        body: { warehouseId: whMainId, cashboxId: cashboxMainId, paymentType: 'credit', status: 'confirmed' },
      });
      assert.equal(convOrd3.status, 201);
      const inv3 = convOrd3.json.invoice;
      assert.equal(inv3.saleChannel, 'retail');
      assert.equal(inv3.subtotal, 250);
      assert.equal(inv3.cartOfferDiscount, 30);
      assert.equal(inv3.discountTotal, 30);
      assert.equal(inv3.grandTotal, 220);

      // Retail customer balance increased by 220 (exact grandTotal, no accounting drift)
      const bootAfterInv3 = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(bootAfterInv3.customers.find((c) => c.id === custRetail.id).currentBalance, 220);

      // Conflict policy test: highest_priority wins over higher discount, allow_stacking stacks when no priority-lock
      await req(baseUrl, 'DELETE', `/api/marketing/offers/${cartOfferId}`, { token: adminToken });

      const lowDiscHighPrio = await req(baseUrl, 'POST', '/api/marketing/offers', {
        token: adminToken,
        body: {
          title: 'أولوية عالية 5%',
          offerType: 'single_product',
          discountType: 'percent',
          discountValue: 5,
          saleChannel: 'retail',
          conflictPolicy: 'highest_priority',
          priority: 99,
          targetProductIds: [p1.id],
          isActive: true,
          isPublished: true,
          status: 'published',
        },
      });
      const highDiscLowPrio = await req(baseUrl, 'POST', '/api/marketing/offers', {
        token: adminToken,
        body: {
          title: 'خصم أكبر 20%',
          offerType: 'single_product',
          discountType: 'percent',
          discountValue: 20,
          saleChannel: 'retail',
          conflictPolicy: 'highest_priority',
          priority: 1,
          targetProductIds: [p1.id],
          isActive: true,
          isPublished: true,
          status: 'published',
        },
      });

      const prioPrev = await req(baseUrl, 'POST', '/api/marketing/preview-cart', {
        token: tokenRetail,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 1 }] },
      });
      assert.equal(prioPrev.json.preview.items[0].appliedOfferId, lowDiscHighPrio.json.offer.id);
      assert.equal(prioPrev.json.preview.grandTotal, 95); // 5% off 100 won by priority!

      // Switch to allow_stacking: 10% + 10 fixed_amount
      await req(baseUrl, 'DELETE', `/api/marketing/offers/${lowDiscHighPrio.json.offer.id}`, { token: adminToken });
      await req(baseUrl, 'DELETE', `/api/marketing/offers/${highDiscLowPrio.json.offer.id}`, { token: adminToken });

      const s1 = await req(baseUrl, 'POST', '/api/marketing/offers', {
        token: adminToken,
        body: {
          title: 'تراكم 10%',
          offerType: 'single_product',
          discountType: 'percent',
          discountValue: 10,
          saleChannel: 'retail',
          allowStacking: true,
          conflictPolicy: 'allow_stacking',
          priority: 20,
          targetProductIds: [p1.id],
          isActive: true,
          isPublished: true,
          status: 'published',
        },
      });
      const s2 = await req(baseUrl, 'POST', '/api/marketing/offers', {
        token: adminToken,
        body: {
          title: 'تراكم 5 ج',
          offerType: 'single_product',
          discountType: 'fixed_amount',
          discountValue: 5,
          saleChannel: 'retail',
          allowStacking: true,
          conflictPolicy: 'allow_stacking',
          priority: 10,
          targetProductIds: [p1.id],
          isActive: true,
          isPublished: true,
          status: 'published',
        },
      });
      const stackPrev = await req(baseUrl, 'POST', '/api/marketing/preview-cart', {
        token: tokenRetail,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 1 }] },
      });
      // 100 -> 10% off (90) -> -5 = 85
      assert.equal(stackPrev.json.preview.grandTotal, 85);
      assert.equal(stackPrev.json.preview.appliedOfferIds.length, 2);

      await req(baseUrl, 'DELETE', `/api/marketing/offers/${s1.json.offer.id}`, { token: adminToken });
      await req(baseUrl, 'DELETE', `/api/marketing/offers/${s2.json.offer.id}`, { token: adminToken });

      // Legacy rows may still carry conflict_policy=allow_stacking, but stacking must remain opt-in.
      const legacyStackA = await req(baseUrl, 'POST', '/api/marketing/offers', {
        token: adminToken,
        body: {
          title: 'سياسة تراكم قديمة 10%',
          offerType: 'single_product',
          discountType: 'percent',
          discountValue: 10,
          saleChannel: 'retail',
          allowStacking: false,
          conflictPolicy: 'allow_stacking',
          targetProductIds: [p1.id],
          isActive: true,
          isPublished: true,
          status: 'published',
        },
      });
      const legacyStackB = await req(baseUrl, 'POST', '/api/marketing/offers', {
        token: adminToken,
        body: {
          title: 'سياسة تراكم قديمة 5 جنيه',
          offerType: 'single_product',
          discountType: 'fixed_amount',
          discountValue: 5,
          saleChannel: 'retail',
          allowStacking: false,
          conflictPolicy: 'allow_stacking',
          targetProductIds: [p1.id],
          isActive: true,
          isPublished: true,
          status: 'published',
        },
      });
      const legacyStackPreview = await req(baseUrl, 'POST', '/api/marketing/preview-cart', {
        token: tokenRetail,
        body: { items: [{ productId: p1.id, unit: 'قطعة', quantity: 1 }] },
      });
      assert.equal(legacyStackPreview.json.preview.grandTotal, 90, 'Legacy conflict policy must not stack when explicit opt-in is false');
      assert.equal(legacyStackPreview.json.preview.appliedOfferIds.length, 1, 'Only the best single discount may apply without explicit opt-in');
      await req(baseUrl, 'DELETE', `/api/marketing/offers/${legacyStackA.json.offer.id}`, { token: adminToken });
      await req(baseUrl, 'DELETE', `/api/marketing/offers/${legacyStackB.json.offer.id}`, { token: adminToken });
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

await runModeSuite('JSON Ledger', null);
await runModeSuite('PostgreSQL pg-mem', createPgMemPool());

console.log(`\nALL E-COMMERCE PRICING / BUNDLES / GIFTS / INVOICING TESTS PASSED (${passed} checks)!`);
