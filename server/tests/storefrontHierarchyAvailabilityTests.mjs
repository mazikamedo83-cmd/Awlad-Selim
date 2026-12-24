import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_selim_hierarchy_avail_test_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'test_jwt_secret_key_for_hierarchy_availability_2026_secure';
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

// Minimal valid 1x1 JPEG data URL
const VALID_JPG_DATA_URL =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

// Minimal valid WebP VP8 lossless 1x1 data URL (RIFF....WEBPVP8L...)
const VALID_WEBP_DATA_URL =
  'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';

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
  console.log(`\n=== Storefront Hierarchy, Real-Stock Availability & Back-in-Stock Notifications (${modeLabel}) ===`);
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
    // Setup actors
    const bootRes = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: { fullName: 'مدير المتجر والمخزون', username: 'h_admin', password: 'StrongPassword!2026' },
    });
    assert.equal(bootRes.status, 201);

    const adminToken = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'h_admin', password: 'StrongPassword!2026' },
      })
    ).json.accessToken;

    const bootData = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const whMainId = bootData.warehouses[0].id;
    const cashboxMainId = bootData.cashboxes[0].id;

    // Create Rep + Van Warehouse + Supplier + Customers
    await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        username: 'h_rep',
        fullName: 'مندوب التوزيع الأول',
        password: 'StrongPassword!2026',
        role: 'representative',
      },
    });
    const repUserId = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'h_rep', password: 'StrongPassword!2026' },
      })
    ).json.user.id;
    const repToken = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'h_rep', password: 'StrongPassword!2026' },
      })
    ).json.accessToken;

    const repCreated = (
      await req(baseUrl, 'POST', '/api/admin/representatives', {
        token: adminToken,
        body: { name: 'مندوب التوزيع الأول', phone: '01099887766', userId: repUserId },
      })
    ).json.representative;

    const vanWhRes = await req(baseUrl, 'POST', '/api/inventory/rep-van-warehouse', {
      token: adminToken,
      body: { repName: 'مندوب التوزيع الأول' },
    });
    assert.equal(vanWhRes.status, 200);
    const vanWhId = vanWhRes.json.warehouse.id;

    // Link van warehouse to representative
    await req(baseUrl, 'PUT', `/api/admin/representatives/${repCreated.id}`, {
      token: adminToken,
      body: { warehouseId: vanWhId },
    });

    // Suspended regular warehouse
    const suspWhRes = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
      token: adminToken,
      body: { name: 'مخزن مجمد مؤقتاً', code: 'WH-SUSP', location: 'فرع قديم', status: 'suspended' },
    });
    assert.equal(suspWhRes.status, 201);
    const suspWhId = suspWhRes.json.warehouse.id;

    // Supplier
    const supRes = await req(baseUrl, 'POST', '/api/admin/suppliers', {
      token: adminToken,
      body: { name: 'مورد الشيبسي والمقرمشات', phone: '01055551111' },
    });
    assert.equal(supRes.status, 201);
    const supplierId = supRes.json.supplier.id;

    // Two customers
    const custAReg = await req(baseUrl, 'POST', '/api/auth/register', {
      body: {
        role: 'customer',
        fullName: 'متجر الهدى',
        username: 'h_cust_a',
        password: 'StrongPassword!2026',
        phone: '01077771101',
      },
    });
    assert.equal(custAReg.status, 201);
    assert.equal(
      (await req(baseUrl, 'POST', `/api/customers/${custAReg.json.customerProfile.id}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: 10 },
      })).status,
      200
    );
    const custALogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'h_cust_a', password: 'StrongPassword!2026' },
    });
    assert.equal(custALogin.status, 200);
    const custAToken = custALogin.json.accessToken;
    const custA = (await req(baseUrl, 'GET', '/api/customers/me', { token: custAToken })).json.customer;

    const custBReg = await req(baseUrl, 'POST', '/api/auth/register', {
      body: {
        role: 'customer',
        fullName: 'أسواق البركة',
        username: 'h_cust_b',
        password: 'StrongPassword!2026',
        phone: '01077771102',
      },
    });
    assert.equal(custBReg.status, 201);
    assert.equal(
      (await req(baseUrl, 'POST', `/api/customers/${custBReg.json.customerProfile.id}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: 10 },
      })).status,
      200
    );
    const custBLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'h_cust_b', password: 'StrongPassword!2026' },
    });
    assert.equal(custBLogin.status, 200);
    const custBToken = custBLogin.json.accessToken;

    let brandChipsy, brandTiger, brandPepsi;
    let secSnacks, secChipsSub, secDrinks;
    let prodChipsSalt, prodChipsCheese, prodTigerChili, prodPepsiCan;

    await test(`[${modeLabel}] 1. Brands CRUD & Arabic normalization duplicate guard (409)`, async () => {
      const b1 = await req(baseUrl, 'POST', '/api/marketing/brands', {
        token: adminToken,
        body: { name: 'شركة شيبسي مصر', description: 'منتجات شيبسي', logoUrl: VALID_PNG_DATA_URL, sortOrder: 1 },
      });
      assert.equal(b1.status, 201);
      brandChipsy = b1.json.brand;
      assert.ok(brandChipsy.logoUrl.startsWith('/api/marketing/media/'));

      // Duplicate differing only in alef/teh marbuta/spaces rejected 409
      const dupBrand = await req(baseUrl, 'POST', '/api/marketing/brands', {
        token: adminToken,
        body: { name: '  شركه شيبسى مصر ' },
      });
      assert.equal(dupBrand.status, 409);
      assert.equal(dupBrand.json.code, 'DUPLICATE_BRAND_NAME');

      const b2 = await req(baseUrl, 'POST', '/api/marketing/brands', {
        token: adminToken,
        body: { name: 'تايجر فودز', logoUrl: VALID_JPG_DATA_URL, sortOrder: 2 },
      });
      assert.equal(b2.status, 201);
      brandTiger = b2.json.brand;

      const b3 = await req(baseUrl, 'POST', '/api/marketing/brands', {
        token: adminToken,
        body: { name: 'بيبسي كولا', logoUrl: VALID_WEBP_DATA_URL, sortOrder: 3 },
      });
      assert.equal(b3.status, 201);
      brandPepsi = b3.json.brand;
    });

    await test(`[${modeLabel}] 2. Sections hierarchy CRUD, descendant visibility & reorder`, async () => {
      secSnacks = (
        await req(baseUrl, 'POST', '/api/marketing/collections', {
          token: adminToken,
          body: { name: 'السناكس والمقرمشات', sortOrder: 1, isActive: true, imageUrl: VALID_PNG_DATA_URL },
        })
      ).json.collection;

      secChipsSub = (
        await req(baseUrl, 'POST', '/api/marketing/collections', {
          token: adminToken,
          body: { name: 'شيبسي عائلي', parentId: secSnacks.id, sortOrder: 1, isActive: true },
        })
      ).json.collection;

      secDrinks = (
        await req(baseUrl, 'POST', '/api/marketing/collections', {
          token: adminToken,
          body: { name: 'المشروبات الغازية', sortOrder: 2, isActive: true },
        })
      ).json.collection;

      // Reorder secDrinks before secSnacks, then restore
      const reord = await req(baseUrl, 'PUT', '/api/marketing/collections/reorder', {
        token: adminToken,
        body: {
          items: [
            { id: secDrinks.id, sortOrder: 1 },
            { id: secSnacks.id, sortOrder: 2 },
          ],
        },
      });
      assert.equal(reord.status, 200);

      // Hide secSnacks -> both secSnacks & secChipsSub hidden from customer /published
      await req(baseUrl, 'PUT', `/api/marketing/collections/${secSnacks.id}`, {
        token: adminToken,
        body: { isActive: false },
      });
      const hiddenPub = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custAToken })).json.marketing;
      assert.ok(!hiddenPub.collections.some((c) => c.id === secSnacks.id || c.id === secChipsSub.id));

      // Restore visibility & order
      await req(baseUrl, 'PUT', `/api/marketing/collections/${secSnacks.id}`, {
        token: adminToken,
        body: { isActive: true, sortOrder: 1 },
      });
      await req(baseUrl, 'PUT', `/api/marketing/collections/${secDrinks.id}`, {
        token: adminToken,
        body: { sortOrder: 2 },
      });
    });

    await test(`[${modeLabel}] 3. Products with brandId, reorderLevel, minStockLevel, WebP/PNG/JPG upload & ETag 304`, async () => {
      // Enable prices for customer
      await req(baseUrl, 'PUT', '/api/admin/settings', {
        token: adminToken,
        body: { mobileConfig: { allowCustomerPriceView: true, enableCustomerApp: true } },
      });

      const r1 = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          code: 'CHP-101',
          barcode: '62210000101',
          name: 'شيبسي عائلي بالملح',
          category: 'سناكس',
          brandId: brandChipsy.id,
          baseUnit: 'كيس',
          units: [{ id: 'u-ctn-101', name: 'كرتونة', conversionFactor: 12, sellingPrice: 115, purchasePrice: 90 }],
          purchasePrice: 8,
          sellingPrice: 10,
          minStockLevel: 5,
          reorderLevel: 15,
          image: VALID_WEBP_DATA_URL,
          stockPerWarehouse: { [whMainId]: 20 },
        },
      });
      assert.equal(r1.status, 201);
      prodChipsSalt = r1.json.product;
      assert.equal(prodChipsSalt.brandId, brandChipsy.id);
      assert.equal(prodChipsSalt.brand, 'شركة شيبسي مصر');
      assert.equal(prodChipsSalt.minStockLevel, 5);
      assert.equal(prodChipsSalt.reorderLevel, 15);
      assert.ok(prodChipsSalt.image && prodChipsSalt.image.startsWith(`/api/products/${prodChipsSalt.id}/image`));

      // Verify image GET + ETag + 304
      const cleanImgPath = prodChipsSalt.image.split('?')[0];
      const imgGet1 = await req(baseUrl, 'GET', `${cleanImgPath}?token=${encodeURIComponent(custAToken)}`);
      assert.equal(imgGet1.status, 200);
      assert.equal(imgGet1.res.headers.get('content-type'), 'image/webp');
      const etag = imgGet1.res.headers.get('etag');
      assert.ok(etag, 'ETag header must be sent for product images');
      const imgGet304 = await req(baseUrl, 'GET', `${cleanImgPath}?token=${encodeURIComponent(custAToken)}`, {
        headers: { 'If-None-Match': etag },
      });
      assert.equal(imgGet304.status, 304);

      // Unavailable product (0 in regular wh, 100 in Rep Van, minStock=2)
      const r2 = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          code: 'CHP-102',
          barcode: '62210000102',
          name: 'شيبسي جبنة متبلة',
          category: 'سناكس',
          brandId: brandChipsy.id,
          baseUnit: 'كيس',
          purchasePrice: 8,
          sellingPrice: 12,
          minStockLevel: 2,
          reorderLevel: 10,
          image: VALID_JPG_DATA_URL,
          stockPerWarehouse: { [whMainId]: 0, [vanWhId]: 100, [suspWhId]: 50 },
        },
      });
      assert.equal(r2.status, 201);
      prodChipsCheese = r2.json.product;

      const r3 = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          code: 'TIG-201',
          barcode: '62220000201',
          name: 'تايجر شطة وليمون',
          category: 'سناكس',
          brandId: brandTiger.id,
          baseUnit: 'كيس',
          purchasePrice: 7,
          sellingPrice: 10,
          minStockLevel: 3,
          reorderLevel: 10,
          stockPerWarehouse: { [whMainId]: 2 }, // <= minStockLevel (3) => unavailable!
        },
      });
      assert.equal(r3.status, 201);
      prodTigerChili = r3.json.product;

      const r4 = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          code: 'PEP-301',
          barcode: '62230000301',
          name: 'بيبسي كانز 330 مل',
          category: 'مشروبات',
          brandId: brandPepsi.id,
          baseUnit: 'علبة',
          purchasePrice: 9,
          sellingPrice: 13,
          minStockLevel: 5,
          reorderLevel: 24,
          stockPerWarehouse: { [whMainId]: 0 },
        },
      });
      assert.equal(r4.status, 201);
      prodPepsiCan = r4.json.product;
    });

    await test(`[${modeLabel}] 4. Real-time check-duplicate (?excludeId) & brand rename cascade`, async () => {
      // Editing self excluded cleanly
      const selfOk = await req(
        baseUrl,
        'GET',
        `/api/products/check-duplicate?code=CHP-101&barcode=62210000101&name=${encodeURIComponent(
          'شيبسي عائلي بالملح'
        )}&excludeId=${encodeURIComponent(prodChipsSalt.id)}`,
        { token: adminToken }
      );
      assert.equal(selfOk.status, 200);
      assert.equal(selfOk.json.exactMatch, null);

      // Without excludeId flags duplicate code
      const conflictCode = await req(
        baseUrl,
        'GET',
        `/api/products/check-duplicate?code=CHP-101`,
        { token: adminToken }
      );
      assert.equal(conflictCode.status, 200);
      assert.equal(conflictCode.json.exactMatch?.id, prodChipsSalt.id);
      assert.equal(conflictCode.json.matchReason, 'code');

      // Rep without canManageInventory/Purchases gets 403
      const repCheck = await req(baseUrl, 'GET', `/api/products/check-duplicate?code=CHP-101`, {
        token: repToken,
      });
      assert.equal(repCheck.status, 403);

      // Brand rename cascades to linked products' .brand text
      const renameBrand = await req(baseUrl, 'PUT', `/api/marketing/brands/${brandChipsy.id}`, {
        token: adminToken,
        body: { name: 'شيبسي مصر الرسمي' },
      });
      assert.equal(renameBrand.status, 200);
      const updatedProd = (await req(baseUrl, 'GET', '/api/products', { token: adminToken })).json.products.find(
        (p) => p.id === prodChipsSalt.id
      );
      assert.equal(updatedProd.brand, 'شيبسي مصر الرسمي');
    });

    await test(`[${modeLabel}] 5. Section <-> Brand linking & Strict Drill-Down isolation (Section ∩ Brand)`, async () => {
      // Link sectionBrands:
      // secSnacks -> [brandChipsy, brandTiger]
      // secDrinks -> [brandPepsi, brandChipsy] (shared brand intentionally to verify Section ∩ Brand isolation!)
      await req(baseUrl, 'PUT', `/api/marketing/collections/${secSnacks.id}/brands`, {
        token: adminToken,
        body: { brandIds: [brandChipsy.id, brandTiger.id] },
      });
      await req(baseUrl, 'PUT', `/api/marketing/collections/${secDrinks.id}/brands`, {
        token: adminToken,
        body: { brandIds: [brandPepsi.id, brandChipsy.id] },
      });

      // Assign products to sections without duplication:
      // secSnacks: prodChipsSalt, prodChipsCheese, prodTigerChili
      // secChipsSub: prodChipsSalt
      // secDrinks: prodPepsiCan
      await req(baseUrl, 'PUT', `/api/marketing/collections/${secSnacks.id}/products`, {
        token: adminToken,
        body: { productIds: [prodChipsSalt.id, prodChipsCheese.id, prodTigerChili.id] },
      });
      await req(baseUrl, 'PUT', `/api/marketing/collections/${secChipsSub.id}/products`, {
        token: adminToken,
        body: { productIds: [prodChipsSalt.id] },
      });
      await req(baseUrl, 'PUT', `/api/marketing/collections/${secDrinks.id}/products`, {
        token: adminToken,
        body: { productIds: [prodPepsiCan.id] },
      });

      const pub = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custAToken })).json.marketing;
      const snacksPub = pub.collections.find((c) => c.id === secSnacks.id);
      const drinksPub = pub.collections.find((c) => c.id === secDrinks.id);
      assert.ok(snacksPub.brandIds.includes(brandChipsy.id) && snacksPub.brandIds.includes(brandTiger.id));
      assert.ok(drinksPub.brandIds.includes(brandPepsi.id));

      // Strict Drill-Down check: (secSnacks ∩ brandChipsy) vs (secDrinks ∩ brandChipsy) vs (secSnacks ∩ brandTiger)
      const allCustProds = (await req(baseUrl, 'GET', '/api/products', { token: custAToken })).json.products;
      const snacksSet = new Set(snacksPub.recursiveProductIds);
      const drinksSet = new Set(drinksPub.recursiveProductIds);

      const snacksChipsy = allCustProds.filter((p) => snacksSet.has(p.id) && p.brandId === brandChipsy.id);
      assert.deepEqual(
        snacksChipsy.map((p) => p.id).sort(),
        [prodChipsSalt.id, prodChipsCheese.id].sort()
      );

      const drinksChipsy = allCustProds.filter((p) => drinksSet.has(p.id) && p.brandId === brandChipsy.id);
      assert.equal(drinksChipsy.length, 0, 'Must NOT leak snacks Chipsy products inside Drinks section');

      const snacksTiger = allCustProds.filter((p) => snacksSet.has(p.id) && p.brandId === brandTiger.id);
      assert.deepEqual(
        snacksTiger.map((p) => p.id),
        [prodTigerChili.id]
      );
    });

    await test(`[${modeLabel}] 6. Brand safe delete (409 when linked) vs force=true & clearLogo`, async () => {
      const tempBrand = (
        await req(baseUrl, 'POST', '/api/marketing/brands', {
          token: adminToken,
          body: { name: 'شركة مؤقتة للحذف', logoUrl: VALID_PNG_DATA_URL },
        })
      ).json.brand;
      const tempProd = (
        await req(baseUrl, 'POST', '/api/products', {
          token: adminToken,
          body: {
            code: 'TMP-900',
            name: 'صنف مؤقت',
            brandId: tempBrand.id,
            baseUnit: 'قطعة',
            purchasePrice: 5,
            sellingPrice: 8,
          },
        })
      ).json.product;

      const blockedDel = await req(baseUrl, 'DELETE', `/api/marketing/brands/${tempBrand.id}`, {
        token: adminToken,
      });
      assert.equal(blockedDel.status, 409);
      assert.equal(blockedDel.json.code, 'BRAND_HAS_PRODUCTS');

      // Clear logo on existing brand works cleanly
      const clearedLogo = await req(baseUrl, 'PUT', `/api/marketing/brands/${tempBrand.id}`, {
        token: adminToken,
        body: { clearLogo: true },
      });
      assert.equal(clearedLogo.status, 200);
      assert.equal(clearedLogo.json.brand.logoUrl, '');

      // Force delete unlinks product.brandId without deleting product itself
      const forceDel = await req(baseUrl, 'DELETE', `/api/marketing/brands/${tempBrand.id}?force=true`, {
        token: adminToken,
      });
      assert.equal(forceDel.status, 200);
      const afterProds = (await req(baseUrl, 'GET', '/api/products', { token: adminToken })).json.products;
      const stillThere = afterProds.find((p) => p.id === tempProd.id);
      assert.ok(stillThere, 'Force deleting a brand must NEVER delete the product');
      assert.ok(!stillThere.brandId);
      // Cleanup temp unreferenced product
      await req(baseUrl, 'DELETE', `/api/products/${tempProd.id}`, { token: adminToken });
    });

    await test(`[${modeLabel}] 7. Offers targetBrandIds + non-stacking best-offer + Banners targetType=brand + ?sinceVersion=`, async () => {
      // Historical confirmed sales invoice before offer -> its total must NEVER change when offers are added!
      const histInv = (
        await req(baseUrl, 'POST', '/api/invoices/sales', {
          token: adminToken,
          body: {
            customerId: custA.id,
            warehouseId: whMainId,
            cashboxId: cashboxMainId,
            status: 'confirmed',
            paymentType: 'credit',
            paidAmount: 0,
            items: [{ productId: prodChipsSalt.id, productName: prodChipsSalt.name, unit: 'كيس', unitFactor: 1, quantity: 2, unitPrice: 10 }],
          },
        })
      ).json.invoice;
      assert.equal(histInv.grandTotal, 20);

      // Offer 1 targeted to brandChipsy (10% discount -> 10 => 9)
      const offerBrand10 = (
        await req(baseUrl, 'POST', '/api/marketing/offers', {
          token: adminToken,
          body: {
            offerType: 'group',
            title: 'خصم شركة شيبسي 10%',
            targetBrandIds: [brandChipsy.id],
            discountType: 'percent',
            discountValue: 10,
            applyToPricing: true,
            allowStacking: false,
            status: 'published',
          },
        })
      ).json.offer;
      assert.deepEqual(offerBrand10.targetBrandIds, [brandChipsy.id]);

      // Offer 2 competing 25% discount on prodChipsSalt (10 => 7.5) -> non-stacking picks single best (7.5, NOT 6.75!)
      const offerSalt25 = (
        await req(baseUrl, 'POST', '/api/marketing/offers', {
          token: adminToken,
          body: {
            offerType: 'single_product',
            title: 'عرض قوي شيبسي ملح 25%',
            targetProductIds: [prodChipsSalt.id],
            discountType: 'percent',
            discountValue: 25,
            applyToPricing: true,
            allowStacking: false,
            status: 'published',
          },
        })
      ).json.offer;
      assert.ok(offerSalt25.id);

      // Banner targeting brandChipsy
      const bBrand = (
        await req(baseUrl, 'POST', '/api/marketing/banners', {
          token: adminToken,
          body: {
            title: 'عروض شيبسي الرسمية',
            imageUrl: VALID_PNG_DATA_URL,
            targetType: 'brand',
            targetId: brandChipsy.id,
            isStatic: true,
            durationMs: 5500,
          },
        })
      ).json.banner;
      assert.equal(bBrand.targetType, 'brand');
      assert.equal(bBrand.targetId, brandChipsy.id);

      const pub1 = (await req(baseUrl, 'GET', '/api/marketing/published', { token: custAToken })).json;
      assert.equal(pub1.marketing.productPricingById[prodChipsSalt.id]?.effectivePrice, 7.5);
      assert.equal(pub1.marketing.productPricingById[prodChipsCheese.id]?.effectivePrice, 10.8); // 12 - 10%
      assert.equal(pub1.marketing.productPricingById[prodTigerChili.id]?.hasPromo, false);
      assert.ok(pub1.marketing.banners.some((b) => b.id === bBrand.id && b.targetType === 'brand'));

      // Delta check with ?sinceVersion=
      const deltaHit = (
        await req(baseUrl, 'GET', `/api/marketing/published?sinceVersion=${pub1.version}`, { token: custAToken })
      ).json;
      assert.equal(deltaHit.notModified, true);

      // Historical invoice stays 20 & base product price stays 10
      const histAfter = (await req(baseUrl, 'GET', '/api/invoices', { token: adminToken })).json.invoices.find(
        (i) => i.id === histInv.id
      );
      assert.equal(histAfter.grandTotal, 20);
      const baseProd = (await req(baseUrl, 'GET', '/api/products', { token: adminToken })).json.products.find(
        (p) => p.id === prodChipsSalt.id
      );
      assert.equal(baseProd.sellingPrice, 10);
    });

    await test(`[${modeLabel}] 8. Real-stock availability excludes Rep Van & Suspended warehouses & sanitizes customer payload`, async () => {
      // Customer /api/products & /api/sync/pull sanitize internal thresholds
      const custProds = (await req(baseUrl, 'GET', '/api/products', { token: custAToken })).json.products;
      const cCheese = custProds.find((p) => p.id === prodChipsCheese.id);
      const cSalt = custProds.find((p) => p.id === prodChipsSalt.id);
      const cTiger = custProds.find((p) => p.id === prodTigerChili.id);

      assert.equal(cCheese.minStockLevel, undefined, 'Customer must NOT receive minStockLevel');
      assert.equal(cCheese.reorderLevel, undefined, 'Customer must NOT receive reorderLevel');
      assert.equal(cCheese.stockPerWarehouse, undefined, 'Customer must NOT receive stockPerWarehouse');
      assert.equal(cCheese.purchasePrice, undefined, 'Customer must NOT receive purchasePrice');

      // prodChipsCheese has 0 in mainWh, 100 in Van, 50 in Suspended -> sellableQty=0 => unavailable!
      assert.equal(cCheese.isAvailableForOrder, false);
      assert.equal(cCheese.inStock, false);
      assert.equal(cCheese.availableQty, 0);

      // prodTigerChili has 2 in mainWh, minStockLevel=3 -> 2 <= 3 => unavailable!
      assert.equal(cTiger.isAvailableForOrder, false);
      assert.equal(cTiger.inStock, false);

      // prodChipsSalt has 18 (20 - 2 sold) > minStockLevel(5) => available!
      assert.equal(cSalt.isAvailableForOrder, true);
      assert.equal(cSalt.inStock, true);

      const custPull = (await req(baseUrl, 'GET', '/api/sync/pull', { token: custAToken })).json;
      assert.ok(Array.isArray(custPull.stockAvailabilityRequests));
      const pPullCheese = custPull.products.find((p) => p.id === prodChipsCheese.id);
      assert.equal(pPullCheese.isAvailableForOrder, false);
      assert.equal(pPullCheese.minStockLevel, undefined);
    });

    let reqCheeseA, reqTigerA, reqPepsiA;

    await test(`[${modeLabel}] 9. Availability request ("اطلب نوفرهالك") creation, zero stock/balance effect & in-stock rejection`, async () => {
      const custBefore = (await req(baseUrl, 'GET', `/api/customers/${custA.id}`, { token: adminToken })).json.customer;
      const prodBefore = (await req(baseUrl, 'GET', '/api/products', { token: adminToken })).json.products.find(
        (p) => p.id === prodChipsCheese.id
      );

      // Reject availability request on IN-STOCK product (prodChipsSalt)
      const rejectInStock = await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
        token: custAToken,
        body: { productId: prodChipsSalt.id, requestedQty: 3 },
      });
      assert.equal(rejectInStock.status, 400);
      assert.equal(rejectInStock.json.code, 'PRODUCT_ALREADY_IN_STOCK');

      // Create availability request on unavailable prodChipsCheese
      const createRes = await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
        token: custAToken,
        headers: { 'x-idempotency-key': 'avail-idem-1' },
        body: { productId: prodChipsCheese.id, requestedQty: 5, notes: 'مطلوب 5 كراتين فور التوفر' },
      });
      assert.equal(createRes.status, 201);
      reqCheeseA = createRes.json.request;
      assert.ok(reqCheeseA.requestNumber.startsWith('REQ-AVL-'));
      assert.equal(reqCheeseA.status, 'new');
      assert.equal(reqCheeseA.requestedQty, 5);

      // Idempotency repeat returns 200 deduplicated
      const dupIdem = await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
        token: custAToken,
        headers: { 'x-idempotency-key': 'avail-idem-1' },
        body: { productId: prodChipsCheese.id, requestedQty: 5 },
      });
      assert.equal(dupIdem.status, 200);
      assert.equal(dupIdem.json.deduplicated, true);
      assert.equal(dupIdem.json.request.id, reqCheeseA.id);

      // Second open request by same customer for same product merges qty & deduplicates rather than spamming
      const mergeOpen = await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
        token: custAToken,
        body: { productId: prodChipsCheese.id, requestedQty: 8 },
      });
      assert.equal(mergeOpen.status, 200);
      assert.equal(mergeOpen.json.deduplicated, true);
      assert.equal(mergeOpen.json.request.requestedQty, 8);

      // Stock & Customer balance remained completely unchanged
      const custAfter = (await req(baseUrl, 'GET', `/api/customers/${custA.id}`, { token: adminToken })).json.customer;
      const prodAfter = (await req(baseUrl, 'GET', '/api/products', { token: adminToken })).json.products.find(
        (p) => p.id === prodChipsCheese.id
      );
      assert.equal(custAfter.currentBalance, custBefore.currentBalance);
      assert.deepEqual(prodAfter.stockPerWarehouse, prodBefore.stockPerWarehouse);
    });

    await test(`[${modeLabel}] 10. Offline sync push 'create_availability_request' & strict RBAC isolation`, async () => {
      // Customer A submits offline availability request for prodTigerChili via /api/sync/push
      const syncOpId = 'offline-avl-op-tiger-1';
      const pushRes = await req(baseUrl, 'POST', '/api/sync/push', {
        token: custAToken,
        body: {
          operations: [
            {
              operationId: syncOpId,
              operationType: 'create_availability_request',
              entityType: 'availability_request',
              deviceId: 'android-cust-a',
              payload: { productId: prodTigerChili.id, requestedQty: 4, notes: 'طلب أوفلاين' },
            },
          ],
        },
      });
      assert.equal(pushRes.status, 200);
      assert.equal(pushRes.json.results[0].status, 'synced');
      reqTigerA = pushRes.json.results[0].result.request;
      assert.equal(reqTigerA.productId, prodTigerChili.id);

      // Replay same operationId deduplicates safely
      const pushReplay = await req(baseUrl, 'POST', '/api/sync/push', {
        token: custAToken,
        body: {
          operations: [
            {
              operationId: syncOpId,
              operationType: 'create_availability_request',
              entityType: 'availability_request',
              payload: { productId: prodTigerChili.id, requestedQty: 4 },
            },
          ],
        },
      });
      assert.equal(pushReplay.status, 200);
      assert.equal(pushReplay.json.results[0].deduplicated, true);

      // Customer B cannot see Customer A's availability requests, and cannot access admin routes
      const bList = await req(baseUrl, 'GET', '/api/storefront/availability-requests', { token: custBToken });
      assert.equal(bList.status, 200);
      assert.equal(bList.json.requests.length, 0);

      for (const tk of [custAToken, custBToken, repToken]) {
        const admList = await req(baseUrl, 'GET', '/api/storefront/admin/availability-requests', { token: tk });
        assert.equal(admList.status, 403);
        const admPatch = await req(baseUrl, 'PATCH', `/api/storefront/admin/availability-requests/${reqCheeseA.id}/status`, {
          token: tk,
          body: { status: 'reviewed' },
        });
        assert.equal(admPatch.status, 403);
        const admNotifs = await req(baseUrl, 'GET', '/api/admin/notifications', { token: tk });
        assert.equal(admNotifs.status, 403);
      }
    });

    await test(`[${modeLabel}] 11. Back-in-stock Trigger #1: Purchase Invoice Confirm -> back_in_stock + 1 DB Notification`, async () => {
      // Create draft purchase for 10 units of prodChipsCheese (0 -> 10 > minStock 2)
      const purDraft = (
        await req(baseUrl, 'POST', '/api/invoices/purchase', {
          token: adminToken,
          body: {
            supplierId,
            warehouseId: whMainId,
            cashboxId: cashboxMainId,
            status: 'draft',
            paymentType: 'credit',
            paidAmount: 0,
            items: [{ productId: prodChipsCheese.id, productName: prodChipsCheese.name, unit: 'كيس', unitFactor: 1, quantity: 10, unitPrice: 8 }],
          },
        })
      ).json.invoice;

      // Draft purchase does NOT trigger back_in_stock yet
      let reqList = (await req(baseUrl, 'GET', '/api/storefront/admin/availability-requests', { token: adminToken })).json;
      assert.equal(reqList.requests.find((r) => r.id === reqCheeseA.id).status, 'new');

      // Confirm draft purchase -> stock becomes 10 (> 2) -> auto transitions reqCheeseA -> back_in_stock + creates 1 DB notification
      const confRes = await req(baseUrl, 'POST', `/api/invoices/${purDraft.id}/confirm`, { token: adminToken });
      assert.equal(confRes.status, 200);

      reqList = (await req(baseUrl, 'GET', '/api/storefront/admin/availability-requests', { token: adminToken })).json;
      const updatedCheeseReq = reqList.requests.find((r) => r.id === reqCheeseA.id);
      assert.equal(updatedCheeseReq.status, 'back_in_stock');
      assert.ok(updatedCheeseReq.becameAvailableAt);

      const notifs = (await req(baseUrl, 'GET', '/api/admin/notifications', { token: adminToken })).json;
      assert.equal(notifs.unreadCount, 1);
      assert.equal(notifs.notifications[0].type, 'product_back_in_stock');
      assert.equal(notifs.notifications[0].entityId, prodChipsCheese.id);

      // Re-restocking while request is already back_in_stock must NOT duplicate DB notification!
      const extraPur = await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        body: {
          supplierId,
          warehouseId: whMainId,
          cashboxId: cashboxMainId,
          status: 'confirmed',
          paymentType: 'credit',
          paidAmount: 0,
          items: [{ productId: prodChipsCheese.id, productName: prodChipsCheese.name, unit: 'كيس', unitFactor: 1, quantity: 5, unitPrice: 8 }],
        },
      });
      assert.equal(extraPur.status, 201);
      const notifsAfterExtra = (await req(baseUrl, 'GET', '/api/admin/notifications', { token: adminToken })).json;
      assert.equal(notifsAfterExtra.notifications.filter((n) => n.entityId === prodChipsCheese.id).length, 1);
    });

    await test(`[${modeLabel}] 12. Back-in-stock Trigger #2: Purchase Edit Qty Increase triggers back_in_stock`, async () => {
      // Request prodPepsiCan (currently 0, minStock 5) and put into waiting_restock
      reqPepsiA = (
        await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
          token: custAToken,
          body: { productId: prodPepsiCan.id, requestedQty: 6 },
        })
      ).json.request;
      await req(baseUrl, 'PATCH', `/api/storefront/admin/availability-requests/${reqPepsiA.id}/status`, {
        token: adminToken,
        body: { status: 'waiting_restock', notes: 'تم إدراجه في طلبية الشراء' },
      });

      // Create confirmed purchase with 3 Pepsi (still <= minStock 5 -> stays waiting_restock)
      const pur3 = (
        await req(baseUrl, 'POST', '/api/invoices/purchase', {
          token: adminToken,
          body: {
            supplierId,
            warehouseId: whMainId,
            cashboxId: cashboxMainId,
            status: 'confirmed',
            paymentType: 'credit',
            paidAmount: 0,
            items: [{ productId: prodPepsiCan.id, productName: prodPepsiCan.name, unit: 'علبة', unitFactor: 1, quantity: 3, unitPrice: 9 }],
          },
        })
      ).json.invoice;

      let checkReq = (await req(baseUrl, 'GET', '/api/storefront/admin/availability-requests', { token: adminToken })).json.requests.find(
        (r) => r.id === reqPepsiA.id
      );
      assert.equal(checkReq.status, 'waiting_restock');

      // Edit confirmed purchase to 12 units (3 -> 12 > minStock 5) -> triggers back_in_stock!
      const editPur = await req(baseUrl, 'PUT', `/api/invoices/purchase/${pur3.id}`, {
        token: adminToken,
        body: {
          warehouseId: whMainId,
          items: [{ productId: prodPepsiCan.id, productName: prodPepsiCan.name, unit: 'علبة', unitFactor: 1, quantity: 12, unitPrice: 9 }],
          reason: 'زيادة الكمية الموردة فعلياً',
        },
      });
      assert.equal(editPur.status, 200);

      checkReq = (await req(baseUrl, 'GET', '/api/storefront/admin/availability-requests', { token: adminToken })).json.requests.find(
        (r) => r.id === reqPepsiA.id
      );
      assert.equal(checkReq.status, 'back_in_stock');
    });

    await test(`[${modeLabel}] 13. Back-in-stock Triggers #3 & #4: Manual Stock Adjust & Stock Count Surplus`, async () => {
      // prodTigerChili currently at qty=2, minStock=3, reqTigerA status='new'
      // Trigger via manual stock adjustment (2 -> 10)
      const adjRes = await req(baseUrl, 'POST', '/api/inventory/adjust', {
        token: adminToken,
        body: { productId: prodTigerChili.id, warehouseId: whMainId, newQuantity: 10, reason: 'فائض جرد مستودع' },
      });
      assert.equal(adjRes.status, 200);

      let tigerReq = (await req(baseUrl, 'GET', '/api/storefront/admin/availability-requests', { token: adminToken })).json.requests.find(
        (r) => r.id === reqTigerA.id
      );
      assert.equal(tigerReq.status, 'back_in_stock');

      // Drop prodTigerChili below minStock (10 -> 1), Customer B opens a new request, then approve a Stock Count surplus (1 -> 12)!
      await req(baseUrl, 'POST', '/api/inventory/adjust', {
        token: adminToken,
        body: { productId: prodTigerChili.id, warehouseId: whMainId, newQuantity: 1, reason: 'سحب مؤقت' },
      });
      const reqTigerB = (
        await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
          token: custBToken,
          body: { productId: prodTigerChili.id, requestedQty: 3 },
        })
      ).json.request;
      assert.equal(reqTigerB.status, 'new');

      const scCreate = (
        await req(baseUrl, 'POST', '/api/stock-counts', {
          token: adminToken,
          body: {
            warehouseId: whMainId,
            items: [{ productId: prodTigerChili.id, actualQty: 12, reason: 'جرد فعلي إضافي' }],
          },
        })
      ).json.count;
      await req(baseUrl, 'POST', `/api/stock-counts/${scCreate.id}/submit`, { token: adminToken });
      const scApprove = await req(baseUrl, 'POST', `/api/stock-counts/${scCreate.id}/approve`, {
        token: adminToken,
        body: { reconcileMode: 'apply_delta', notes: 'اعتماد فائض الجرد' },
      });
      assert.equal(scApprove.status, 200);

      const tigerReqB = (await req(baseUrl, 'GET', '/api/storefront/admin/availability-requests', { token: adminToken })).json.requests.find(
        (r) => r.id === reqTigerB.id
      );
      assert.equal(tigerReqB.status, 'back_in_stock');
    });

    await test(`[${modeLabel}] 14. Back-in-stock Triggers #5 & #6: Sales Cancel / Return / Sales Edit & Lowering minStockLevel`, async () => {
      // Drop prodPepsiCan to 4 (<= minStock 5) via sales invoice of 8 units (12 -> 4)
      const saleInv = (
        await req(baseUrl, 'POST', '/api/invoices/sales', {
          token: adminToken,
          body: {
            customerId: custA.id,
            warehouseId: whMainId,
            cashboxId: cashboxMainId,
            status: 'confirmed',
            paymentType: 'cash',
            paidAmount: 104,
            items: [{ productId: prodPepsiCan.id, productName: prodPepsiCan.name, unit: 'علبة', unitFactor: 1, quantity: 8, unitPrice: 13 }],
          },
        })
      ).json.invoice;

      // Customer B creates request when Pepsi=4 <= minStock=5
      const reqPepsiB = (
        await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
          token: custBToken,
          body: { productId: prodPepsiCan.id, requestedQty: 2 },
        })
      ).json.request;
      assert.equal(reqPepsiB.status, 'new');

      // Sales Return of 4 units -> Pepsi becomes 8 > 5 => reqPepsiB becomes back_in_stock!
      const retRes = await req(baseUrl, 'POST', '/api/invoices/returns', {
        token: adminToken,
        body: {
          type: 'sales_return',
          originalInvoiceId: saleInv.id,
          originalInvoiceNumber: saleInv.invoiceNumber,
          partyId: custA.id,
          partyName: custA.name,
          warehouseId: whMainId,
          warehouseName: 'المستودع الرئيسي',
          refundType: 'balance',
          reason: 'مرتجع اختبار توفر',
          items: [{ productId: prodPepsiCan.id, productName: prodPepsiCan.name, unit: 'علبة', unitFactor: 1, quantity: 4, unitPrice: 13, total: 52 }],
          grandTotal: 52,
        },
      });
      assert.equal(retRes.status, 201);
      let bCheck = (await req(baseUrl, 'GET', '/api/storefront/admin/availability-requests', { token: adminToken })).json.requests.find(
        (r) => r.id === reqPepsiB.id
      );
      assert.equal(bCheck.status, 'back_in_stock');

      // Test sales edit reduction + cancel + lowering minStockLevel:
      // Sell 5 -> qty 3 <= 5
      const sale2 = (
        await req(baseUrl, 'POST', '/api/invoices/sales', {
          token: adminToken,
          body: {
            customerId: custA.id,
            warehouseId: whMainId,
            cashboxId: cashboxMainId,
            status: 'confirmed',
            paymentType: 'credit',
            paidAmount: 0,
            items: [{ productId: prodPepsiCan.id, productName: prodPepsiCan.name, unit: 'علبة', unitFactor: 1, quantity: 5, unitPrice: 13 }],
          },
        })
      ).json.invoice;

      // Close previous reqPepsiB, create a new CustA request (Pepsi qty is 3, minStock is 5)
      await req(baseUrl, 'PATCH', `/api/storefront/admin/availability-requests/${reqPepsiA.id}/status`, {
        token: adminToken,
        body: { status: 'closed', notes: 'إغلاق لاختبار طلب جديد' },
      });
      const reqPepsiMin = (
        await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
          token: custAToken,
          body: { productId: prodPepsiCan.id, requestedQty: 1 },
        })
      ).json.request;

      // Lower minStockLevel from 5 -> 1 -> current qty 3 > 1 triggers back_in_stock!
      const lowerMin = await req(baseUrl, 'PUT', `/api/products/${prodPepsiCan.id}`, {
        token: adminToken,
        body: { minStockLevel: 1 },
      });
      assert.equal(lowerMin.status, 200);
      const minCheck = (await req(baseUrl, 'GET', '/api/storefront/admin/availability-requests', { token: adminToken })).json.requests.find(
        (r) => r.id === reqPepsiMin.id
      );
      assert.equal(minCheck.status, 'back_in_stock');

      // Restore minStock=5, close reqPepsiMin, verify edit sales reduction (sell 5 -> edit to 1) & cancel
      await req(baseUrl, 'PUT', `/api/products/${prodPepsiCan.id}`, {
        token: adminToken,
        body: { minStockLevel: 5 },
      });
      await req(baseUrl, 'PATCH', `/api/storefront/admin/availability-requests/${reqPepsiMin.id}/status`, {
        token: adminToken,
        body: { status: 'closed' },
      });
      // Currently qty=3, min=5 -> create new request then edit sale2 from 5 to 1 (restores 4 -> qty=7 > 5)
      const reqPepsiEdit = (
        await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
          token: custAToken,
          body: { productId: prodPepsiCan.id, requestedQty: 1 },
        })
      ).json.request;
      const editSaleRes = await req(baseUrl, 'PUT', `/api/invoices/${sale2.id}`, {
        token: adminToken,
        body: {
          items: [{ productId: prodPepsiCan.id, productName: prodPepsiCan.name, unit: 'علبة', unitFactor: 1, quantity: 1, unitPrice: 13 }],
          reason: 'تعديل كمية الفاتورة',
        },
      });
      assert.equal(editSaleRes.status, 200);
      const afterEditCheck = (await req(baseUrl, 'GET', '/api/storefront/admin/availability-requests', { token: adminToken })).json.requests.find(
        (r) => r.id === reqPepsiEdit.id
      );
      assert.equal(afterEditCheck.status, 'back_in_stock');

      // Sell 5 more (7 -> 2 <= 5), close reqPepsiEdit, create another request & cancel sale3 (2 -> 7 > 5)
      await req(baseUrl, 'PATCH', `/api/storefront/admin/availability-requests/${reqPepsiEdit.id}/status`, {
        token: adminToken,
        body: { status: 'closed' },
      });
      const sale3 = (
        await req(baseUrl, 'POST', '/api/invoices/sales', {
          token: adminToken,
          body: {
            customerId: custA.id,
            warehouseId: whMainId,
            cashboxId: cashboxMainId,
            status: 'confirmed',
            paymentType: 'cash',
            paidAmount: 65,
            items: [{ productId: prodPepsiCan.id, productName: prodPepsiCan.name, unit: 'علبة', unitFactor: 1, quantity: 5, unitPrice: 13 }],
          },
        })
      ).json.invoice;
      const reqPepsiCancel = (
        await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
          token: custAToken,
          body: { productId: prodPepsiCan.id, requestedQty: 2 },
        })
      ).json.request;
      const cancelSale3 = await req(baseUrl, 'POST', `/api/invoices/${sale3.id}/cancel`, {
        token: adminToken,
        body: { reason: 'إلغاء فاتورة لاختبار إعادة التوفر' },
      });
      assert.equal(cancelSale3.status, 200);
      const afterCancelCheck = (await req(baseUrl, 'GET', '/api/storefront/admin/availability-requests', { token: adminToken })).json.requests.find(
        (r) => r.id === reqPepsiCancel.id
      );
      assert.equal(afterCancelCheck.status, 'back_in_stock');
    });

    await test(`[${modeLabel}] 15. Back-in-stock Trigger #7: Rep Custody Return Request Approval restores warehouse stock`, async () => {
      // Currently prodChipsCheese has 15 in whMain, 100 in vanWh, minStock=2. Drop whMain to 0 via stock adjust so Cheese unavailable.
      await req(baseUrl, 'POST', '/api/inventory/adjust', {
        token: adminToken,
        body: { productId: prodChipsCheese.id, warehouseId: whMainId, newQuantity: 0, reason: 'تصفير لاختبار إرجاع العهدة' },
      });
      // Close earlier reqCheeseA cleanly first
      await req(baseUrl, 'PATCH', `/api/storefront/admin/availability-requests/${reqCheeseA.id}/status`, {
        token: adminToken,
        body: { status: 'closed' },
      });
      const reqCheeseCustody = (
        await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
          token: custAToken,
          body: { productId: prodChipsCheese.id, requestedQty: 3 },
        })
      ).json.request;

      // Rep requests return of 10 Cheese from Van -> whMain
      const rcrRes = await req(baseUrl, 'POST', '/api/inventory/rep-custody/return-requests', {
        token: repToken,
        body: {
          representativeId: repCreated.id,
          targetWarehouseId: whMainId,
          items: [{ productId: prodChipsCheese.id, unit: 'كيس', unitFactor: 1, quantity: 10 }],
          notes: 'مرتجع عهدة نهاية اليوم',
        },
      });
      assert.equal(rcrRes.status, 201);
      const rcrId = rcrRes.json.request.id;

      // Admin approves custody return -> moves 10 Cheese from Van to whMain (> minStock 2) -> back_in_stock!
      const appRcr = await req(baseUrl, 'POST', `/api/inventory/rep-custody/return-requests/${rcrId}/approve`, {
        token: adminToken,
        body: { reviewNotes: 'تم الاستلام' },
      });
      assert.equal(appRcr.status, 200);

      const cheeseAfterCustody = (
        await req(baseUrl, 'GET', '/api/storefront/admin/availability-requests', { token: adminToken })
      ).json.requests.find((r) => r.id === reqCheeseCustody.id);
      assert.equal(cheeseAfterCustody.status, 'back_in_stock');
    });

    await test(`[${modeLabel}] 16. Manual request lifecycle (reviewed/notified/closed never auto-closed/invoiced) + DB Notifications read/read-all`, async () => {
      const notifBefore = (await req(baseUrl, 'GET', '/api/admin/notifications', { token: adminToken })).json;
      assert.ok(notifBefore.unreadCount >= 3);
      const firstId = notifBefore.notifications[0].id;

      const readOne = await req(baseUrl, 'POST', `/api/admin/notifications/${firstId}/read`, { token: adminToken });
      assert.equal(readOne.status, 200);
      assert.equal(readOne.json.notification.isRead, true);

      const readAll = await req(baseUrl, 'POST', '/api/admin/notifications/read-all', { token: adminToken });
      assert.equal(readAll.status, 200);
      const notifAfterAll = (await req(baseUrl, 'GET', '/api/admin/notifications', { token: adminToken })).json;
      assert.equal(notifAfterAll.unreadCount, 0);

      // Update status manually through reviewed -> customer_notified -> closed
      const rRev = await req(baseUrl, 'PATCH', `/api/storefront/admin/availability-requests/${reqTigerA.id}/status`, {
        token: adminToken,
        body: { status: 'reviewed', notes: 'تمت المراجعة' },
      });
      assert.equal(rRev.status, 200);
      assert.equal(rRev.json.request.status, 'reviewed');

      const rNotif = await req(baseUrl, 'PATCH', `/api/storefront/admin/availability-requests/${reqTigerA.id}/status`, {
        token: adminToken,
        body: { status: 'customer_notified', notes: 'تم الاتصال بالعميل' },
      });
      assert.equal(rNotif.status, 200);
      assert.equal(rNotif.json.request.status, 'customer_notified');
      assert.ok(rNotif.json.request.notifiedCustomerAt);

      // Zero automatic invoices or orders were created for reqTigerA
      const allOrders = (await req(baseUrl, 'GET', '/api/orders', { token: adminToken })).json.orders;
      assert.equal(allOrders.filter((o) => String(o.requestNumber || '').startsWith('REQ-AVL-')).length, 0);
    });

    await test(`[${modeLabel}] 17. Realtime SSE broadcasts admin_notifications & availability_requests on back-in-stock trigger + Schema Preservation`, async () => {
      // Close any non-closed requests for prodPepsiCan from earlier tests so Cust A creates a fresh 'new' request
      const existingPepsiReqs = (
        await req(baseUrl, 'GET', `/api/storefront/admin/availability-requests?productId=${encodeURIComponent(prodPepsiCan.id)}`, {
          token: adminToken,
        })
      ).json.requests;
      for (const r of existingPepsiReqs) {
        if (r.status !== 'closed') {
          await req(baseUrl, 'PATCH', `/api/storefront/admin/availability-requests/${r.id}/status`, {
            token: adminToken,
            body: { status: 'closed', notes: 'إغلاق قبل اختبار SSE' },
          });
        }
      }

      // Lower Pepsi stock to 0, open a fresh 'new' request, listen to SSE while adjusting stock up
      await req(baseUrl, 'POST', '/api/inventory/adjust', {
        token: adminToken,
        body: { productId: prodPepsiCan.id, warehouseId: whMainId, newQuantity: 0, reason: 'تصفير لاختبار SSE' },
      });
      const sseReqRes = await req(baseUrl, 'POST', '/api/storefront/availability-requests', {
        token: custAToken,
        body: { productId: prodPepsiCan.id, requestedQty: 2 },
      });
      assert.equal(sseReqRes.status, 201);
      const sseReq = sseReqRes.json.request;
      assert.equal(sseReq.status, 'new');

      const controller = new AbortController();
      const events = [];
      const streamRes = await fetch(`${baseUrl}/api/realtime/stream?token=${encodeURIComponent(adminToken)}`, {
        signal: controller.signal,
      });
      assert.equal(streamRes.status, 200);
      const reader = streamRes.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const readLoop = (async () => {
        try {
          while (!events.some((e) => e.entity === 'admin_notifications')) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split('\n\n');
            buffer = frames.pop() || '';
            for (const f of frames) {
              if (!f.includes('event: data_changed')) continue;
              const dl = f.split('\n').find((l) => l.startsWith('data:'));
              if (!dl) continue;
              const parsed = JSON.parse(dl.slice(5).trim());
              events.push(parsed);
            }
          }
        } catch {
          // expected on abort
        }
      })();

      try {
        await new Promise((r) => setTimeout(r, 80));
        await req(baseUrl, 'POST', '/api/inventory/adjust', {
          token: adminToken,
          body: { productId: prodPepsiCan.id, warehouseId: whMainId, newQuantity: 25, reason: 'توريد سريع SSE' },
        });

        await Promise.race([
          readLoop,
          new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out waiting for SSE admin_notifications')), 4000)),
        ]);
      } finally {
        controller.abort();
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
      }

      assert.ok(events.some((e) => e.entity === 'admin_notifications'));
      assert.ok(events.some((e) => e.entity === 'availability_requests'));

      const afterSse = (
        await req(baseUrl, 'GET', '/api/storefront/admin/availability-requests', { token: adminToken })
      ).json.requests.find((r) => r.id === sseReq.id);
      assert.equal(afterSse.status, 'back_in_stock');

      // Verify schema re-initialization on PG preserves ALL rows without data loss
      if (pgPool) {
        const beforeSnap = {
          prods: (await req(baseUrl, 'GET', '/api/products', { token: adminToken })).json.products.length,
          brands: (await req(baseUrl, 'GET', '/api/marketing/admin', { token: adminToken })).json.brands.length,
          reqs: (await req(baseUrl, 'GET', '/api/storefront/admin/availability-requests', { token: adminToken })).json.requests.length,
          notifs: (await req(baseUrl, 'GET', '/api/admin/notifications', { token: adminToken })).json.notifications.length,
        };
        const reinit = await initializeSchema();
        assert.equal(reinit.success, true);
        const afterSnap = {
          prods: (await req(baseUrl, 'GET', '/api/products', { token: adminToken })).json.products.length,
          brands: (await req(baseUrl, 'GET', '/api/marketing/admin', { token: adminToken })).json.brands.length,
          reqs: (await req(baseUrl, 'GET', '/api/storefront/admin/availability-requests', { token: adminToken })).json.requests.length,
          notifs: (await req(baseUrl, 'GET', '/api/admin/notifications', { token: adminToken })).json.notifications.length,
        };
        assert.deepEqual(afterSnap, beforeSnap, 'initializeSchema() must preserve 100% of existing PG rows');
      }
    });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

try {
  await runSuite('JSON_LEDGER');
  await runSuite('POSTGRES_PG_MEM', createPgMemPool());
  console.log(`\nALL STOREFRONT HIERARCHY & AVAILABILITY TESTS PASSED (${passed} suites across JSON & PG-mem)\n`);
} finally {
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
