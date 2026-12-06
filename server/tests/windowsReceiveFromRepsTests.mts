import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { newDb } from 'pg-mem';
import { buildRecentMovements } from '../../src/utils/recentTransactions.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_win_receive_reps_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'awlad_selim_win_receive_reps_test_secret_2026_secure';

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
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { resetAllRateLimitsForTests } = await import('../middleware/auth.js');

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

async function req(baseUrl: string, method: string, urlPath: string, { token, body, headers = {} }: any = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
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
    query: (sql: string, params?: any[]) => memPool.query(sql, params),
    async connect() {
      const client = await memPool.connect();
      return {
        query: (sql: string, params?: any[]) => client.query(sql, params),
        release: () => client.release(),
      };
    },
  };
}

console.log('\n=== AWLAD SELIM Windows Manual Receive-From-Reps & 100% Manual Send/Receive Verification Suite ===');

resetAllRateLimitsForTests();
const pool = createPgMemPool();
setInjectedPool(pool);
resetPgModeCache();
await initializeSchema();

const app = createApiApp();
const server = http.createServer(app);
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = (server.address() as any).port;
const baseUrl = `http://127.0.0.1:${port}`;

let adminToken = '';
let adminUserId = '';
let repToken = '';
let repUserId = '';
let repId = '';
let restrictedStaffToken = '';
let customerToken = '';
let mainWhId = '';
let repVanWhId = '';
let mainCashboxId = '';
let prodId = '';
let custId = '';
let supplierId = '';

