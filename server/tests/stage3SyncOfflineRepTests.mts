import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { newDb } from 'pg-mem';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');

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
  location: { origin: 'https://erp.example.com', protocol: 'https:' },
  localStorage: localStorageMock,
  addEventListener() {},
  removeEventListener() {},
};
Object.defineProperty(globalThis, 'navigator', {
  value: { onLine: true, userAgent: 'AwladSelimStage3Suite/3.0' },
  configurable: true,
});

// Provide real in-memory SQLite before importing client persistence modules.
const { installMemorySqliteTestDriver } = await import('./helpers/sqliteMemoryTestAdapter.mts');
const closeSqliteTestDriver = await installMemorySqliteTestDriver();
const diagnosticsModule = await import('../../src/services/diagnostics.ts');

const { overlayPendingQueueOnState } = await import('../../src/context/DataContext.tsx');
const { localDb } = await import('../../src/services/localDb.ts');
const { enqueueSyncOperation } = await import('../../src/services/syncEngine.ts');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad-stage3-sync-'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'awlad_selim_stage3_test_secret_2026_secure';
for (const k of ['DATABASE_URL', 'PG_CONNECTION_STRING', 'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) {
  delete process.env[k];
}

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
function createPgMemPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  const MemPool = db.adapters.createPg().Pool;
  const memPool = new MemPool();
  return {
    query: (sql: string, params?: any[]) => memPool.query(sql, params),
    async connect() {
      const client = await memPool.connect();
      return { query: (sql: string, params?: any[]) => client.query(sql, params), release: () => client.release() };
    },
    async end() { await memPool.end(); },
  };
}

const pgPool = createPgMemPool();
setInjectedPool(pgPool);
resetPgModeCache();
const schemaResult = await initializeSchema();
if (!schemaResult?.success) {
  throw new Error('Stage 3 PostgreSQL test schema initialization failed: ' + JSON.stringify(schemaResult));
}

const app = await createApiApp();
const server = createServer(app);
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const addr = server.address() as any;
const baseUrl = `http://127.0.0.1:${addr.port}`;

