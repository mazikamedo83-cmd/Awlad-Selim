import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_selim_granular_rbac_quotes_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'granular_rbac_quotes_jwt_secret_key_2026_test_abc';

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const {
  resetPgModeCache,
  hasGranularPermission,
  hasGranularPerm,
  sanitizeEffectivePermissionsForRole,
} = await import('../db/stores/mode.js');

// A representative is an employee: explicitly granted permissions must not be
// stripped by role sanitization or denied by server-side granular checks.
const representativePermissionProbe = sanitizeEffectivePermissionsForRole('representative', {
  canManageUsers: true,
  canViewCustomerPriceHistory: true,
  canManageCashboxes: true,
});
assert.equal(representativePermissionProbe.canManageUsers, true);
assert.equal(representativePermissionProbe.canViewCustomerPriceHistory, true);
assert.equal(representativePermissionProbe.canManageCashboxes, true);
const representativePermissionUser = { role: 'representative', permissions: representativePermissionProbe };
assert.equal(hasGranularPermission(representativePermissionUser, 'canManageUsers'), true);
assert.equal(hasGranularPerm(representativePermissionUser, 'canManageCashboxes'), true);
const { runDataMigration } = await import('../db/migrator.js');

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

function allFalsePerms(overrides = {}) {
  return {
    canView: false,
    canAdd: false,
    canEdit: false,
    canDelete: false,
    canPrint: false,
    canReprint: false,
    canExport: false,
    canViewReports: false,
    canManageSales: false,
    canCreatePurchase: false,
    canManagePurchases: false,
    canManageInventory: false,
    canManageWarehouses: false,
    canManageCashboxes: false,
    canManageAccounts: false,
    canManageReps: false,
    canManageTransfers: false,
    canManageEmployees: false,
    canManageUsers: false,
    canManageSettings: false,
    canAllowNegativeInventory: false,
    canApprove: false,
    canSend: false,
    canReceive: false,
    canReviewRepInvoices: false,
    canViewPersonalAccounts: false,
    canCreatePersonalTx: false,
    canEditPersonalTx: false,
    canApprovePersonalAdjustment: false,
    canCreateStockCount: false,
    canApproveStockCount: false,
    canCreateStockTransfer: false,
    canApproveStockTransfer: false,
    canExecuteStockTransfer: false,
    canViewDeletedInvoices: false,
    canManageMarketing: false,
    canViewInvoices: false,
    canCreateSalesInvoice: false,
    canEditInvoiceQty: false,
    canEditInvoicePrice: false,
    canEditInvoiceDiscount: false,
    canEditInvoiceNotes: false,
    canEditInvoiceItems: false,
    canCancelSalesInvoice: false,
    canConfirmDraftInvoice: false,
    canRecordInvoicePayment: false,
    canViewQuotes: false,
    canCreateQuote: false,
    canEditQuote: false,
    canConvertQuote: false,
    canViewPurchaseInvoices: false,
    canEditPurchaseQty: false,
    canEditPurchasePrice: false,
    canEditPurchaseDiscount: false,
    canEditPurchaseNotes: false,
    canEditPurchaseItems: false,
    canDeletePurchaseDraft: false,
    canCancelPurchaseInvoice: false,
    canCreateSalesReturn: false,
    canCreatePurchaseReturn: false,
    canApproveReturnRequests: false,
    canViewProducts: false,
    canAddProduct: false,
    canEditProduct: false,
    canEditProductPrice: false,
    canDeleteProduct: false,
    canViewCustomers: false,
    canAddCustomer: false,
    canEditCustomer: false,
    canDeleteCustomer: false,
    canViewCustomerStatement: false,
    canCollectCustomerPayment: false,
    canViewSuppliers: false,
    canAddSupplier: false,
    canEditSupplier: false,
    canDeleteSupplier: false,
    canViewSupplierStatement: false,
    canPaySupplier: false,
    canAdjustStock: false,
    canRecordDamagedStock: false,
    canDirectStockTransfer: false,
    canAddWarehouse: false,
    canEditWarehouse: false,
    canDeleteWarehouse: false,
    canAddExpense: false,
    canAddCashOperation: false,
    canViewRepStatement: false,
    canImportCustomers: false,
    canImportSuppliers: false,
    canImportProducts: false,
    ...overrides,
  };
}

let userSeq = 0;

async function createAndLoginUser(baseUrl, adminToken, { role = 'sales', permissions }) {
  userSeq += 1;
  const username = `gran_u_${role}_${userSeq}`;
  const password = 'TestUser!2026';
  const createRes = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: {
      fullName: `مستخدم اختبار ${userSeq}`,
      username,
      password,
      role,
      permissions,
      isActive: true,
    },
  });
  assert.equal(createRes.status, 201, `createUser ${username} failed: ${JSON.stringify(createRes.json)}`);
  const loginRes = await req(baseUrl, 'POST', '/api/auth/login', {
    body: { username, password },
  });
  assert.equal(loginRes.status, 200, `login ${username} failed: ${JSON.stringify(loginRes.json)}`);
  return { user: loginRes.json.user, token: loginRes.json.accessToken || loginRes.json.token };
}

