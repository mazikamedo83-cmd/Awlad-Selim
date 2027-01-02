import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import * as XLSX from 'xlsx';
import { newDb } from 'pg-mem';

// Isolate data directory BEFORE importing server modules
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_excel_import_test_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'test_jwt_secret_excel_import_tejarty_store_2026_secure';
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
const { resetPgModeCache, setPgActive } = await import('../db/stores/mode.js');

const {
  autoMapColumns,
  detectBestHeaderRow,
  extractWorksheetData,
  parseExcelWorkbookFile,
} = await import('../../src/utils/excelImportEngine.ts');

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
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

async function req(
  baseUrl: string,
  method: string,
  urlPath: string,
  { token, body, headers = {} }: { token?: string; body?: any; headers?: Record<string, string> } = {}
) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json: any = null;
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
    async end() { await memPool.end(); },
  };
}

function buildBrandStoreWorkbookBytes(bookType: 'xlsx' | 'xls') {
  const wb = XLSX.utils.book_new();
  const customerSheet = XLSX.utils.aoa_to_sheet([
    ['تقرير عملاء - Brand Store ERP', '', '', '', '', '', '', ''],
    ['اسم العميل', 'كود العميل', 'رقم الهاتف', 'هاتف إضافي', 'العنوان', 'المحافظة والمنطقة', 'الرصيد الافتتاحي', 'نوع التعامل', 'الحد الائتماني'],
    ['سوبرماركت البسمة', 'BS-C-01', '٠١٠٠٥٥٥٤٤٣٣', '01112223344', '10 شارع التحرير', 'القاهرة - الدقي', '1,250.50', 'آجل', '25000'],
    ['ماركت الهدى', 'BS-C-02', '01223344556', '', 'شارع النيل', 'الجيزة - الهرم', '0', 'نقدي', '0'],
  ]);
  const productSheet = XLSX.utils.aoa_to_sheet([
    ['تصدير الأصناف - Brand Store'],
    ['اسم الصنف', 'كود الصنف', 'الباركود', 'المجموعة', 'التصنيف', 'الوحدة', 'سعر الشراء', 'سعر البيع', 'سعر الجملة', 'سعر نصف الجملة', 'رصيد أول المدة', 'حد الطلب'],
    ['سكر أبيض 1 كجم', 'BS-P-01', '622000111001', 'المواد الغذائية', 'السكر والحبوب', 'باكت', '280', '320', '305', '312', '40', '5'],
  ]);
  XLSX.utils.book_append_sheet(wb, customerSheet, 'العملاء');
  XLSX.utils.book_append_sheet(wb, productSheet, 'الأصناف');
  return XLSX.write(wb, { type: 'buffer', bookType });
}