async function req(method: string, urlPath: string, opts: { token?: string; body?: any } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] Stage 3 | ${name}`);
  } catch (err) {
    console.error(`  [FAIL] Stage 3 | ${name}`);
    console.error(err);
    throw err;
  }
}

try {
  await test('Item 9: Offline collection, invoice edit (before discount/itemsCount), stock transfer, negative stock policy & metadata stay idempotent across reloads', async () => {
    memStorage.clear();
    const userId = 'USR-STAGE3-1';
    const installId = 'INST-STAGE3-1';
    const baseState: any = {
      users: [],
      warehouses: [
        { id: 'WH-MAIN', name: 'المخزن الرئيسي', isDefault: true, status: 'active' },
        { id: 'WH-VAN', name: 'سيارة المندوب', isDefault: false, status: 'active' },
      ],
      productGroups: [],
      categories: [],
      productUnits: [],
      products: [
        {
          id: 'PROD-1',
          code: 'P-1',
          barcode: '1001',
          name: 'صنف اختبار 1',
          baseUnit: 'قطعة',
          units: [],
          purchasePrice: 50,
          sellingPrice: 100,
          minStockAlert: 1,
          stockPerWarehouse: { 'WH-MAIN': 5, 'WH-VAN': 10 },
          status: 'active',
        },
      ],
      customers: [
        {
          id: 'CUST-1',
          code: 'C-1',
          name: 'عميل أوفلاين',
          phone: '01000000001',
          openingBalance: 0,
          currentBalance: 1000,
          creditLimit: 50000,
          priceHistory: {},
          status: 'active',
        },
      ],
      suppliers: [],
      invoices: [
        {
          id: 'INV-S-1',
          invoiceNumber: 'INV-1001',
          type: 'sales',
          date: '2026-11-30',
          customerId: 'CUST-1',
          customerName: 'عميل أوفلاين',
          warehouseId: 'WH-VAN',
          items: [
            {
              productId: 'PROD-1',
              productName: 'صنف اختبار 1',
              unit: 'قطعة',
              unitFactor: 1,
              quantity: 2,
              unitPrice: 100,
              purchasePriceAtTime: 50,
              discount: 10,
              total: 190,
            },
          ],
          subtotal: 200,
          discountTotal: 10,
          taxTotal: 0,
          grandTotal: 190,
          paidAmount: 0,
          remainingAmount: 190,
          paymentType: 'credit',
          status: 'confirmed',
          payments: [],
        },
      ],
      returns: [],
      cashboxes: [{ id: 'CB-REAL-1', name: 'الخزينة الرئيسية', balance: 500, currentBalance: 500, isDefault: true, status: 'active' }],
      financialTransactions: [],
      cheques: [],
      installmentSchedules: [],
      representatives: [{ id: 'REP-1', userId, name: 'مندوب 1', currentBalance: 0, status: 'active' }],
      repTransfers: [],
      repItemTransfers: [],
      repCustodyOperations: [],
      employees: [],
      stockMovements: [],
      orders: [],
      syncConflicts: [],
      syncDispatchBatches: [],
      dispatchRecipients: [],
      purchaseReceivers: [],
      purchaseReturnRequests: [],
      salesReturnRequests: [],
      repCustodyReturnRequests: [],
      auditLogs: [],
      settings: {
        allowNegativeStock: true,
        currency: 'ج.م',
        extraSettings: {},
      },
    };

    await localDb.saveSnapshot({
      userId,
      scope: 'representative',
      serverOrigin: 'https://erp.example.com',
      installationId: installId,
      cachedAt: '2026-11-30T10:00:00.000Z',
      serverTime: '2026-11-30T10:00:00.000Z',
      user: {
        id: userId,
        username: 'rep_offline',
        fullName: 'مندوب 1',
        role: 'representative',
        permissions: {},
        isActive: true,
      } as any,
      customerProfile: null,
      representativeProfile: baseState.representatives[0],
      mobileConfig: { enableCustomerApp: true, enableRepApp: true, allowCustomerPriceView: true, requireOrderApproval: true },
      data: {
        dbState: baseState,
        customerStatement: null,
        publishedStorefront: { banners: [] } as any,
        customerFavorites: ['PROD-1'],
      },
    });

    const op1 = await enqueueSyncOperation({
      userId,
      operationType: 'record_customer_payment',
      entityType: 'customer',
      entityId: 'CUST-1',
      localId: 'COL-1',
      summaryAr: 'تحصيل أوفلاين 250',
      payload: {
        customerId: 'CUST-1',
        amount: 250,
        cashboxId: 'CB-REAL-1',
        paymentMethod: 'cash',
        notes: 'تحصيل تجربة',
      },
    });
    const op2 = await enqueueSyncOperation({
      userId,
      operationType: 'edit_sales_invoice',
      entityType: 'invoice',
      entityId: 'INV-S-1',
      localId: 'INV-S-1',
      summaryAr: 'تعديل فاتورة أوفلاين',
      payload: {
        invoiceId: 'INV-S-1',
        reason: 'تعديل كمية وخصم',
        discountTotal: 20,
        items: [
          {
            productId: 'PROD-1',
            productName: 'صنف اختبار 1',
            unit: 'قطعة',
            unitFactor: 1,
            quantity: 4,
            unitPrice: 100,
            purchasePriceAtTime: 50,
            discount: 20,
            total: 380,
          },
        ],
      },
    });
    const op3 = await enqueueSyncOperation({
      userId,
      operationType: 'transfer_stock',
      entityType: 'warehouse',
      entityId: 'PROD-1',
      localId: 'TRF-1',
      summaryAr: 'تحويل مخزون للسالب المسموح',
      payload: {
        productId: 'PROD-1',
        fromWarehouseId: 'WH-MAIN',
        toWarehouseId: 'WH-VAN',
        quantity: 8,
        unit: 'قطعة',
        unitFactor: 1,
      },
    });

    // Simulate reload from clean snapshot + pending queue twice: must NOT double balances
    const snap = await localDb.getSnapshot(userId);
    assert.ok(snap);
    assert.equal(snap.installationId, installId);
    assert.equal(snap.representativeProfile?.id, 'REP-1');
    assert.equal(snap.mobileConfig?.enableRepApp, true);
    assert.deepEqual(snap.data.customerFavorites, ['PROD-1']);
    assert.equal(snap.data.dbState.customers[0].currentBalance, 1000);

    const queue = await localDb.listSyncQueue(userId);
    const overlaid1 = overlayPendingQueueOnState(snap.data.dbState, queue);
    const overlaid2 = overlayPendingQueueOnState(snap.data.dbState, queue);
    const overlaidDupQueue = overlayPendingQueueOnState(overlaid1, [op1, op2, op3]);

    // Customer balance: 1000 - 250 + (380 - 190) = 940 (exact once, even if re-overlaid!)
    assert.equal(overlaid1.customers[0].currentBalance, 940);
    assert.equal(overlaid2.customers[0].currentBalance, 940);
    assert.equal(overlaidDupQueue.customers[0].currentBalance, 940);

    // Cashbox balance: 500 + 250 = 750
    assert.equal(overlaid1.cashboxes[0].currentBalance, 750);
    assert.equal(overlaidDupQueue.cashboxes[0].currentBalance, 750);

    // Stock: WH-VAN started at 10 -> edit_sales_invoice (+2 - 4 = -2) -> transfer_stock (+8) = 16
    assert.equal(overlaid1.products[0].stockPerWarehouse['WH-VAN'], 16);
    // WH-MAIN started at 5 -> transfer_stock (-8) -> -3 allowed when allowNegativeStock === true!
    assert.equal(overlaid1.products[0].stockPerWarehouse['WH-MAIN'], -3);
    assert.equal(overlaidDupQueue.products[0].stockPerWarehouse['WH-MAIN'], -3);

    // Check editHistory captured accurate pre-edit discountTotal (10, not 20!)
    const editedInv = overlaid1.invoices.find((i: any) => i.id === 'INV-S-1');
    assert.ok(editedInv && Array.isArray(editedInv.editHistory) && editedInv.editHistory.length > 0);
    assert.equal(editedInv.editHistory[0].before?.discountTotal, 10);
    assert.equal(editedInv.editHistory[0].after?.discountTotal, 20);
    assert.equal(editedInv.editHistory[0].before?.itemsCount, 1);

    // Check allowNegativeStock === false clamps negative deduction cleanly
    const strictState = structuredClone(snap.data.dbState);
    strictState.settings.allowNegativeStock = false;
    const strictOverlaid = overlayPendingQueueOnState(strictState, [op3]);
    assert.equal(strictOverlaid.products[0].stockPerWarehouse['WH-MAIN'], 0);

    // Failed/conflict ops stay overlaid & flagged without silent loss
    await localDb.putSyncOperation({ ...op1, status: 'needs_review', lastError: 'تعارض رصيد' });
    const updatedQueue = await localDb.listSyncQueue(userId);
    const conflictOverlaid = overlayPendingQueueOnState(snap.data.dbState, updatedQueue);
    assert.equal(conflictOverlaid.customers[0].currentBalance, 940);
    assert.ok(conflictOverlaid.financialTransactions.some((ft: any) => ft.id === `FIN-${op1.operationId}` && ft.syncStatus === 'needs_review'));
    assert.ok(updatedQueue.some((q) => q.operationId === op1.operationId && q.status === 'needs_review'));
  });

  await test('Item 9 & Item 10: Live /api/sync/send deduplication & /api/sync/receive-preview rep purchase invoices (own, rejected, admin-created on behalf, sentByUserId, isolation)', async () => {
    const bootRes = await req('POST', '/api/auth/bootstrap-admin', {
      body: {
        fullName: 'مدير المرحلة الثالثة',
        username: 'stage3_admin',
        password: 'AdminPassword123!',
      },
    });
    assert.equal(bootRes.status, 201);

    const adminLogin = await req('POST', '/api/auth/login', {
      body: { username: 'stage3_admin', password: 'AdminPassword123!' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.accessToken;
    const adminUser = adminLogin.json.user;

    // Create Rep A and Rep B users + rep profiles + purchase permissions
    const repAUserRes = await req('POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'مندوب أ',
        username: 'rep_a_stage3',
        password: 'RepPassword123!',
        role: 'representative',
        permissions: {
          canView: true,
          canAdd: true,
          canEdit: true,
          canManageSales: true,
          canCreatePurchase: true,
          canManagePurchases: true,
          canSend: true,
          canReceive: true,
        },
      },
    });
    assert.equal(repAUserRes.status, 201);

    const repBUserRes = await req('POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'مندوب ب',
        username: 'rep_b_stage3',
        password: 'RepPassword123!',
        role: 'representative',
        permissions: {
          canView: true,
          canAdd: true,
          canCreatePurchase: true,
          canManagePurchases: true,
        },
      },
    });
    assert.equal(repBUserRes.status, 201);

    const repARec = await req('POST', '/api/admin/representatives', {
      token: adminToken,
      body: { userId: repAUserRes.json.user.id, name: 'مندوب أ', phone: '01011111111' },
    });
    assert.equal(repARec.status, 201);
    const repAId = repARec.json.representative.id;

    const repBRec = await req('POST', '/api/admin/representatives', {
      token: adminToken,
      body: { userId: repBUserRes.json.user.id, name: 'مندوب ب', phone: '01022222222' },
    });
    assert.equal(repBRec.status, 201);
    const repBId = repBRec.json.representative.id;

    const repALogin = await req('POST', '/api/auth/login', {
      body: { username: 'rep_a_stage3', password: 'RepPassword123!' },
    });
    assert.equal(repALogin.status, 200);
    const repAToken = repALogin.json.accessToken;
    const repAUserId = repALogin.json.user.id;

    const repBLogin = await req('POST', '/api/auth/login', {
      body: { username: 'rep_b_stage3', password: 'RepPassword123!' },
    });
    assert.equal(repBLogin.status, 200);
    const repBToken = repBLogin.json.accessToken;

    const bootData = await req('GET', '/api/admin/bootstrap', { token: adminToken });
    const bootPayload = bootData.json.data || bootData.json;
    const mainWhId = bootPayload.warehouses[0].id;
    const cashboxId = bootPayload.cashboxes[0].id;

    const suppRes = await req('POST', '/api/admin/suppliers', {
      token: adminToken,
      body: { name: 'مورد المرحلة 3', phone: '01033333333', openingBalance: 0 },
    });
    assert.equal(suppRes.status, 201);
    const suppId = suppRes.json.supplier.id;

    const prodRes = await req('POST', '/api/products', {
      token: adminToken,
      body: {
        name: 'صنف مرحلة 3',
        code: 'S3-01',
        barcode: '333001',
        baseUnit: 'قطعة',
        purchasePrice: 40,
        sellingPrice: 70,
        stockPerWarehouse: { [mainWhId]: 10 },
      },
    });
    assert.equal(prodRes.status, 201);
    const prodId = prodRes.json.product.id;

    const custRes = await req('POST', '/api/customers', {
      token: adminToken,
      body: { name: 'عميل مرحلة 3', phone: '01044444444', openingBalance: 500 },
    });
    assert.equal(custRes.status, 201);
    const custId = custRes.json.customer.id;

    // Establish initial lastReceiveAt cutoff for Rep A & Rep B
    await req('POST', '/api/sync/receive-confirm', { token: repAToken, body: {} });
    await req('POST', '/api/sync/receive-confirm', { token: repBToken, body: {} });
    await new Promise((r) => setTimeout(r, 25));

    // Offline collection send + retry with identical operationId must deduplicate cleanly
    const colOpId = `OP-S3-COL-${Date.now()}`;
    const send1 = await req('POST', '/api/sync/send', {
      token: repAToken,
      body: {
        operations: [
          {
            operationId: colOpId,
            operationType: 'record_customer_payment',
            entityType: 'customer',
            entityId: custId,
            payload: { customerId: custId, amount: 150, paymentMethod: 'cash', notes: 'تحصيل مزامنة' },
          },
        ],
      },
    });
    assert.equal(send1.status, 200);
    assert.equal(send1.json.sentCount, 1);

    const sendRetry = await req('POST', '/api/sync/send', {
      token: repAToken,
      body: {
        operations: [
          {
            operationId: colOpId,
            operationType: 'record_customer_payment',
            entityType: 'customer',
            entityId: custId,
            payload: { customerId: custId, amount: 150, paymentMethod: 'cash', notes: 'تحصيل مزامنة' },
          },
        ],
      },
    });
    assert.equal(sendRetry.status, 200);
    assert.equal(sendRetry.json.deduplicatedCount, 1);

    const bootAfterCol = await req('GET', '/api/admin/bootstrap', { token: adminToken });
    const custListAfterCol = (bootAfterCol.json.data || bootAfterCol.json).customers;
    const custAfterCol = custListAfterCol.find((c: any) => c.id === custId);
    assert.equal(custAfterCol.currentBalance, 350);

    // 1. Rep A creates a purchase invoice -> Admin rejects it -> must show in Rep A updatedDocuments
    const repPurRej = await req('POST', '/api/invoices/purchase', {
      token: repAToken,
      body: {
        supplierId: suppId,
        warehouseId: mainWhId,
        date: '2026-11-30',
        paymentType: 'credit',
        sendNow: true,
        items: [{ productId: prodId, productName: 'صنف مرحلة 3', unit: 'قطعة', unitFactor: 1, quantity: 2, unitPrice: 40 }],
      },
    });
    assert.equal(repPurRej.status, 201);
    const rejInvId = repPurRej.json.invoice.id;
    const doReject = await req('POST', `/api/invoices/purchase/${rejInvId}/reject`, {
      token: adminToken,
      body: { reason: 'مراجعة السعر' },
    });
    assert.equal(doReject.status, 200);

    // 2. Admin creates a purchase invoice on Rep A's behalf (representativeId = repAId, createdByUserId = adminUser.id)
    const adminBehalfPur = await req('POST', '/api/invoices/purchase', {
      token: adminToken,
      body: {
        supplierId: suppId,
        warehouseId: mainWhId,
        representativeId: repAId,
        date: '2026-11-30',
        paymentType: 'credit',
        status: 'confirmed',
        cashboxId,
        items: [{ productId: prodId, productName: 'صنف مرحلة 3', unit: 'قطعة', unitFactor: 1, quantity: 3, unitPrice: 40 }],
      },
    });
    assert.equal(adminBehalfPur.status, 201);
    const behalfInvId = adminBehalfPur.json.invoice.id;

    // 3. Sent-by legacy purchase invoice (sentByUserId = repAUserId, createdByUserId = adminUser.id, representativeId = undefined)
    const legacySentId = 'INV-PUR-SENTBY-1';
    await pgPool.query(
      `INSERT INTO invoices (
        id, invoice_number, type, date, supplier_id, supplier_name,
        warehouse_id, warehouse_name, subtotal, discount_total, tax_total,
        grand_total, paid_amount, remaining_amount, payment_type, cashbox_id,
        status, dispatch_status, sent_by_user_id, sent_by, created_by,
        created_by_user_id, created_at, updated_at
      ) VALUES ($1, $2, 'purchase', $3, $4, $5, $6, $7, 40, 0, 0, 40, 0, 40, 'credit', $8,
        'confirmed', 'confirmed', $9, $10, $11, $12, NOW(), NOW())`,
      [legacySentId, 'PUR-LEGACY-SENT', '2026-11-30', suppId, 'مورد المرحلة 3', mainWhId, 'المخزن الرئيسي', cashboxId, repAUserId, 'مندوب أ', adminUser.fullName, adminUser.id],
    );
    await pgPool.query(
      `INSERT INTO invoice_items (id, invoice_id, product_id, product_name, unit, unit_factor, quantity, unit_price, purchase_price_at_time, discount, total)
       VALUES ($1, $2, $3, $4, $5, 1, 1, 40, 40, 0, 40)`,
      [`${legacySentId}-ITEM-1`, legacySentId, prodId, 'صنف مرحلة 3', 'قطعة'],
    );

    // 4. Rep B purchase invoice -> must NOT appear in Rep A updatedDocuments
    const repBPur = await req('POST', '/api/invoices/purchase', {
      token: repBToken,
      body: {
        supplierId: suppId,
        warehouseId: mainWhId,
        date: '2026-11-30',
        paymentType: 'credit',
        sendNow: true,
        items: [{ productId: prodId, productName: 'صنف مرحلة 3', unit: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 40 }],
      },
    });
    assert.equal(repBPur.status, 201);
    const recvB = await req('POST', `/api/invoices/purchase/${repBPur.json.invoice.id}/receive`, {
      token: adminToken,
      body: { confirmNow: true, warehouseId: mainWhId },
    });
    assert.equal(recvB.status, 200);

    const previewA = await req('GET', '/api/sync/receive-preview', { token: repAToken });
    assert.equal(previewA.status, 200);
    const docsA = previewA.json.items.updatedDocuments;
    const docIdsA = new Set(docsA.map((d: any) => d.id));
    assert.ok(docIdsA.has(rejInvId), 'Rejected rep purchase invoice should appear in updatedDocuments');
    assert.ok(docIdsA.has(behalfInvId), 'Admin-created purchase invoice on rep behalf should appear in updatedDocuments');
    assert.ok(docIdsA.has(legacySentId), 'sentByUserId purchase invoice should appear in updatedDocuments');
    assert.ok(!docIdsA.has(repBPur.json.invoice.id), 'Rep B purchase invoice must NOT leak to Rep A');

    // GET /api/sync/pending-receive-summary alias matches /receive-preview identically
    const summaryAliasA = await req('GET', '/api/sync/pending-receive-summary', { token: repAToken });
    assert.equal(summaryAliasA.status, 200);
    const aliasDocIds = new Set((summaryAliasA.json.items?.updatedDocuments || []).map((d: any) => d.id));
    assert.ok(aliasDocIds.has(rejInvId) && aliasDocIds.has(behalfInvId) && aliasDocIds.has(legacySentId));
    assert.ok(!aliasDocIds.has(repBPur.json.invoice.id));

    // Confirm a previously received draft purchase invoice after cutoff -> must surface via max timestamp
    const earlyPur = await req('POST', '/api/invoices/purchase', {
      token: repAToken,
      body: {
        supplierId: suppId,
        warehouseId: mainWhId,
        date: '2026-11-30',
        paymentType: 'credit',
        sendNow: true,
        items: [{ productId: prodId, productName: 'صنف مرحلة 3', unit: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 40 }],
      },
    });
    assert.equal(earlyPur.status, 201);
    const recvOnlyDraft = await req('POST', `/api/invoices/purchase/${earlyPur.json.invoice.id}/receive`, {
      token: adminToken,
      body: { confirmNow: false, warehouseId: mainWhId },
    });
    assert.equal(recvOnlyDraft.status, 200);
    await req('POST', '/api/sync/receive-confirm', { token: repAToken, body: {} });
    await new Promise((r) => setTimeout(r, 25));
    const confirmLater = await req('POST', `/api/invoices/${earlyPur.json.invoice.id}/confirm`, {
      token: adminToken,
      body: { warehouseId: mainWhId },
    });
    assert.equal(confirmLater.status, 200);
    const previewAfterConfirm = await req('GET', '/api/sync/pending-receive-summary', { token: repAToken });
    assert.equal(previewAfterConfirm.status, 200);
    assert.ok(
      previewAfterConfirm.json.items.updatedDocuments.some((d: any) => d.id === earlyPur.json.invoice.id),
      'Purchase invoice confirmed after an earlier receive cutoff must appear in updatedDocuments'
    );

    // Stock transfer & damaged stock deduplication on /api/sync/push retry after simulated disconnect
    const trfOpId = `OP-S3-TRF-${Date.now()}`;
    const dmgOpId = `OP-S3-DMG-${Date.now()}`;
    const wh2Res = await req('POST', '/api/inventory/warehouses', {
      token: adminToken,
      body: { name: 'مخزن فرعي 3', code: 'WH-S3-2' },
    });
    assert.equal(wh2Res.status, 201);
    const wh2Id = wh2Res.json.warehouse.id;
    const stockBefore = (await req('GET', '/api/admin/bootstrap', { token: adminToken })).json.data.products.find((p: any) => p.id === prodId).stockPerWarehouse[mainWhId];

    const stockOps = [
      {
        operationId: trfOpId,
        operationType: 'transfer_stock',
        entityType: 'warehouse',
        entityId: prodId,
        payload: { productId: prodId, fromWarehouseId: mainWhId, toWarehouseId: wh2Id, quantity: 2, notes: 'تحويل' },
      },
      {
        operationId: dmgOpId,
        operationType: 'record_damaged_stock',
        entityType: 'warehouse',
        entityId: prodId,
        payload: { productId: prodId, warehouseId: mainWhId, quantity: 1, reason: 'تلف' },
      },
    ];
    // Technical /api/sync/push must block stock mutations
    const blockedPush = await req('POST', '/api/sync/push', {
      token: adminToken,
      body: { operations: stockOps },
    });
    assert.equal(blockedPush.status, 200);
    assert.ok(blockedPush.json.results.every((r: any) => r.status === 'failed' && r.code === 'AUTO_TECHNICAL_SYNC_BLOCKED'));

    // Manual /api/sync/send executes cleanly
    const push1 = await req('POST', '/api/sync/send', {
      token: adminToken,
      body: { operations: stockOps },
    });
    assert.equal(push1.status, 200);
    assert.ok(push1.json.results.every((r: any) => r.status === 'synced'));

    // Retry identical operationIds on manual /api/sync/send after reconnect
    const pushRetry = await req('POST', '/api/sync/send', {
      token: adminToken,
      body: { operations: stockOps },
    });
    assert.equal(pushRetry.status, 200);
    assert.ok(pushRetry.json.results.every((r: any) => r.status === 'synced' && r.deduplicated === true));

    const prodAfter = (await req('GET', '/api/admin/bootstrap', { token: adminToken })).json.data.products.find((p: any) => p.id === prodId);
    assert.equal(Number(prodAfter.stockPerWarehouse[mainWhId]), Number(stockBefore) - 3);
    assert.equal(Number(prodAfter.stockPerWarehouse[wh2Id]), 2);
  });

  await test('Item 9B: add_invoice_payment, record_damaged_stock, update_order_delivery & edit_purchase_invoice overlay idempotency', async () => {
    memStorage.clear();
    const userId = 'USR-STAGE3-9B';
    const baseState: any = {
      users: [],
      warehouses: [{ id: 'WH-1', name: 'الرئيسي', isDefault: true, status: 'active' }],
      productGroups: [],
      categories: [],
      productUnits: [],
      products: [
        {
          id: 'P-9B',
          code: 'P9B',
          name: 'صنف 9ب',
          baseUnit: 'قطعة',
          units: [],
          purchasePrice: 20,
          sellingPrice: 50,
          stockPerWarehouse: { 'WH-1': 20 },
          status: 'active',
        },
      ],
      customers: [{ id: 'C-9B', code: 'C9B', name: 'عميل 9ب', currentBalance: 500, priceHistory: {}, status: 'active' }],
      suppliers: [{ id: 'S-9B', code: 'S9B', name: 'مورد 9ب', currentBalance: 300, status: 'active' }],
      invoices: [
        {
          id: 'INV-S-9B',
          invoiceNumber: 'S-9B',
          type: 'sales',
          customerId: 'C-9B',
          warehouseId: 'WH-1',
          items: [],
          subtotal: 300,
          discountTotal: 0,
          taxTotal: 0,
          grandTotal: 300,
          paidAmount: 0,
          remainingAmount: 300,
          paymentType: 'credit',
          status: 'confirmed',
          payments: [],
        },
        {
          id: 'INV-P-9B',
          invoiceNumber: 'P-9B',
          type: 'purchase',
          supplierId: 'S-9B',
          warehouseId: 'WH-1',
          items: [{ productId: 'P-9B', unitFactor: 1, quantity: 5, unitPrice: 20, total: 100 }],
          subtotal: 100,
          discountTotal: 0,
          taxTotal: 0,
          grandTotal: 100,
          paidAmount: 0,
          remainingAmount: 100,
          paymentType: 'credit',
          status: 'confirmed',
          payments: [],
        },
      ],
      returns: [],
      cashboxes: [{ id: 'CB-9B', name: 'خزينة 9ب', currentBalance: 1000, isDefault: true, status: 'active' }],
      financialTransactions: [],
      cheques: [],
      installmentSchedules: [],
      representatives: [],
      repTransfers: [],
      repItemTransfers: [],
      repCustodyOperations: [],
      stockMovements: [],
      customerItemOrders: [{ id: 'ORD-9B', requestNumber: 'ORD-9B', customerId: 'C-9B', status: 'out_for_delivery', advancePaidAmount: 0, items: [] }],
      orders: [],
      syncConflicts: [],
      syncDispatchBatches: [],
      dispatchRecipients: [],
      purchaseReceivers: [],
      purchaseReturnRequests: [],
      salesReturnRequests: [],
      repCustodyReturnRequests: [],
      auditLogs: [],
      settings: { allowNegativeStock: true, currency: 'ج.م', extraSettings: {} },
    };

    const payOp = await enqueueSyncOperation({
      userId,
      operationType: 'add_invoice_payment',
      entityType: 'payment',
      entityId: 'INV-S-9B',
      summaryAr: 'سداد فاتورة',
      payload: { invoiceId: 'INV-S-9B', amount: 120, cashboxId: 'CB-9B', paymentMethod: 'cash' },
    });
    const dmgOp = await enqueueSyncOperation({
      userId,
      operationType: 'record_damaged_stock',
      entityType: 'damaged_stock',
      entityId: 'P-9B',
      summaryAr: 'تالف',
      payload: { productId: 'P-9B', warehouseId: 'WH-1', quantity: 2, unitFactor: 1, reason: 'كسر' },
    });
    const delivOp = await enqueueSyncOperation({
      userId,
      operationType: 'update_order_delivery',
      entityType: 'order',
      entityId: 'ORD-9B',
      summaryAr: 'تسليم',
      payload: { orderId: 'ORD-9B', status: 'delivered', collectedAmount: 80, cashboxId: 'CB-9B' },
    });
    const editPurOp = await enqueueSyncOperation({
      userId,
      operationType: 'edit_purchase_invoice',
      entityType: 'invoice',
      entityId: 'INV-P-9B',
      summaryAr: 'تعديل مشتريات',
      payload: {
        invoiceId: 'INV-P-9B',
        reason: 'زيادة الكمية',
        items: [{ productId: 'P-9B', unitFactor: 1, quantity: 7, unitPrice: 20, total: 140 }],
      },
    });

    const q = [payOp, dmgOp, delivOp, editPurOp];
    const once = overlayPendingQueueOnState(baseState, q);
    const twiceOnTop = overlayPendingQueueOnState(once, q);

    // Cashbox: 1000 + 120 (invoice payment) + 80 (delivery collection) = 1200 (once & idempotent!)
    assert.equal(once.cashboxes[0].currentBalance, 1200);
    assert.equal(twiceOnTop.cashboxes[0].currentBalance, 1200);
    // Customer: 500 - 120 - 80 = 300
    assert.equal(once.customers[0].currentBalance, 300);
    assert.equal(twiceOnTop.customers[0].currentBalance, 300);
    // Supplier: 300 + (140 - 100) = 340
    assert.equal(once.suppliers[0].currentBalance, 340);
    assert.equal(twiceOnTop.suppliers[0].currentBalance, 340);
    // Stock: 20 - 2 (damaged) + (7 - 5) (purchase edit) = 20
    assert.equal(once.products[0].stockPerWarehouse['WH-1'], 20);
    assert.equal(twiceOnTop.products[0].stockPerWarehouse['WH-1'], 20);
    // Order advancePaidAmount: 80
    assert.equal(once.customerItemOrders?.[0]?.advancePaidAmount, 80);
    assert.equal(twiceOnTop.customerItemOrders?.[0]?.advancePaidAmount, 80);
  });

  await test('Item 11 & Item 12: SettingsView onlineSyncConfig preservation & RepPortal zero CASH-01 fallbacks', async () => {
    const settingsSrc = fs.readFileSync(path.join(projectRoot, 'src/components/modules/settings/SettingsView.tsx'), 'utf8');
    assert.ok(settingsSrc.includes('وضع التحكم اليدوي الكامل مفعّل'));
    // Must not force false inside useEffect hydrate or save handler
    assert.ok(!/setOnlineSyncConfig\([\s\S]{0,160}autoSyncEnabled:\s*false/.test(settingsSrc));
    assert.ok(!/persistExtraSettings\([\s\S]{0,180}autoSyncEnabled:\s*false/.test(settingsSrc));
    assert.ok(settingsSrc.includes('data-testid="manual-sync-runtime-status"'));
    assert.ok(settingsSrc.includes('Manual Only (No Background Sync)'));
    assert.ok(settingsSrc.includes('Disabled at Runtime'));

    const repPortalSrc = fs.readFileSync(path.join(projectRoot, 'src/components/modules/mobile/RepPortal.tsx'), 'utf8');
    assert.ok(!repPortalSrc.includes('CASH-01'), 'RepPortal.tsx must contain zero hardcoded CASH-01 fallbacks');
    assert.ok(repPortalSrc.includes('resolveValidCashboxId'));
    assert.ok(repPortalSrc.includes('لا توجد خزائن متاحة'));
  });
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  setInjectedPool(null);
  resetPgModeCache();
  await pgPool.end();
  await diagnosticsModule.flushDiagnosticsStorage();
  closeSqliteTestDriver();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}

console.log(`\nALL STAGE 3 VERIFICATION TESTS PASSED: ${passed} / ${passed}`);
