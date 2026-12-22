import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_prod_mgmt_audit_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'product_management_audit_jwt_secret_key_for_tejarty_store_2026';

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
const { setInjectedPool, initializeSchema, getPool } = await import('../db/postgres.js');
const { resetPgModeCache, isPgMode } = await import('../db/stores/mode.js');
const { readJsonDatabase, writeJsonDatabase } = await import('../db/jsonLedger.js');

const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aW0kAAAAASUVORK5CYII=';
// Valid JPEG header bytes (FF D8 FF E0)
const JPEG_SMALL =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
// Spoofed PNG MIME with plain text payload
const SPOOFED_PNG = `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;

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

async function runModeSuite(label) {
  console.log(`\n=== ${label} ===`);
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    let adminToken = '';
    let secondAdminToken = '';
    let wholesaleCustomerToken = '';
    let retailCustomerToken = '';
    let whId = '';
    let cbId = '';
    let suppId = '';
    let custId = '';
    let dept1 = null;
    let dept2 = null;
    let grp1 = null;
    let prodA = null;
    let prodB = null;
    let inlineProd = null;
    let lastSaleId = '';
    let lastSaleNumber = '';

    await test(`[${label}] 1. Bootstrap admin, users, customer accounts, warehouse, cashbox, supplier`, async () => {
      const boot = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
        body: { fullName: 'مدير النظام', username: 'pm_admin', password: 'AdminStrongPassword!99' },
      });
      assert.equal(boot.status, 201);
      adminToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'pm_admin', password: 'AdminStrongPassword!99' },
        })
      ).json.accessToken;

      const u2 = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'مدير ثاني',
          username: 'pm_admin2',
          password: 'AdminStrongPassword!99',
          role: 'admin',
        },
      });
      assert.equal(u2.status, 201);
      secondAdminToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'pm_admin2', password: 'AdminStrongPassword!99' },
        })
      ).json.accessToken;

      const whRes = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
        token: adminToken,
        body: { name: 'المخزن الرئيسي', code: 'WH-PM-1', isDefault: true },
      });
      assert.equal(whRes.status, 201);
      whId = whRes.json.warehouse.id;

      const cbRes = await req(baseUrl, 'POST', '/api/admin/cashboxes', {
        token: adminToken,
        body: { name: 'الخزينة الرئيسية', type: 'cash', openingBalance: 50000, isDefault: true },
      });
      assert.equal(cbRes.status, 201);
      cbId = cbRes.json.cashbox.id;

      const suppRes = await req(baseUrl, 'POST', '/api/admin/suppliers', {
        token: adminToken,
        body: { name: 'مورد الجملة الأول', phone: '01011110000' },
      });
      assert.equal(suppRes.status, 201);
      suppId = suppRes.json.supplier.id;

      const cRes = await req(baseUrl, 'POST', '/api/customers', {
        token: adminToken,
        body: { name: 'عميل الجملة', phone: '01022220000', allowCredit: true },
      });
      assert.equal(cRes.status, 201);
      custId = cRes.json.customer.id;

      const cu1 = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'حساب عميل جملة',
          username: 'cust_wholesale',
          password: 'CustomerPassword!99',
          role: 'customer',
          customerId: custId,
        },
      });
      assert.equal(cu1.status, 201);
      wholesaleCustomerToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'cust_wholesale', password: 'CustomerPassword!99' },
        })
      ).json.accessToken;

      const cRes2 = await req(baseUrl, 'POST', '/api/customers', {
        token: adminToken,
        body: { name: 'عميل التجزئة', phone: '01033330000', allowCredit: false },
      });
      assert.equal(cRes2.status, 201);
      const cu2 = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'حساب عميل تجزئة',
          username: 'cust_retail',
          password: 'CustomerPassword!99',
          role: 'customer',
          customerId: cRes2.json.customer.id,
        },
      });
      assert.equal(cu2.status, 201);
      retailCustomerToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'cust_retail', password: 'CustomerPassword!99' },
        })
      ).json.accessToken;
    });

    await test(`[${label}] 2. Departments & Groups: independent images, Arabic duplicate prevention & safe edit`, async () => {
      const g1 = await req(baseUrl, 'POST', '/api/products/groups', {
        token: adminToken,
        body: { name: 'أجهزة كهربائية', image: PNG_1PX },
      });
      assert.equal(g1.status, 201);
      dept1 = g1.json.productGroup;
      assert.match(dept1.image, /^\/api\/products\/groups\/[^/]+\/image\?v=/);

      // Arabic duplicate (ا vs أ, ه vs ة)
      const g1Dup = await req(baseUrl, 'POST', '/api/products/groups', {
        token: adminToken,
        body: { name: 'اجهزه كهربائيه' },
      });
      assert.equal(g1Dup.status, 409);

      const g2 = await req(baseUrl, 'POST', '/api/products/groups', {
        token: adminToken,
        body: { name: 'مستلزمات منزلية', image: JPEG_SMALL },
      });
      assert.equal(g2.status, 201);
      dept2 = g2.json.productGroup;
      assert.match(dept2.image, /^\/api\/products\/groups\/[^/]+\/image\?v=/);
      assert.notEqual(dept1.image, dept2.image);

      // Group inside dept1
      const c1 = await req(baseUrl, 'POST', '/api/products/categories', {
        token: adminToken,
        body: { name: 'خلاطات ومضارب', groupId: dept1.id, image: PNG_1PX },
      });
      assert.equal(c1.status, 201);
      grp1 = c1.json.category;
      assert.match(grp1.image, /^\/api\/products\/categories\/[^/]+\/image\?v=/);

      // Duplicate group inside same dept1 blocked
      const c1Dup = await req(baseUrl, 'POST', '/api/products/categories', {
        token: adminToken,
        body: { name: 'خلاطات ومضارب', groupId: dept1.id },
      });
      assert.equal(c1Dup.status, 409);

      // Same group name inside different dept2 ALLOWED
      const c2SameName = await req(baseUrl, 'POST', '/api/products/categories', {
        token: adminToken,
        body: { name: 'خلاطات ومضارب', groupId: dept2.id, image: JPEG_SMALL },
      });
      assert.equal(c2SameName.status, 201);
      assert.equal(c2SameName.json.category.groupId, dept2.id);

      // Edit grp1 name does NOT touch c2SameName
      const upd = await req(baseUrl, 'PUT', `/api/products/categories/${grp1.id}`, {
        token: adminToken,
        body: { name: 'خلاطات كهربائية' },
      });
      assert.equal(upd.status, 200);
      const cats = await req(baseUrl, 'GET', '/api/products/categories', { token: adminToken });
      const fetched2 = cats.json.categories.find((c) => c.id === c2SameName.json.category.id);
      assert.equal(fetched2.name, 'خلاطات ومضارب');
    });

    await test(`[${label}] 3. Product creation rejects spoofed magic bytes & persists valid independent image`, async () => {
      const spoof = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'صنف بصورة مزيفة',
          groupId: dept1.id,
          categoryId: grp1.id,
          baseUnit: 'قطعة',
          purchasePrice: 100,
          sellingPrice: 150,
          image: SPOOFED_PNG,
        },
      });
      assert.equal(spoof.status, 400);
      assert.equal(spoof.json.code, 'INVALID_PRODUCT_IMAGE');

      const okRes = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'خلاط تورنيدو 1000 وات',
          groupId: dept1.id,
          categoryId: grp1.id,
          baseUnit: 'قطعة',
          purchasePrice: 500,
          sellingPrice: 700,
          wholesaleSellingPrice: 650,
          retailSellingPrice: 750,
          wholesaleVisible: true,
          retailVisible: false,
          image: PNG_1PX,
        },
      });
      assert.equal(okRes.status, 201);
      prodA = okRes.json.product;
      assert.ok(prodA.code && prodA.code.length > 0);
      assert.match(prodA.image, /^\/api\/products\/[^/]+\/image\?v=/);
      assert.ok(!prodA.image.includes('/groups/'));
      assert.ok(!prodA.image.includes('/categories/'));
      assert.equal(prodA.wholesaleSellingPrice, 650);
      assert.equal(prodA.retailSellingPrice, 750);
      assert.equal(prodA.wholesaleVisible, true);
      assert.equal(prodA.retailVisible, false);

      // Verify media files exist separately under media/products, media/groups, media/categories
      assert.ok(fs.readdirSync(path.join(tempDataDir, 'media', 'products')).length >= 1);
      assert.ok(fs.readdirSync(path.join(tempDataDir, 'media', 'groups')).length >= 1);
      assert.ok(fs.readdirSync(path.join(tempDataDir, 'media', 'categories')).length >= 1);
      const imgFetch = await fetch(`${baseUrl}${prodA.image}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(imgFetch.status, 200);
      assert.match(imgFetch.headers.get('content-type') || '', /^image\/png/);
    });

    await test(`[${label}] 4. Persistent actor-scoped idempotency on POST /api/products`, async () => {
      const idemKey = `IDEM-PERSIST-${label.replace(/\s+/g, '-')}-001`;
      const payload = {
        name: 'مروحة سقف 56 بوصة',
        groupId: dept1.id,
        categoryId: grp1.id,
        baseUnit: 'قطعة',
        purchasePrice: 400,
        sellingPrice: 600,
        wholesaleSellingPrice: 540,
        retailSellingPrice: 620,
        wholesaleVisible: false,
        retailVisible: true,
      };
      const first = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: payload,
        headers: { 'Idempotency-Key': idemKey },
      });
      assert.equal(first.status, 201);
      prodB = first.json.product;

      // Exact replay by SAME user returns same product ID without creating duplicate
      const replay = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: payload,
        headers: { 'Idempotency-Key': idemKey },
      });
      assert.equal(replay.status, 201);
      assert.equal(replay.json.product.id, prodB.id);

      // Different user using SAME key does NOT receive first user's product
      const otherUserRes = await req(baseUrl, 'POST', '/api/products', {
        token: secondAdminToken,
        body: { ...payload, name: 'مروحة مكتب مختلفة' },
        headers: { 'Idempotency-Key': idemKey },
      });
      assert.equal(otherUserRes.status, 201);
      assert.notEqual(otherUserRes.json.product.id, prodB.id);
    });

    await test(`[${label}] 5. Channel visibility filters customer API independently`, async () => {
      const wRes = await req(baseUrl, 'GET', '/api/products?channel=wholesale', { token: wholesaleCustomerToken });
      assert.equal(wRes.status, 200);
      assert.ok(wRes.json.products.some((p) => p.id === prodA.id));
      assert.ok(!wRes.json.products.some((p) => p.id === prodB.id));

      const rRes = await req(baseUrl, 'GET', '/api/products?channel=retail', { token: retailCustomerToken });
      assert.equal(rRes.status, 200);
      assert.ok(!rRes.json.products.some((p) => p.id === prodA.id));
      assert.ok(rRes.json.products.some((p) => p.id === prodB.id));
    });

    await test(`[${label}] 6. Inline purchase invoice creates NEW department + NEW group + NEW product atomically`, async () => {
      const purRes = await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        body: {
          status: 'confirmed',
          supplierId: suppId,
          warehouseId: whId,
          cashboxId: cbId,
          paidAmount: 0,
          paymentMethod: 'credit',
          date: '2026-12-20',
          items: [
            {
              createNewProduct: true,
              quantity: 12,
              unitPrice: 250,
              newProduct: {
                name: 'دفاية زيت 11 ريشة',
                groupName: 'أجهزة تدفئة جديدة',
                groupImage: JPEG_SMALL,
                category: 'دفايات زيت',
                categoryImage: PNG_1PX,
                baseUnit: 'قطعة',
                purchasePrice: 250,
                sellingPrice: 380,
                wholesaleSellingPrice: 340,
                retailSellingPrice: 390,
                wholesaleVisible: true,
                retailVisible: true,
                image: PNG_1PX,
              },
            },
          ],
        },
      });
      assert.equal(purRes.status, 201, `Unexpected purchase invoice status: ${purRes.status} ${JSON.stringify(purRes.json)}`);
      const inv = purRes.json.invoice;
      assert.equal(inv.items.length, 1);
      const lineProdId = inv.items[0].productId;
      assert.ok(lineProdId);

      // Reopen products list and verify inline product + dept + group exist with independent images
      const allProds = await req(baseUrl, 'GET', '/api/products', { token: adminToken });
      inlineProd = allProds.json.products.find((p) => p.id === lineProdId);
      assert.ok(inlineProd, 'Inline product must exist in products table');
      assert.ok(inlineProd.code);
      assert.equal(Number(inlineProd.stockPerWarehouse[whId] || 0), 12);
      assert.equal(inlineProd.wholesaleSellingPrice, 340);
      assert.equal(inlineProd.retailSellingPrice, 390);
      assert.match(inlineProd.image, /^\/api\/products\/[^/]+\/image\?v=/);

      const groupsRes = await req(baseUrl, 'GET', '/api/products/groups', { token: adminToken });
      const newDept = groupsRes.json.productGroups.find((g) => g.name === 'أجهزة تدفئة جديدة');
      assert.ok(newDept, 'Inline new department must exist');
      assert.match(newDept.image, /^\/api\/products\/groups\/[^/]+\/image\?v=/);

      const catsRes = await req(baseUrl, 'GET', '/api/products/categories', { token: adminToken });
      const newGrp = catsRes.json.categories.find((c) => c.name === 'دفايات زيت' && c.groupId === newDept.id);
      assert.ok(newGrp, 'Inline new group must be linked to the new department');
      assert.match(newGrp.image, /^\/api\/products\/categories\/[^/]+\/image\?v=/);

      // Verify explicit existing product code deduplicates cleanly to existing product without duplicating rows
      const countBefore = allProds.json.products.length;
      const dupCodePur = await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        body: {
          status: 'confirmed',
          supplierId: suppId,
          warehouseId: whId,
          cashboxId: cbId,
          paidAmount: 0,
          paymentMethod: 'credit',
          date: '2026-12-20',
          items: [
            {
              createNewProduct: true,
              quantity: 2,
              unitPrice: 100,
              newProduct: {
                name: 'صنف مكرر الكود',
                code: inlineProd.code,
                codeAutoGenerated: false,
                baseUnit: 'قطعة',
                purchasePrice: 100,
                sellingPrice: 150,
              },
            },
          ],
        },
      });
      assert.equal(dupCodePur.status, 201);
      assert.equal(dupCodePur.json.invoice.items[0].productId, inlineProd.id);
      const afterProds = await req(baseUrl, 'GET', '/api/products', { token: adminToken });
      assert.equal(afterProds.json.products.length, countBefore, 'Duplicate code must never create a second product row');
    });

    await test(`[${label}] 7. Independent wholesale/retail price edits do not affect each other or historical invoices`, async () => {
      // Create a historical sale invoice using inlineProd's initial wholesale price
      const saleRes = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          status: 'confirmed',
          customerId: custId,
          warehouseId: whId,
          cashboxId: cbId,
          paidAmount: 0,
          paymentMethod: 'credit',
          saleChannel: 'wholesale',
          date: '2026-12-20',
          items: [
            {
              productId: inlineProd.id,
              quantity: 2,
              unitPrice: 340,
            },
          ],
        },
      });
      assert.equal(saleRes.status, 201, `Unexpected sales invoice status: ${saleRes.status} ${JSON.stringify(saleRes.json)}`);
      const saleId = saleRes.json.invoice.id;
      lastSaleId = saleId;
      lastSaleNumber = saleRes.json.invoice.invoiceNumber || saleId;

      // Update wholesale price ONLY
      const updW = await req(baseUrl, 'PUT', `/api/products/${inlineProd.id}`, {
        token: adminToken,
        body: { wholesaleSellingPrice: 410 },
      });
      assert.equal(updW.status, 200);
      assert.equal(updW.json.product.wholesaleSellingPrice, 410);
      assert.equal(updW.json.product.retailSellingPrice, 390);

      // Update retail price ONLY
      const updR = await req(baseUrl, 'PUT', `/api/products/${inlineProd.id}`, {
        token: adminToken,
        body: { retailSellingPrice: 475 },
      });
      assert.equal(updR.status, 200);
      assert.equal(updR.json.product.wholesaleSellingPrice, 410);
      assert.equal(updR.json.product.retailSellingPrice, 475);

      // Historical invoice line price MUST remain 340
      const invFetch = await req(baseUrl, 'GET', '/api/invoices', { token: adminToken });
      assert.equal(invFetch.status, 200);
      const histInv = invFetch.json.invoices.find((x) => x.id === saleId);
      assert.ok(histInv, 'Historical sale invoice must be found');
      assert.equal(Number(histInv.items[0].unitPrice), 340);
    });

    await test(`[${label}] 8. Delete protection blocks linked products (invoice, movement, custody/return) & allows suspend`, async () => {
      // inlineProd is linked to purchase + sale invoices -> blocked
      const delInv = await req(baseUrl, 'DELETE', `/api/products/${inlineProd.id}`, { token: adminToken });
      assert.equal(delInv.status, 409);
      assert.equal(delInv.json.code, 'PRODUCT_REFERENCED');

      // Soft suspend succeeds
      const suspRes = await req(baseUrl, 'PUT', `/api/products/${inlineProd.id}`, {
        token: adminToken,
        body: { status: 'archived' },
      });
      assert.equal(suspRes.status, 200);
      assert.equal(suspRes.json.product.status, 'archived');

      // Create fresh product referenced ONLY by a non-opening stock movement -> blocked
      const pMove = (
        await req(baseUrl, 'POST', '/api/products', {
          token: adminToken,
          body: { name: 'صنف بحركة مخزون', baseUnit: 'قطعة', purchasePrice: 50, sellingPrice: 80 },
        })
      ).json.product;

      if (await isPgMode()) {
        await getPool().query(
          `INSERT INTO stock_movements (id, movement_number, date, product_id, product_name, warehouse_id, warehouse_name, movement_type, quantity, unit, unit_factor, unit_cost, balance_after, related_doc_type, notes, created_by, created_at)
           VALUES ($1, $2, '2026-12-20', $3, $4, $5, 'المخزن الرئيسي', 'adjust', 5, 'قطعة', 1, 50, 5, 'manual', 'تعديل اختبار', 'مدير النظام', $6)`,
          [`SM-TST-${Date.now()}`, `MV-TST-${Date.now()}`, pMove.id, pMove.name, whId, new Date().toISOString()]
        );
      } else {
        const db = readJsonDatabase();
        db.stockMovements = db.stockMovements || [];
        db.stockMovements.push({
          id: `SM-TST-${Date.now()}`,
          productId: pMove.id,
          warehouseId: whId,
          type: 'adjust',
          quantityDelta: 5,
          createdAt: new Date().toISOString(),
        });
        writeJsonDatabase(db);
      }
      const delMove = await req(baseUrl, 'DELETE', `/api/products/${pMove.id}`, { token: adminToken });
      assert.equal(delMove.status, 409);
      assert.equal(delMove.json.code, 'PRODUCT_REFERENCED');

      // Create fresh product referenced ONLY by sales_return_request_items -> blocked
      const pRet = (
        await req(baseUrl, 'POST', '/api/products', {
          token: adminToken,
          body: { name: 'صنف بطلب مرتجع', baseUnit: 'قطعة', purchasePrice: 20, sellingPrice: 30 },
        })
      ).json.product;

      if (await isPgMode()) {
        const reqId = `SRQ-TST-${Date.now()}`;
        await getPool().query(
          `INSERT INTO sales_return_requests (id, request_number, date, original_invoice_id, original_invoice_number, customer_id, customer_name, warehouse_id, warehouse_name, requested_by_user_id, requested_by_name, reason, created_at)
           VALUES ($1, $2, '2026-12-20', $3, $4, $5, 'عميل الجملة', $6, 'المخزن الرئيسي', 'u1', 'مدير النظام', 'مرتجع اختبار', $7)`,
          [reqId, `SRR-${Date.now()}`, lastSaleId, lastSaleNumber, custId, whId, new Date().toISOString()]
        );
        await getPool().query(
          `INSERT INTO sales_return_request_items (id, request_id, product_id, product_name, unit, unit_factor, quantity, unit_price, total)
           VALUES ($1, $2, $3, $4, 'قطعة', 1, 1, 30, 30)`,
          [`SRQI-${Date.now()}`, reqId, pRet.id, pRet.name]
        );
      } else {
        const db = readJsonDatabase();
        db.salesReturnRequests = db.salesReturnRequests || [];
        db.salesReturnRequests.push({
          id: `SRQ-TST-${Date.now()}`,
          status: 'pending',
          items: [{ productId: pRet.id, quantity: 1 }],
        });
        writeJsonDatabase(db);
      }
      const delRet = await req(baseUrl, 'DELETE', `/api/products/${pRet.id}`, { token: adminToken });
      assert.equal(delRet.status, 409);
      assert.equal(delRet.json.code, 'PRODUCT_REFERENCED');

      // Unreferenced product hard deletes cleanly
      const pFree = (
        await req(baseUrl, 'POST', '/api/products', {
          token: adminToken,
          body: { name: 'صنف غير مرتبط قابل للحذف', baseUnit: 'قطعة', purchasePrice: 10, sellingPrice: 15 },
        })
      ).json.product;
      const delFree = await req(baseUrl, 'DELETE', `/api/products/${pFree.id}`, { token: adminToken });
      assert.equal(delFree.status, 200);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

await test('[Static UI Contracts] Product management shortcuts, idempotency & mobile dual-channel controls', async () => {
  const quickAdd = fs.readFileSync(path.resolve('src/components/common/QuickAddProductModal.tsx'), 'utf8');
  assert.match(quickAdd, /idempotencyKeyRef/);
  assert.match(quickAdd, /Ctrl\+Enter/);

  const purchaseView = fs.readFileSync(path.resolve('src/components/modules/purchases/PurchaseInvoicesView.tsx'), 'utf8');
  assert.match(purchaseView, /e\.key === 'F4'/);
  assert.match(purchaseView, /نافذة صنف \+ صور/);

  const mobileAdd = fs.readFileSync(path.resolve('src/components/modules/mobile/MobileAddProductModal.tsx'), 'utf8');
  assert.match(mobileAdd, /wholesaleSellingPrice/);
  assert.match(mobileAdd, /retailSellingPrice/);
  assert.match(mobileAdd, /wholesaleVisible/);
  assert.match(mobileAdd, /retailVisible/);
  assert.match(mobileAdd, /idempotencyKeyRef/);

  const invView = fs.readFileSync(path.resolve('src/components/modules/inventory/InventoryView.tsx'), 'utf8');
  assert.match(invView, /canDeleteProduct/);
});

// Run JSON mode first
setInjectedPool(null);
resetPgModeCache();
await runModeSuite('JSON Ledger Mode');

// Reset data dir for clean PG-mem run
const pgDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_prod_mgmt_pgmem_'));
process.env.AWLAD_DATA_DIR = pgDataDir;
const memPool = createPgMemPool();
setInjectedPool(memPool);
resetPgModeCache();
await initializeSchema();
await runModeSuite('PostgreSQL (pg-mem) Mode');

console.log(`\nALL PRODUCT MANAGEMENT SYSTEM TESTS PASSED (${passed} assertions)`);
