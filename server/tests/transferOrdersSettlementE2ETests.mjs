import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_transfer_e2e_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'transfer_orders_settlement_e2e_secret_2026_!#';

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { readJsonDatabase, writeJsonDatabase } = await import('../db/jsonLedger.js');

let totalPassed = 0;

async function step(name, fn) {
  try {
    await fn();
    totalPassed += 1;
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

  const poolWrapper = {
    db,
    memPool,
    async query(sql, params) {
      return memPool.query(sql, params);
    },
    async connect() {
      const client = await memPool.connect();
      let txBackup = null;
      return {
        async query(sql, params) {
          const normalized = typeof sql === 'string' ? sql.trim().toUpperCase() : '';
          if (normalized === 'BEGIN') {
            txBackup = db.backup();
            return client.query(sql, params);
          }
          if (normalized === 'COMMIT') {
            const res = await client.query(sql, params);
            txBackup = null;
            return res;
          }
          if (normalized === 'ROLLBACK') {
            const res = await client.query(sql, params);
            if (txBackup) {
              txBackup.restore();
              txBackup = null;
            }
            return res;
          }
          return client.query(sql, params);
        },
        release() {
          txBackup = null;
          client.release();
        },
      };
    },
  };
  return poolWrapper;
}

async function fetchBootstrap(baseUrl, token) {
  const res = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token });
  assert.equal(res.status, 200, `bootstrap failed: ${JSON.stringify(res.json)}`);
  return res.json.data;
}

function findMainDrawerCashbox(data) {
  return (
    data.cashboxes.find((c) => String(c.name || '').trim() === 'الدرج') ||
    data.cashboxes.find((c) => String(c.name || '').includes('الدرج')) ||
    data.cashboxes.find((c) => {
      const id = String(c.id || '').toLowerCase();
      const sub = String(c.subtype || '').toLowerCase();
      return id !== 'cb-in-transit' && sub !== 'in_transit' && sub !== 'rep_cashbox' && sub !== 'employee_cashbox';
    })
  );
}

function findRepPersonalCashbox(data, repId) {
  return data.cashboxes.find((c) => c.id === `cb-rep-${repId}` || (c.subtype === 'rep_cashbox' && c.ownerId === repId));
}