try {
  await test('1. Bootstrap Admin, Rep, Restricted Staff, Customer, Product, Warehouses, Cashbox, Customer & Supplier on PG (pg-mem)', async () => {
    const bootAdmin = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: {
        fullName: 'أحمد مدير الفرع',
        username: 'admin_win_rcv',
        password: 'AdminWin!2026',
        phone: '01001112233',
      },
    });
    assert.equal(bootAdmin.status, 201);
    adminUserId = bootAdmin.json.user.id;
    const loginAdmin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'admin_win_rcv', password: 'AdminWin!2026' },
    });
    assert.equal(loginAdmin.status, 200);
    adminToken = loginAdmin.json.accessToken;

    const bootData = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
    assert.equal(bootData.status, 200);
    mainWhId = bootData.json.data.warehouses[0].id;
    mainCashboxId = bootData.json.data.cashboxes[0].id;

    // Create Rep User + Representative Profile
    const repUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'محمود مندوب المبيعات',
        username: 'rep_win_rcv',
        password: 'RepWin!2026',
        role: 'representative',
        phone: '01002223344',
        permissions: {
          canAdd: true,
          canManageSales: true,
          canManagePurchases: false,
          canCreatePurchase: true,
          canManageTransfers: true,
          canReceive: true,
          canPrint: true,
        },
      },
    });
    assert.equal(repUserRes.status, 201);
    repUserId = repUserRes.json.user.id;

    const repRes = await req(baseUrl, 'POST', '/api/admin/representatives', {
      token: adminToken,
      body: {
        name: 'محمود مندوب المبيعات',
        phone: '01002223344',
        userId: repUserId,
        vehicleNumber: 'ق ب ج 901',
        openingBalance: 0,
      },
    });
    assert.equal(repRes.status, 201);
    repId = repRes.json.representative.id;
    repVanWhId = repRes.json.representative.warehouseId;
    assert.ok(repVanWhId, 'Rep van warehouse must be auto-created');

    // Restricted staff without receive permissions
    const restrictedRes = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'موظف بدون صلاحية استلام',
        username: 'viewer_only',
        password: 'ViewOnly!2026',
        role: 'sales',
        permissions: { canViewSales: true, canManageSales: false, canManagePurchases: false, canReceive: false, canApprove: false },
      },
    });
    assert.equal(restrictedRes.status, 201);

    const loginRestricted = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'viewer_only', password: 'ViewOnly!2026' },
    });
    assert.equal(loginRestricted.status, 200);
    restrictedStaffToken = loginRestricted.json.accessToken;

    // Customer user for RBAC negative verification
    const custRes = await req(baseUrl, 'POST', '/api/customers', {
      token: adminToken,
      body: { name: 'سوبر ماركت الهدى', phone: '01003334455', creditLimit: 50000 },
    });
    assert.equal(custRes.status, 201);
    custId = custRes.json.customer.id;

    const custUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'حساب عميل الهدى',
        username: 'cust_win_rcv',
        password: 'CustWin!2026',
        role: 'customer',
        customerId: custId,
      },
    });
    assert.equal(custUserRes.status, 201);

    const loginCust = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'cust_win_rcv', password: 'CustWin!2026' },
    });
    assert.equal(loginCust.status, 200);
    customerToken = loginCust.json.accessToken;

    const suppRes = await req(baseUrl, 'POST', '/api/admin/suppliers', {
      token: adminToken,
      body: { name: 'شركة الدلتا الغذائية', phone: '01004445566' },
    });
    assert.equal(suppRes.status, 201);
    supplierId = suppRes.json.supplier.id;

    const prodRes = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        code: 'PRD-WIN-1',
        name: 'زيت ذرة 1 لتر',
        category: 'زيوت',
        baseUnit: 'زجاجة',
        purchasePrice: 80,
        sellingPrice: 100,
        minStockLevel: 5,
        stockPerWarehouse: { [mainWhId]: 100, [repVanWhId]: 40 },
      },
    });
    assert.equal(prodRes.status, 201);
    prodId = prodRes.json.product.id;

    const loginRep = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'rep_win_rcv', password: 'RepWin!2026' },
    });
    assert.equal(loginRep.status, 200);
    repToken = loginRep.json.accessToken;
  });

  await test('2. Draft isolation & Transfer draft separation: Save NEVER auto-sends; Refresh NEVER auto-receives', async () => {
    // 2a. Rep creates a draft purchase invoice (dispatchStatus = 'draft') -> NOT sent yet
    const purDraft = await req(baseUrl, 'POST', '/api/invoices/purchase', {
      token: repToken,
      body: {
        date: '2026-12-05',
        supplierId,
        supplierName: 'شركة الدلتا الغذائية',
        warehouseId: repVanWhId,
        warehouseName: `سيارة المندوب (${repId})`,
        items: [{ productId: prodId, productName: 'زيت ذرة 1 لتر', unit: 'زجاجة', unitFactor: 1, quantity: 5, unitPrice: 80, total: 400 }],
        subtotal: 400,
        discountTotal: 0,
        grandTotal: 400,
        paidAmount: 0,
        remainingAmount: 400,
        paymentType: 'credit',
        status: 'draft',
        dispatchStatus: 'draft',
        sendNow: false,
      },
    });
    assert.equal(purDraft.status, 201);
    assert.equal(purDraft.json.invoice.status, 'draft');
    assert.equal(purDraft.json.invoice.dispatchStatus, 'draft');

    // Preview on Windows MUST be 0 (nothing sent yet!)
    const winPrevEmpty = await req(baseUrl, 'GET', '/api/sync/receive-from-reps/preview', { token: adminToken });
    assert.equal(winPrevEmpty.status, 200);
    assert.equal(winPrevEmpty.json.hasPendingItems, false);
    assert.equal(winPrevEmpty.json.actionableCount, 0);
    assert.equal(winPrevEmpty.json.noPendingMessage, 'لا توجد عمليات جديدة للاستلام');

    // Confirming when nothing is available returns nothingAvailable: true safely
    const winConfirmEmpty = await req(baseUrl, 'POST', '/api/sync/receive-from-reps/confirm', {
      token: adminToken,
      body: { idempotencyKey: 'EMPTY-CHECK-1' },
    });
    assert.equal(winConfirmEmpty.status, 200);
    assert.equal(winConfirmEmpty.json.nothingAvailable, true);
    assert.equal(winConfirmEmpty.json.statusMessageAr, 'لا توجد عمليات جديدة للاستلام');

    // 2b. Branch saves a branch-to-rep transfer order as DRAFT (autoDispatch: false)
    const transferDraft = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
      token: adminToken,
      body: {
        date: '2026-12-05',
        representativeId: repId,
        representativeName: 'محمود مندوب المبيعات',
        sourceWarehouseId: mainWhId,
        sourceWarehouseName: 'المخزن الرئيسي',
        targetWarehouseId: repVanWhId,
        transferMode: 'custody_dispatch',
        autoDispatch: false,
        items: [{ productId: prodId, productName: 'زيت ذرة 1 لتر', unit: 'زجاجة', requestedQty: 6, availableInVanQty: 40, shortageQty: 0 }],
      },
    });
    assert.equal(transferDraft.status, 201);
    assert.equal(transferDraft.json.request.status, 'pending', 'Saving transfer draft must stay pending and never auto-send');

    // Rep receive preview must NOT list pending draft transfer
    const repPrevBeforeSend = await req(baseUrl, 'GET', '/api/sync/receive-preview', { token: repToken });
    assert.equal(repPrevBeforeSend.status, 200);
    assert.equal(repPrevBeforeSend.json.summary.custodyDispatchesCount, 0, 'Unsent transfer draft must not appear in Rep incoming');

    // Branch explicitly sends transfer -> moves to 'executed'
    const dispRes = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${transferDraft.json.request.id}/status`, {
      token: adminToken,
      body: { status: 'executed', notes: 'إرسال يدوي للمندوب' },
    });
    assert.equal(dispRes.status, 200);

    // Rep pulling bootstrap + preview MUST NOT auto-receive it
    await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: repToken });
    const repPrevAfterSend = await req(baseUrl, 'GET', '/api/sync/receive-preview', { token: repToken });
    assert.equal(repPrevAfterSend.status, 200);
    assert.equal(repPrevAfterSend.json.summary.custodyDispatchesCount, 1, 'Sent transfer must appear in Rep receive preview without auto-receiving');
    assert.equal(repPrevAfterSend.json.items.custodyDispatches[0].id, transferDraft.json.request.id);
  });

  let batch1Id = '';
  let sentSaleInvId = '';
  let sentSaleInvNumber = '';
  let purSentId = '';
  let cashTransferId = '';
  let rejectedPurId = '';
  let custodyReturnId = '';

  await test('3. Exclusions: Preview includes ONLY sent batches/purchases/cash transfers and excludes drafts, rejected docs & return requests; Refresh never auto-receives', async () => {
    // 3a. Rep sends a dispatch batch containing a sales invoice
    const batchRes = await req(baseUrl, 'POST', '/api/sync/dispatches', {
      token: repToken,
      body: {
        recipientUserId: adminUserId,
        notes: 'دفعة مبيعات المندوب',
        operations: [
          {
            operationId: 'OP-WIN-SALE-1',
            operationType: 'create_sales_invoice',
            entityType: 'invoice',
            localId: 'LOC-SALE-WIN-1',
            idempotencyKey: 'IDEM-OP-WIN-SALE-1',
            createdAt: '2026-12-05T10:00:00.000Z',
            payload: {
              invoiceNumber: 'REP-S-9001',
              date: '2026-12-05',
              customerId: custId,
              customerName: 'سوبر ماركت الهدى',
              warehouseId: repVanWhId,
              warehouseName: 'سيارة المندوب',
              items: [
                {
                  productId: prodId,
                  productName: 'زيت ذرة 1 لتر',
                  unit: 'زجاجة',
                  unitFactor: 1,
                  quantity: 3,
                  unitPrice: 100,
                  total: 300,
                },
              ],
              subtotal: 300,
              discountTotal: 0,
              grandTotal: 300,
              paidAmount: 300,
              remainingAmount: 0,
              paymentType: 'cash',
              paymentMethod: 'cash',
              status: 'confirmed',
            },
          },
        ],
      },
    });
    assert.equal(batchRes.status, 201);
    batch1Id = batchRes.json.batch.id;
    sentSaleInvId = batchRes.json.opResults?.[0]?.result?.id || '';
    sentSaleInvNumber = batchRes.json.opResults?.[0]?.result?.invoiceNumber || '';
    assert.ok(sentSaleInvId && sentSaleInvNumber, 'Dispatch batch must record created sales invoice ID & number');

    // 3b. Rep creates and EXPLICITLY sends a draft purchase invoice ('sent')
    const purCreateSent = await req(baseUrl, 'POST', '/api/invoices/purchase', {
      token: repToken,
      body: {
        date: '2026-12-05',
        supplierId,
        supplierName: 'شركة الدلتا الغذائية',
        warehouseId: mainWhId,
        warehouseName: 'المخزن الرئيسي',
        items: [{ productId: prodId, productName: 'زيت ذرة 1 لتر', unit: 'زجاجة', unitFactor: 1, quantity: 10, unitPrice: 80, total: 800 }],
        subtotal: 800,
        discountTotal: 0,
        grandTotal: 800,
        paidAmount: 0,
        remainingAmount: 800,
        paymentType: 'credit',
        status: 'draft',
        dispatchStatus: 'sent',
        sendNow: true,
        recipientUserId: adminUserId,
      },
    });
    assert.equal(purCreateSent.status, 201);
    purSentId = purCreateSent.json.invoice.id;
    assert.equal(purCreateSent.json.invoice.dispatchStatus, 'sent');

    // 3c. Rep sends a rep_to_owner cash transfer ('awaiting_receipt')
    const cashTrRes = await req(baseUrl, 'POST', '/api/inventory/rep-transfers', {
      token: repToken,
      body: {
        date: '2026-12-05',
        direction: 'rep_to_owner',
        amount: 250,
        cashboxId: mainCashboxId,
        notes: 'توريد نقدية تحصيل',
      },
    });
    assert.equal(cashTrRes.status, 201);
    cashTransferId = cashTrRes.json.transfer.id;

    // 3d. Create a rejected purchase invoice ('rejected') and a custody return request (must BOTH be excluded!)
    const purRejected = await req(baseUrl, 'POST', '/api/invoices/purchase', {
      token: repToken,
      body: {
        date: '2026-12-05',
        supplierId,
        supplierName: 'شركة الدلتا الغذائية',
        warehouseId: mainWhId,
        items: [{ productId: prodId, productName: 'زيت ذرة 1 لتر', unit: 'زجاجة', unitFactor: 1, quantity: 2, unitPrice: 80, total: 160 }],
        subtotal: 160,
        discountTotal: 0,
        grandTotal: 160,
        paidAmount: 0,
        remainingAmount: 160,
        paymentType: 'credit',
        status: 'draft',
        dispatchStatus: 'sent',
        sendNow: true,
        recipientUserId: adminUserId,
      },
    });
    assert.equal(purRejected.status, 201);
    rejectedPurId = purRejected.json.invoice.id;
    const rejRes = await req(baseUrl, 'POST', `/api/invoices/purchase/${rejectedPurId}/reject`, {
      token: adminToken,
      body: { reason: 'اختبار استبعاد المرفوض' },
    });
    assert.equal(rejRes.status, 200);

    const retCustodyRes = await req(baseUrl, 'POST', '/api/inventory/rep-custody/return-requests', {
      token: repToken,
      body: {
        representativeId: repId,
        targetWarehouseId: mainWhId,
        date: '2026-12-05',
        items: [{ productId: prodId, unit: 'زجاجة', unitFactor: 1, requestedQty: 2 }],
      },
    });
    assert.equal(retCustodyRes.status, 201);
    custodyReturnId = retCustodyRes.json.request.id;

    // Simulate multiple refreshes/bootstrap/preview polls -> ZERO auto-receive!
    await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
    const prev1 = await req(baseUrl, 'GET', '/api/sync/receive-from-reps/preview', { token: adminToken });
    const prev2 = await req(baseUrl, 'GET', '/api/sync/receive-from-reps/preview', { token: adminToken });

    assert.equal(prev1.status, 200);
    assert.equal(prev2.status, 200);
    assert.equal(prev2.json.hasPendingItems, true);
    assert.equal(prev2.json.actionableCount, 3, 'Must include strictly 1 batch + 1 sent purchase + 1 cash transfer');
    assert.equal(prev2.json.summary.dispatchBatchesCount, 1);
    assert.equal(prev2.json.summary.purchaseInvoicesCount, 1);
    assert.equal(prev2.json.summary.cashTransfersCount, 1);
    assert.equal(prev2.json.summary.salesCount, 1);
    assert.equal(prev2.json.summary.purchasesCount, 1);
    assert.equal(prev2.json.summary.totalInvoicesCount, 2);
    assert.ok(!prev2.json.items.purchaseInvoices.some((p: any) => p.id === rejectedPurId), 'Rejected purchase must be excluded');
  });

  let cashBalanceAfterFirstReceive = 0;

  await test('4. Single-click batch manual receive on Windows succeeds with Arabic breakdown, updates state accurately, and prevents duplicate effects on double-click', async () => {
    const bootBefore = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
    const cashBefore = Number(bootBefore.json.data.cashboxes.find((c: any) => c.id === mainCashboxId)?.currentBalance || 0);

    const idemKey = 'WIN-DOUBLE-CLICK-IDEM-1';
    const confirmRes = await req(baseUrl, 'POST', '/api/sync/receive-from-reps/confirm', {
      token: adminToken,
      body: { idempotencyKey: idemKey, confirmPurchaseOnReceive: false },
    });
    assert.equal(confirmRes.status, 200);
    assert.equal(confirmRes.json.ok, true);
    assert.equal(confirmRes.json.allSucceeded, true);
    assert.equal(confirmRes.json.nothingAvailable, false);
    assert.equal(confirmRes.json.statusMessageAr, 'تم الاستلام بنجاح');
    assert.equal(confirmRes.json.summary.dispatchBatchesCount, 1);
    assert.equal(confirmRes.json.summary.purchaseInvoicesCount, 1);
    assert.equal(confirmRes.json.summary.cashTransfersCount, 1);
    assert.equal(confirmRes.json.summary.salesCount, 1);
    assert.equal(confirmRes.json.summary.purchasesCount, 1);
    assert.equal(confirmRes.json.summary.totalInvoicesCount, 2);

    const bootAfter = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
    cashBalanceAfterFirstReceive = Number(
      bootAfter.json.data.cashboxes.find((c: any) => c.id === mainCashboxId)?.currentBalance || 0
    );
    // Expected: +250 (rep_to_owner cash transfer) + 300 (if posted to main cashbox or rep van? sales inv was in batch)
    assert.ok(cashBalanceAfterFirstReceive >= cashBefore + 250, 'Cash transfer must be posted cleanly once');

    // Custody return request must remain pending for separate manual review/approval
    const retRow = bootAfter.json.data.repCustodyReturnRequests.find((r: any) => r.id === custodyReturnId);
    assert.equal(retRow.status, 'pending', 'Separate custody return request must stay pending and not be batch-approved');

    // Received purchase invoice must now have dispatchStatus === 'received'
    const purRow = bootAfter.json.data.invoices.find((i: any) => i.id === purSentId);
    assert.equal(purRow.dispatchStatus, 'received');

    // Double-click replay (same idempotencyKey AND another rapid click)
    const replaySameKey = await req(baseUrl, 'POST', '/api/sync/receive-from-reps/confirm', {
      token: adminToken,
      body: { idempotencyKey: idemKey },
    });
    assert.equal(replaySameKey.status, 200);
    assert.equal(replaySameKey.json.nothingAvailable, true);

    const replayNewKey = await req(baseUrl, 'POST', '/api/sync/receive-from-reps/confirm', {
      token: adminToken,
      body: { idempotencyKey: 'WIN-DOUBLE-CLICK-IDEM-2' },
    });
    assert.equal(replayNewKey.status, 200);
    assert.equal(replayNewKey.json.nothingAvailable, true);
    assert.equal(replayNewKey.json.statusMessageAr, 'لا توجد عمليات جديدة للاستلام');

    const bootAfterReplay = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
    const cashAfterReplay = Number(
      bootAfterReplay.json.data.cashboxes.find((c: any) => c.id === mainCashboxId)?.currentBalance || 0
    );
    assert.equal(cashAfterReplay, cashBalanceAfterFirstReceive, 'Double-click must produce ZERO duplicate cashbox effects');
  });

  await test('5. Received Rep Sales & Purchase invoices appear in normal Invoices lists & Recent Movements with representativeName, original invoiceNumber, date & items', async () => {
    const boot = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
    assert.equal(boot.status, 200);
    const allInvoices = boot.json.data.invoices || [];

    const repSaleInv = allInvoices.find((i: any) => i.id === sentSaleInvId);
    const repPurInv = allInvoices.find((i: any) => i.id === purSentId);

    assert.ok(repSaleInv, 'Received rep sales invoice must exist in normal invoices list');
    assert.equal(repSaleInv.invoiceNumber, sentSaleInvNumber);
    assert.ok(repPurInv, 'Received rep purchase invoice must exist in normal invoices list');
    assert.ok(repSaleInv.representativeName, 'Sales invoice must preserve representativeName');
    assert.ok(repPurInv.representativeName, 'Purchase invoice must preserve representativeName');
    assert.equal(repSaleInv.date, '2026-12-05');
    assert.equal(repPurInv.date, '2026-12-05');
    assert.ok(Array.isArray(repSaleInv.items) && repSaleInv.items.length === 1);
    assert.ok(Array.isArray(repPurInv.items) && repPurInv.items.length === 1);

    const recentRows = buildRecentMovements({
      invoices: allInvoices,
      invoiceReturns: boot.json.data.invoiceReturns || [],
      stockMovements: boot.json.data.stockMovements || [],
      cashboxes: boot.json.data.cashboxes || [],
      filter: 'all',
      permissions: { canViewSales: true, canViewPurchases: true, canViewDamaged: true },
    });
    const recentSale = recentRows.find((r) => r.id === repSaleInv.id);
    const recentPur = recentRows.find((r) => r.id === repPurInv.id);
    assert.ok(recentSale?.sourceInvoice?.representativeName, 'Dashboard recent movements must expose sales invoice rep name');
    assert.ok(recentPur?.sourceInvoice?.representativeName, 'Dashboard recent movements must expose purchase invoice rep name');
    assert.equal(recentSale?.docNumber, repSaleInv.invoiceNumber);
    assert.equal(recentPur?.docNumber, repPurInv.invoiceNumber);
  });

  await test('6. Partial Failure & Retry Failed Only ("إعادة محاولة العمليات الفاشلة فقط") completes remaining item without duplicating succeeded items', async () => {
    const bootBeforePartial = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
    const stockBeforePartial = Number(
      bootBeforePartial.json.data.products.find((p: any) => p.id === prodId)?.stockPerWarehouse?.[mainWhId] || 0
    );
    const cashBeforePartial = Number(
      bootBeforePartial.json.data.cashboxes.find((c: any) => c.id === mainCashboxId)?.currentBalance || 0
    );

    // Rep sends 1 purchase invoice + 1 cash transfer
    const purGoodRes = await req(baseUrl, 'POST', '/api/invoices/purchase', {
      token: repToken,
      body: {
        date: '2026-12-05',
        supplierId,
        supplierName: 'شركة الدلتا الغذائية',
        warehouseId: mainWhId,
        warehouseName: 'المخزن الرئيسي',
        items: [{ productId: prodId, productName: 'زيت ذرة 1 لتر', unit: 'زجاجة', unitFactor: 1, quantity: 4, unitPrice: 80, total: 320 }],
        subtotal: 320,
        discountTotal: 0,
        grandTotal: 320,
        paidAmount: 0,
        remainingAmount: 320,
        paymentType: 'credit',
        status: 'draft',
        dispatchStatus: 'sent',
        sendNow: true,
        recipientUserId: adminUserId,
      },
    });
    assert.equal(purGoodRes.status, 201);
    const purGoodId = purGoodRes.json.invoice.id;

    const cashBadRes = await req(baseUrl, 'POST', '/api/inventory/rep-transfers', {
      token: repToken,
      body: {
        date: '2026-12-05',
        direction: 'rep_to_owner',
        amount: 120,
        cashboxId: mainCashboxId,
        notes: 'توريد اختبار تعذر جزئي',
      },
    });
    assert.equal(cashBadRes.status, 201);
    const cashBadId = cashBadRes.json.transfer.id;

    // Temporarily corrupt amount to 0 on cashBadId to trigger isolated INVALID_AMOUNT failure while purGoodId succeeds
    await getPool().query(`UPDATE rep_transfers SET amount = 0 WHERE id = $1`, [cashBadId]);

    const partialRes = await req(baseUrl, 'POST', '/api/sync/receive-from-reps/confirm', {
      token: adminToken,
      body: {
        idempotencyKey: 'PARTIAL-FAIL-1',
        confirmPurchaseOnReceive: true,
      },
    });
    assert.equal(partialRes.status, 200);
    assert.equal(partialRes.json.allSucceeded, false);
    assert.equal(partialRes.json.succeededItems.length, 1);
    assert.equal(partialRes.json.succeededItems[0].id, purGoodId);
    assert.equal(partialRes.json.failedItems.length, 1);
    assert.equal(partialRes.json.failedItems[0].id, cashBadId);
    assert.ok(partialRes.json.statusMessageAr.includes('إعادة محاولة العمليات الفاشلة فقط'));

    const bootAfterPartial = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
    const stockAfterPartial = Number(
      bootAfterPartial.json.data.products.find((p: any) => p.id === prodId)?.stockPerWarehouse?.[mainWhId] || 0
    );
    assert.equal(stockAfterPartial, stockBeforePartial + 4, 'Succeeded purchase invoice must add +4 stock');

    // Fix cashBadId amount back to 120 and retry ONLY failed items
    await getPool().query(`UPDATE rep_transfers SET amount = 120 WHERE id = $1`, [cashBadId]);

    const retryRes = await req(baseUrl, 'POST', '/api/sync/receive-from-reps/confirm', {
      token: adminToken,
      body: {
        idempotencyKey: 'PARTIAL-RETRY-2',
        confirmBatchIds: [],
        confirmCashTransferIds: [cashBadId],
        confirmPurchaseInvoiceIds: [],
        allowRetryFailed: true,
        retryFailedOnly: true,
      },
    });
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.json.allSucceeded, true);
    assert.equal(retryRes.json.succeededItems.length, 1);
    assert.equal(retryRes.json.succeededItems[0].id, cashBadId);

    const bootAfterRetry = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
    const stockAfterRetry = Number(
      bootAfterRetry.json.data.products.find((p: any) => p.id === prodId)?.stockPerWarehouse?.[mainWhId] || 0
    );
    const cashAfterRetry = Number(
      bootAfterRetry.json.data.cashboxes.find((c: any) => c.id === mainCashboxId)?.currentBalance || 0
    );
    assert.equal(stockAfterRetry, stockAfterPartial, 'Retrying failed cash transfer must NEVER duplicate succeeded +4 stock');
    assert.equal(cashAfterRetry, cashBeforePartial + 120, 'Retrying failed cash transfer must post +120 once');
  });

  await test('7. Strict RBAC: Representatives, Customers, and unauthorized staff receive 403 on Windows receive-from-reps endpoints', async () => {
    for (const [label, tok] of [
      ['representative', repToken],
      ['customer', customerToken],
      ['restricted staff', restrictedStaffToken],
    ]) {
      const prevRes = await req(baseUrl, 'GET', '/api/sync/receive-from-reps/preview', { token: tok });
      assert.equal(prevRes.status, 403, `${label} must get 403 on /receive-from-reps/preview`);
      const confRes = await req(baseUrl, 'POST', '/api/sync/receive-from-reps/confirm', {
        token: tok,
        body: { idempotencyKey: `RBAC-${label}` },
      });
      assert.equal(confRes.status, 403, `${label} must get 403 on /receive-from-reps/confirm`);
    }
  });

  await test('8. JSON Ledger Mode parity: /receive-from-reps/preview and /confirm work identically without PostgreSQL', async () => {
    setInjectedPool(null);
    resetPgModeCache();
    resetAllRateLimitsForTests();

    const jsonAdmin = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: {
        fullName: 'مدير JSON',
        username: 'admin_json_rcv',
        password: 'AdminJson!2026',
      },
    });
    assert.equal(jsonAdmin.status, 201);
    const jLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'admin_json_rcv', password: 'AdminJson!2026' },
    });
    assert.equal(jLogin.status, 200);
    const jAdminTok = jLogin.json.accessToken;
    const jBoot = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: jAdminTok });
    const jWhId = jBoot.json.data.warehouses[0].id;
    const jCbId = jBoot.json.data.cashboxes[0].id;

    const jRepUser = await req(baseUrl, 'POST', '/api/admin/users', {
      token: jAdminTok,
      body: {
        fullName: 'مندوب JSON',
        username: 'rep_json_rcv',
        password: 'RepJson!2026',
        role: 'representative',
        permissions: { canManagePurchases: false, canCreatePurchase: true },
      },
    });
    assert.equal(jRepUser.status, 201);
    await req(baseUrl, 'POST', '/api/admin/representatives', {
      token: jAdminTok,
      body: { name: 'مندوب JSON', phone: '01099988877', userId: jRepUser.json.user.id },
    });
    const jRepLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'rep_json_rcv', password: 'RepJson!2026' },
    });
    const jRepTok = jRepLogin.json.accessToken;

    const jSupp = await req(baseUrl, 'POST', '/api/admin/suppliers', {
      token: jAdminTok,
      body: { name: 'مورد JSON' },
    });
    const jProd = await req(baseUrl, 'POST', '/api/products', {
      token: jAdminTok,
      body: { code: 'J-1', name: 'سكر 1 كجم', baseUnit: 'كيس', purchasePrice: 30, sellingPrice: 35, stockPerWarehouse: { [jWhId]: 10 } },
    });

    await req(baseUrl, 'POST', '/api/invoices/purchase', {
      token: jRepTok,
      body: {
        date: '2026-12-05',
        supplierId: jSupp.json.supplier.id,
        supplierName: 'مورد JSON',
        warehouseId: jWhId,
        warehouseName: 'المخزن الرئيسي',
        cashboxId: jCbId,
        items: [{ productId: jProd.json.product.id, productName: 'سكر 1 كجم', unit: 'كيس', unitFactor: 1, quantity: 3, unitPrice: 30, total: 90 }],
        subtotal: 90,
        discountTotal: 0,
        grandTotal: 90,
        paidAmount: 0,
        remainingAmount: 90,
        paymentType: 'credit',
        status: 'draft',
        dispatchStatus: 'sent',
        sendNow: true,
        recipientUserId: jsonAdmin.json.user.id,
      },
    });

    const jPrev = await req(baseUrl, 'GET', '/api/sync/receive-from-reps/preview', { token: jAdminTok });
    assert.equal(jPrev.status, 200);
    assert.equal(jPrev.json.actionableCount, 1);

    const jConf = await req(baseUrl, 'POST', '/api/sync/receive-from-reps/confirm', {
      token: jAdminTok,
      body: { idempotencyKey: 'JSON-CONFIRM-1' },
    });
    assert.equal(jConf.status, 200);
    assert.equal(jConf.json.allSucceeded, true);
    assert.equal(jConf.json.summary.purchasesCount, 1);
  });

  await test('9. Static UI verification: ONLY ONE new icon on Windows Home, hidden on Android/Mobile/Sidebar, StockTransfers supports drafts cleanly', () => {
    const read = (rel: string) => fs.readFileSync(path.join(projectRoot, rel), 'utf8').replace(/\r\n/g, '\n');

    const dashboard = read('src/components/modules/dashboard/DashboardView.tsx');
    const appSrc = read('src/App.tsx');
    const sidebar = read('src/components/layout/Sidebar.tsx');
    const staffMobile = read('src/components/modules/mobile/StaffMobileShell.tsx');
    const repPortal = read('src/components/modules/mobile/RepPortal.tsx');
    const mobilePortal = read('src/components/modules/mobile/MobilePortal.tsx');
    const stockTransfers = read('src/components/modules/inventory/StockTransfersView.tsx');

    // Only ONE new shortcut added on Windows Home: receive_from_reps
    const shortcutIdMatches = [...dashboard.matchAll(/id:\s*'([^']+)'/g)].map((m) => m[1]);
    assert.equal(
      shortcutIdMatches.length,
      11,
      `Dashboard shortcuts must contain exactly the 10 existing icons + 1 new 'receive_from_reps' icon (found ${shortcutIdMatches.length})`
    );
    assert.ok(shortcutIdMatches.includes('receive_from_reps'), 'Missing receive_from_reps shortcut');
    assert.ok(shortcutIdMatches.includes('stock_transfer'), 'Existing stock_transfer shortcut must remain intact');

    // Strict Windows-only gating
    assert.ok(
      dashboard.includes('if (isMobileShell) return false;') &&
        dashboard.includes('if (isNativeCapacitor() || isMobileAppPlatform()) return false;')
    );
    assert.ok(dashboard.includes('windowsIncomingFromRepsCount'));
    assert.ok(dashboard.includes('dashboard-shortcut-badge-${sc.id}'));
    assert.ok(appSrc.includes('isMobileShell={!isWindowsDesktop && (isMobileApp || isMobileViewport)}'));

    // Zero leakage to Sidebar or Android/Mobile portals
    for (const [name, src] of [
      ['Sidebar.tsx', sidebar],
      ['StaffMobileShell.tsx', staffMobile],
      ['RepPortal.tsx', repPortal],
      ['MobilePortal.tsx', mobilePortal],
    ]) {
      assert.ok(!src.includes('receive_from_reps'), `${name} must NOT contain receive_from_reps`);
      assert.ok(!src.includes('استلام من المندوبين'), `${name} must NOT render 'استلام من المندوبين'`);
    }

    // StockTransfersView supports saving branch-to-rep drafts without auto-sending
    assert.ok(stockTransfers.includes("targetMode === 'rep'") && stockTransfers.includes('onSaveDraft={'));
    assert.ok(!dashboard.includes('السيرفر'), 'DashboardView must not regress with السيرفر wording');
  });

  console.log(`\n[Windows Manual Receive-From-Reps Suite] ${passed} checks passed.\n`);
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