async function runModeSuite(modeLabel: 'json' | 'postgres') {
  console.log(`\n=== Excel Data Import Test Suite (${modeLabel.toUpperCase()}) ===`);

  let pgPool: any = null;
  if (modeLabel === 'postgres') {
    pgPool = createPgMemPool();
    setInjectedPool(pgPool as any);
    resetPgModeCache();
    const initRes = await initializeSchema(pgPool as any);
    assert.equal(initRes.success, true, `PostgreSQL schema init failed: ${initRes.error}`);
    // pg-mem does not implement every PostgreSQL health probe; after schema
    // initialization, explicitly mark this injected test pool as the active PG backend.
    setPgActive(true);
  } else {
    setInjectedPool(null);
    resetPgModeCache();
  }

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    let adminToken = '';
    let salesOnlyToken = '';
    let repToken = '';
    let whMainId = '';
    let cashboxId = '';

    await test(`[${modeLabel}] 1. Bootstrap admin & setup RBAC users`, async () => {
      const bootAdmin = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
        body: {
          fullName: 'مدير النظام',
          username: `admin_${modeLabel}`,
          password: 'AdminStrong!Password2026',
          phone: '01000000010',
        },
      });
      assert.equal(bootAdmin.status, 201);

      const login = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: `admin_${modeLabel}`, password: 'AdminStrong!Password2026' },
      });
      assert.equal(login.status, 200);
      adminToken = login.json.accessToken;

      const bootData = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
      assert.equal(bootData.status, 200);
      whMainId = bootData.json.data.warehouses[0].id;
      cashboxId = bootData.json.data.cashboxes[0].id;

      // Create sales user (can import customers, CANNOT import products/suppliers, CANNOT update without canEdit)
      const salesUser = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          username: `sales_${modeLabel}`,
          fullName: 'موظف مبيعات',
          password: 'SalesPassword!2026',
          role: 'sales',
          permissions: {
            canView: true,
            canAdd: true,
            canEdit: false,
            canManageSales: true,
            canManageInventory: false,
            canManagePurchases: false,
          },
        },
      });
      assert.equal(salesUser.status, 201);
      salesOnlyToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: `sales_${modeLabel}`, password: 'SalesPassword!2026' },
        })
      ).json.accessToken;

      // Create rep user (must get 403 on all /api/import endpoints)
      const repUser = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          username: `rep_${modeLabel}`,
          fullName: 'مندوب مبيعات',
          password: 'RepPassword!2026',
          role: 'representative',
          permissions: { canView: true, canAdd: true, canManageSales: true },
        },
      });
      assert.equal(repUser.status, 201);
      repToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: `rep_${modeLabel}`, password: 'RepPassword!2026' },
        })
      ).json.accessToken;
    });

    await test(`[${modeLabel}] 2. Parse .xlsx & .xls multi-sheet Brand Store workbooks + header detection + auto-mapping`, async () => {
      for (const ext of ['xlsx', 'xls'] as const) {
        const buf = buildBrandStoreWorkbookBytes(ext);
        const wb = XLSX.read(buf, { type: 'buffer', cellFormula: false, cellHTML: false });
        assert.deepEqual(wb.SheetNames, ['العملاء', 'الأصناف']);

        const custMatrix = XLSX.utils.sheet_to_json<any[]>(wb.Sheets['العملاء'], { header: 1, defval: '' });
        assert.equal(detectBestHeaderRow(custMatrix, 'customers'), 1);
        const extractedCust = extractWorksheetData(custMatrix, 'العملاء', 'customers');
        assert.equal(extractedCust.detectedSourceProgram, 'brand_store');
        assert.equal(extractedCust.rawRows.length, 2);

        const custMap = autoMapColumns(extractedCust.headers, 'customers');
        assert.equal(custMap.name, 'اسم العميل');
        assert.equal(custMap.code, 'كود العميل');
        assert.equal(custMap.openingBalance, 'الرصيد الافتتاحي');
        assert.equal(custMap.dealingType, 'نوع التعامل');

        const prodMatrix = XLSX.utils.sheet_to_json<any[]>(wb.Sheets['الأصناف'], { header: 1, defval: '' });
        const extractedProd = extractWorksheetData(prodMatrix, 'الأصناف', 'products');
        const prodMap = autoMapColumns(extractedProd.headers, 'products');
        assert.equal(prodMap.name, 'اسم الصنف');
        assert.equal(prodMap.wholesaleTier1Price, 'سعر الجملة');
        assert.equal(prodMap.wholesaleTier2Price, 'سعر نصف الجملة');
        assert.equal(prodMap.openingQuantity, 'رصيد أول المدة');
      }
    });

    await test(`[${modeLabel}] 3. RBAC & Preset CRUD enforcement`, async () => {
      // Rep blocked from /api/import
      const repGet = await req(baseUrl, 'GET', '/api/import/batches', { token: repToken });
      assert.equal(repGet.status, 403);

      // Sales user blocked from importing products or suppliers
      const salesProd = await req(baseUrl, 'POST', '/api/import/execute', {
        token: salesOnlyToken,
        body: { entityType: 'products', duplicateMode: 'skip', rows: [{ name: 'صنف' }] },
      });
      assert.equal(salesProd.status, 403);

      const salesSupp = await req(baseUrl, 'POST', '/api/import/execute', {
        token: salesOnlyToken,
        body: { entityType: 'suppliers', duplicateMode: 'skip', rows: [{ name: 'مورد' }] },
      });
      assert.equal(salesSupp.status, 403);

      // Sales user blocked from updating duplicate customers without canEdit
      const salesUpdate = await req(baseUrl, 'POST', '/api/import/execute', {
        token: salesOnlyToken,
        body: { entityType: 'customers', duplicateMode: 'update', rows: [{ name: 'عميل' }] },
      });
      assert.equal(salesUpdate.status, 403);

      // Mapping Preset Save -> List -> Delete
      const saveP = await req(baseUrl, 'POST', '/api/import/presets', {
        token: adminToken,
        body: {
          name: 'قالب Brand Store الرسمي',
          entityType: 'products',
          sourceProgram: 'brand_store',
          mapping: { name: 'اسم الصنف', purchasePrice: 'سعر الشراء' },
        },
      });
      assert.equal(saveP.status, 201);
      const presetId = saveP.json.preset.id;

      const listP = await req(baseUrl, 'GET', '/api/import/presets?entityType=products', { token: adminToken });
      assert.equal(listP.status, 200);
      assert.ok(listP.json.presets.some((p: any) => p.id === presetId));

      const delP = await req(baseUrl, 'DELETE', `/api/import/presets/${presetId}`, { token: adminToken });
      assert.equal(delP.status, 200);
    });

    await test(`[${modeLabel}] 4. Stress test: 1,000 customers + 1,000 suppliers + 1,000 products + idempotency`, async () => {
      // 1,000 Customers
      const custRows = Array.from({ length: 1000 }, (_, idx) => ({
        name: `عميل جملة رقم ${idx + 1}`,
        code: `IMP-C-${String(idx + 1).padStart(4, '0')}`,
        phone: `010${String(10000000 + idx)}`,
        secondaryPhone: idx % 2 === 0 ? `011${String(10000000 + idx)}` : '',
        address: `شارع التجارة ${idx + 1}`,
        governorate: idx % 2 === 0 ? 'القاهرة' : 'الجيزة',
        area: 'المنطقة الصناعية',
        openingBalance: idx + 10,
        creditLimit: 50000,
        allowCredit: idx % 5 !== 0,
        notes: 'استيراد دفعة 1000 عميل',
      }));

      const resCust = await req(baseUrl, 'POST', '/api/import/execute', {
        token: adminToken,
        headers: { 'Idempotency-Key': `idem-1000-cust-${modeLabel}` },
        body: {
          entityType: 'customers',
          sourceProgram: 'brand_store',
          fileName: 'customers_1000.xlsx',
          sheetName: 'العملاء',
          duplicateMode: 'skip',
          rows: custRows,
        },
      });
      assert.equal(resCust.status, 201);
      assert.equal(resCust.json.createdCount, 1000);
      assert.equal(resCust.json.updatedCount, 0);

      // Re-submit with same Idempotency-Key -> deduplicated 200 without duplicating rows
      const resCustDup = await req(baseUrl, 'POST', '/api/import/execute', {
        token: adminToken,
        headers: { 'Idempotency-Key': `idem-1000-cust-${modeLabel}` },
        body: { entityType: 'customers', duplicateMode: 'skip', rows: custRows },
      });
      assert.equal(resCustDup.status, 200);
      assert.equal(resCustDup.json.deduplicated, true);

      // 1,000 Suppliers
      const suppRows = Array.from({ length: 1000 }, (_, idx) => ({
        name: `مورد ومصنع رقم ${idx + 1}`,
        code: `IMP-S-${String(idx + 1).padStart(4, '0')}`,
        companyName: `شركة الأمل ${idx + 1}`,
        phone: `015${String(77700000 + idx)}`,
        secondaryPhone: `015${String(77800000 + idx)}`,
        address: `المنطقة ${idx + 1}`,
        governorate: 'الشرقية',
        area: 'العاشر من رمضان',
        openingBalance: (idx + 1) * 5,
        contactInfo: `مدير المبيعات ${idx + 1}`,
      }));

      const resSupp = await req(baseUrl, 'POST', '/api/import/execute', {
        token: adminToken,
        body: {
          entityType: 'suppliers',
          sourceProgram: 'brand_store',
          fileName: 'suppliers_1000.xls',
          sheetName: 'الموردين',
          duplicateMode: 'skip',
          rows: suppRows,
        },
      });
      assert.equal(resSupp.status, 201, `Supplier import failed: ${JSON.stringify(resSupp.json)}`);
      assert.equal(resSupp.json.createdCount, 1000);

      // 1,000 Products with Groups, Categories, Units, Wholesale Tiers & Opening Stock
      const prodRows = Array.from({ length: 1000 }, (_, idx) => ({
        name: `صنف تجارتي رقم ${idx + 1}`,
        code: `IMP-P-${String(idx + 1).padStart(4, '0')}`,
        barcode: `6229000${String(100000 + idx)}`,
        groupName: idx % 2 === 0 ? 'مجموعة السلع الأساسية' : 'مجموعة المشروبات',
        category: idx % 3 === 0 ? 'زيوت وسمن' : 'معلبات',
        baseUnit: 'كرتونة',
        purchasePrice: 100 + (idx % 50),
        sellingPrice: 130 + (idx % 50),
        wholesaleTiers: [{ name: 'جملة', minQty: 1, price: 120 + (idx % 50) }],
        minStockLevel: 5,
        openingQuantity: idx < 50 ? 20 : 0, // Set opening stock on first 50 items to verify stock & movements
      }));

      const resProd = await req(baseUrl, 'POST', '/api/import/execute', {
        token: adminToken,
        body: {
          entityType: 'products',
          sourceProgram: 'brand_store',
          fileName: 'products_1000.xlsx',
          sheetName: 'الأصناف',
          duplicateMode: 'skip',
          defaultWarehouseId: whMainId,
          rows: prodRows,
        },
      });
      assert.equal(resProd.status, 201, `Product import failed: ${JSON.stringify(resProd.json)}`);
      assert.equal(resProd.json.createdCount, 1000);

      const boot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(boot.customers.length, 1000);
      assert.equal(boot.suppliers.length, 1000);
      assert.equal(boot.products.length, 1000);

      const firstCust = boot.customers.find((c: any) => c.code === 'IMP-C-0001');
      assert.equal(firstCust.openingBalance, 10);
      assert.equal(firstCust.currentBalance, 10);
      assert.equal(firstCust.governorate, 'القاهرة');

      const firstSupp = boot.suppliers.find((s: any) => s.code === 'IMP-S-0001');
      assert.equal(firstSupp.companyName, 'شركة الأمل 1');
      assert.equal(firstSupp.currentBalance, 5);

      const firstProd = boot.products.find((p: any) => p.code === 'IMP-P-0001');
      assert.equal(firstProd.stockPerWarehouse[whMainId], 20);
      assert.equal(firstProd.wholesaleTiers[0].price, 120);
      const openingMovements = (boot.stockMovements || []).filter((m: any) => m.type === 'opening');
      assert.equal(openingMovements.length, 50);
    });

    await test(`[${modeLabel}] 5. Duplicate skip vs update (balances/stock protected unless explicitly allowed)`, async () => {
      // Update customer IMP-C-0001 with allowUpdateBalancesAndStock: false -> name/address update, balance MUST stay 10!
      const updProtected = await req(baseUrl, 'POST', '/api/import/execute', {
        token: adminToken,
        body: {
          entityType: 'customers',
          fileName: 'dup_test.xlsx',
          duplicateMode: 'update',
          allowUpdateBalancesAndStock: false,
          rows: [
            {
              code: 'IMP-C-0001',
              name: 'عميل جملة رقم 1 - محدث',
              address: 'عنوان جديد آمن',
              openingBalance: 99999,
            },
          ],
        },
      });
      assert.equal(updProtected.status, 201);
      assert.equal(updProtected.json.updatedCount, 1);

      let boot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      let c1 = boot.customers.find((c: any) => c.code === 'IMP-C-0001');
      assert.equal(c1.name, 'عميل جملة رقم 1 - محدث');
      assert.equal(c1.currentBalance, 10, 'Customer balance MUST remain protected when allowUpdateBalancesAndStock=false');

      // Update product IMP-P-0001 with allowUpdateBalancesAndStock: false -> price updates, stock MUST stay 20!
      const prodProtected = await req(baseUrl, 'POST', '/api/import/execute', {
        token: adminToken,
        body: {
          entityType: 'products',
          fileName: 'dup_prod.xlsx',
          duplicateMode: 'update',
          allowUpdateBalancesAndStock: false,
          defaultWarehouseId: whMainId,
          rows: [
            {
              code: 'IMP-P-0001',
              name: 'صنف تجارتي رقم 1',
              sellingPrice: 155,
              openingQuantity: 888,
            },
          ],
        },
      });
      assert.equal(prodProtected.status, 201);
      boot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      let p1 = boot.products.find((p: any) => p.code === 'IMP-P-0001');
      assert.equal(p1.sellingPrice, 155);
      assert.equal(p1.stockPerWarehouse[whMainId], 20, 'Product stock MUST remain protected when allowUpdateBalancesAndStock=false');

      // Now explicitly allow balance/stock updates
      const prodAllowed = await req(baseUrl, 'POST', '/api/import/execute', {
        token: adminToken,
        body: {
          entityType: 'products',
          fileName: 'dup_prod_allowed.xlsx',
          duplicateMode: 'update',
          allowUpdateBalancesAndStock: true,
          defaultWarehouseId: whMainId,
          rows: [
            {
              code: 'IMP-P-0001',
              name: 'صنف تجارتي رقم 1',
              openingQuantity: 35,
            },
          ],
        },
      });
      assert.equal(prodAllowed.status, 201);
      boot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      p1 = boot.products.find((p: any) => p.code === 'IMP-P-0001');
      assert.equal(p1.stockPerWarehouse[whMainId], 35);
    });

    await test(`[${modeLabel}] 6. Validation errors block atomic import when skipInvalidRows=false & allow partial when true`, async () => {
      const badPayload = {
        entityType: 'products',
        fileName: 'invalid_rows.xlsx',
        duplicateMode: 'skip',
        skipInvalidRows: false,
        rows: [
          { name: 'صنف صحيح جديد', code: 'VALID-NEW-1', sellingPrice: 50 },
          { name: 'صنف بسعر سالب', code: 'BAD-PRICE-1', sellingPrice: -10 },
          { name: 'صنف بصورة غير آمنة', code: 'BAD-IMG-1', image: 'javascript:alert(1)' },
        ],
      };
      const strictFail = await req(baseUrl, 'POST', '/api/import/execute', {
        token: adminToken,
        body: badPayload,
      });
      assert.equal(strictFail.status, 400);

      // Verify VALID-NEW-1 was NOT partially inserted
      let boot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(boot.products.some((p: any) => p.code === 'VALID-NEW-1'), false);

      // Now import with skipInvalidRows: true
      const partialRes = await req(baseUrl, 'POST', '/api/import/execute', {
        token: adminToken,
        body: { ...badPayload, skipInvalidRows: true },
      });
      assert.equal(partialRes.status, 201);
      assert.equal(partialRes.json.createdCount, 1);
      assert.equal(partialRes.json.errorCount, 2);

      boot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(boot.products.some((p: any) => p.code === 'VALID-NEW-1'), true);
    });

    await test(`[${modeLabel}] 7. Safe Batch Rollback preserves invoice-referenced records & reverts unreferenced ones + audit logs`, async () => {
      // Import a clean batch of 2 products
      const batchRes = await req(baseUrl, 'POST', '/api/import/execute', {
        token: adminToken,
        body: {
          entityType: 'products',
          fileName: 'rollback_batch.xlsx',
          duplicateMode: 'skip',
          defaultWarehouseId: whMainId,
          rows: [
            { name: 'صنف للتراجع غير مستخدم', code: 'RB-FREE-1', sellingPrice: 20, openingQuantity: 10 },
            { name: 'صنف سيستخدم في فاتورة', code: 'RB-USED-1', sellingPrice: 30, openingQuantity: 10 },
          ],
        },
      });
      assert.equal(batchRes.status, 201);
      const batchId = batchRes.json.batch.id;

      let boot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      const usedProd = boot.products.find((p: any) => p.code === 'RB-USED-1');
      const freeCust = boot.customers.find((c: any) => c.code === 'IMP-C-0002');

      // Sell 1 unit of RB-USED-1 in a real confirmed invoice
      const invRes = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: freeCust.id,
          warehouseId: whMainId,
          cashboxId,
          status: 'confirmed',
          paymentType: 'cash',
          paidAmount: 30,
          items: [
            {
              productId: usedProd.id,
              productName: usedProd.name,
              unit: usedProd.baseUnit,
              unitFactor: 1,
              quantity: 1,
              unitPrice: 30,
            },
          ],
        },
      });
      assert.equal(invRes.status, 201);

      // Execute safe rollback on batchId
      const rbRes = await req(baseUrl, 'POST', `/api/import/batches/${batchId}/rollback`, {
        token: adminToken,
        body: {},
      });
      assert.equal(rbRes.status, 200);
      assert.equal(rbRes.json.revertedCreatedCount, 1);
      assert.equal(rbRes.json.retainedReferencedCount, 1);
      assert.equal(rbRes.json.batch.status, 'partially_rolled_back');

      boot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(boot.products.some((p: any) => p.code === 'RB-FREE-1'), false, 'Unused product reverted');
      assert.equal(boot.products.some((p: any) => p.code === 'RB-USED-1'), true, 'Invoiced product safely retained');

      // Verify audit logs contain import & rollback events
      const logs = boot.auditLogs || [];
      assert.ok(logs.some((l: any) => String(l.module || '').includes('استيراد')));
    });

    await test(`[${modeLabel}] 8. Offline queue bulk_excel_import via /api/sync/send`, async () => {
      const syncRes = await req(baseUrl, 'POST', '/api/sync/send', {
        token: adminToken,
        body: {
          operations: [
            {
              operationId: `offline-imp-${modeLabel}-1`,
              operationType: 'bulk_excel_import',
              entityType: 'excel_import',
              payload: {
                entityType: 'suppliers',
                fileName: 'offline_suppliers.xlsx',
                duplicateMode: 'skip',
                rows: [{ name: 'مورد مستورد أوفلاين', code: 'OFF-SUPP-1', phone: '01099112233', openingBalance: 350 }],
              },
            },
          ],
        },
      });
      assert.equal(syncRes.status, 200);
      assert.equal(syncRes.json.sentCount, 1);

      const boot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      const offSupp = boot.suppliers.find((s: any) => s.code === 'OFF-SUPP-1');
      assert.ok(offSupp);
      assert.equal(offSupp.currentBalance, 350);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  return pgPool;
}

const excelPgPool = await runModeSuite('postgres');
const persistedImportBatches = await excelPgPool.query('SELECT COUNT(*)::int AS count FROM import_batches');
assert.ok(Number(persistedImportBatches.rows[0]?.count || 0) >= 5, 'PostgreSQL import_batches must persist all import and rollback records');
setInjectedPool(null);
resetPgModeCache();
await excelPgPool.end();

console.log(`\nALL EXCEL IMPORT TESTS PASSED (${passed} assertions/suites passed)!\n`);

await test('9. Security hardening: reject .xlsm, reject spoofed magic bytes, strip prototype keys, and neutralize CSV formulas', async () => {
  // Reject macro-enabled .xlsm
  const fakeMacroFile = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x00, 0x00])], 'macros.xlsm');
  await assert.rejects(() => parseExcelWorkbookFile(fakeMacroFile), /XLSM|ماكرو/i);

  // Reject spoofed .xlsx with invalid magic bytes
  const spoofedXlsx = new File([new TextEncoder().encode('<html>not excel</html>')], 'spoofed.xlsx');
  await assert.rejects(() => parseExcelWorkbookFile(spoofedXlsx), /تالف|لا يطابق/i);

  // Strip __proto__, constructor, prototype header keys & return null-prototype row objects
  const maliciousMatrix = [
    ['اسم الصنف', '__proto__', 'constructor', 'prototype', 'سعر البيع'],
    ['صنف آمن', '{"polluted":true}', 'bad', 'bad', 100],
  ];
  const extracted = extractWorksheetData(maliciousMatrix, 'Sheet1', 'products');
  assert.ok(!extracted.headers.includes('__proto__'));
  assert.ok(!extracted.headers.includes('constructor'));
  assert.ok(!extracted.headers.includes('prototype'));
  assert.equal(Object.getPrototypeOf(extracted.rawRows[0]), null);
  assert.equal(({} as any).polluted, undefined);

  // autoMapColumns skips dangerous keys
  const mapped = autoMapColumns(['__proto__', 'constructor', 'اسم الصنف'], 'products');
  assert.equal(mapped.name, 'اسم الصنف');
  assert.equal(Object.prototype.hasOwnProperty.call(mapped, '__proto__'), false);

  // CSV formula neutralization in ExcelExporter.ts preserves numeric values
  const exporterSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/common/ExcelExporter.ts'), 'utf8');
  assert.ok(exporterSrc.includes("typeof cell === 'string' && /^[=+\\-@\\t\\r]/.test(raw)"));

  // Valid .xlsx and .xls workbooks succeed end-to-end through parseExcelWorkbookFile()
  const validXlsxBuf = buildBrandStoreWorkbookBytes('xlsx');
  const parsedXlsx = await parseExcelWorkbookFile(new File([validXlsxBuf], 'valid.xlsx'));
  assert.deepEqual(parsedXlsx.sheetNames, ['العملاء', 'الأصناف']);
  const validXlsBuf = buildBrandStoreWorkbookBytes('xls');
  const parsedXls = await parseExcelWorkbookFile(new File([validXlsBuf], 'valid.xls'));
  assert.deepEqual(parsedXls.sheetNames, ['العملاء', 'الأصناف']);

  // Corrupt ZIP with valid PK magic bytes fails gracefully without crashing
  const corruptPk = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe, 0xfd, 0xfc, 0x00, 0x01])], 'corrupt.xlsx');
  await assert.rejects(() => parseExcelWorkbookFile(corruptPk));

  // Workbook exceeding MAX_EXCEL_SHEETS (25) is rejected
  const manySheetsWb = XLSX.utils.book_new();
  for (let i = 1; i <= 26; i++) {
    XLSX.utils.book_append_sheet(manySheetsWb, XLSX.utils.aoa_to_sheet([['a']]), `S${i}`);
  }
  const manySheetsBuf = XLSX.write(manySheetsWb, { type: 'buffer', bookType: 'xlsx' });
  await assert.rejects(() => parseExcelWorkbookFile(new File([manySheetsBuf], 'many_sheets.xlsx')), /25|أوراق العمل/);

  // Worksheet exceeding MAX_EXCEL_COLS (200) is rejected
  const wideRow = Array.from({ length: 205 }, (_, i) => `C${i}`);
  const wideWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wideWb, XLSX.utils.aoa_to_sheet([wideRow]), 'Wide');
  const wideBuf = XLSX.write(wideWb, { type: 'buffer', bookType: 'xlsx' });
  await assert.rejects(() => parseExcelWorkbookFile(new File([wideBuf], 'wide_cols.xlsx')), /200|الأعمدة/);

  console.log('  [PASS] Security hardening assertions passed');
});

