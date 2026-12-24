import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_selim_marketing_test_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'test_jwt_secret_key_for_marketing_offers_collections_2026_secure';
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

const VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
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

async function req(baseUrl, method, urlPath, { token, body } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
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

async function runSuite(modeLabel, pgPool = null) {
  console.log(`\n=== Marketing Offers, Hierarchical Collections & Banners Tests (${modeLabel}) ===`);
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
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const bootRes = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: { fullName: 'مدير النظام والعروض', username: 'mkt_admin', password: 'StrongPassword!2026' },
    });
    assert.equal(bootRes.status, 201);

    const adminLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'mkt_admin', password: 'StrongPassword!2026' },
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

    // Create 3 products
    const p1 = (
      await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          code: 'MKT-001',
          name: 'شيبسي عائلي بالملح والخل',
          category: 'سناكس',
          baseUnit: 'كيس',
          units: [{ id: 'u-ctn1', name: 'كرتونة', conversionFactor: 12, sellingPrice: 120, purchasePrice: 95 }],
          purchasePrice: 8,
          sellingPrice: 12,
          stockPerWarehouse: { [whMainId]: 500 },
        },
      })
    ).json.product;
    const p2 = (
      await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          code: 'MKT-002',
          name: 'تايجر بالجبنة المتبلة',
          category: 'سناكس',
          baseUnit: 'كيس',
          purchasePrice: 7,
          sellingPrice: 10,
          stockPerWarehouse: { [whMainId]: 400 },
        },
      })
    ).json.product;
    const p3 = (
      await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          code: 'MKT-003',
          name: 'كرانشي شطة وليمون',
          category: 'سناكس',
          baseUnit: 'كيس',
          purchasePrice: 6,
          sellingPrice: 100,
          stockPerWarehouse: { [whMainId]: 300 },
        },
      })
    ).json.product;

    // Create representative (default no canManageMarketing), unauthorized staff, authorized marketing staff, and 2 customers
    await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        username: 'mkt_rep',
        fullName: 'مندوب مبيعات',
        password: 'StrongPassword!2026',
        role: 'representative',
      },
    });
    const repToken = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'mkt_rep', password: 'StrongPassword!2026' },
      })
    ).json.accessToken;

    await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        username: 'mkt_staff_no_perm',
        fullName: 'موظف بدون صلاحية تسويق',
        password: 'StrongPassword!2026',
        role: 'sales',
        permissions: { canView: true, canManageSales: true, canManageMarketing: false, canManageSettings: true },
      },
    });
    const staffNoPermToken = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'mkt_staff_no_perm', password: 'StrongPassword!2026' },
      })
    ).json.accessToken;

    await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        username: 'mkt_staff_allowed',
        fullName: 'مدير تسويق مفوض',
        password: 'StrongPassword!2026',
        role: 'sales',
        permissions: { canView: true, canManageMarketing: true },
      },
    });
    const staffAllowedToken = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'mkt_staff_allowed', password: 'StrongPassword!2026' },
      })
    ).json.accessToken;

    const custAReg = await req(baseUrl, 'POST', '/api/auth/register', {
      body: {
        role: 'customer',
        fullName: 'عميل جملة النصر',
        username: 'mkt_cust_a',
        password: 'StrongPassword!2026',
        phone: '01033311101',
      },
    });
    assert.equal(custAReg.status, 201);
    assert.equal(custAReg.json.pendingActivation, true);
    assert.ok(!custAReg.json.accessToken, 'Pending customer must not receive token');
    const custAId = custAReg.json.customerProfile.id;
    assert.equal(
      (await req(baseUrl, 'POST', `/api/customers/${custAId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: 100 },
      })).status,
      200
    );
    const custAToken = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'mkt_cust_a', password: 'StrongPassword!2026' },
      })
    ).json.accessToken;

    const custBReg = await req(baseUrl, 'POST', '/api/auth/register', {
      body: {
        role: 'customer',
        fullName: 'عميل تجزئة السلام',
        username: 'mkt_cust_b',
        password: 'StrongPassword!2026',
        phone: '01033311102',
      },
    });
    assert.equal(custBReg.status, 201);
    assert.equal(custBReg.json.pendingActivation, true);
    assert.ok(!custBReg.json.accessToken, 'Pending customer must not receive token');
    const custBId = custBReg.json.customerProfile.id;
    assert.equal(
      (await req(baseUrl, 'POST', `/api/customers/${custBId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: 100 },
      })).status,
      200
    );
    const custBToken = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'mkt_cust_b', password: 'StrongPassword!2026' },
      })
    ).json.accessToken;

    let snacksId;
    let chipsyId;
    let tigerId;
    let uploadedMediaUrl;

    await test(`[${modeLabel}] 1. RBAC blocks rep, customer & staff without canManageMarketing; grants authorized marketing staff`, async () => {
      for (const tk of [repToken, staffNoPermToken, custAToken]) {
        const g = await req(baseUrl, 'GET', '/api/marketing/admin', { token: tk });
        assert.equal(g.status, 403);
        const c = await req(baseUrl, 'POST', '/api/marketing/collections', { token: tk, body: { name: 'غير مصرح' } });
        assert.equal(c.status, 403);
        const o = await req(baseUrl, 'POST', '/api/marketing/offers', { token: tk, body: { title: 'غير مصرح' } });
        assert.equal(o.status, 403);
        const b = await req(baseUrl, 'POST', '/api/marketing/banners', { token: tk, body: { title: 'غير مصرح' } });
        assert.equal(b.status, 403);
        const u = await req(baseUrl, 'POST', '/api/marketing/media/upload', { token: tk, body: { dataUrl: VALID_PNG_DATA_URL } });
        assert.equal(u.status, 403);
      }

      const okAdmin = await req(baseUrl, 'GET', '/api/marketing/admin', { token: staffAllowedToken });
      assert.equal(okAdmin.status, 200);
      assert.equal(okAdmin.json.ok, true);
    });

    await test(`[${modeLabel}] 2. Disk media upload validates MIME/magic bytes, enforces auth & blocks path traversal`, async () => {
      // Malicious XSS / fake dataUrl rejected
      const badUpload = await req(baseUrl, 'POST', '/api/marketing/media/upload', {
        token: adminToken,
        body: { dataUrl: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==' },
      });
      assert.equal(badUpload.status, 400);

      const jsUpload = await req(baseUrl, 'POST', '/api/marketing/media/upload', {
        token: adminToken,
        body: { dataUrl: 'javascript:alert(1)' },
      });
      assert.equal(jsUpload.status, 400);

      // Valid PNG upload saves file on disk & returns lightweight URL
      const up = await req(baseUrl, 'POST', '/api/marketing/media/upload', {
        token: adminToken,
        body: { dataUrl: VALID_PNG_DATA_URL, scope: 'collection', entityId: 'snacks' },
      });
      assert.equal(up.status, 200);
      uploadedMediaUrl = up.json.imageUrl;
      assert.ok(uploadedMediaUrl.startsWith('/api/marketing/media/'), `Unexpected media URL: ${uploadedMediaUrl}`);

      // Unauthenticated GET blocked
      const unauthImg = await req(baseUrl, 'GET', uploadedMediaUrl);
      assert.equal(unauthImg.status, 401);

      // Authenticated customer GET with ?token= succeeds and returns image/png
      const cleanPath = uploadedMediaUrl.split('?')[0];
      const okImg = await req(baseUrl, 'GET', `${cleanPath}?token=${encodeURIComponent(custAToken)}`);
      assert.equal(okImg.status, 200);
      assert.equal(okImg.res.headers.get('content-type'), 'image/png');

      // Traversal attempt blocked
      const trav = await req(baseUrl, 'GET', `/api/marketing/media/..%2F..%2Fpackage.json?token=${encodeURIComponent(adminToken)}`);
      assert.ok(trav.status === 400 || trav.status === 404);
    });

    await test(`[${modeLabel}] 3. Unlimited collections tree CRUD, cycle rejection, visibility propagation & dependency-checked delete`, async () => {
      const rootRes = await req(baseUrl, 'POST', '/api/marketing/collections', {
        token: staffAllowedToken,
        body: { name: 'سناكس', imageUrl: uploadedMediaUrl, sortOrder: 1, isActive: true },
      });
      assert.equal(rootRes.status, 201);
      snacksId = rootRes.json.collection.id;

      const childRes = await req(baseUrl, 'POST', '/api/marketing/collections', {
        token: adminToken,
        body: { name: 'شيبسي', parentId: snacksId, sortOrder: 1, isActive: true },
      });
      assert.equal(childRes.status, 201);
      chipsyId = childRes.json.collection.id;

      const grandChildRes = await req(baseUrl, 'POST', '/api/marketing/collections', {
        token: adminToken,
        body: { name: 'تايجر عائلي', parentId: chipsyId, sortOrder: 1, isActive: true },
      });
      assert.equal(grandChildRes.status, 201);
      tigerId = grandChildRes.json.collection.id;

      // Cycle detection: cannot move root 'سناكس' under its own grandchild 'تايجر عائلي'
      const cycleRes = await req(baseUrl, 'PUT', `/api/marketing/collections/${snacksId}`, {
        token: adminToken,
        body: { parentId: tigerId },
      });
      assert.ok(cycleRes.status === 400 || cycleRes.status === 409);

      // Hide parent -> hides parent, child, and grandchild from customer /published
      await req(baseUrl, 'PUT', `/api/marketing/collections/${snacksId}`, {
        token: adminToken,
        body: { isActive: false },
      });
      const hiddenPub = await req(baseUrl, 'GET', '/api/marketing/published', { token: custAToken });
      assert.equal(hiddenPub.status, 200);
      assert.equal(hiddenPub.json.marketing.collections.length, 0);

      // Restore visibility & rename grandchild
      await req(baseUrl, 'PUT', `/api/marketing/collections/${snacksId}`, {
        token: adminToken,
        body: { isActive: true },
      });
      await req(baseUrl, 'PUT', `/api/marketing/collections/${tigerId}`, {
        token: adminToken,
        body: { name: 'تايجر ومقرمشات' },
      });

      const visPub = await req(baseUrl, 'GET', '/api/marketing/published', { token: custAToken });
      assert.equal(visPub.json.marketing.collections.length, 3);
      assert.ok(visPub.json.marketing.collections.some((c) => c.name === 'تايجر ومقرمشات'));

      // Safe delete check: deleting 'شيبسي' (which has child 'تايجر ومقرمشات') without force=true fails 409
      const blockedDel = await req(baseUrl, 'DELETE', `/api/marketing/collections/${chipsyId}`, {
        token: adminToken,
      });
      assert.equal(blockedDel.status, 409);
      assert.equal(blockedDel.json.code, 'COLLECTION_HAS_DEPENDENCIES');

      // Delete a temporary leaf with force=true after linking p1 -> succeeds and leaves p1 intact in /api/products
      const tempCol = (
        await req(baseUrl, 'POST', '/api/marketing/collections', {
          token: adminToken,
          body: { name: 'قسم مؤقت', productIds: [p1.id] },
        })
      ).json.collection;

      const blockedTempDel = await req(baseUrl, 'DELETE', `/api/marketing/collections/${tempCol.id}`, {
        token: adminToken,
      });
      assert.equal(blockedTempDel.status, 409);

      const forceTempDel = await req(baseUrl, 'DELETE', `/api/marketing/collections/${tempCol.id}?force=true`, {
        token: adminToken,
      });
      assert.equal(forceTempDel.status, 200);
    });

    await test(`[${modeLabel}] 4. Multi-collection product assignment produces ZERO product duplication in DB`, async () => {
      const beforeProds = (await req(baseUrl, 'GET', '/api/products', { token: adminToken })).json.products;
      const beforeCount = beforeProds.length;

      // Assign p1 to all 3 collections simultaneously
      const assignRes = await req(baseUrl, 'POST', '/api/marketing/collections/assign-products', {
        token: adminToken,
        body: { collectionIds: [snacksId, chipsyId, tigerId], productIds: [p1.id, p2.id] },
      });
      assert.equal(assignRes.status, 200);

      const afterProds = (await req(baseUrl, 'GET', '/api/products', { token: adminToken })).json.products;
      assert.equal(afterProds.length, beforeCount, 'Assigning products to multiple collections must NEVER duplicate DB products');

      const pub = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custAToken })).json.marketing;
      for (const cid of [snacksId, chipsyId, tigerId]) {
        const col = pub.collections.find((c) => c.id === cid);
        assert.ok(col && col.directProductIds.includes(p1.id));
        assert.ok(col.directProductIds.includes(p2.id));
      }
    });

    let createdOffers = [];
    await test(`[${modeLabel}] 5. All 9 offer types, multi-image gallery, time window, customer targeting, base price immutability & order enforcement`, async () => {
      const enablePriceView = await req(baseUrl, 'PUT', '/api/admin/settings', {
        token: adminToken,
        body: { mobileConfig: { allowCustomerPriceView: true, enableCustomerApp: true } },
      });
      assert.equal(enablePriceView.status, 200);

      const typesToCreate = [
        { offerType: 'single_product', title: 'عرض منتج واحد', discountType: 'fixed_price', offerPrice: 9.5, targetProductIds: [p1.id], unit: 'كيس', applyToPricing: true },
        { offerType: 'group', title: 'عرض مجموعة سناكس', discountType: 'percent', discountValue: 10, targetCollectionIds: [snacksId], applyToPricing: true },
        { offerType: 'section', title: 'عرض قسم تايجر', discountType: 'fixed_amount', discountValue: 2, targetCollectionIds: [tigerId], applyToPricing: true },
        { offerType: 'selected_products', title: 'عرض أصناف مختارة', discountType: 'fixed_price', offerPrice: 80, targetProductIds: [p3.id], targetCustomerIds: [custAId], applyToPricing: true, badgeText: 'خصم VIP' },
        { offerType: 'time_limited', title: 'عرض محدود منتهي', discountType: 'fixed_price', offerPrice: 5, targetProductIds: [p2.id], endsAt: new Date(Date.now() - 3600 * 1000).toISOString(), applyToPricing: true },
        { offerType: 'new_arrivals', title: 'وصل حديثاً', discountType: 'none', targetProductIds: [p1.id, p2.id], applyToPricing: false },
        { offerType: 'flash_deal', title: 'عرض فلاش 24 ساعة', discountType: 'percent', discountValue: 5, targetProductIds: [p2.id], endsAt: new Date(Date.now() + 3600 * 1000).toISOString(), applyToPricing: true },
        { offerType: 'image_banner', title: 'بانر عرض مصور', discountType: 'none', applyToPricing: false },
        {
          offerType: 'multi_product',
          title: 'تشكيلة مقرمشات متعددة',
          discountType: 'none',
          targetProductIds: [p1.id, p2.id, p3.id],
          applyToPricing: false,
          images: [
            { imageUrl: VALID_PNG_DATA_URL, altText: 'صورة 1', sortOrder: 1, isPrimary: true },
            { imageUrl: uploadedMediaUrl, altText: 'صورة 2', sortOrder: 2, isPrimary: false },
          ],
        },
      ];

      for (let i = 0; i < typesToCreate.length; i += 1) {
        const res = await req(baseUrl, 'POST', '/api/marketing/offers', {
          token: staffAllowedToken,
          body: { ...typesToCreate[i], sortOrder: i + 1 },
        });
        assert.equal(res.status, 201, `Failed creating offer type ${typesToCreate[i].offerType}`);
        createdOffers.push(res.json.offer);
      }

      // Check multi-image persistence on multi_product offer
      const multiOffer = createdOffers.find((o) => o.offerType === 'multi_product');
      assert.equal(multiOffer.images.length, 2);
      assert.equal(multiOffer.images[0].isPrimary, true);
      assert.ok(multiOffer.images[0].imageUrl.startsWith('/api/marketing/media/'), 'Data URL on offer image must be saved to disk');

      // Base selling price of p3 MUST remain 100 in /api/products (never altered by offerPrice 80!)
      const p3Db = (await req(baseUrl, 'GET', '/api/products', { token: adminToken })).json.products.find((p) => p.id === p3.id);
      assert.equal(p3Db.sellingPrice, 100, 'Base product sellingPrice MUST remain 100');

      // Customer A sees VIP offer on p3 (price 80) AND does NOT see expired time_limited offer
      const pubA = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custAToken })).json.marketing;
      assert.ok(!pubA.offers.some((o) => o.title === 'عرض محدود منتهي'), 'Expired offer must be filtered');
      assert.ok(pubA.offers.some((o) => o.title === 'خصم VIP' || o.badgeText === 'خصم VIP'));
      assert.equal(pubA.productPricingById[p3.id]?.effectivePrice, 80);

      // Customer B does NOT see Cust A targeted offer -> pays regular 100 (or group 10% = 90 if in snacks, p3 wasn't linked to snacks!)
      const pubB = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custBToken })).json.marketing;
      assert.ok(!pubB.offers.some((o) => o.badgeText === 'خصم VIP'), 'Targeted offer must NOT leak to Customer B');
      assert.equal(pubB.productPricingById[p3.id]?.hasPromo, false);

      // Order placement server-side enforcement:
      const ordA = await req(baseUrl, 'POST', '/api/orders', {
        token: custAToken,
        body: {
          items: [{ productId: p3.id, unit: 'كيس', quantity: 2, unitPrice: 1 }],
          notes: 'اختبار تطبيق عرض عميل محدد',
        },
      });
      assert.equal(ordA.status, 201);
      assert.equal(ordA.json.order.items[0].unitPrice, 80);
      assert.equal(ordA.json.order.totalAmount, 160);

      const ordB = await req(baseUrl, 'POST', '/api/orders', {
        token: custBToken,
        body: {
          items: [{ productId: p3.id, unit: 'كيس', quantity: 2, unitPrice: 80 }],
          notes: 'اختبار رفض خصم لغير المستهدفين',
        },
      });
      assert.equal(ordB.status, 201);
      assert.equal(ordB.json.order.items[0].unitPrice, 100);
      assert.equal(ordB.json.order.totalAmount, 200);
    });

    await test(`[${modeLabel}] 6. allowCustomerPriceView=false hides prices from /api/marketing/published and bootstrap`, async () => {
      const updOff = await req(baseUrl, 'PUT', '/api/admin/settings', {
        token: adminToken,
        body: { mobileConfig: { allowCustomerPriceView: false, enableCustomerApp: true } },
      });
      assert.equal(updOff.status, 200);

      const hiddenPub = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custAToken })).json.marketing;
      assert.equal(hiddenPub.allowPriceView, false);
      assert.deepEqual(hiddenPub.productPricingById, {});

      const bootHidden = (await req(baseUrl, 'GET', '/api/sync/pull', { token: custAToken })).json;
      assert.equal(bootHidden.publishedMarketing.allowPriceView, false);
      assert.deepEqual(bootHidden.publishedMarketing.productPricingById, {});

      // Restore
      await req(baseUrl, 'PUT', '/api/admin/settings', {
        token: adminToken,
        body: { mobileConfig: { allowCustomerPriceView: true, enableCustomerApp: true } },
      });
    });

    await test(`[${modeLabel}] 7. Banners isStatic, durationMs, reorder & inactive-target filtering`, async () => {
      const targetOffer = createdOffers[0];
      const b1 = (
        await req(baseUrl, 'POST', '/api/marketing/banners', {
          token: adminToken,
          body: {
            title: 'بانر أول متحرك',
            imageUrl: uploadedMediaUrl,
            targetType: 'offer',
            targetId: targetOffer.id,
            offerId: targetOffer.id,
            isStatic: false,
            durationMs: 6000,
            sortOrder: 1,
          },
        })
      ).json.banner;

      const b2 = (
        await req(baseUrl, 'POST', '/api/marketing/banners', {
          token: adminToken,
          body: {
            title: 'بانر ثاني ثابت',
            imageUrl: uploadedMediaUrl,
            targetType: 'collection',
            targetId: snacksId,
            isStatic: true,
            durationMs: 4500,
            sortOrder: 2,
          },
        })
      ).json.banner;

      // Hidden target banner should NOT appear when target collection does not exist/inactive
      const hiddenCol = (
        await req(baseUrl, 'POST', '/api/marketing/collections', {
          token: adminToken,
          body: { name: 'قسم مخفي للبانر', isActive: false },
        })
      ).json.collection;

      await req(baseUrl, 'POST', '/api/marketing/banners', {
        token: adminToken,
        body: {
          title: 'بانر مرتبط بقسم مخفي',
          imageUrl: uploadedMediaUrl,
          targetType: 'collection',
          targetId: hiddenCol.id,
          isStatic: false,
          durationMs: 4500,
          sortOrder: 3,
        },
      });

      // Reorder b2 before b1
      const reord = await req(baseUrl, 'PUT', '/api/marketing/banners/reorder', {
        token: adminToken,
        body: {
          items: [
            { id: b2.id, sortOrder: 1 },
            { id: b1.id, sortOrder: 2 },
          ],
        },
      });
      assert.equal(reord.status, 200);

      const pub = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custAToken })).json.marketing;
      assert.equal(pub.banners.length, 2, 'Banner pointing to inactive collection must be excluded');
      assert.equal(pub.banners[0].id, b2.id);
      assert.equal(pub.banners[0].isStatic, true);
      assert.equal(pub.banners[1].id, b1.id);
      assert.equal(pub.banners[1].durationMs, 6000);
    });

    await test(`[${modeLabel}] 8. Real-time SSE broadcasts entity="marketing" to customer app on admin publish/mutation`, async () => {
      const controller = new AbortController();
      let receivedEvent = null;

      const streamRes = await fetch(`${baseUrl}/api/realtime/stream?token=${encodeURIComponent(custAToken)}`, {
        signal: controller.signal,
      });
      assert.equal(streamRes.status, 200);

      const reader = streamRes.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const readLoop = (async () => {
        try {
          while (!receivedEvent) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split('\n\n');
            buffer = frames.pop() || '';
            for (const frame of frames) {
              if (!frame.includes('event: data_changed')) continue;
              const dataLine = frame.split('\n').find((l) => l.startsWith('data:'));
              if (!dataLine) continue;
              const parsed = JSON.parse(dataLine.slice(5).trim());
              if (parsed.entity === 'marketing') {
                receivedEvent = parsed;
                break;
              }
            }
          }
        } catch {
          // aborted intentionally after assertion
        }
      })();

      // Trigger admin publish
      await new Promise((r) => setTimeout(r, 80));
      const pubTrigger = await req(baseUrl, 'POST', '/api/marketing/publish', { token: adminToken, body: {} });
      assert.equal(pubTrigger.status, 200);

      await Promise.race([
        readLoop,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out waiting for SSE marketing event')), 3000)),
      ]);
      controller.abort();
      assert.ok(receivedEvent && receivedEvent.entity === 'marketing');
    });

    await test(`[${modeLabel}] 9. Section 11 E2E: Sibling sub-collections (شيبسي vs تايجر), wholesale price isolation, offer disable live sync & storefront staff RBAC`, async () => {
      // Verify staffAllowedToken can also access /api/storefront/admin (fixed spread permission args)
      const sfStaffOk = await req(baseUrl, 'GET', '/api/storefront/admin', { token: staffAllowedToken });
      assert.equal(sfStaffOk.status, 200);

      // Set exclusive sibling sub-collections under سناكس: شيبسي=[p1], تايجر=[p2]
      const e2eChipsy = (
        await req(baseUrl, 'POST', '/api/marketing/collections', {
          token: adminToken,
          body: { name: 'شيبسي منفصل', parentId: snacksId, imageUrl: uploadedMediaUrl, productIds: [p1.id] },
        })
      ).json.collection;
      const e2eTiger = (
        await req(baseUrl, 'POST', '/api/marketing/collections', {
          token: adminToken,
          body: { name: 'تايجر منفصل', parentId: snacksId, imageUrl: uploadedMediaUrl, productIds: [p2.id] },
        })
      ).json.collection;

      // Draft offer -> verify hidden from customer before publish
      const draftOff = (
        await req(baseUrl, 'POST', '/api/marketing/offers', {
          token: adminToken,
          body: {
            offerType: 'section',
            title: 'مسودة عرض تايجر',
            targetCollectionIds: [e2eTiger.id],
            discountType: 'fixed_amount',
            discountValue: 1,
            applyToPricing: true,
            isActive: true,
            isPublished: false,
          },
        })
      ).json.offer;
      let custAPub = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custAToken })).json.marketing;
      assert.ok(!custAPub.offers.some((o) => o.id === draftOff.id), 'Draft offer must NOT appear to customers before publish');

      // Publish draft offer & create banner pointing to شيبسي
      await req(baseUrl, 'PUT', `/api/marketing/offers/${draftOff.id}`, {
        token: adminToken,
        body: { isPublished: true },
      });
      const bnrChipsy = (
        await req(baseUrl, 'POST', '/api/marketing/banners', {
          token: adminToken,
          body: {
            title: 'بانر شيبسي',
            imageUrl: uploadedMediaUrl,
            targetType: 'collection',
            targetId: e2eChipsy.id,
            isActive: true,
          },
        })
      ).json.banner;

      custAPub = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custAToken })).json.marketing;
      assert.ok(custAPub.offers.some((o) => o.id === draftOff.id), 'Published offer must appear immediately');
      assert.ok(custAPub.banners.some((b) => b.id === bnrChipsy.id && b.targetId === e2eChipsy.id));

      // Selecting تايجر must return ONLY تايجر products ([p2.id]) and never p1/p3
      const tigerNode = custAPub.collections.find((c) => c.id === e2eTiger.id);
      assert.deepEqual(tigerNode.recursiveProductIds, [p2.id]);
      const chipsyNode = custAPub.collections.find((c) => c.id === e2eChipsy.id);
      assert.deepEqual(chipsyNode.recursiveProductIds, [p1.id]);

      // Admin updates customer wholesale priceHistory on custA for p3 (custom wholesale 75 vs custB regular 100)
      const custUpdate = await req(baseUrl, 'PUT', `/api/customers/${custAId}`, {
        token: adminToken,
        body: { priceHistory: { [p3.id]: [{ price: 75, unit: 'كيس', date: new Date().toISOString() }] } },
      });
      assert.equal(custUpdate.status, 200);
      const custAWholesale = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custAToken })).json.marketing;
      const custBRegular = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custBToken })).json.marketing;
      assert.equal(custAWholesale.productPricingById[p3.id]?.effectivePrice, 75);
      assert.equal(custBRegular.productPricingById[p3.id]?.effectivePrice, 100);

      // Pause/disable VIP & draft offers -> reflects immediately in published catalog and product base price stays untouched
      const disableOff = await req(baseUrl, 'PUT', `/api/marketing/offers/${draftOff.id}`, {
        token: adminToken,
        body: { isActive: false },
      });
      assert.equal(disableOff.status, 200);
      const afterDisable = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custAToken })).json.marketing;
      assert.ok(!afterDisable.offers.some((o) => o.id === draftOff.id), 'Disabled offer must disappear immediately');
    });

    await test(`[${modeLabel}] 10. Extended Product fields (brand, shortDescription, wholesaleTiers, units), duplicate code/barcode guard, media survival on schema reboot & rep purchasePrice stripping`, async () => {
      const createdExt = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          code: 'EXT-100',
          barcode: '6220001112223',
          name: 'شيبسي عائلي بالكاتشب',
          category: 'شيبسي بـ 10',
          groupName: 'مجموعة شيبسي',
          brand: 'Chipsy Egypt',
          shortDescription: 'كيس عائلي مقرمش بنكهة الطماطم المتبلة',
          baseUnit: 'كيس',
          units: [{ id: 'u-ctn-ext', name: 'كرتونة', conversionFactor: 20, sellingPrice: 185, purchasePrice: 150 }],
          wholesaleTiers: [
            { name: 'جملة أولى', price: 9.5, minQty: 1 },
            { name: 'جملة مميزة', price: 9.0, minQty: 10 },
          ],
          purchasePrice: 7.5,
          sellingPrice: 10,
          image: VALID_PNG_DATA_URL,
          stockPerWarehouse: { [whMainId]: 250 },
        },
      });
      assert.equal(createdExt.status, 201);
      const extProd = createdExt.json.product;
      assert.equal(extProd.brand, 'Chipsy Egypt');
      assert.equal(extProd.shortDescription, 'كيس عائلي مقرمش بنكهة الطماطم المتبلة');
      assert.equal(extProd.wholesaleTiers.length, 2);
      assert.equal(extProd.units.length, 1);
      assert.ok(extProd.image && extProd.image.startsWith('/api/products/') && extProd.image.includes('?v='), 'Product image must be stored cleanly with ?v= hash');

      // Update name while omitting units -> must preserve existing units rather than wiping them
      const updKeepUnits = await req(baseUrl, 'PUT', `/api/products/${extProd.id}`, {
        token: adminToken,
        body: { name: 'شيبسي عائلي كاتشب محدث' },
      });
      assert.equal(updKeepUnits.status, 200);
      assert.equal(updKeepUnits.json.product.units.length, 1);
      assert.equal(updKeepUnits.json.product.brand, 'Chipsy Egypt');

      // Duplicate code rejected 409
      const dupCode = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: { code: 'EXT-100', name: 'مكرر كود', baseUnit: 'كيس', sellingPrice: 10, purchasePrice: 8 },
      });
      assert.equal(dupCode.status, 409);

      // Duplicate barcode rejected 409
      const dupBarcode = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: { code: 'EXT-101', barcode: '6220001112223', name: 'مكرر باركود', baseUnit: 'كيس', sellingPrice: 10, purchasePrice: 8 },
      });
      assert.equal(dupBarcode.status, 409);

      // Representative scrubs purchasePrice to 0 (and customer never sees purchasePrice)
      const repProds = await req(baseUrl, 'GET', '/api/products', { token: repToken });
      assert.equal(repProds.status, 200);
      const repExt = repProds.json.products.find((p) => p.id === extProd.id);
      assert.equal(repExt.purchasePrice, 0, 'Representative must have scrubbed purchasePrice=0');
      assert.equal(repExt.units[0].purchasePrice, 0, 'Representative must have scrubbed unit purchasePrice=0');
      const custProds = await req(baseUrl, 'GET', '/api/products', { token: custAToken });
      const custExt = custProds.json.products.find((p) => p.id === extProd.id);
      assert.equal(custExt.purchasePrice, undefined, 'Customer must not receive purchasePrice');

      // Schema re-init MUST NOT wipe ?v= product image URLs in PostgreSQL
      if (pgPool) {
        const reinit = await initializeSchema();
        assert.equal(reinit.success, true);
        const afterReinit = (await req(baseUrl, 'GET', '/api/products', { token: adminToken })).json.products.find((p) => p.id === extProd.id);
        assert.equal(afterReinit.image, extProd.image, 'initializeSchema() must preserve /api/products/?v= product images');
      }
    });

    await test(`[${modeLabel}] 11. Extended Offer rules (buy_x_get_y, minQuantity, 5-state lifecycle, non-stacking, customerGroup isolation, mostRequestedProductIds & dynamic version)`, async () => {
      // Assign Customer A to VIP customerGroup='جملة VIP'
      const setCustAGroup = await req(baseUrl, 'PUT', `/api/customers/${custAId}`, {
        token: adminToken,
        body: { customerGroup: 'جملة VIP' },
      });
      assert.equal(setCustAGroup.status, 200);
      assert.equal(setCustAGroup.json.customer.customerGroup, 'جملة VIP');

      // Create Buy 5 Get 1 Free offer for VIP group on p1 (no stacking)
      const bogoOfferRes = await req(baseUrl, 'POST', '/api/marketing/offers', {
        token: adminToken,
        body: {
          internalName: 'حملة BOGO VIP',
          offerType: 'buy_x_get_y',
          title: 'اشترِ 5 واحصل على 1 مجاناً',
          terms: 'يسري على عملاء جملة VIP عند طلب 6 وحدات فأكثر',
          discountType: 'buy_x_get_y',
          buyQty: 5,
          getQty: 1,
          minQuantity: 6,
          allowStacking: false,
          status: 'published',
          targetCustomerGroups: ['جملة VIP'],
          targetProductIds: [p1.id],
          applyToPricing: true,
        },
      });
      assert.equal(bogoOfferRes.status, 201);
      const bogoOffer = bogoOfferRes.json.offer;
      assert.equal(bogoOffer.discountType, 'buy_x_get_y');
      assert.equal(bogoOffer.buyQty, 5);
      assert.equal(bogoOffer.getQty, 1);

      // Pause then resume via 5-state status
      await req(baseUrl, 'PUT', `/api/marketing/offers/${bogoOffer.id}`, {
        token: adminToken,
        body: { status: 'paused' },
      });
      const pausedPub = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custAToken })).json.marketing;
      assert.ok(!pausedPub.offers.some((o) => o.id === bogoOffer.id), 'Paused offer must be hidden from published');

      const vBefore = pausedPub.version;
      await req(baseUrl, 'PUT', `/api/marketing/offers/${bogoOffer.id}`, {
        token: adminToken,
        body: { status: 'published' },
      });
      const resumedPubA = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custAToken })).json.marketing;
      assert.ok(resumedPubA.offers.some((o) => o.id === bogoOffer.id), 'Resumed offer visible to جملة VIP Customer A');
      assert.ok(resumedPubA.version !== vBefore, 'Dynamic marketing.version must change on offer mutation');

      // Customer B (not in جملة VIP) must NOT see the VIP group offer
      const pubB = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custBToken })).json.marketing;
      assert.ok(!pubB.offers.some((o) => o.id === bogoOffer.id), 'Group-targeted offer must NOT leak to Customer B');

      // Non-stacking verification: p2 with two competing discounts (30% vs 10% allowStacking=false) picks single best discount (70% -> 7) rather than stacking (6.3)
      const compete1 = (
        await req(baseUrl, 'POST', '/api/marketing/offers', {
          token: adminToken,
          body: {
            offerType: 'selected_products',
            title: 'خصم قوي 30%',
            discountType: 'percent',
            discountValue: 30,
            allowStacking: false,
            status: 'published',
            targetProductIds: [p2.id],
            applyToPricing: true,
          },
        })
      ).json.offer;
      const compete2 = (
        await req(baseUrl, 'POST', '/api/marketing/offers', {
          token: adminToken,
          body: {
            offerType: 'quantity_deal',
            title: 'خصم كمية 10%',
            discountType: 'percent',
            discountValue: 10,
            minQuantity: 1,
            allowStacking: false,
            status: 'published',
            targetProductIds: [p2.id],
            applyToPricing: true,
          },
        })
      ).json.offer;
      assert.ok(compete1.id && compete2.id);

      const nonStackPub = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custBToken })).json.marketing;
      assert.equal(nonStackPub.productPricingById[p2.id]?.effectivePrice, 7, 'Must pick best single discount (30% off 10 = 7) without double discounting');
      assert.ok(Array.isArray(nonStackPub.mostRequestedProductIds) && nonStackPub.mostRequestedProductIds.includes(p3.id), 'mostRequestedProductIds must reflect confirmed/customer orders');
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

try {
  await runSuite('JSON_LEDGER');
  await runSuite('POSTGRES_PG_MEM', createPgMemPool());
  console.log(`\nALL MARKETING OFFERS & COLLECTIONS TESTS PASSED (${passed} checks)\n`);
} finally {
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
