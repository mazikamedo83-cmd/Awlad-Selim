import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_selim_invoice_prod_workflow_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'invoice_prod_workflow_jwt_secret_key_for_awlad_selim_erp_2026';

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');

const ONE_PIXEL_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aW0kAAAAASUVORK5CYII=';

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
  let json = null;
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      json = await res.json();
    } catch {
      json = null;
    }
  }
  return { status: res.status, json, headers: res.headers, rawRes: res };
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

async function runSuiteForEngine(label) {
  console.log(`\n=== ${label} ===`);
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    let adminToken = '';
    let salesToken = '';
    let repToken = '';
    let customerToken = '';
    let whMainId = '';
    let cbMainId = '';
    let custId = '';
    let suppId = '';
    let groupId = '';
    let categoryId = '';
    let unitId = '';
    let product1 = null;
    let product2 = null;

    await test(`${label} | 1. Bootstrap accounts, warehouse, cashbox, customer, supplier & RBAC users`, async () => {
      const boot = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
        body: {
          fullName: 'مدير النظام',
          username: 'workflow_admin',
          password: 'AdminStrongPassword!99',
          phone: '01001112233',
        },
      });
      assert.equal(boot.status, 201);

      adminToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'workflow_admin', password: 'AdminStrongPassword!99' },
        })
      ).json.accessToken;

      const whRes = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
        token: adminToken,
        body: { name: 'مخزن الجملة الرئيسي', code: 'WH-WF-01', isDefault: true },
      });
      assert.equal(whRes.status, 201);
      whMainId = whRes.json.warehouse.id;

      const cbRes = await req(baseUrl, 'POST', '/api/admin/cashboxes', {
        token: adminToken,
        body: { name: 'خزينة المبيعات الرئيسية', type: 'cash', openingBalance: 10000, isDefault: true },
      });
      assert.equal(cbRes.status, 201);
      cbMainId = cbRes.json.cashbox.id;

      const custRes = await req(baseUrl, 'POST', '/api/customers', {
        token: adminToken,
        body: { name: 'سوبر ماركت المستقبل', phone: '01022223333', address: 'القاهرة', allowCredit: true },
      });
      assert.equal(custRes.status, 201);
      custId = custRes.json.customer.id;

      const suppRes = await req(baseUrl, 'POST', '/api/admin/suppliers', {
        token: adminToken,
        body: { name: 'شركة التوريد الذهبية', phone: '01044445555' },
      });
      assert.equal(suppRes.status, 201);
      suppId = suppRes.json.supplier.id;

      const salesUser = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'موظف مبيعات فقط',
          username: 'sales_only_user',
          password: 'SalesStrongPassword!99',
          phone: '01055556666',
          role: 'sales',
          permissions: {
            canManageSales: true,
            canManageInventory: false,
            canAdd: true,
            canPrint: true,
          },
        },
      });
      assert.equal(salesUser.status, 201);
      salesToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'sales_only_user', password: 'SalesStrongPassword!99' },
        })
      ).json.accessToken;

      const repUser = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'مندوب مبيعات ميداني',
          username: 'rep_field_user',
          password: 'RepStrongPassword!99',
          phone: '01066667777',
          role: 'representative',
          permissions: {
            canManageSales: true,
            canAdd: true,
          },
        },
      });
      assert.equal(repUser.status, 201);
      repToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'rep_field_user', password: 'RepStrongPassword!99' },
        })
      ).json.accessToken;

      const custAcct = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'حساب عميل',
          username: 'cust_portal_user',
          password: 'CustStrongPassword!99',
          phone: '01077778888',
          role: 'customer',
          linkedCustomerId: custId,
        },
      });
      assert.equal(custAcct.status, 201);
      customerToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'cust_portal_user', password: 'CustStrongPassword!99' },
        })
      ).json.accessToken;
    });

    await test(`${label} | 2. Taxonomy creation (group, category, unit) & auto-coding preview + creation`, async () => {
      const grpRes = await req(baseUrl, 'POST', '/api/products/groups', {
        token: adminToken,
        body: { name: 'المشروبات والعصائر' },
      });
      assert.equal(grpRes.status, 201);
      groupId = grpRes.json.productGroup.id;

      const catRes = await req(baseUrl, 'POST', '/api/products/categories', {
        token: adminToken,
        body: { name: 'عصائر معلبة', groupId },
      });
      assert.equal(catRes.status, 201);
      categoryId = catRes.json.category.id;

      const unitRes = await req(baseUrl, 'POST', '/api/products/units', {
        token: adminToken,
        body: { name: 'شرنك', shortCode: 'SHK' },
      });
      assert.equal(unitRes.status, 201);
      unitId = unitRes.json.productUnit.id;

      const preview1 = await req(baseUrl, 'GET', '/api/products/next-code', { token: adminToken });
      assert.equal(preview1.status, 200);
      assert.match(preview1.json.code, /^PRD-\d{5,}$/);

      // Create first product WITHOUT image (image is optional and must never block saving)
      const p1Res = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'عصير مانجو طبيعي',
          codeAutoGenerated: true,
          barcode: '622100000101',
          groupId,
          categoryId,
          category: 'عصائر معلبة',
          unitId,
          baseUnit: 'شرنك',
          purchasePrice: 110,
          sellingPrice: 135,
          stockPerWarehouse: { [whMainId]: 20 },
          units: [{ name: 'زجاجة', conversionFactor: 0.1, purchasePrice: 11, sellingPrice: 14 }],
        },
      });
      assert.equal(p1Res.status, 201);
      product1 = p1Res.json.product;
      assert.equal(product1.code, 'PRD-00001');
      assert.equal(product1.groupName, 'المشروبات والعصائر');
      assert.equal(product1.category, 'عصائر معلبة');

      // Create second product WITH optional image (no code provided -> auto-increments to PRD-00002)
      const p2Res = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'عصير تفاح فاخر',
          barcode: '622100000102',
          groupId,
          categoryId,
          category: 'عصائر معلبة',
          unitId,
          baseUnit: 'شرنك',
          purchasePrice: 120,
          sellingPrice: 150,
          stockPerWarehouse: { [whMainId]: 15 },
          image: ONE_PIXEL_PNG_DATA_URL,
        },
      });
      assert.equal(p2Res.status, 201);
      product2 = p2Res.json.product;
      assert.equal(product2.code, 'PRD-00002');
      assert.ok(product2.image, 'Product 2 image URL should be persisted');

      // Verify image route serves image reliably
      const imgFetch = await fetch(`${baseUrl}${product2.image}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(imgFetch.status, 200);
      assert.ok((imgFetch.headers.get('content-type') || '').startsWith('image/'));
    });

    await test(`${label} | 3. Preserve existing/legacy code during edit & allow optional image update/clear`, async () => {
      // Create legacy non-PRD coded product
      const legacyRes = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'صنف بكود قديم',
          code: 'OLD-777',
          barcode: '622100000777',
          groupId,
          categoryId,
          category: 'عصائر معلبة',
          baseUnit: 'قطعة',
          purchasePrice: 25,
          sellingPrice: 35,
          stockPerWarehouse: { [whMainId]: 5 },
        },
      });
      assert.equal(legacyRes.status, 201);
      const legacyProd = legacyRes.json.product;
      assert.equal(legacyProd.code, 'OLD-777');

      // Update product with preserveCode=true -> MUST NOT rewrite code to PRD-...
      const updRes = await req(baseUrl, 'PUT', `/api/products/${legacyProd.id}`, {
        token: adminToken,
        body: {
          name: 'صنف بكود قديم محدث',
          preserveCode: true,
          sellingPrice: 40,
          image: ONE_PIXEL_PNG_DATA_URL,
        },
      });
      assert.equal(updRes.status, 200);
      assert.equal(updRes.json.product.code, 'OLD-777');
      assert.equal(updRes.json.product.sellingPrice, 40);
      assert.ok(updRes.json.product.image);

      // Clear image with clearImage=true -> removes image safely without touching code
      const clrRes = await req(baseUrl, 'PUT', `/api/products/${legacyProd.id}`, {
        token: adminToken,
        body: {
          preserveCode: true,
          clearImage: true,
        },
      });
      assert.equal(clrRes.status, 200);
      assert.equal(clrRes.json.product.code, 'OLD-777');
      assert.ok(!clrRes.json.product.image, 'Cleared product image should be removed');
    });

    await test(`${label} | 4. Multi-device offline sync push collision resolution & taxonomy sync`, async () => {
      const syncPushRes = await req(baseUrl, 'POST', '/api/sync/push', {
        token: adminToken,
        body: {
          operations: [
            {
              operationId: 'op-grp-1',
              operationType: 'create_product_group',
              deviceId: 'WIN-OFFLINE-01',
              entityType: 'product_group',
              payload: { name: 'مخبوزات وحلويات' },
            },
            {
              operationId: 'op-prod-dup-code-1',
              operationType: 'create_product',
              deviceId: 'WIN-OFFLINE-01',
              entityType: 'product',
              localId: 'offline-prod-1',
              payload: {
                clientId: 'offline-prod-1',
                name: 'بسكويت سادة متزامن',
                // Deliberately supply colliding PRD-00001 code from offline cache
                code: 'PRD-00001',
                codeAutoGenerated: true,
                barcode: '622100000901',
                groupId,
                categoryId,
                category: 'عصائر معلبة',
                baseUnit: 'علبة',
                purchasePrice: 30,
                sellingPrice: 45,
                stockPerWarehouse: { [whMainId]: 10 },
              },
            },
          ],
        },
      });
      assert.equal(syncPushRes.status, 200);
      assert.equal(syncPushRes.json.ok, true);
      assert.equal(syncPushRes.json.results.length, 2);
      for (const r of syncPushRes.json.results) {
        assert.equal(r.status, 'synced', `Sync push failed for ${r.operationId}: ${r.error}`);
      }

      const listRes = await req(baseUrl, 'GET', '/api/products', { token: adminToken });
      assert.equal(listRes.status, 200);
      const syncedProd = listRes.json.products.find((p) => p.name === 'بسكويت سادة متزامن');
      assert.ok(syncedProd, 'Synced offline product must exist');
      assert.notEqual(syncedProd.code, 'PRD-00001', 'Server must resolve colliding auto-code to a unique code');
      assert.match(syncedProd.code, /^PRD-\d{5,}$/);
    });

    await test(`${label} | 5. Strict RBAC: unauthorized roles blocked from product mutations & purchase prices hidden`, async () => {
      // Sales-only user without canManageInventory cannot create product or taxonomy
      const denyProd = await req(baseUrl, 'POST', '/api/products', {
        token: salesToken,
        body: { name: 'غير مصرح', baseUnit: 'قطعة', purchasePrice: 10, sellingPrice: 15 },
      });
      assert.equal(denyProd.status, 403);

      const denyGrp = await req(baseUrl, 'POST', '/api/products/groups', {
        token: salesToken,
        body: { name: 'مجموعة غير مصرح' },
      });
      assert.equal(denyGrp.status, 403);

      // Rep cannot create product via sync push either
      const repSyncDeny = await req(baseUrl, 'POST', '/api/sync/push', {
        token: repToken,
        body: {
          operations: [
            {
              operationId: 'rep-illegal-prod-1',
              operationType: 'create_product',
              deviceId: 'ANDROID-REP-01',
              entityType: 'product',
              payload: { name: 'صنف غير مصرح', baseUnit: 'قطعة', purchasePrice: 10, sellingPrice: 15 },
            },
          ],
        },
      });
      assert.equal(repSyncDeny.status, 200);
      assert.equal(repSyncDeny.json.results[0].status, 'failed');

      // Rep & Customer product catalog responses NEVER leak non-zero purchasePrice
      const repProductsRes = await req(baseUrl, 'GET', '/api/products', { token: repToken });
      assert.equal(repProductsRes.status, 200);
      for (const p of repProductsRes.json.products) {
        assert.equal(Number(p.purchasePrice || 0), 0, 'Representative must never receive real product purchasePrice');
        if (Array.isArray(p.units)) {
          for (const u of p.units) {
            assert.equal(Number(u.purchasePrice || 0), 0, 'Representative must never receive real unit purchasePrice');
          }
        }
      }

      const custProductsRes = await req(baseUrl, 'GET', '/api/products', { token: customerToken });
      assert.equal(custProductsRes.status, 200);
      for (const p of custProductsRes.json.products) {
        assert.equal('purchasePrice' in p, false, 'Customer must never receive product purchasePrice');
      }

      // Sales-only rep without canManageInventory/canManagePurchases cannot invoke duplicate scan
      const repDupRes = await req(baseUrl, 'POST', '/api/products/check-duplicate', {
        token: repToken,
        body: { name: 'عصير مانجو طبيعي' },
      });
      assert.equal(repDupRes.status, 403);
    });

    await test(`${label} | 6. Sales & Purchase invoices preserve accurate accounting, stock & inline auto-code`, async () => {
      // Purchase invoice with an inline new product (no code provided -> unique PRD- code assigned)
      const purRes = await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        body: {
          supplierId: suppId,
          supplierName: 'شركة التوريد الذهبية',
          warehouseId: whMainId,
          warehouseName: 'المخزن الرئيسي',
          cashboxId: cbMainId,
          paymentType: 'cash',
          paidAmount: 500,
          subtotal: 500,
          discountTotal: 0,
          grandTotal: 500,
          items: [
            {
              productId: '',
              productName: 'شاي أخضر مستورد',
              unit: 'عبوة',
              unitFactor: 1,
              quantity: 10,
              unitPrice: 50,
              purchasePriceAtTime: 50,
              discount: 0,
              total: 500,
              newProduct: {
                name: 'شاي أخضر مستورد',
                groupId,
                categoryId,
                category: 'عصائر معلبة',
                baseUnit: 'عبوة',
                purchasePrice: 50,
                sellingPrice: 70,
              },
            },
          ],
        },
      });
      assert.equal(purRes.status, 201);
      const createdTea = (
        await req(baseUrl, 'GET', '/api/products', { token: adminToken })
      ).json.products.find((p) => p.name === 'شاي أخضر مستورد');
      assert.ok(createdTea, 'Inline purchase new product should be created');
      assert.match(createdTea.code, /^PRD-\d{5,}$/);
      assert.equal(createdTea.stockPerWarehouse[whMainId], 10);

      // Sales invoice reduces stock & records exact totals
      const saleRes = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: salesToken,
        body: {
          customerId: custId,
          customerName: 'سوبر ماركت المستقبل',
          warehouseId: whMainId,
          warehouseName: 'المخزن الرئيسي',
          cashboxId: cbMainId,
          paymentType: 'cash',
          paidAmount: 270,
          subtotal: 270,
          discountTotal: 0,
          grandTotal: 270,
          items: [
            {
              productId: product1.id,
              productName: product1.name,
              unit: product1.baseUnit,
              unitFactor: 1,
              quantity: 2,
              unitPrice: 135,
              purchasePriceAtTime: 110,
              discount: 0,
              total: 270,
            },
          ],
        },
      });
      assert.equal(saleRes.status, 201);
      assert.equal(saleRes.json.invoice.grandTotal, 270);

      const afterProd1 = (
        await req(baseUrl, 'GET', '/api/products', { token: adminToken })
      ).json.products.find((p) => p.id === product1.id);
      assert.equal(afterProd1.stockPerWarehouse[whMainId], 18);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

await test('Static contract checks: 10-column compact grid, unit-name search, image fallback & inline QuickAdd modal', async () => {
  const readSrc = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

  const invoiceStoreSrc = readSrc('server/db/stores/invoicesStore.js');
  assert.ok(invoiceStoreSrc.includes("'INVALID_UNIT_FACTOR'"), 'Invoice normalization must reject zero, negative, or non-finite unit conversion factors instead of silently clamping them');
  assert.ok(invoiceStoreSrc.includes("'INVALID_QUANTITY'") && invoiceStoreSrc.includes('Number.isFinite(rawQty)'), 'Invoice normalization must reject non-finite quantities');
  assert.ok(invoiceStoreSrc.includes("'INVALID_UNIT_PRICE'") && invoiceStoreSrc.includes("'INVALID_ITEM_DISCOUNT'"), 'Invoice normalization must reject invalid prices and discounts');
  assert.ok(invoiceStoreSrc.includes("'ITEM_DISCOUNT_EXCEEDS_LINE_TOTAL'"), 'Invoice normalization must reject line discounts above the line gross amount');
  assert.ok(invoiceStoreSrc.includes("'INVALID_CART_OFFER_DISCOUNT'") && invoiceStoreSrc.includes("'INVALID_DISCOUNT_TOTAL'"), 'Invoice normalization must reject invalid invoice-level discounts');
  assert.ok(invoiceStoreSrc.includes("'DISCOUNT_EXCEEDS_SUBTOTAL'"), 'Invoice discounts must not exceed the invoice subtotal');
  assert.ok(invoiceStoreSrc.includes("'INVALID_TAX_TOTAL'") && invoiceStoreSrc.includes("'INVALID_APPLIED_ADVANCE'"), 'Invoice normalization must reject invalid tax and applied-advance amounts');
  assert.ok(invoiceStoreSrc.includes("'INVALID_PAID_AMOUNT'"), 'Invoice normalization must reject invalid paid amounts');
  assert.ok(invoiceStoreSrc.includes("'CASHBOX_NOT_AVAILABLE'"), 'Invoice payments must reject unavailable cashboxes in both storage engines');
  assert.ok(invoiceStoreSrc.includes('function assertReturnCashboxAvailable(cashbox)'), 'Invoice returns must share strict cashbox availability validation');
  assert.ok((invoiceStoreSrc.match(/assertReturnCashboxAvailable\\(/g) || []).length >= 7, 'Direct and approved sales/purchase returns must validate selected cashboxes in PostgreSQL and JSON modes');
  assert.ok(invoiceStoreSrc.includes("cbRes.rows[0].is_archived") && invoiceStoreSrc.includes("cb.isArchived"), 'Invoice payment cashbox availability must be checked consistently across storage engines');
  const syncSanitizerSrc = readSrc('server/utils/errors.js');
  assert.ok(syncSanitizerSrc.includes("key.toLowerCase() === 'items' ? Math.max(maxArray, 2000) : maxArray"), 'Sync sanitization must not truncate invoice item arrays at the generic 120-entry limit');
  assert.ok(invoiceStoreSrc.includes("productSnapshot: it.productSnapshot && typeof it.productSnapshot === 'object'"), 'Server total normalization must retain the originating immutable product snapshot');
  assert.ok(invoiceStoreSrc.includes('groupId: it.groupId || undefined') && invoiceStoreSrc.includes('categoryId: it.categoryId || undefined'), 'Server total normalization must retain invoice-time grouping/category metadata');
  assert.ok(invoiceStoreSrc.includes('const existingSnapshot = it.productSnapshot') && invoiceStoreSrc.includes('it.productSnapshot = existingSnapshot ||'), 'Editing an invoice must not replace its original product snapshot with current catalog metadata');
  assert.ok(invoiceStoreSrc.includes('const suppliedSnapshot = it.productSnapshot'), 'Server must preserve the originating immutable product snapshot when receiving offline invoices');
  assert.ok(invoiceStoreSrc.includes('JSON.stringify(it.productSnapshot)'), 'PostgreSQL invoice_items.product_snapshot must persist the originating invoice-line snapshot, not current catalog metadata');

  const gridSrc = readSrc('src/components/common/EditableItemGrid.tsx');
  for (const header of [
    'صورة الصنف',
    'التصنيف',
    'المجموعة',
    'اسم الصنف',
    'كود الصنف',
    'الوحدة',
    'الكمية',
    'سعر الشراء',
    'سعر البيع',
    'الإجمالي',
  ]) {
    assert.ok(gridSrc.includes(header), `EditableItemGrid missing column header: ${header}`);
  }
  assert.ok(gridSrc.includes('overflow-x-auto'), 'EditableItemGrid must support horizontal scroll on small Android screens');
  assert.ok(gridSrc.includes('<Package'), 'EditableItemGrid must provide Package fallback icon for missing/broken images');
  assert.ok(gridSrc.includes('canViewPurchasePrice'), 'EditableItemGrid must gate purchase price column via RBAC prop');

  const searchSrc = readSrc('src/components/common/ProductSearchSelect.tsx');
  assert.ok(searchSrc.includes('baseUnit'), 'ProductSearchSelect must search by baseUnit/unit names');
  assert.ok(searchSrc.includes('getCachedProductImageMap'), 'ProductSearchSelect must resolve cached product thumbnails');
  assert.ok(searchSrc.includes('canQuickAddProduct'), 'ProductSearchSelect must support RBAC-gated quick add product action');

  const pickerSrc = readSrc('src/components/common/ProductImagePicker.tsx');
  assert.ok(pickerSrc.includes('capture="environment"'), 'ProductImagePicker must support Android camera capture');
  assert.ok(pickerSrc.includes('getUserMedia'), 'ProductImagePicker must support desktop webcam capture with fallback');

  const quickAddSrc = readSrc('src/components/common/QuickAddProductModal.tsx');
  assert.ok(quickAddSrc.includes('generateClientUniqueProductCode'), 'QuickAddProductModal must use unique sequential auto-coding');
  assert.ok(quickAddSrc.includes('computeCanAddProductPermission'), 'QuickAddProductModal must enforce add-product RBAC');
  assert.ok(quickAddSrc.includes('computeProductPurchaseCostVisibility'), 'QuickAddProductModal must enforce purchase-cost RBAC');

  const saleModalSrc = readSrc('src/components/modules/sales/NewSaleInvoiceModal.tsx');
  assert.ok(saleModalSrc.includes('<QuickAddProductModal'), 'NewSaleInvoiceModal must integrate QuickAddProductModal');
  assert.ok(saleModalSrc.includes('canViewPurchasePrice={canViewPurchaseCost}'), 'NewSaleInvoiceModal must gate purchase cost column');

  const purViewSrc = readSrc('src/components/modules/purchases/PurchaseInvoicesView.tsx');
  assert.ok(purViewSrc.includes('<ProductImagePicker'), 'PurchaseInvoicesView must use unified ProductImagePicker');
  assert.ok(purViewSrc.includes('<QuickAddProductModal'), 'PurchaseInvoicesView must integrate QuickAddProductModal');

  const repSrc = readSrc('src/components/modules/mobile/RepPortal.tsx');
  assert.ok(repSrc.includes('<QuickAddProductModal'), 'RepPortal must integrate RBAC-gated QuickAddProductModal');
  assert.ok(repSrc.includes('<ProductImagePicker'), 'RepPortal must use unified ProductImagePicker');
  assert.ok(repSrc.includes('hidePrice={!canViewPurchaseCost}'), 'RepPortal must hide purchase costs from representatives in search');
});

await runSuiteForEngine('JSON Ledger');

const pgPool = createPgMemPool();
await initializeSchema(pgPool);
setInjectedPool(pgPool);
resetPgModeCache();

await runSuiteForEngine('PostgreSQL (pg-mem)');

console.log(`\ninvoiceProductWorkflowTests: ${passed} passed, 0 failed.`);