async function runSuite(label) {
  console.log(`\n=== ${label} ===`);
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  let adminToken = '';
  let whId = '';
  let wh2Id = '';
  let cbId = '';
  let custId = '';
  let suppId = '';
  let p1 = null;
  let p2 = null;
  let p3 = null;
  let salesInvId = '';
  let purchInvId = '';
  let quoteId = '';

  try {
    // Bootstrap or login admin
    await test(`${label} | 0. Seed admin, warehouses, cashbox, customer, supplier & 3 products`, async () => {
      const boot = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
        body: {
          fullName: 'مدير الاختبار',
          username: 'gran_admin',
          password: 'AdminPassword!123',
          phone: '01099990001',
        },
      });
      if (boot.json?.accessToken || boot.json?.token) {
        adminToken = boot.json.accessToken || boot.json.token;
      } else {
        const login = await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'gran_admin', password: 'AdminPassword!123' },
        });
        assert.equal(login.status, 200, `admin login failed: ${JSON.stringify(login.json)}`);
        adminToken = login.json.accessToken || login.json.token;
      }

      const tag = label.replace(/[^a-z0-9]/gi, '').slice(0, 6);
      const whRes = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
        token: adminToken,
        body: { name: `مخزن رئيسي اختبار ${tag}`, location: 'القاهرة' },
      });
      assert.equal(whRes.status, 201, `wh create failed: ${JSON.stringify(whRes.json)}`);
      whId = whRes.json.id || whRes.json.warehouse?.id;

      const wh2Res = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
        token: adminToken,
        body: { name: `مخزن فرعي اختبار ${tag}`, location: 'الجيزة' },
      });
      assert.equal(wh2Res.status, 201, `wh2 create failed: ${JSON.stringify(wh2Res.json)}`);
      wh2Id = wh2Res.json.id || wh2Res.json.warehouse?.id;

      const cbList = await req(baseUrl, 'GET', '/api/admin/cashboxes', { token: adminToken });
      cbId = (cbList.json || [])[0]?.id;
      if (!cbId) {
        const cbRes = await req(baseUrl, 'POST', '/api/admin/cashboxes', {
          token: adminToken,
          body: { name: `خزينة اختبار ${tag}`, balance: 50000 },
        });
        assert.equal(cbRes.status, 201);
        cbId = cbRes.json.id || cbRes.json.cashbox?.id;
      }

      const custRes = await req(baseUrl, 'POST', '/api/customers', {
        token: adminToken,
        body: { name: `عميل اختبار ${tag}`, phone: `011${String(Date.now()).slice(-8)}`, openingBalance: 0 },
      });
      assert.equal(custRes.status, 201, `cust create failed: ${JSON.stringify(custRes.json)}`);
      custId = custRes.json.id || custRes.json.customer?.id;

      const suppRes = await req(baseUrl, 'POST', '/api/admin/suppliers', {
        token: adminToken,
        body: { name: `مورد اختبار ${tag}`, phone: `012${String(Date.now()).slice(-8)}`, openingBalance: 0 },
      });
      assert.equal(suppRes.status, 201, `supp create failed: ${JSON.stringify(suppRes.json)}`);
      suppId = suppRes.json.id || suppRes.json.supplier?.id;

      const mkProd = async (name, code, purchasePrice, sellingPrice, qty) => {
        const r = await req(baseUrl, 'POST', '/api/products', {
          token: adminToken,
          body: {
            name: `${name} ${tag}`,
            code: `${code}_${tag}`,
            baseUnit: 'قطعة',
            purchasePrice,
            sellingPrice,
            minStock: 1,
            warehouseStocks: { [whId]: qty },
          },
        });
        assert.equal(r.status, 201, `prod ${code} create failed: ${JSON.stringify(r.json)}`);
        return r.json.product || r.json;
      };

      p1 = await mkProd('سكر اختبار', 'GRN_P1', 20, 30, 100);
      p2 = await mkProd('زيت اختبار', 'GRN_P2', 50, 75, 100);
      p3 = await mkProd('أرز اختبار', 'GRN_P3', 25, 40, 100);

      // Seed opening stock via confirmed purchase invoice (realistic stock ledger)
      const piRes = await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        body: {
          supplierId: suppId,
          supplierName: `مورد اختبار ${tag}`,
          warehouseId: whId,
          paymentType: 'credit',
          paidAmount: 0,
          discountTotal: 0,
          status: 'confirmed',
          items: [
            { productId: p1.id, productName: p1.name, unit: 'قطعة', unitFactor: 1, quantity: 100, unitPrice: 20, discount: 0, total: 2000 },
            { productId: p2.id, productName: p2.name, unit: 'قطعة', unitFactor: 1, quantity: 100, unitPrice: 50, discount: 0, total: 5000 },
            { productId: p3.id, productName: p3.name, unit: 'قطعة', unitFactor: 1, quantity: 100, unitPrice: 25, discount: 0, total: 2500 },
          ],
        },
      });
      assert.equal(piRes.status, 201, `seed purchase invoice failed: ${JSON.stringify(piRes.json)}`);
      purchInvId = (piRes.json.invoice || piRes.json).id;

      // Seed one confirmed sales invoice
      const siRes = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: custId,
          customerName: `عميل اختبار ${tag}`,
          warehouseId: whId,
          paymentType: 'credit',
          paidAmount: 0,
          discountTotal: 0,
          status: 'confirmed',
          items: [
            {
              productId: p1.id,
              productName: p1.name,
              unit: 'قطعة',
              unitFactor: 1,
              quantity: 5,
              unitPrice: 30,
              discount: 0,
              total: 150,
            },
          ],
        },
      });
      assert.equal(siRes.status, 201, `seed sales invoice failed: ${JSON.stringify(siRes.json)}`);
      salesInvId = (siRes.json.invoice || siRes.json).id;
    });

    // ------------------------------------------------------------------
    // 1. Edit qty != Edit price (even when legacy canEdit & canManageSales are TRUE!)
    // ------------------------------------------------------------------
    await test(`${label} | 1. canEditInvoiceQty alone works & never grants price/discount/notes edit even with legacy canEdit=true`, async () => {
      const legacyQtyOnly = await createAndLoginUser(baseUrl, adminToken, {
        role: 'sales',
        permissions: allFalsePerms({
          canView: true,
          canViewInvoices: true,
          canEdit: true,
          canManageSales: true,
          canEditInvoiceQty: true,
          canEditInvoicePrice: false,
          canEditInvoiceDiscount: false,
          canEditInvoiceNotes: false,
          canEditInvoiceItems: false,
        }),
      });

      // Qty change MUST succeed (200)
      const qRes = await req(baseUrl, 'PUT', `/api/invoices/${salesInvId}`, {
        token: legacyQtyOnly.token,
        body: {
          reason: 'تعديل كمية فقط',
          items: [{ productId: p1.id, productName: p1.name, unit: 'قطعة', unitFactor: 1, quantity: 6, unitPrice: 30, discount: 0, total: 180 }],
        },
      });
      assert.equal(qRes.status, 200, `qty-only edit should succeed: ${JSON.stringify(qRes.json)}`);

      // Price change MUST fail (403 FORBIDDEN_EDIT_PRICE)
      const pRes = await req(baseUrl, 'PUT', `/api/invoices/${salesInvId}`, {
        token: legacyQtyOnly.token,
        body: {
          reason: 'محاولة تعديل سعر غير مصرح',
          items: [{ productId: p1.id, productName: p1.name, unit: 'قطعة', unitFactor: 1, quantity: 6, unitPrice: 1, discount: 0, total: 6 }],
        },
      });
      assert.equal(pRes.status, 403, `price edit MUST be 403: ${JSON.stringify(pRes.json)}`);
      assert.equal(pRes.json?.code, 'FORBIDDEN_EDIT_PRICE');

      // Discount change MUST fail (403 FORBIDDEN_EDIT_DISCOUNT)
      const dRes = await req(baseUrl, 'PUT', `/api/invoices/${salesInvId}`, {
        token: legacyQtyOnly.token,
        body: {
          reason: 'محاولة تعديل خصم غير مصرح',
          discountTotal: 15,
          items: [{ productId: p1.id, productName: p1.name, unit: 'قطعة', unitFactor: 1, quantity: 6, unitPrice: 30, discount: 0, total: 180 }],
        },
      });
      assert.equal(dRes.status, 403, `discount edit MUST be 403: ${JSON.stringify(dRes.json)}`);
      assert.equal(dRes.json?.code, 'FORBIDDEN_EDIT_DISCOUNT');

      // Notes change MUST fail (403 FORBIDDEN_EDIT_NOTES)
      const nRes = await req(baseUrl, 'PUT', `/api/invoices/${salesInvId}`, {
        token: legacyQtyOnly.token,
        body: {
          reason: 'محاولة تعديل ملاحظات غير مصرح',
          notes: 'ملاحظة غير مسموحة',
          items: [{ productId: p1.id, productName: p1.name, unit: 'قطعة', unitFactor: 1, quantity: 6, unitPrice: 30, discount: 0, total: 180 }],
        },
      });
      assert.equal(nRes.status, 403, `notes edit MUST be 403: ${JSON.stringify(nRes.json)}`);
      assert.equal(nRes.json?.code, 'FORBIDDEN_EDIT_NOTES');

      // User with ONLY canEditInvoiceQty (legacy canEdit=false, canManageSales=false) MUST STILL succeed on qty!
      const pureQtyOnly = await createAndLoginUser(baseUrl, adminToken, {
        role: 'sales',
        permissions: allFalsePerms({
          canEditInvoiceQty: true,
        }),
      });
      const pureRes = await req(baseUrl, 'PUT', `/api/invoices/${salesInvId}`, {
        token: pureQtyOnly.token,
        body: {
          reason: 'تعديل كمية بصلاحية مفردة فقط',
          items: [{ productId: p1.id, productName: p1.name, unit: 'قطعة', unitFactor: 1, quantity: 7, unitPrice: 30, discount: 0, total: 210 }],
        },
      });
      assert.equal(pureRes.status, 200, `pure canEditInvoiceQty should work alone: ${JSON.stringify(pureRes.json)}`);
    });

    // ------------------------------------------------------------------
    // 2. View != Edit != Cancel
    // ------------------------------------------------------------------
    await test(`${label} | 2. canViewInvoices allows reading invoice but never editing or cancelling`, async () => {
      const viewOnly = await createAndLoginUser(baseUrl, adminToken, {
        role: 'sales',
        permissions: allFalsePerms({
          canView: true,
          canViewInvoices: true,
          canManageSales: true,
          canEdit: false,
          canDelete: false,
        }),
      });
      const getRes = await req(baseUrl, 'GET', `/api/invoices/${salesInvId}`, { token: viewOnly.token });
      assert.equal(getRes.status, 200, `view-only GET invoice failed: ${JSON.stringify(getRes.json)}`);
      assert.equal(getRes.json?.invoice?.id || getRes.json?.id, salesInvId);

      const editRes = await req(baseUrl, 'PUT', `/api/invoices/${salesInvId}`, {
        token: viewOnly.token,
        body: {
          reason: 'محاولة تعديل',
          items: [{ productId: p1.id, productName: p1.name, unit: 'قطعة', unitFactor: 1, quantity: 8, unitPrice: 30, discount: 0, total: 240 }],
        },
      });
      assert.equal(editRes.status, 403, `view-only edit MUST be 403: ${JSON.stringify(editRes.json)}`);

      const cancelRes = await req(baseUrl, 'POST', `/api/invoices/${salesInvId}/cancel`, {
        token: viewOnly.token,
        body: { reason: 'محاولة إلغاء غير مصرح' },
      });
      assert.equal(cancelRes.status, 403, `view-only cancel MUST be 403: ${JSON.stringify(cancelRes.json)}`);
    });

    // ------------------------------------------------------------------
    // 3. Print != Reprint (server-tracked printCount)
    // ------------------------------------------------------------------
    await test(`${label} | 3. canPrint allows first print only; canReprint strictly required for 2nd print`, async () => {
      const printOnly = await createAndLoginUser(baseUrl, adminToken, {
        role: 'sales',
        permissions: allFalsePerms({
          canViewInvoices: true,
          canPrint: true,
          canReprint: false,
        }),
      });

      const firstPrint = await req(baseUrl, 'POST', `/api/invoices/${salesInvId}/print`, { token: printOnly.token });
      assert.equal(firstPrint.status, 200, `1st print failed: ${JSON.stringify(firstPrint.json)}`);
      assert.equal(firstPrint.json.printCount, 1);
      assert.equal(firstPrint.json.isReprint, false);

      const secondPrintBlocked = await req(baseUrl, 'POST', `/api/invoices/${salesInvId}/print`, { token: printOnly.token });
      assert.equal(secondPrintBlocked.status, 403, `2nd print without canReprint MUST be 403: ${JSON.stringify(secondPrintBlocked.json)}`);
      assert.equal(secondPrintBlocked.json?.code, 'FORBIDDEN_REPRINT');

      // User with canReprint=true CAN reprint the already-printed invoice
      const reprinter = await createAndLoginUser(baseUrl, adminToken, {
        role: 'sales',
        permissions: allFalsePerms({
          canViewInvoices: true,
          canPrint: false,
          canReprint: true,
        }),
      });
      const reprintOk = await req(baseUrl, 'POST', `/api/invoices/${salesInvId}/print`, { token: reprinter.token });
      assert.equal(reprintOk.status, 200, `reprint with canReprint=true failed: ${JSON.stringify(reprintOk.json)}`);
      assert.equal(reprintOk.json.printCount, 2);
      assert.equal(reprintOk.json.isReprint, true);

      // And canReprint=true with canPrint=false CANNOT do first print of an unprinted invoice!
      const firstPrintBlocked = await req(baseUrl, 'POST', `/api/invoices/${purchInvId}/print`, { token: reprinter.token });
      assert.equal(firstPrintBlocked.status, 403, `1st print without canPrint MUST be 403: ${JSON.stringify(firstPrintBlocked.json)}`);
      assert.equal(firstPrintBlocked.json?.code, 'FORBIDDEN_PRINT');
    });

    // ------------------------------------------------------------------
    // 4. Purchase edit qty != price & cancel independence
    // ------------------------------------------------------------------
    await test(`${label} | 4. Purchase qty/price/cancel granular permissions work independently`, async () => {
      const pQtyOnly = await createAndLoginUser(baseUrl, adminToken, {
        role: 'purchases',
        permissions: allFalsePerms({
          canViewPurchaseInvoices: true,
          canManagePurchases: true,
          canEdit: true,
          canDelete: true,
          canEditPurchaseQty: true,
          canEditPurchasePrice: false,
          canCancelPurchaseInvoice: false,
        }),
      });
      const baseOtherItems = [
        { productId: p2.id, productName: p2.name, unit: 'قطعة', unitFactor: 1, quantity: 100, unitPrice: 50, discount: 0, total: 5000 },
        { productId: p3.id, productName: p3.name, unit: 'قطعة', unitFactor: 1, quantity: 100, unitPrice: 25, discount: 0, total: 2500 },
      ];
      // Removing p2 & p3 without canEditPurchaseItems MUST return 403 FORBIDDEN_EDIT_ITEMS
      const badRemove = await req(baseUrl, 'PUT', `/api/invoices/purchase/${purchInvId}`, {
        token: pQtyOnly.token,
        body: {
          reason: 'محاولة حذف أصناف بدون صلاحية',
          items: [{ productId: p1.id, productName: p1.name, unit: 'قطعة', unitFactor: 1, quantity: 100, unitPrice: 20, discount: 0, total: 2000 }],
        },
      });
      assert.equal(badRemove.status, 403);
      assert.equal(badRemove.json?.code, 'FORBIDDEN_EDIT_ITEMS');

      // Editing ONLY qty on p1 (keeping p2 & p3 unchanged) MUST succeed (200)
      const okQty = await req(baseUrl, 'PUT', `/api/invoices/purchase/${purchInvId}`, {
        token: pQtyOnly.token,
        body: {
          reason: 'تعديل كمية شراء فقط',
          items: [
            { productId: p1.id, productName: p1.name, unit: 'قطعة', unitFactor: 1, quantity: 102, unitPrice: 20, discount: 0, total: 2040 },
            ...baseOtherItems,
          ],
        },
      });
      assert.equal(okQty.status, 200, `purchase qty edit failed: ${JSON.stringify(okQty.json)}`);

      const badPrice = await req(baseUrl, 'PUT', `/api/invoices/purchase/${purchInvId}`, {
        token: pQtyOnly.token,
        body: {
          reason: 'تعديل سعر شراء غير مصرح',
          items: [
            { productId: p1.id, productName: p1.name, unit: 'قطعة', unitFactor: 1, quantity: 102, unitPrice: 99, discount: 0, total: 10098 },
            ...baseOtherItems,
          ],
        },
      });
      assert.equal(badPrice.status, 403, `purchase price edit MUST be 403: ${JSON.stringify(badPrice.json)}`);
      assert.equal(badPrice.json?.code, 'FORBIDDEN_EDIT_PRICE');

      const badCancel = await req(baseUrl, 'POST', `/api/invoices/${purchInvId}/cancel`, {
        token: pQtyOnly.token,
        body: { reason: 'محاولة إلغاء غير مصرح' },
      });
      assert.equal(badCancel.status, 403, `purchase cancel MUST be 403: ${JSON.stringify(badCancel.json)}`);
    });

    // ------------------------------------------------------------------
    // 5. Products: canEditProduct != canEditProductPrice != canAddProduct != canDeleteProduct
    // ------------------------------------------------------------------
    await test(`${label} | 5. Product metadata edit never grants price edit even with legacy canManageInventory=true`, async () => {
      const metaOnly = await createAndLoginUser(baseUrl, adminToken, {
        role: 'warehouse',
        permissions: allFalsePerms({
          canManageInventory: true,
          canEdit: true,
          canViewProducts: true,
          canEditProduct: true,
          canEditProductPrice: false,
          canAddProduct: false,
          canDeleteProduct: false,
        }),
      });
      const metaOk = await req(baseUrl, 'PUT', `/api/products/${p1.id}`, {
        token: metaOnly.token,
        body: { name: p1.name, minStock: 5 },
      });
      assert.equal(metaOk.status, 200, `product meta edit failed: ${JSON.stringify(metaOk.json)}`);

      const priceBlocked = await req(baseUrl, 'PUT', `/api/products/${p1.id}`, {
        token: metaOnly.token,
        body: { sellingPrice: 999 },
      });
      assert.equal(priceBlocked.status, 403, `product price edit MUST be 403: ${JSON.stringify(priceBlocked.json)}`);

      const addBlocked = await req(baseUrl, 'POST', '/api/products', {
        token: metaOnly.token,
        body: { name: 'صنف مرفوض', baseUnit: 'قطعة', purchasePrice: 1, sellingPrice: 2 },
      });
      assert.equal(addBlocked.status, 403, `product add MUST be 403: ${JSON.stringify(addBlocked.json)}`);

      const delBlocked = await req(baseUrl, 'DELETE', `/api/products/${p3.id}`, { token: metaOnly.token });
      assert.equal(delBlocked.status, 403, `product delete MUST be 403: ${JSON.stringify(delBlocked.json)}`);
    });

    // ------------------------------------------------------------------
    // 6. Customers, Suppliers, Warehouses & Excel Imports independence
    // ------------------------------------------------------------------
    await test(`${label} | 6. Customers, Suppliers, Inventory & Import granular flags are strictly independent`, async () => {
      const custViewOnly = await createAndLoginUser(baseUrl, adminToken, {
        role: 'sales',
        permissions: allFalsePerms({
          canView: true,
          canAdd: true,
          canEdit: true,
          canViewCustomers: true,
          canAddCustomer: false,
          canEditCustomer: false,
          canViewCustomerStatement: false,
          canCollectCustomerPayment: false,
          canImportCustomers: true,
          canImportSuppliers: false,
          canImportProducts: false,
        }),
      });
      assert.equal((await req(baseUrl, 'GET', `/api/customers/${custId}`, { token: custViewOnly.token })).status, 200);
      assert.equal((await req(baseUrl, 'GET', `/api/customers/${custId}/statement`, { token: custViewOnly.token })).status, 403);
      assert.equal((await req(baseUrl, 'POST', '/api/customers', { token: custViewOnly.token, body: { name: 'مرفوض' } })).status, 403);
      assert.equal((await req(baseUrl, 'PUT', `/api/customers/${custId}`, { token: custViewOnly.token, body: { notes: 'x' } })).status, 403);
      assert.equal((await req(baseUrl, 'POST', `/api/customers/${custId}/payment`, { token: custViewOnly.token, body: { amount: 10, cashboxId: cbId } })).status, 403);

      // Import independence: customers import allowed, suppliers/products blocked
      const impCust = await req(baseUrl, 'POST', '/api/import/execute', {
        token: custViewOnly.token,
        body: { entityType: 'customers', duplicateMode: 'skip', rows: [{ name: 'عميل مستورد اختبار', phone: '01555550001' }] },
      });
      assert.notEqual(impCust.status, 403, `canImportCustomers=true must not return 403: ${JSON.stringify(impCust.json)}`);
      assert.equal((await req(baseUrl, 'POST', '/api/import/execute', { token: custViewOnly.token, body: { entityType: 'suppliers', rows: [{ name: 'مورد' }] } })).status, 403);
      assert.equal((await req(baseUrl, 'POST', '/api/import/execute', { token: custViewOnly.token, body: { entityType: 'products', rows: [{ name: 'صنف' }] } })).status, 403);

      // Warehouse / stock independence
      const whAdjustOnly = await createAndLoginUser(baseUrl, adminToken, {
        role: 'warehouse',
        permissions: allFalsePerms({
          canManageInventory: true,
          canManageWarehouses: true,
          canAdjustStock: true,
          canRecordDamagedStock: false,
          canDirectStockTransfer: false,
          canAddWarehouse: false,
          canEditWarehouse: false,
          canDeleteWarehouse: false,
        }),
      });
      assert.equal((await req(baseUrl, 'POST', '/api/inventory/warehouses', { token: whAdjustOnly.token, body: { name: 'مرفوض' } })).status, 403);
      assert.equal((await req(baseUrl, 'POST', '/api/inventory/damaged', { token: whAdjustOnly.token, body: { productId: p1.id, warehouseId: whId, qty: 1 } })).status, 403);
      assert.equal((await req(baseUrl, 'POST', '/api/inventory/transfer', { token: whAdjustOnly.token, body: { productId: p1.id, fromWarehouseId: whId, toWarehouseId: wh2Id, qty: 1 } })).status, 403);
    });

    // ------------------------------------------------------------------
    // 7. Quotes: granular create != convert (even with canManageSales=true)
    // ------------------------------------------------------------------
    await test(`${label} | 7. Quotes permissions (canCreateQuote != canConvertQuote) override legacy canManageSales`, async () => {
      const noCreateQuote = await createAndLoginUser(baseUrl, adminToken, {
        role: 'sales',
        permissions: allFalsePerms({
          canManageSales: true,
          canViewQuotes: true,
          canCreateQuote: false,
          canConvertQuote: false,
        }),
      });
      const blocked = await req(baseUrl, 'POST', '/api/invoices/quotes', {
        token: noCreateQuote.token,
        body: {
          customerId: custId,
          warehouseId: whId,
          items: [{ productId: p1.id, productName: p1.name, unit: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 28, discount: 0, total: 28 }],
        },
      });
      assert.equal(blocked.status, 403, `canCreateQuote=false MUST block even with canManageSales=true: ${JSON.stringify(blocked.json)}`);
      assert.equal(blocked.json?.code, 'FORBIDDEN_CREATE_QUOTE');
    });

    // ------------------------------------------------------------------
    // 8. Multi-item Price Quote end-to-end with manual unit prices -> convert preserving exact prices
    //    WITHOUT touching base product prices, stock, balance, or customer priceHistory during quote!
    // ------------------------------------------------------------------
    await test(`${label} | 8. Multi-item quote with manual prices leaves catalog/stock/balance untouched, then converts at exact quote prices`, async () => {
      const getWhStock = (p) =>
        Number(p?.stockPerWarehouse?.[whId] ?? 0);

      // Snapshot BEFORE quote creation
      const beforeProds = await req(baseUrl, 'GET', '/api/products', { token: adminToken });
      const beforeMap = new Map((beforeProds.json.products || beforeProds.json).map((p) => [p.id, p]));
      const beforeP1 = beforeMap.get(p1.id);
      const beforeP2 = beforeMap.get(p2.id);
      const beforeP3 = beforeMap.get(p3.id);
      const beforeCustRaw = (await req(baseUrl, 'GET', `/api/customers/${custId}`, { token: adminToken })).json;
      const beforeCust = beforeCustRaw.customer || beforeCustRaw;
      const beforeStock1 = getWhStock(beforeP1);
      const beforeStock2 = getWhStock(beforeP2);
      const beforeStock3 = getWhStock(beforeP3);
      assert.ok(beforeStock1 > 0 && beforeStock2 > 0 && beforeStock3 > 0, `expected positive opening stock: ${beforeStock1}, ${beforeStock2}, ${beforeStock3}`);
      const beforeCustBal = Number(beforeCust.currentBalance || 0);
      const beforeHist = JSON.stringify(beforeCust.priceHistory || {});

      // User with ONLY canCreateQuote=true creates a 3-item quote with MANUAL unit prices (different from catalog!)
      const quoteCreator = await createAndLoginUser(baseUrl, adminToken, {
        role: 'sales',
        permissions: allFalsePerms({
          canViewQuotes: true,
          canCreateQuote: true,
          canConvertQuote: false,
          canCreateSalesInvoice: false,
        }),
      });

      const quoteItems = [
        { productId: p1.id, productName: p1.name, unit: 'قطعة', unitFactor: 1, quantity: 3, unitPrice: 27.5, discount: 0, total: 82.5 },
        { productId: p2.id, productName: p2.name, unit: 'قطعة', unitFactor: 1, quantity: 2, unitPrice: 68.0, discount: 0, total: 136.0 },
        { productId: p3.id, productName: p3.name, unit: 'قطعة', unitFactor: 1, quantity: 4, unitPrice: 35.25, discount: 0, total: 141.0 },
      ];
      // Expected subtotal = 82.5 + 136 + 141 = 359.5; discount = 9.5; grandTotal = 350
      const qRes = await req(baseUrl, 'POST', '/api/invoices/quotes', {
        token: quoteCreator.token,
        body: {
          customerId: custId,
          customerName: beforeCust.name,
          warehouseId: whId,
          discountTotal: 9.5,
          items: quoteItems,
          notes: 'عرض أسعار خاص 3 أصناف',
        },
      });
      assert.equal(qRes.status, 201, `create multi-item quote failed: ${JSON.stringify(qRes.json)}`);
      const quote = qRes.json.invoice || qRes.json;
      quoteId = quote.id;
      assert.equal(quote.type, 'quote');
      assert.equal(quote.items.length, 3);
      assert.equal(Number(quote.subtotal), 359.5);
      assert.equal(Number(quote.discountTotal), 9.5);
      assert.equal(Number(quote.grandTotal), 350);

      // quoteCreator has canConvertQuote=false -> MUST get 403!
      const badConv = await req(baseUrl, 'POST', `/api/invoices/quotes/${quoteId}/convert`, {
        token: quoteCreator.token,
        body: { warehouseId: whId, paymentType: 'credit', paidAmount: 0 },
      });
      assert.equal(badConv.status, 403);
      assert.equal(badConv.json?.code, 'FORBIDDEN_CONVERT_QUOTE');

      // Assert ZERO impact on base prices, stock, customer balance, or customer priceHistory after quote creation
      const midProds = await req(baseUrl, 'GET', '/api/products', { token: adminToken });
      const midMap = new Map((midProds.json.products || midProds.json).map((p) => [p.id, p]));
      assert.equal(Number(midMap.get(p1.id).sellingPrice), 30);
      assert.equal(Number(midMap.get(p2.id).sellingPrice), 75);
      assert.equal(Number(midMap.get(p3.id).sellingPrice), 40);
      assert.equal(getWhStock(midMap.get(p1.id)), beforeStock1);
      assert.equal(getWhStock(midMap.get(p2.id)), beforeStock2);
      assert.equal(getWhStock(midMap.get(p3.id)), beforeStock3);

      const midCustRaw = (await req(baseUrl, 'GET', `/api/customers/${custId}`, { token: adminToken })).json;
      const midCust = midCustRaw.customer || midCustRaw;
      assert.equal(Number(midCust.currentBalance || 0), beforeCustBal);
      assert.equal(JSON.stringify(midCust.priceHistory || {}), beforeHist);

      // Convert quote using a user with ONLY canConvertQuote=true (no canCreateSalesInvoice!)
      const quoteConverter = await createAndLoginUser(baseUrl, adminToken, {
        role: 'sales',
        permissions: allFalsePerms({
          canViewQuotes: true,
          canCreateQuote: false,
          canCreateSalesInvoice: false,
          canConvertQuote: true,
        }),
      });
      const convRes = await req(baseUrl, 'POST', `/api/invoices/quotes/${quoteId}/convert`, {
        token: quoteConverter.token,
        body: {
          warehouseId: whId,
          paymentType: 'credit',
          paidAmount: 0,
          taxTotal: 999, // Client/legacy tax values must never be applied to TEJARTY invoices.
        },
      });
      assert.equal(convRes.status, 201, `convert quote failed: ${JSON.stringify(convRes.json)}`);
      const convertedInv = convRes.json.invoice || convRes.json;
      assert.equal(convertedInv.type, 'sales');
      assert.equal(convertedInv.status, 'confirmed');
      assert.equal(Number(convertedInv.subtotal), 359.5);
      assert.equal(Number(convertedInv.discountTotal), 9.5);
      assert.equal(Number(convertedInv.taxTotal || 0), 0, 'Quote conversion must ignore client/legacy tax totals');
      assert.equal(Number(convertedInv.grandTotal), 350);

      // Confirm exact manual unit prices carried over!
      const byPid = new Map(convertedInv.items.map((it) => [it.productId, it]));
      assert.equal(Number(byPid.get(p1.id).unitPrice), 27.5);
      assert.equal(Number(byPid.get(p2.id).unitPrice), 68.0);
      assert.equal(Number(byPid.get(p3.id).unitPrice), 35.25);

      // Confirm base catalog product prices remain UNCHANGED after conversion, while stock & balance updated!
      const afterProds = await req(baseUrl, 'GET', '/api/products', { token: adminToken });
      const afterMap = new Map((afterProds.json.products || afterProds.json).map((p) => [p.id, p]));
      assert.equal(Number(afterMap.get(p1.id).sellingPrice), 30, 'base sellingPrice for p1 must not change');
      assert.equal(Number(afterMap.get(p2.id).sellingPrice), 75, 'base sellingPrice for p2 must not change');
      assert.equal(Number(afterMap.get(p3.id).sellingPrice), 40, 'base sellingPrice for p3 must not change');
      assert.equal(getWhStock(afterMap.get(p1.id)), beforeStock1 - 3);
      assert.equal(getWhStock(afterMap.get(p2.id)), beforeStock2 - 2);
      assert.equal(getWhStock(afterMap.get(p3.id)), beforeStock3 - 4);

      const afterCustRaw = (await req(baseUrl, 'GET', `/api/customers/${custId}`, { token: adminToken })).json;
      const afterCust = afterCustRaw.customer || afterCustRaw;
      assert.equal(Number(afterCust.currentBalance || 0), beforeCustBal + 350);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

try {
  // Run 1: JSON Ledger mode
  setInjectedPool(null);
  delete process.env.DATABASE_URL;
  resetPgModeCache();
  await runSuite('JSON Ledger Mode');

  // Run 2: Strict Postgres (pg-mem) mode
  const pgPool = createPgMemPool();
  setInjectedPool(pgPool);
  resetPgModeCache();
  await initializeSchema(pgPool);
  await runDataMigration(pgPool);
  await runSuite('Strict Postgres Mode (pg-mem)');

  console.log(`\nALL GRANULAR PERMISSIONS & QUOTES TESTS PASSED: ${passed} / ${passed}`);
} finally {
  setInjectedPool(null);
  resetPgModeCache();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