async function runSuite(label, isPg) {
  console.log(`\n=== ${label} ===`);
  let pgPool = null;
  if (isPg) {
    pgPool = createPgMemPool();
    setInjectedPool(pgPool);
    resetPgModeCache();
    await initializeSchema();
  } else {
    setInjectedPool(null);
    resetPgModeCache();
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_transfer_json_'));
    process.env.AWLAD_DATA_DIR = emptyDir;
    const db = readJsonDatabase();
    writeJsonDatabase(db);
  }

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Seed admin, rep, warehouse, products, customer, and fund main drawer cashbox
    const adminBootstrap = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: {
        username: 'admin_e2e',
        password: 'AdminPassword@2026!',
        fullName: 'المدير العام للاختبار',
      },
    });
    assert.equal(adminBootstrap.status, 201, `bootstrap-admin failed: ${JSON.stringify(adminBootstrap.json)}`);

    const adminLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'admin_e2e', password: 'AdminPassword@2026!' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.accessToken;

    let snap0 = await fetchBootstrap(baseUrl, adminToken);
    const mainWh = snap0.warehouses.find((w) => w.type === 'main') || snap0.warehouses[0];
    assert.ok(mainWh, 'Main warehouse must exist');
    const drawerCb0 = findMainDrawerCashbox(snap0);
    assert.ok(drawerCb0, 'Main drawer cashbox («الدرج») must exist');

    // Fund main drawer cashbox with 10,000
    const fundRes = await req(baseUrl, 'POST', '/api/admin/cash-operations', {
      token: adminToken,
      body: {
        type: 'cash_deposit',
        amount: 10000,
        cashboxId: drawerCb0.id,
        category: 'opening_balance',
        notes: 'تمويل خزينة الدرج للاختبار',
      },
    });
    assert.equal(fundRes.status, 201, `fund cashbox failed: ${JSON.stringify(fundRes.json)}`);

    // Create rep user & representative record
    const repUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        username: 'rep_e2e',
        password: 'RepPassword@2026!',
        fullName: 'مندوب الاختبار أحمد',
        role: 'representative',
        branchId: mainWh.branchId || 'br-main',
      },
    });
    assert.equal(repUserRes.status, 201, `create rep user failed: ${JSON.stringify(repUserRes.json)}`);
    const repUserId = repUserRes.json.user.id;

    const repRecRes = await req(baseUrl, 'POST', '/api/admin/representatives', {
      token: adminToken,
      body: {
        name: 'مندوب الاختبار أحمد',
        phone: '01000000999',
        userId: repUserId,
        code: 'REP-E2E-1',
      },
    });
    assert.equal(repRecRes.status, 201, `create rep failed: ${JSON.stringify(repRecRes.json)}`);
    const repId = repRecRes.json.representative.id;

    const repLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'rep_e2e', password: 'RepPassword@2026!' },
    });
    assert.equal(repLogin.status, 200);
    const repToken = repLogin.json.accessToken;

    const vanWhRes = await req(baseUrl, 'POST', '/api/inventory/rep-van-warehouse', {
      token: repToken,
      body: { repName: 'مندوب الاختبار أحمد' },
    });
    assert.equal(vanWhRes.status, 200);
    const vanWhId = vanWhRes.json.warehouse.id;

    // Create 2 products with initial stock in main warehouse
    const prod1Res = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        name: 'صنف اختبار أول',
        code: 'E2E-P1',
        barcode: '6220000000011',
        baseUnit: 'قطعة',
        purchasePrice: 40,
        sellingPrice: 60,
        stockPerWarehouse: { [mainWh.id]: 100 },
      },
    });
    assert.equal(prod1Res.status, 201, `prod1 failed: ${JSON.stringify(prod1Res.json)}`);
    const prod1 = prod1Res.json.product;

    const prod2Res = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        name: 'صنف اختبار ثاني',
        code: 'E2E-P2',
        barcode: '6220000000028',
        baseUnit: 'علبة',
        purchasePrice: 80,
        sellingPrice: 120,
        stockPerWarehouse: { [mainWh.id]: 50 },
      },
    });
    assert.equal(prod2Res.status, 201, `prod2 failed: ${JSON.stringify(prod2Res.json)}`);
    const prod2 = prod2Res.json.product;

    const custRes = await req(baseUrl, 'POST', '/api/customers', {
      token: adminToken,
      body: { name: 'عميل اختبار جملة', phone: '01111111222', customerType: 'wholesale' },
    });
    assert.equal(custRes.status, 201, `customer failed: ${JSON.stringify(custRes.json)}`);
    const customer = custRes.json.customer;

    const beforeCreate = await fetchBootstrap(baseUrl, adminToken);
    const drawerBalanceBefore = Number(findMainDrawerCashbox(beforeCreate).currentBalance || 0);
    const mainP1Before = Number(beforeCreate.products.find((p) => p.id === prod1.id).stockPerWarehouse?.[mainWh.id] || 0);
    const mainP2Before = Number(beforeCreate.products.find((p) => p.id === prod2.id).stockPerWarehouse?.[mainWh.id] || 0);
    assert.ok(drawerBalanceBefore >= 10000, `drawer balance should be >= 10000, got ${drawerBalanceBefore}`);

    // Shared state across the 9 mandatory steps
    let transferOrder = null;
    let salesInvoice = null;
    let salesReturn = null;
    let settlementBatch = null;
    const sendAllIdemKey = `E2E-SENDALL-${label.replace(/\W+/g, '')}-01`;
    const settleIdemKey = `E2E-SETTLE-${label.replace(/\W+/g, '')}-01`;

    // STEP 1: Admin creates transfer order with 2 items, reference prices, and attached cash (500)
    await step(`[${label}] 1. Admin creates transfer order with ref prices & attached cash (TINV + TVCH, zero premature custody effect)`, async () => {
      const createRes = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: adminToken,
        headers: { 'Idempotency-Key': `E2E-TR-${label.replace(/\W+/g, '')}-01` },
        body: {
          date: new Date().toISOString().slice(0, 10),
          representativeId: repId,
          representativeName: 'مندوب الاختبار أحمد',
          sourceWarehouseId: mainWh.id,
          sourceWarehouseName: mainWh.name,
          targetWarehouseId: vanWhId,
          targetWarehouseName: vanWhRes.json.warehouse.name,
          transferMode: 'transfer',
          attachedCashAmount: 500,
          cashboxId: drawerCb0.id,
          items: [
            { productId: prod1.id, productName: prod1.name, unit: prod1.baseUnit, requestedQty: 20, referencePrice: 60 },
            { productId: prod2.id, productName: prod2.name, unit: prod2.baseUnit, requestedQty: 10, referencePrice: 120 },
          ],
          notes: 'أمر تحويل E2E شامل بسعر مرجعي وعهدة نقدية مرفقة',
        },
      });
      assert.equal(createRes.status, 201, `create transfer failed: ${JSON.stringify(createRes.json)}`);
      transferOrder = createRes.json.request;
      assert.ok(transferOrder.goodsTransferInvoiceNumber?.startsWith('TINV-'), `expected TINV- number, got ${transferOrder.goodsTransferInvoiceNumber}`);
      assert.ok(transferOrder.financialVoucherNumber?.startsWith('TVCH-'), `expected TVCH- number, got ${transferOrder.financialVoucherNumber}`);
      assert.equal(Number(transferOrder.goodsTotalValue), 20 * 60 + 10 * 120); // 2400
      assert.equal(Number(transferOrder.attachedCashAmount), 500);
      assert.equal(transferOrder.lifecycleStatus, 'draft');

      // Verify NOTHING moved into rep custody or out of main drawer yet
      const afterCreate = await fetchBootstrap(baseUrl, adminToken);
      assert.equal(Number(findMainDrawerCashbox(afterCreate).currentBalance || 0), drawerBalanceBefore);
      const repCbAfterCreate = findRepPersonalCashbox(afterCreate, repId);
      assert.equal(Number(repCbAfterCreate?.currentBalance || 0), 0);
      const vanP1AfterCreate = Number(afterCreate.products.find((p) => p.id === prod1.id).stockPerWarehouse?.[vanWhId] || 0);
      assert.equal(vanP1AfterCreate, 0);
    });

    // STEP 2: Dispatch (sent) then Rep Receives (received) — verify goods & money enter custody ONLY on receive
    await step(`[${label}] 2. Dispatch transfer then Rep receives goods & attached cash atomically`, async () => {
      const dispatchRes = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${transferOrder.id}/status`, {
        token: adminToken,
        headers: { 'Idempotency-Key': `E2E-DISP-${label.replace(/\W+/g, '')}-01` },
        body: { status: 'executed' },
      });
      assert.equal(dispatchRes.status, 200, `dispatch failed: ${JSON.stringify(dispatchRes.json)}`);

      const afterDispatch = await fetchBootstrap(baseUrl, adminToken);
      // Source warehouse decremented, van STILL 0, cash STILL unchanged
      assert.equal(Number(afterDispatch.products.find((p) => p.id === prod1.id).stockPerWarehouse?.[mainWh.id] || 0), mainP1Before - 20);
      assert.equal(Number(afterDispatch.products.find((p) => p.id === prod1.id).stockPerWarehouse?.[vanWhId] || 0), 0);
      assert.equal(Number(findMainDrawerCashbox(afterDispatch).currentBalance || 0), drawerBalanceBefore);

      // Rep clicks receive
      const receiveRes = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${transferOrder.id}/status`, {
        token: repToken,
        headers: { 'Idempotency-Key': `E2E-RCV-${label.replace(/\W+/g, '')}-01` },
        body: { status: 'received', receivedItems: [
          { productId: prod1.id, unit: 'قطعة', actualReceivedQty: 20 },
          { productId: prod2.id, unit: 'قطعة', actualReceivedQty: 10 },
        ] },
      });
      assert.equal(receiveRes.status, 200, `receive failed: ${JSON.stringify(receiveRes.json)}`);

      const afterReceive = await fetchBootstrap(baseUrl, adminToken);
      // Van stock increased
      assert.equal(Number(afterReceive.products.find((p) => p.id === prod1.id).stockPerWarehouse?.[vanWhId] || 0), 20);
      assert.equal(Number(afterReceive.products.find((p) => p.id === prod2.id).stockPerWarehouse?.[vanWhId] || 0), 10);
      // Attached cash moved from main drawer («الدرج») -> rep personal custody cashbox (cb-rep-${repId})
      assert.equal(Number(findMainDrawerCashbox(afterReceive).currentBalance || 0), drawerBalanceBefore - 500);
      const repCb = findRepPersonalCashbox(afterReceive, repId);
      assert.ok(repCb, 'Rep 1:1 personal custody cashbox must exist');
      assert.equal(Number(repCb.currentBalance || 0), 500);
      // Verify NO in-transit cashbox holds funds
      const inTransitCb = afterReceive.cashboxes.find((c) => c.id === 'cb-in-transit');
      assert.equal(Number(inTransitCb?.currentBalance || 0), 0);
    });

    // STEP 3: Record sales invoice, customer collection, custody expense, and sales return
    await step(`[${label}] 3. Record sales invoice, customer collection, custody expense, and sales return`, async () => {
      // 3a. Sales invoice (5x prod1 @ 60 = 300, credit so collection is distinct)
      const invRes = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: repToken,
        headers: { 'Idempotency-Key': `E2E-INV-${label.replace(/\W+/g, '')}-01` },
        body: {
          date: new Date().toISOString().slice(0, 10),
          customerId: customer.id,
          customerName: customer.name,
          warehouseId: vanWhId,
          warehouseName: vanWhRes.json.warehouse.name,
          paymentType: 'credit',
          paidAmount: 0,
          linkedRepTransferId: transferOrder.id,
          linkedRepTransferNumber: transferOrder.requestNumber,
          items: [
            {
              productId: prod1.id,
              productName: prod1.name,
              unit: prod1.baseUnit,
              unitFactor: 1,
              quantity: 5,
              unitPrice: 60,
              discount: 0,
              total: 300,
            },
          ],
          notes: 'فاتورة بيع مرتبطة بأمر التحويل E2E',
        },
      });
      assert.equal(invRes.status, 201, `sales invoice failed: ${JSON.stringify(invRes.json)}`);
      salesInvoice = invRes.json.invoice;

      // 3b. Custody customer collection (250) into rep custody
      const colRes = await req(baseUrl, 'POST', '/api/treasury/custody/collections', {
        token: repToken,
        headers: { 'Idempotency-Key': `E2E-COL-${label.replace(/\W+/g, '')}-01` },
        body: {
          representativeId: repId,
          customerId: customer.id,
          customerName: customer.name,
          amount: 250,
          paymentMethod: 'cash',
          date: new Date().toISOString().slice(0, 10),
          linkedRepTransferId: transferOrder.id,
          linkedRepTransferNumber: transferOrder.requestNumber,
          notes: 'تحصيل عميل مرتبط بأمر التحويل',
        },
      });
      assert.equal(colRes.status, 201, `collection failed: ${JSON.stringify(colRes.json)}`);

      // 3c. Custody expense (50) paid by rep
      const expRes = await req(baseUrl, 'POST', '/api/treasury/custody/expenses', {
        token: repToken,
        headers: { 'Idempotency-Key': `E2E-EXP-${label.replace(/\W+/g, '')}-01` },
        body: {
          representativeId: repId,
          category: 'وقود',
          amount: 50,
          description: 'مصروف بنزين سيارة المندوب',
          expenseDate: new Date().toISOString().slice(0, 10),
          linkedRepTransferId: transferOrder.id,
          linkedRepTransferNumber: transferOrder.requestNumber,
        },
      });
      assert.equal(expRes.status, 201, `expense failed: ${JSON.stringify(expRes.json)}`);

      // 3d. Sales return (1x prod1 @ 60 = 60, credit balance adjustment)
      const retRes = await req(baseUrl, 'POST', '/api/invoices/returns', {
        token: repToken,
        headers: { 'Idempotency-Key': `E2E-RET-${label.replace(/\W+/g, '')}-01` },
        body: {
          type: 'sales_return',
          date: new Date().toISOString().slice(0, 10),
          originalInvoiceId: salesInvoice.id,
          originalInvoiceNumber: salesInvoice.invoiceNumber,
          partyId: customer.id,
          partyName: customer.name,
          warehouseId: vanWhId,
          refundType: 'credit',
          reason: 'مرتجع اختبار E2E',
          linkedRepTransferId: transferOrder.id,
          linkedRepTransferNumber: transferOrder.requestNumber,
          items: [
            {
              productId: prod1.id,
              productName: prod1.name,
              unit: prod1.baseUnit,
              unitFactor: 1,
              quantity: 1,
              unitPrice: 60,
              total: 60,
            },
          ],
        },
      });
      assert.equal(retRes.status, 201, `return failed: ${JSON.stringify(retRes.json)}`);
      salesReturn = retRes.json.returnRecord || retRes.json.return;
    });

    // STEP 4: Pending operations summary & «إرسال جميع العمليات للإدارة»
    await step(`[${label}] 4. Aggregate pending operations & send ALL in one atomic batch with repCopyRetained=true`, async () => {
      const pendRes = await req(
        baseUrl,
        'GET',
        `/api/inventory/rep-settlements/pending-summary?representativeId=${encodeURIComponent(repId)}&transferOrderId=${encodeURIComponent(transferOrder.id)}`,
        { token: repToken }
      );
      assert.equal(pendRes.status, 200, `pending-summary failed: ${JSON.stringify(pendRes.json)}`);
      const sum = pendRes.json.summary;
      assert.ok(sum.counts.salesInvoices >= 1, `expected >=1 sales invoice, got ${sum.counts.salesInvoices}`);
      assert.ok(sum.counts.collections >= 1, `expected >=1 collection, got ${sum.counts.collections}`);
      assert.ok(sum.counts.expenses >= 1, `expected >=1 expense, got ${sum.counts.expenses}`);
      assert.ok(sum.counts.returns >= 1, `expected >=1 return, got ${sum.counts.returns}`);
      assert.ok(sum.remainingGoods.length >= 2, 'expected remaining van goods');

      // Send all operations
      const sendRes = await req(baseUrl, 'POST', '/api/inventory/rep-settlements/send-all', {
        token: repToken,
        headers: { 'Idempotency-Key': sendAllIdemKey },
        body: {
          representativeId: repId,
          transferOrderId: transferOrder.id,
          idempotencyKey: sendAllIdemKey,
          notes: 'إرسال كامل عمليات اليوم للإدارة',
        },
      });
      assert.equal(sendRes.status, 201, `send-all failed: ${JSON.stringify(sendRes.json)}`);
      assert.equal(sendRes.json.deduplicated, false);
      settlementBatch = sendRes.json.batch;
      assert.ok(settlementBatch.batchNumber?.startsWith('SET-'), `expected SET- prefix, got ${settlementBatch.batchNumber}`);
      assert.equal(settlementBatch.lifecycleStatus, 'sent');
      assert.equal(settlementBatch.repCopyRetained, true);

      // Subsequent pending-summary MUST exclude already-sent operations!
      const pendAfterRes = await req(
        baseUrl,
        'GET',
        `/api/inventory/rep-settlements/pending-summary?representativeId=${encodeURIComponent(repId)}&transferOrderId=${encodeURIComponent(transferOrder.id)}`,
        { token: repToken }
      );
      assert.equal(pendAfterRes.status, 200);
      assert.equal(pendAfterRes.json.summary.counts.salesInvoices, 0, 'sent sales invoice must not reappear');
      assert.equal(pendAfterRes.json.summary.counts.collections, 0, 'sent collection must not reappear');
      assert.equal(pendAfterRes.json.summary.counts.expenses, 0, 'sent expense must not reappear');
      assert.equal(pendAfterRes.json.summary.counts.returns, 0, 'sent return must not reappear');
    });

    // STEP 5: Admin receives & settles batch («استلام وتسوية»)
    let cashBeforeSettle = null;
    let settledAmount = 0;
    await step(`[${label}] 5. Admin receives & settles batch, moving cash directly to main drawer («الدرج») and linking all docs`, async () => {
      const beforeSettleSnap = await fetchBootstrap(baseUrl, adminToken);
      const repCbBeforeSettle = findRepPersonalCashbox(beforeSettleSnap, repId);
      const drawerBeforeSettle = findMainDrawerCashbox(beforeSettleSnap);
      cashBeforeSettle = {
        drawer: Number(drawerBeforeSettle.currentBalance || 0),
        repCb: Number(repCbBeforeSettle?.currentBalance || 0),
      };
      settledAmount = Math.max(0, Math.min(cashBeforeSettle.repCb, 750));

      // Rep MUST be forbidden from settling their own batch
      const repForbid = await req(baseUrl, 'POST', `/api/inventory/rep-settlements/${settlementBatch.id}/settle`, {
        token: repToken,
        body: { cashSettledAmount: settledAmount, targetCashboxId: drawerCb0.id },
      });
      assert.equal(repForbid.status, 403, 'rep must not self-settle batch');

      const settleRes = await req(baseUrl, 'POST', `/api/inventory/rep-settlements/${settlementBatch.id}/settle`, {
        token: adminToken,
        headers: { 'Idempotency-Key': settleIdemKey },
        body: {
          cashSettledAmount: settledAmount,
          targetCashboxId: drawerCb0.id,
          idempotencyKey: settleIdemKey,
          notes: 'استلام وتسوية نهائية من الإدارة',
        },
      });
      assert.equal(settleRes.status, 200, `settle failed: ${JSON.stringify(settleRes.json)}`);
      assert.equal(settleRes.json.deduplicated, false);
      assert.equal(settleRes.json.batch.lifecycleStatus, 'settled');
      assert.equal(settleRes.json.batch.repCopyRetained, false);
      assert.equal(Number(settleRes.json.cashSettledAmount), settledAmount);
    });

    // STEP 6: Verify cashbox balances («الدرج» + rep personal cashbox) & stock balances
    await step(`[${label}] 6. Verify exact cashbox balances & stock balances (zero double-collection, zero double-deduction)`, async () => {
      const finalSnap = await fetchBootstrap(baseUrl, adminToken);
      const drawerFinal = Number(findMainDrawerCashbox(finalSnap).currentBalance || 0);
      const repCbFinal = Number(findRepPersonalCashbox(finalSnap, repId)?.currentBalance || 0);
      assert.equal(drawerFinal, cashBeforeSettle.drawer + settledAmount, 'drawer must increase by settledAmount once');
      assert.equal(repCbFinal, cashBeforeSettle.repCb - settledAmount, 'rep personal cashbox must decrease by settledAmount once');

      // In-transit cashbox stays strictly at 0
      const inTransitCb = finalSnap.cashboxes.find((c) => c.id === 'cb-in-transit');
      assert.equal(Number(inTransitCb?.currentBalance || 0), 0);

      // Stock: prod1 main = mainP1Before - 20; van = 20 - 5 + 1 = 16
      const p1Final = finalSnap.products.find((p) => p.id === prod1.id);
      const p2Final = finalSnap.products.find((p) => p.id === prod2.id);
      assert.equal(Number(p1Final.stockPerWarehouse?.[mainWh.id] || 0), mainP1Before - 20);
      assert.equal(Number(p1Final.stockPerWarehouse?.[vanWhId] || 0), 16);
      assert.equal(Number(p2Final.stockPerWarehouse?.[mainWh.id] || 0), mainP2Before - 10);
      assert.equal(Number(p2Final.stockPerWarehouse?.[vanWhId] || 0), 10);
    });

    // STEP 7: Verify documents appear in transfer ledger & integrated report with filters
    await step(`[${label}] 7. Verify ledger and integrated report reflect all linked docs, lifecycle=settled, and filters`, async () => {
      const ledgerRes = await req(baseUrl, 'GET', `/api/inventory/rep-item-transfers/${transferOrder.id}/ledger`, {
        token: adminToken,
      });
      assert.equal(ledgerRes.status, 200, `ledger failed: ${JSON.stringify(ledgerRes.json)}`);
      const ledger = ledgerRes.json.ledger;
      assert.equal(ledger.transfer.lifecycleStatus, 'settled');
      assert.equal(ledger.transfer.goodsTransferInvoiceNumber, transferOrder.goodsTransferInvoiceNumber);
      assert.equal(ledger.transfer.financialVoucherNumber, transferOrder.financialVoucherNumber);
      assert.ok(ledger.invoices.length >= 1, 'ledger must show linked sales invoice');
      assert.ok(ledger.returns.length >= 1, 'ledger must show linked sales return');
      assert.ok(ledger.custodyExpenses.length >= 1, 'ledger must show linked custody expense');
      assert.ok(Array.isArray(ledger.financialTransactions), 'ledger must expose the financial transaction collection');
      assert.ok(
        ledger.financialTransactions.every((tx) => tx.linkedRepTransferId === transferOrder.id),
        'financial ledger must contain only transactions linked to the requested transfer'
      );

      const reportRes = await req(
        baseUrl,
        'GET',
        `/api/inventory/rep-item-transfers/report?representativeId=${encodeURIComponent(repId)}&lifecycleStatus=settled&search=${encodeURIComponent(transferOrder.goodsTransferInvoiceNumber)}`,
        { token: adminToken }
      );
      assert.equal(reportRes.status, 200, `report failed: ${JSON.stringify(reportRes.json)}`);
      assert.equal(reportRes.json.rows.length, 1);
      const row = reportRes.json.rows[0];
      assert.equal(row.lifecycleStatus, 'settled');
      assert.equal(Number(row.goodsTotalValue), 2400);
      assert.equal(Number(row.attachedCashAmount), 500);
      assert.ok(row.createdBy && row.receivedBy && row.settledBy);
    });

    // STEP 8: Retry send, receive & settle — zero duplication
    await step(`[${label}] 8. Retry transfer receive, send-all, and settle — strictly zero duplication`, async () => {
      // Retry transfer receive
      const rcvRetry = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${transferOrder.id}/status`, {
        token: repToken,
        body: { status: 'received' },
      });
      assert.ok(rcvRetry.status === 200 || rcvRetry.status === 400 || rcvRetry.status === 409);

      // Retry send-all with SAME idempotency key
      const sendRetrySameKey = await req(baseUrl, 'POST', '/api/inventory/rep-settlements/send-all', {
        token: repToken,
        headers: { 'Idempotency-Key': sendAllIdemKey },
        body: { representativeId: repId, transferOrderId: transferOrder.id, idempotencyKey: sendAllIdemKey },
      });
      assert.equal(sendRetrySameKey.status, 200);
      assert.equal(sendRetrySameKey.json.deduplicated, true);
      assert.equal(sendRetrySameKey.json.batch.id, settlementBatch.id);

      // Retry settle with SAME idempotency key
      const settleRetrySame = await req(baseUrl, 'POST', `/api/inventory/rep-settlements/${settlementBatch.id}/settle`, {
        token: adminToken,
        headers: { 'Idempotency-Key': settleIdemKey },
        body: { cashSettledAmount: settledAmount, targetCashboxId: drawerCb0.id, idempotencyKey: settleIdemKey },
      });
      assert.equal(settleRetrySame.status, 200);
      assert.equal(settleRetrySame.json.deduplicated, true);

      // Double-click settle with NEW key
      const settleRetryNewKey = await req(baseUrl, 'POST', `/api/inventory/rep-settlements/${settlementBatch.id}/settle`, {
        token: adminToken,
        headers: { 'Idempotency-Key': `E2E-SETTLE-DBL-${label.replace(/\W+/g, '')}` },
        body: { cashSettledAmount: settledAmount, targetCashboxId: drawerCb0.id },
      });
      assert.equal(settleRetryNewKey.status, 200);
      assert.equal(settleRetryNewKey.json.deduplicated, true);
    });

    // STEP 9: Simulate disconnect & retry after server commit (new small flow)
    await step(`[${label}] 9. Simulate disconnect/retry during send & settle with stable idempotency keys`, async () => {
      // Create one more expense so there is a new pending op to send
      const exp2 = await req(baseUrl, 'POST', '/api/treasury/custody/expenses', {
        token: repToken,
        body: {
          representativeId: repId,
          category: 'صيانة',
          amount: 25,
          description: 'مصروف بعد محاكاة انقطاع الاتصال',
          expenseDate: new Date().toISOString().slice(0, 10),
        },
      });
      assert.equal(exp2.status, 201);

      const retryKey = `E2E-DISC-SEND-${label.replace(/\W+/g, '')}`;
      const firstSend = await req(baseUrl, 'POST', '/api/inventory/rep-settlements/send-all', {
        token: repToken,
        headers: { 'Idempotency-Key': retryKey },
        body: { representativeId: repId, idempotencyKey: retryKey },
      });
      assert.equal(firstSend.status, 201);

      // Client pretends response was lost due to disconnect and replays identical request
      const replayedSend = await req(baseUrl, 'POST', '/api/inventory/rep-settlements/send-all', {
        token: repToken,
        headers: { 'Idempotency-Key': retryKey },
        body: { representativeId: repId, idempotencyKey: retryKey },
      });
      assert.equal(replayedSend.status, 200);
      assert.equal(replayedSend.json.deduplicated, true);
      assert.equal(replayedSend.json.batch.batchNumber, firstSend.json.batch.batchNumber);

      // Replay settle after simulated disconnect
      const settleRetryKey = `E2E-DISC-SETTLE-${label.replace(/\W+/g, '')}`;
      const s1 = await req(baseUrl, 'POST', `/api/inventory/rep-settlements/${firstSend.json.batch.id}/settle`, {
        token: adminToken,
        headers: { 'Idempotency-Key': settleRetryKey },
        body: { cashSettledAmount: 0, targetCashboxId: drawerCb0.id, idempotencyKey: settleRetryKey },
      });
      assert.equal(s1.status, 200);
      const s2 = await req(baseUrl, 'POST', `/api/inventory/rep-settlements/${firstSend.json.batch.id}/settle`, {
        token: adminToken,
        headers: { 'Idempotency-Key': settleRetryKey },
        body: { cashSettledAmount: 0, targetCashboxId: drawerCb0.id, idempotencyKey: settleRetryKey },
      });
      assert.equal(s2.status, 200);
      assert.equal(s2.json.deduplicated, true);

      const listRes = await req(baseUrl, 'GET', `/api/inventory/rep-settlements?representativeId=${encodeURIComponent(repId)}`, {
        token: adminToken,
      });
      assert.equal(listRes.status, 200);
      assert.equal(listRes.json.batches.length, 2, 'must have exactly 2 batches total (no duplicates)');

      // Final balance invariant check (unchanged by step 8 & step 9 zero-cash settle)
      const invSnap = await fetchBootstrap(baseUrl, adminToken);
      assert.equal(Number(findMainDrawerCashbox(invSnap).currentBalance || 0), cashBeforeSettle.drawer + settledAmount);
      assert.equal(Number(findRepPersonalCashbox(invSnap, repId)?.currentBalance || 0), cashBeforeSettle.repCb - settledAmount);
      assert.equal(Number(invSnap.products.find((p) => p.id === prod1.id).stockPerWarehouse?.[vanWhId] || 0), 16);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

await runSuite('JSON-LEDGER', false);
await runSuite('POSTGRES-PGMEM', true);

console.log(`\nALL TRANSFER ORDERS & SETTLEMENT 9-STEP E2E TESTS PASSED (${totalPassed}/18 checks).`);
