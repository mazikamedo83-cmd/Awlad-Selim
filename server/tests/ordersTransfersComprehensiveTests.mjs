import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_selim_comp_ot_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'comprehensive_orders_transfers_jwt_secret_2026_!#';

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema, getPool } = await import('../db/postgres.js');
const { resetPgModeCache, isPgMode } = await import('../db/stores/mode.js');
const { readJsonDatabase, writeJsonDatabase } = await import('../db/jsonLedger.js');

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
}

async function getOrderById(baseUrl, adminToken, orderId) {
  const res = await req(baseUrl, 'GET', `/api/orders/${orderId}`, { token: adminToken });
  return res;
}

async function getBootstrap(baseUrl, token) {
  const res = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token });
  assert.equal(res.status, 200);
  return res.json.data;
}

async function runSuite(label, isPg) {
  console.log(`\n=== ${label} ===`);
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    let adminToken = '';
    let staffSalesToken = '';
    let viewerToken = '';
    let rep1Token = '';
    let rep2Token = '';
    let customerToken = '';
    let rep1Id = '';
    let rep2Id = '';
    let wh1Id = '';
    let wh2Id = '';
    let cbMainId = '';
    let custId = '';
    let prodId = '';

    // Setup
    await test(`${label} | 0. Bootstrap users, warehouses, cashbox, customer, and product`, async () => {
      const boot = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
        body: {
          fullName: 'مدير عام النظام',
          username: 'comp_admin',
          password: 'AdminPass!2026',
          phone: '01010000001',
        },
      });
      assert.equal(boot.status, 201);
      adminToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'comp_admin', password: 'AdminPass!2026' },
        })
      ).json.accessToken;

      const w1 = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
        token: adminToken,
        body: { name: 'المخزن الرئيسي', code: 'WH-1', isDefault: true },
      });
      assert.equal(w1.status, 201);
      wh1Id = w1.json.warehouse.id;

      const w2 = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
        token: adminToken,
        body: { name: 'مخزن الفرع', code: 'WH-2', isDefault: false },
      });
      assert.equal(w2.status, 201);
      wh2Id = w2.json.warehouse.id;

      const cbRes = await req(baseUrl, 'POST', '/api/admin/cashboxes', {
        token: adminToken,
        body: { name: 'الخزينة الرئيسية', type: 'cash', openingBalance: 1000, isDefault: true },
      });
      assert.equal(cbRes.status, 201);
      cbMainId = cbRes.json.cashbox.id;

      await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'موظف مبيعات وتحويلات',
          username: 'comp_staff',
          password: 'StaffPass!2026',
          phone: '01010000002',
          role: 'accountant',
          permissions: {
            canView: true,
            canAdd: true,
            canEdit: true,
            canManageSales: true,
            canManageAccounts: true,
            canManageCashboxes: true,
            canManageInventory: true,
            canManageTransfers: true,
            canCreateStockTransfer: true,
            canSubmitStockTransfer: true,
            canApproveStockTransfer: true,
            canExecuteStockTransfer: true,
          },
        },
      });
      staffSalesToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'comp_staff', password: 'StaffPass!2026' },
        })
      ).json.accessToken;

      await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'مستخدم مشاهدة فقط',
          username: 'comp_viewer',
          password: 'ViewerPass!2026',
          phone: '01010000003',
          role: 'warehouse',
          permissions: { canView: true },
        },
      });
      viewerToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'comp_viewer', password: 'ViewerPass!2026' },
        })
      ).json.accessToken;

      await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'مندوب أول',
          username: 'comp_rep1',
          password: 'Rep1Pass!2026',
          phone: '01010000004',
          role: 'representative',
          permissions: { canView: true, canAdd: true, canManageSales: true, canManageTransfers: true },
        },
      });
      rep1Token = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'comp_rep1', password: 'Rep1Pass!2026' },
        })
      ).json.accessToken;

      await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'مندوب ثاني',
          username: 'comp_rep2',
          password: 'Rep2Pass!2026',
          phone: '01010000005',
          role: 'representative',
          permissions: { canView: true, canAdd: true, canManageSales: true, canManageTransfers: true },
        },
      });
      rep2Token = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'comp_rep2', password: 'Rep2Pass!2026' },
        })
      ).json.accessToken;

      const custRes = await req(baseUrl, 'POST', '/api/customers', {
        token: adminToken,
        body: {
          name: 'سوبر ماركت السلام',
          shopName: 'ماركت السلام',
          phone: '01010000010',
          address: 'شارع النيل',
          openingBalance: 0,
        },
      });
      assert.equal(custRes.status, 201);
      custId = custRes.json.customer.id;

      await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'عميل السلام',
          username: 'comp_cust',
          password: 'CustPass!2026',
          phone: '01010000010',
          role: 'customer',
          linkedCustomerId: custId,
          permissions: { canView: true },
        },
      });
      customerToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'comp_cust', password: 'CustPass!2026' },
        })
      ).json.accessToken;

      const prodRes = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'شاي أخضر فاخر',
          baseUnit: 'كرتونة',
          purchasePrice: 50,
          sellingPrice: 100,
          stockPerWarehouse: { [wh1Id]: 100, [wh2Id]: 0 },
        },
      });
      assert.equal(prodRes.status, 201);
      prodId = prodRes.json.product.id;

      const bootData = await getBootstrap(baseUrl, adminToken);
      rep1Id = bootData.representatives.find((r) => r.name === 'مندوب أول')?.id;
      rep2Id = bootData.representatives.find((r) => r.name === 'مندوب ثاني')?.id;
      assert.ok(rep1Id && rep2Id, 'Both reps must exist');
      const minOrdRes = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
        token: adminToken,
        body: { defaultMinOrderAmount: 0 },
      });
      assert.equal(minOrdRes.status, 200);
    });

    // Scenario 1: Full order lifecycle (create -> mobile -> review -> approve -> PATCH preparing -> rep_assigned -> out_for_delivery -> delivered -> partial collection -> uncollected check -> closed)
    await test(`${label} | 1. Full order lifecycle via POST & PATCH /stage, mobile visibility, partial/full collection`, async () => {
      const mobileOrderRes = await req(baseUrl, 'POST', '/api/orders', {
        token: customerToken,
        headers: { 'Idempotency-Key': 'ORD-MOB-001' },
        body: {
          customerId: custId,
          sourcePlatform: 'android',
          originDeviceId: 'AND-DEVICE-1',
          items: [{ productId: prodId, productName: 'شاي أخضر فاخر', unit: 'كرتونة', quantity: 2, unitPrice: 100 }],
          notes: 'طلب من الموبايل',
        },
      });
      assert.equal(mobileOrderRes.status, 201);
      const ord = mobileOrderRes.json.order;
      assert.equal(ord.status, 'pending');
      assert.equal(ord.totalAmount, 200);

      // Instant admin visibility
      const adminBoot = await getBootstrap(baseUrl, adminToken);
      assert.ok(adminBoot.customerItemOrders.some((o) => o.id === ord.id), 'Order immediately visible in admin bootstrap');

      // Review & approve
      const rev = await req(baseUrl, 'POST', `/api/orders/${ord.id}/review`, { token: staffSalesToken, body: { notes: 'جاري المراجعة' } });
      assert.equal(rev.status, 200);
      assert.equal(rev.json.order.status, 'under_review');

      const appv = await req(baseUrl, 'POST', `/api/orders/${ord.id}/approve`, { token: staffSalesToken, body: { notes: 'معتمد' } });
      assert.equal(appv.status, 200);
      assert.equal(appv.json.order.status, 'invoiced');
      assert.equal(appv.json.invoiceCreated, true);

      // PATCH preparing
      const prep = await req(baseUrl, 'PATCH', `/api/orders/${ord.id}/stage`, {
        token: staffSalesToken,
        headers: { 'Idempotency-Key': 'STG-PREP-1' },
        body: { status: 'preparing', notes: 'تم بدء التجهيز' },
      });
      assert.equal(prep.status, 200);
      assert.equal(prep.json.order.status, 'preparing');

      // Assign delivery rep via stage rep_assigned without rep fails 400 REP_REQUIRED
      const repMissing = await req(baseUrl, 'POST', `/api/orders/${ord.id}/stage`, {
        token: staffSalesToken,
        body: { status: 'rep_assigned' },
      });
      assert.equal(repMissing.status, 400);
      assert.equal(repMissing.json.code, 'REP_REQUIRED');

      const staffRepOverrideBlocked = await req(baseUrl, 'PATCH', `/api/orders/${ord.id}/stage`, {
        token: staffSalesToken,
        body: { status: 'rep_assigned', deliveryRepId: rep1Id },
      });
      assert.equal(staffRepOverrideBlocked.status, 403);
      assert.equal(staffRepOverrideBlocked.json.code, 'FORBIDDEN_ORDER_REP_OVERRIDE');

      const repAssigned = await req(baseUrl, 'PATCH', `/api/orders/${ord.id}/stage`, {
        token: adminToken,
        body: { status: 'rep_assigned', deliveryRepId: rep1Id, notes: 'إسناد للمندوب الأول' },
      });
      assert.equal(repAssigned.status, 200);
      assert.equal(repAssigned.json.order.status, 'rep_assigned');
      assert.equal(repAssigned.json.order.deliveryRepId, rep1Id);
      const assignedInvoice = await req(baseUrl, 'GET', `/api/invoices/${appv.json.invoice.id}`, { token: adminToken });
      assert.equal(assignedInvoice.status, 200);
      assert.equal(assignedInvoice.json.invoice.representativeId, rep1Id, 'The already-created sales invoice must be assigned to the delivery representative too.');
      const prepDelivery = await req(baseUrl, 'POST', `/api/orders/${ord.id}/stage`, {
        token: adminToken, body: { status: 'preparing' },
      });
      assert.equal(prepDelivery.status, 200);
      // Admin dispatches directly from preparing; the representative cannot start/dispatch delivery.
      const repDispatchBlocked = await req(baseUrl, 'POST', `/api/orders/${ord.id}/stage`, {
        token: rep1Token,
        body: { status: 'out_for_delivery', sourcePlatform: 'android' },
      });
      assert.equal(repDispatchBlocked.status, 403);
      assert.equal(repDispatchBlocked.json.code, 'FORBIDDEN_DISPATCH_BY_REP');
      const outRes = await req(baseUrl, 'POST', `/api/orders/${ord.id}/stage`, {
        token: adminToken,
        body: { status: 'out_for_delivery', deliveryNotes: 'تم خروج الطلب للتوصيل' },
      });
      assert.equal(outRes.status, 200);
      assert.equal(outRes.json.order.status, 'out_for_delivery');

      // Delivered by rep1
      const delRes = await req(baseUrl, 'POST', `/api/orders/${ord.id}/stage`, {
        token: rep1Token,
        body: { status: 'delivered', deliveryNotes: 'تم التسليم يداً بيد' },
      });
      assert.equal(delRes.status, 200);
      assert.equal(delRes.json.order.status, 'delivered');

      // Uncollected (collectedAmount=0) preserves remaining=200 & paymentStatus=unpaid
      const uncoll = await req(baseUrl, 'POST', `/api/orders/${ord.id}/stage`, {
        token: staffSalesToken,
        body: { status: 'collected', collectedAmount: 0, cashboxId: cbMainId, notes: 'تأجيل السداد' },
      });
      assert.equal(uncoll.status, 200);
      assert.equal(uncoll.json.order.remainingAmount, 200);
      assert.equal(uncoll.json.order.paymentStatus, 'unpaid');

      // Partial collection (50)
      const part = await req(baseUrl, 'POST', `/api/orders/${ord.id}/stage`, {
        token: staffSalesToken,
        headers: { 'Idempotency-Key': 'STG-PART-1' },
        body: { stage: 'collected', collectedAmount: 50, cashboxId: cbMainId, paymentMethod: 'cash' },
      });
      assert.equal(part.status, 200);
      assert.equal(part.json.order.collectedAmount, 50, 'Delivery collection on an already-created invoice must be reflected as invoice collection, not as a pre-invoice advance');
      assert.equal(part.json.order.remainingAmount, 150);
      assert.equal(part.json.order.paymentStatus, 'partial');

      // Close order
      const closeRes = await req(baseUrl, 'PATCH', `/api/orders/${ord.id}/stage`, {
        token: staffSalesToken,
        body: { status: 'closed' },
      });
      assert.equal(closeRes.status, 200);
      assert.equal(closeRes.json.order.status, 'closed');

      const afterBoot = await getBootstrap(baseUrl, adminToken);
      const cb = afterBoot.cashboxes.find((c) => c.id === cbMainId);
      assert.equal(cb.currentBalance, 50, 'New cashbox starts at zero and reflects only the 50 actually collected');
    });

    // Scenario 2: Windows & Android Arabic/English aliases parity
    await test(`${label} | 2. Windows & Android Arabic/English stage aliases and stage/status parity`, async () => {
      const ordRes = await req(baseUrl, 'POST', '/api/orders', {
        token: adminToken,
        body: { customerId: custId, items: [{ productId: prodId, quantity: 1, unitPrice: 100 }], sourcePlatform: 'windows' },
      });
      const ordId = ordRes.json.order.id;
      await req(baseUrl, 'POST', `/api/orders/${ordId}/approve`, { token: adminToken, body: {} });

      const r1 = await req(baseUrl, 'PATCH', `/api/orders/${ordId}/stage`, {
        token: adminToken,
        body: { stage: 'قيد التجهيز', sourcePlatform: 'windows' },
      });
      assert.equal(r1.status, 200);
      assert.equal(r1.json.order.status, 'preparing');

      const r2 = await req(baseUrl, 'POST', `/api/orders/${ordId}/stage`, {
        token: adminToken,
        body: { stage: 'out_for_delivery', deliveryRepId: rep2Id, sourcePlatform: 'android' },
      });
      assert.equal(r2.status, 200);
      assert.equal(r2.json.order.status, 'out_for_delivery');

      const r3 = await req(baseUrl, 'PATCH', `/api/orders/${ordId}/stage`, {
        token: adminToken,
        body: { status: 'تم التسليم' },
      });
      assert.equal(r3.status, 200);
      assert.equal(r3.json.order.status, 'delivered');

      const r4 = await req(baseUrl, 'POST', `/api/orders/${ordId}/stage`, {
        token: adminToken,
        body: { stage: 'مغلق' },
      });
      assert.equal(r4.status, 200);
      assert.equal(r4.json.order.status, 'closed');
    });

    // Scenario 3: Overpayment surplus added to customer credit balance (invoice-linked & un-invoiced) + 409 when already paid
    await test(`${label} | 3. Overpayment surplus credits customer balance cleanly without 500 and blocks duplicate payment on settled order/invoice`, async () => {
      const bootBefore = await getBootstrap(baseUrl, adminToken);
      const custBalBefore = bootBefore.customers.find((c) => c.id === custId).currentBalance;
      const cbBefore = bootBefore.cashboxes.find((c) => c.id === cbMainId).currentBalance;

      // Case A: Invoice-linked order (total=100, collect 140 => 100 to invoice + 40 surplus credit)
      const o1 = (
        await req(baseUrl, 'POST', '/api/orders', {
          token: adminToken,
          body: { customerId: custId, items: [{ productId: prodId, quantity: 1, unitPrice: 100 }] },
        })
      ).json.order;
      await req(baseUrl, 'POST', `/api/orders/${o1.id}/approve`, { token: adminToken, body: {} });
      const conv1 = await req(baseUrl, 'POST', `/api/orders/${o1.id}/convert-to-invoice`, {
        token: adminToken,
        body: { warehouseId: wh1Id, paidAtInvoice: 0, paymentType: 'credit' },
      });
      assert.equal(conv1.status, 201);
      const invId = conv1.json.invoice.id;

      // Advance stage from invoiced -> delivered -> collected (140 on 100 invoice)
      await req(baseUrl, 'POST', `/api/orders/${o1.id}/stage`, { token: adminToken, body: { status: 'out_for_delivery', deliveryRepId: rep1Id } });
      await req(baseUrl, 'POST', `/api/orders/${o1.id}/stage`, { token: adminToken, body: { status: 'delivered' } });
      const overRes = await req(baseUrl, 'POST', `/api/orders/${o1.id}/stage`, {
        token: adminToken,
        headers: { 'Idempotency-Key': 'OVERPAY-STAGE-1' },
        body: { status: 'collected', collectedAmount: 140, cashboxId: cbMainId, paymentMethod: 'cash' },
      });
      assert.equal(overRes.status, 200);
      assert.equal(overRes.json.overpaymentSurplus, 40);
      assert.equal(overRes.json.customerCreditAdded, 40);
      assert.equal(overRes.json.order.invoiceRemainingAmount, 0);

      // Re-paying already paid invoice -> 409 INVOICE_ALREADY_PAID
      const repayInv = await req(baseUrl, 'POST', `/api/invoices/${invId}/payments`, {
        token: adminToken,
        body: { amount: 10, cashboxId: cbMainId, paymentMethod: 'cash' },
      });
      assert.equal(repayInv.status, 409);
      assert.equal(repayInv.json.code, 'INVOICE_ALREADY_PAID');

      // Case B: Un-invoiced order advance payment overpayment (total=80, pay 110 => +30 surplus)
      const o2 = (
        await req(baseUrl, 'POST', '/api/orders', {
          token: adminToken,
          body: { customerId: custId, items: [{ productId: prodId, quantity: 0.8, unitPrice: 100 }] },
        })
      ).json.order;
      await req(baseUrl, 'POST', `/api/orders/${o2.id}/approve`, { token: adminToken, body: {} });
      const advOver = await req(baseUrl, 'POST', `/api/orders/${o2.id}/advance-payment`, {
        token: adminToken,
        headers: { 'Idempotency-Key': 'OVERPAY-ADV-1' },
        body: { amount: 110, cashboxId: cbMainId, paymentMethod: 'cash' },
      });
      assert.equal(advOver.status, 201);
      assert.equal(advOver.json.overpaymentSurplus, 30);
      assert.equal(advOver.json.customerCreditAdded, 30);
      assert.equal(advOver.json.order.remainingAmount, 0);

      const repayOrder = await req(baseUrl, 'POST', `/api/orders/${o2.id}/advance-payment`, {
        token: adminToken,
        body: { amount: 5, cashboxId: cbMainId },
      });
      assert.equal(repayOrder.status, 409);
      assert.equal(repayOrder.json.code, 'ORDER_ALREADY_PAID');

      const bootAfter = await getBootstrap(baseUrl, adminToken);
      const custBalAfter = bootAfter.customers.find((c) => c.id === custId).currentBalance;
      const cbAfter = bootAfter.cashboxes.find((c) => c.id === cbMainId).currentBalance;

      // Net customer balance before converting o2: +100 inv - 140 cash - 110 cash(80 advance + 30 surplus) = -150 delta
      assert.equal(Number((custBalAfter - custBalBefore).toFixed(2)), -150);
      assert.equal(Number((cbAfter - cbBefore).toFixed(2)), 250);

      // Converting o2 (80) consumes its 80 advance cleanly so net remaining customer credit becomes -(40 + 30) = -70
      const conv2 = await req(baseUrl, 'POST', `/api/orders/${o2.id}/convert-to-invoice`, {
        token: adminToken,
        body: { warehouseId: wh1Id, paidAtInvoice: 0, paymentType: 'credit' },
      });
      assert.equal(conv2.status, 201);
      assert.equal(conv2.json.invoice.remainingAmount, 0);
      const bootAfterConv2 = await getBootstrap(baseUrl, adminToken);
      const custBalFinal = bootAfterConv2.customers.find((c) => c.id === custId).currentBalance;
      assert.equal(Number((custBalFinal - custBalBefore).toFixed(2)), -70);

      const txNums = new Set(bootAfterConv2.financialTransactions.map((ft) => ft.transactionNumber));
      assert.equal(txNums.size, bootAfterConv2.financialTransactions.length, 'Every financial transaction number must be unique');
      assert.ok(
        bootAfterConv2.financialTransactions.some((ft) => ft.relatedDocType === 'customer_credit' && ft.amount === 40),
        'Surplus credit entry recorded cleanly'
      );
      assert.ok(
        bootAfterConv2.financialTransactions.some((ft) => ft.relatedDocType === 'customer_credit' && ft.amount === 30),
        'Advance overpayment surplus credit entry recorded cleanly'
      );
    });

    // Scenario 4: RBAC cancellation + accounting credited advances + conversion from preparing
    await test(`${label} | 4. Cancellation rules (customer pending vs staff preparing/approved + advance credited) & convert from preparing`, async () => {
      // Customer cancels own pending order
      const cOrd = (
        await req(baseUrl, 'POST', '/api/orders', {
          token: customerToken,
          body: { customerId: custId, items: [{ productId: prodId, quantity: 1, unitPrice: 100 }] },
        })
      ).json.order;
      const cCancel = await req(baseUrl, 'POST', `/api/orders/${cOrd.id}/cancel`, {
        token: customerToken,
        body: { reason: 'تراجع العميل' },
      });
      assert.equal(cCancel.status, 200);
      assert.equal(cCancel.json.order.status, 'cancelled');

      // Staff cancels order in preparing with active advance payment -> advance status becomes 'credited'
      const sOrd = (
        await req(baseUrl, 'POST', '/api/orders', {
          token: adminToken,
          body: { customerId: custId, items: [{ productId: prodId, quantity: 1, unitPrice: 100 }] },
        })
      ).json.order;
      await req(baseUrl, 'POST', `/api/orders/${sOrd.id}/approve`, { token: adminToken, body: {} });
      await req(baseUrl, 'POST', `/api/orders/${sOrd.id}/advance-payment`, {
        token: adminToken,
        body: { amount: 40, cashboxId: cbMainId },
      });
      await req(baseUrl, 'POST', `/api/orders/${sOrd.id}/stage`, { token: adminToken, body: { status: 'preparing' } });

      // Customer & rep cannot cancel approved/preparing order via /stage or /cancel
      const custForbiddenCancel = await req(baseUrl, 'POST', `/api/orders/${sOrd.id}/stage`, {
        token: customerToken,
        body: { status: 'cancelled' },
      });
      assert.equal(custForbiddenCancel.status, 403);
      const repForbiddenCancel = await req(baseUrl, 'POST', `/api/orders/${sOrd.id}/stage`, {
        token: rep1Token,
        body: { status: 'cancelled' },
      });
      assert.equal(repForbiddenCancel.status, 403);

      // Admin cancels preparing order via stage endpoint
      const admCancel = await req(baseUrl, 'POST', `/api/orders/${sOrd.id}/stage`, {
        token: adminToken,
        body: { status: 'cancelled', notes: 'إلغاء قبل الفوترة' },
      });
      assert.equal(admCancel.status, 200);
      assert.equal(admCancel.json.order.status, 'cancelled');

      const bootCheck = await getBootstrap(baseUrl, adminToken);
      const advRec = bootCheck.orderAdvancePayments.find((a) => a.orderId === sOrd.id);
      assert.equal(advRec.status, 'credited', 'Advance payment preserved as customer credit upon staff cancellation');

      // Order in 'preparing' can convert to invoice cleanly
      const pOrd = (
        await req(baseUrl, 'POST', '/api/orders', {
          token: adminToken,
          body: { customerId: custId, items: [{ productId: prodId, quantity: 1, unitPrice: 100 }] },
        })
      ).json.order;
      await req(baseUrl, 'POST', `/api/orders/${pOrd.id}/approve`, { token: adminToken, body: {} });
      await req(baseUrl, 'POST', `/api/orders/${pOrd.id}/stage`, { token: adminToken, body: { status: 'preparing' } });
      const convPrep = await req(baseUrl, 'POST', `/api/orders/${pOrd.id}/convert-to-invoice`, {
        token: adminToken,
        body: { warehouseId: wh1Id, paidAtInvoice: 100, cashboxId: cbMainId, paymentType: 'cash' },
      });
      assert.equal(convPrep.status, 201);
      assert.equal(convPrep.json.order.status, 'invoiced');

      // Invoiced order cannot be cancelled via /cancel or /stage
      const invCancel1 = await req(baseUrl, 'POST', `/api/orders/${pOrd.id}/cancel`, { token: adminToken, body: {} });
      assert.equal(invCancel1.status, 409);
      const invCancel2 = await req(baseUrl, 'POST', `/api/orders/${pOrd.id}/stage`, {
        token: adminToken,
        body: { status: 'cancelled' },
      });
      assert.equal(invCancel2.status, 409);
    });

    // Scenario 5 & 6: All transfer workflows, receipt discrepancy conservation, and Idempotency-Key deduplication
    await test(`${label} | 5 & 6. Direct transfer, multi-item stock transfer, rep financial & item transfers, receipt discrepancy & Idempotency-Key dedup`, async () => {
      const boot0 = await getBootstrap(baseUrl, adminToken);
      const prod0 = boot0.products.find((p) => p.id === prodId);
      const startTotal = Number(prod0.stockPerWarehouse[wh1Id] || 0) + Number(prod0.stockPerWarehouse[wh2Id] || 0);

      // 5a. Direct warehouse transfer with Idempotency-Key replay
      const dKey = 'DIRECT-TRF-IDEM-1';
      const d1 = await req(baseUrl, 'POST', '/api/inventory/transfer', {
        token: staffSalesToken,
        headers: { 'Idempotency-Key': dKey },
        body: { productId: prodId, fromWarehouseId: wh1Id, toWarehouseId: wh2Id, quantity: 5, notes: 'نقل مباشر' },
      });
      assert.equal(d1.status, 200);
      assert.equal(Boolean(d1.json.deduplicated), false);

      const d2 = await req(baseUrl, 'POST', '/api/inventory/transfer', {
        token: staffSalesToken,
        headers: { 'Idempotency-Key': dKey },
        body: { productId: prodId, fromWarehouseId: wh1Id, toWarehouseId: wh2Id, quantity: 5, notes: 'نقل مباشر' },
      });
      assert.equal(d2.status, 200);
      assert.equal(d2.json.deduplicated, true);

      // 5b. Multi-item stock-transfers lifecycle + Idempotency-Key replay on create/submit/approve/execute + 409 on double execute
      const stCreateKey = 'STR-CREATE-1';
      const st1 = await req(baseUrl, 'POST', '/api/stock-transfers', {
        token: staffSalesToken,
        headers: { 'Idempotency-Key': stCreateKey },
        body: {
          sourceWarehouseId: wh1Id,
          targetWarehouseId: wh2Id,
          items: [{ productId: prodId, requestedQty: 10 }],
          reason: 'تغذية مخزن الفرع',
        },
      });
      assert.equal(st1.status, 201);
      const stId = st1.json.transfer.id;

      const st1Dup = await req(baseUrl, 'POST', '/api/stock-transfers', {
        token: staffSalesToken,
        headers: { 'Idempotency-Key': stCreateKey },
        body: {
          sourceWarehouseId: wh1Id,
          targetWarehouseId: wh2Id,
          items: [{ productId: prodId, requestedQty: 10 }],
        },
      });
      assert.equal(st1Dup.status, 200);
      assert.equal(st1Dup.json.deduplicated, true);
      assert.equal(st1Dup.json.transfer.id, stId);

      assert.equal((await req(baseUrl, 'POST', `/api/stock-transfers/${stId}/submit`, { token: staffSalesToken, headers: { 'Idempotency-Key': 'STR-SUB-1' } })).status, 200);
      assert.equal((await req(baseUrl, 'POST', `/api/stock-transfers/${stId}/approve`, { token: adminToken, headers: { 'Idempotency-Key': 'STR-APP-1' }, body: {} })).status, 200);

      const stExec = await req(baseUrl, 'POST', `/api/stock-transfers/${stId}/execute`, {
        token: staffSalesToken,
        headers: { 'Idempotency-Key': 'STR-EXEC-1' },
      });
      assert.equal(stExec.status, 200);
      assert.equal(stExec.json.transfer.status, 'executed');

      const stExecReplay = await req(baseUrl, 'POST', `/api/stock-transfers/${stId}/execute`, {
        token: staffSalesToken,
        headers: { 'Idempotency-Key': 'STR-EXEC-1' },
      });
      assert.equal(stExecReplay.status, 200);
      assert.equal(stExecReplay.json.deduplicated, true);

      // Re-execute with DIFFERENT key -> 409 ALREADY_EXECUTED
      const stExecSecond = await req(baseUrl, 'POST', `/api/stock-transfers/${stId}/execute`, {
        token: staffSalesToken,
        headers: { 'Idempotency-Key': 'STR-EXEC-DIFFERENT' },
      });
      assert.equal(stExecSecond.status, 409);

      // 5c. Rep financial transfer sequence + idempotency
      const rtCreate = await req(baseUrl, 'POST', '/api/inventory/rep-transfers', {
        token: adminToken,
        headers: { 'Idempotency-Key': 'REP-FIN-1' },
        body: { direction: 'owner_to_rep', receiverId: rep1Id, amount: 200, cashboxId: cbMainId },
      });
      assert.equal(rtCreate.status, 201);
      assert.match(rtCreate.json.transfer.transferNumber, /^TRN-\d{4}-\d{5}$/);
      const rtConfirm = await req(baseUrl, 'POST', `/api/inventory/rep-transfers/${rtCreate.json.transfer.id}/confirm`, {
        token: rep1Token,
        headers: { 'Idempotency-Key': 'REP-FIN-CONF-1' },
        body: { note: 'استلام العهدة النقدية' },
      });
      assert.equal(rtConfirm.status, 200);

      // 5d. Rep custody dispatch with receipt discrepancy (send 10, receive 7 -> 7 in rep van, 3 returned to wh1)
      const ritCreate = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: adminToken,
        headers: { 'Idempotency-Key': 'RIT-DISP-1' },
        body: {
          representativeId: rep1Id,
          sourceWarehouseId: wh1Id,
          transferMode: 'custody_dispatch',
          autoDispatch: true,
          items: [{ productId: prodId, requestedQty: 10 }],
          notes: 'صرف عهدة 10 كراتين',
        },
      });
      assert.equal(ritCreate.status, 201);
      assert.match(ritCreate.json.request.requestNumber, /^RTR-\d{5}$/);
      const ritId = ritCreate.json.request.id;

      // Double execute blocked with 409 ALREADY_EXECUTED
      const doubleExecRit = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${ritId}/status`, {
        token: adminToken,
        body: { status: 'executed' },
      });
      assert.equal(doubleExecRit.status, 409);
      assert.equal(doubleExecRit.json.code, 'ALREADY_EXECUTED');

      // Invalid receivedQty > sentQty returns 400
      const badRecv = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${ritId}/status`, {
        token: rep1Token,
        body: { status: 'received', receivedItems: [{ productId: prodId, actualReceivedQty: 15 }] },
      });
      assert.equal(badRecv.status, 400);

      // Partial actual receipt: received 7 of 10 => discrepancy 3 restored to source warehouse
      const goodRecv = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${ritId}/status`, {
        token: rep1Token,
        headers: { 'Idempotency-Key': 'RIT-RECV-DISC-1' },
        body: { status: 'received', receivedItems: [{ productId: prodId, actualReceivedQty: 7 }], notes: 'استلمت 7 وناقص 3' },
      });
      assert.equal(goodRecv.status, 200);
      assert.equal(goodRecv.json.discrepancies.length, 1);
      assert.equal(goodRecv.json.discrepancies[0].discrepancyQty, 3);

      const bootAfterTrf = await getBootstrap(baseUrl, adminToken);
      const prodAfterTrf = bootAfterTrf.products.find((p) => p.id === prodId);
      const rep1Row = bootAfterTrf.representatives.find((r) => r.id === rep1Id);
      assert.equal(Number(prodAfterTrf.stockPerWarehouse[rep1Row.warehouseId] || 0), 7, 'Rep van received exactly 7');
      const totalAllWh = Object.values(prodAfterTrf.stockPerWarehouse).reduce((s, v) => s + Number(v || 0), 0);
      assert.equal(totalAllWh, startTotal, 'Total physical goods across all warehouses is strictly conserved');

      // Rep-to-rep transfer passing legacy synthetic VAN-* IDs -> auto-resolves real van warehouses cleanly (no 500 FK failure)
      const rep2RepTrf = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: adminToken,
        body: {
          representativeId: rep2Id,
          senderRepresentativeId: rep1Id,
          sourceWarehouseId: `VAN-${rep1Id}`,
          targetWarehouseId: `VAN-${rep2Id}`,
          transferMode: 'rep_to_rep',
          autoDispatch: true,
          items: [{ productId: prodId, requestedQty: 2 }],
        },
      });
      assert.equal(rep2RepTrf.status, 201);
      assert.ok(rep2RepTrf.json.request.targetWarehouseId && !rep2RepTrf.json.request.targetWarehouseId.startsWith('VAN-'));

      // Missing non-VAN warehouse in transfer mode returns 404 (never 500 FK crash)
      const missingWhRit = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: adminToken,
        body: {
          representativeId: rep1Id,
          sourceWarehouseId: 'WH-DOES-NOT-EXIST',
          targetWarehouseId: wh2Id,
          transferMode: 'transfer',
          items: [{ productId: prodId, requestedQty: 1 }],
        },
      });
      assert.equal(missingWhRit.status, 404);
    });

    // Scenario 7: Offline disconnect & /api/sync/push retry deduplication
    await test(`${label} | 7. Offline /api/sync/push for advance_order_stage, stock_transfer_create, stock_transfer_execute & transfer_stock with replay dedup`, async () => {
      const offOrd = (
        await req(baseUrl, 'POST', '/api/orders', {
          token: adminToken,
          body: { customerId: custId, items: [{ productId: prodId, quantity: 1, unitPrice: 100 }] },
        })
      ).json.order;
      await req(baseUrl, 'POST', `/api/orders/${offOrd.id}/approve`, { token: adminToken, body: {} });
      await req(baseUrl, 'POST', `/api/orders/${offOrd.id}/assign-rep`, { token: adminToken, body: { repId: rep1Id } });
      await req(baseUrl, 'POST', `/api/orders/${offOrd.id}/stage`, { token: adminToken, body: { status: 'preparing' } });
      const dispatched = await req(baseUrl, 'POST', `/api/orders/${offOrd.id}/stage`, { token: adminToken, body: { status: 'out_for_delivery' } });
      assert.equal(dispatched.status, 200);
      const repDispatchDenied = await req(baseUrl, 'POST', `/api/orders/${offOrd.id}/stage`, { token: rep1Token, body: { status: 'out_for_delivery' } });
      assert.equal(repDispatchDenied.status, 403);
      await req(baseUrl, 'POST', `/api/orders/${offOrd.id}/stage`, { token: rep1Token, body: { status: 'delivered' } });

      const cbBeforeSync = (await getBootstrap(baseUrl, adminToken)).cashboxes.find((c) => c.id === cbMainId).currentBalance;
      const wh2BeforeSync = Number((await getBootstrap(baseUrl, adminToken)).products.find((p) => p.id === prodId).stockPerWarehouse[wh2Id] || 0);

      const ops = [
        {
          operationId: 'SYNC-ORD-STAGE-1',
          operationType: 'advance_order_stage',
          entityType: 'order',
          entityId: offOrd.id,
          deviceId: 'WIN-OFFLINE-1',
          payload: { orderId: offOrd.id, status: 'collected', collectedAmount: 60, cashboxId: cbMainId, paymentMethod: 'cash' },
        },
        {
          operationId: 'SYNC-DIRECT-STK-1',
          operationType: 'transfer_stock',
          entityType: 'stock_transfer',
          entityId: prodId,
          deviceId: 'WIN-OFFLINE-1',
          payload: { productId: prodId, fromWarehouseId: wh1Id, toWarehouseId: wh2Id, quantity: 4, notes: 'مزامنة اوفلاين' },
        },
        {
          operationId: 'SYNC-STR-CRE-1',
          operationType: 'stock_transfer_create',
          entityType: 'stock_transfer_request',
          localId: 'LOC-STR-99',
          deviceId: 'AND-OFFLINE-1',
          payload: { sourceWarehouseId: wh1Id, targetWarehouseId: wh2Id, items: [{ productId: prodId, requestedQty: 3 }] },
        },
      ];

      // Technical /api/sync/push must block stock mutations (transfer_stock & stock_transfer_create)
      const blockedAuto = await req(baseUrl, 'POST', '/api/sync/push', { token: adminToken, body: { operations: ops } });
      assert.equal(blockedAuto.status, 200);
      assert.equal(
        blockedAuto.json.results.find((r) => r.operationId === 'SYNC-DIRECT-STK-1')?.code,
        'AUTO_TECHNICAL_SYNC_BLOCKED'
      );
      assert.equal(
        blockedAuto.json.results.find((r) => r.operationId === 'SYNC-STR-CRE-1')?.code,
        'AUTO_TECHNICAL_SYNC_BLOCKED'
      );

      // Manual /api/sync/send executes all 3 cleanly
      const push1 = await req(baseUrl, 'POST', '/api/sync/send', { token: adminToken, body: { operations: ops } });
      assert.equal(push1.status, 200);
      assert.equal(push1.json.results.filter((r) => r.status === 'synced').length, 3);

      // Replay identical batch via manual /api/sync/send -> all deduplicated, zero double cash/stock mutation
      const push2 = await req(baseUrl, 'POST', '/api/sync/send', { token: adminToken, body: { operations: ops } });
      assert.equal(push2.status, 200);
      assert.equal(push2.json.results.every((r) => r.status === 'synced' && r.deduplicated === true), true);

      const bootAfterSync = await getBootstrap(baseUrl, adminToken);
      const cbAfterSync = bootAfterSync.cashboxes.find((c) => c.id === cbMainId).currentBalance;
      const wh2AfterSync = Number(bootAfterSync.products.find((p) => p.id === prodId).stockPerWarehouse[wh2Id] || 0);
      assert.equal(Number((cbAfterSync - cbBeforeSync).toFixed(2)), 60);
      assert.equal(Number((wh2AfterSync - wh2BeforeSync).toFixed(3)), 4);
    });

    // Scenario 8, 9, 10: RBAC (401/403), 404, 409, and concurrent FOR UPDATE race safety
    await test(`${label} | 8, 9 & 10. RBAC 401/403, 404 missing records, 409 state conflicts, and concurrent payment race`, async () => {
      // 401 unauthenticated
      assert.equal((await req(baseUrl, 'POST', '/api/orders/ORD-ANY/stage', { body: { status: 'preparing' } })).status, 401);
      assert.equal((await req(baseUrl, 'POST', '/api/stock-transfers', { body: {} })).status, 401);

      // 403 viewer / customer / wrong rep
      const raceOrd = (
        await req(baseUrl, 'POST', '/api/orders', {
          token: adminToken,
          body: { customerId: custId, items: [{ productId: prodId, quantity: 1, unitPrice: 100 }] },
        })
      ).json.order;
      await req(baseUrl, 'POST', `/api/orders/${raceOrd.id}/approve`, { token: adminToken, body: {} });
      await req(baseUrl, 'POST', `/api/orders/${raceOrd.id}/stage`, { token: adminToken, body: { status: 'rep_assigned', deliveryRepId: rep1Id } });

      assert.equal((await req(baseUrl, 'POST', `/api/orders/${raceOrd.id}/stage`, { token: viewerToken, body: { status: 'preparing' } })).status, 403);
      assert.equal((await req(baseUrl, 'POST', `/api/orders/${raceOrd.id}/stage`, { token: customerToken, body: { status: 'preparing' } })).status, 403);
      assert.equal((await req(baseUrl, 'POST', `/api/orders/${raceOrd.id}/stage`, { token: rep2Token, body: { status: 'out_for_delivery' } })).status, 403);
      assert.equal((await req(baseUrl, 'POST', '/api/inventory/transfer', { token: viewerToken, body: { productId: prodId, fromWarehouseId: wh1Id, toWarehouseId: wh2Id, quantity: 1 } })).status, 403);

      // 404 missing records
      assert.equal((await req(baseUrl, 'POST', '/api/orders/ORD-NO-SUCH/stage', { token: adminToken, body: { status: 'preparing' } })).status, 404);
      assert.equal((await req(baseUrl, 'POST', `/api/orders/${raceOrd.id}/stage`, { token: adminToken, body: { status: 'rep_assigned', deliveryRepId: 'REP-MISSING' } })).status, 404);
      assert.equal((await req(baseUrl, 'POST', '/api/inventory/transfer', { token: adminToken, body: { productId: prodId, fromWarehouseId: wh1Id, toWarehouseId: 'WH-MISSING', quantity: 1 } })).status, 404);

      // 409 insufficient stock on direct transfer
      assert.equal((await req(baseUrl, 'POST', '/api/inventory/transfer', { token: adminToken, body: { productId: prodId, fromWarehouseId: wh1Id, toWarehouseId: wh2Id, quantity: 999999 } })).status, 409);

      // Concurrent advance payment race (different idempotency keys, full amount 100 fired concurrently)
      const [pA, pB] = await Promise.all([
        req(baseUrl, 'POST', `/api/orders/${raceOrd.id}/advance-payment`, {
          token: adminToken,
          headers: { 'Idempotency-Key': 'RACE-ADV-A' },
          body: { amount: 100, cashboxId: cbMainId },
        }),
        req(baseUrl, 'POST', `/api/orders/${raceOrd.id}/advance-payment`, {
          token: adminToken,
          headers: { 'Idempotency-Key': 'RACE-ADV-B' },
          body: { amount: 100, cashboxId: cbMainId },
        }),
      ]);
      const statuses = [pA.status, pB.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [201, 409], 'Concurrent full payment on same order lets exactly one succeed (201) and rejects second (409)');
    });

    // Scenario 11: Transaction rollback test on PG mode
    if (isPg) {
      await test(`${label} | 11. Simulated PG transaction failure rolls back order, cashbox & stock atomically`, async () => {
        const rbOrd = (
          await req(baseUrl, 'POST', '/api/orders', {
            token: adminToken,
            body: { customerId: custId, items: [{ productId: prodId, quantity: 1, unitPrice: 100 }] },
          })
        ).json.order;
        await req(baseUrl, 'POST', `/api/orders/${rbOrd.id}/approve`, { token: adminToken, body: {} });
        for (const status of ['preparing', 'out_for_delivery', 'delivered']) {
          const stageRes = await req(baseUrl, 'POST', `/api/orders/${rbOrd.id}/stage`, {
            token: adminToken,
            body: { status, ...(status === 'preparing' ? { deliveryRepId: rep1Id } : {}) },
          });
          assert.equal(stageRes.status, 200, `Expected rollback fixture stage ${status}: ${JSON.stringify(stageRes.json)}`);
        }

        const cbBeforeRb = (await getBootstrap(baseUrl, adminToken)).cashboxes.find((c) => c.id === cbMainId).currentBalance;

        // Intercept pool.connect temporarily to throw inside INSERT INTO financial_transactions
        const pool = getPool();
        const origConnect = pool.connect.bind(pool);
        pool.connect = async () => {
          const client = await origConnect();
          const origQuery = client.query.bind(client);
          client.query = async (sql, params) => {
            if (typeof sql === 'string' && sql.includes('INSERT INTO financial_transactions')) {
              throw new Error('SIMULATED_PG_MID_TX_CRASH');
            }
            return origQuery(sql, params);
          };
          return client;
        };

        const crashRes = await req(baseUrl, 'POST', `/api/orders/${rbOrd.id}/stage`, {
          token: adminToken,
          body: { status: 'collected', collectedAmount: 50, cashboxId: cbMainId },
        });
        pool.connect = origConnect;

        assert.equal(crashRes.status, 500);
        assert.equal(crashRes.json.code, 'INTERNAL_ERROR');
        assert.match(String(crashRes.json.errorRef || ''), /^ERR-/);
        assert.equal(crashRes.json.error.includes('SIMULATED_PG_MID_TX_CRASH'), false, 'Internal error message must stay redacted');

        const afterRb = await getBootstrap(baseUrl, adminToken);
        const ordCheck = afterRb.customerItemOrders.find((o) => o.id === rbOrd.id);
        const cbAfterRb = afterRb.cashboxes.find((c) => c.id === cbMainId).currentBalance;
        assert.equal(ordCheck.status, 'delivered', 'Order status rolled back cleanly');
        assert.equal(ordCheck.advancePaidAmount, 0, 'Order advancePaidAmount rolled back cleanly');
        assert.equal(cbAfterRb, cbBeforeRb, 'Cashbox balance rolled back cleanly');
      });
    }

    // Scenario 13: Hardened validation, duplicate-line aggregation, two-stage custody state machine, return filters & chained sync
    await test(`${label} | 13. Hardened validation, duplicate product lines, two-stage custody guards, return approval RBAC & chained sync`, async () => {
      // 13a. Invalid date & NaN qty return 400 (never 500)
      const badDateTr = await req(baseUrl, 'POST', '/api/stock-transfers', {
        token: adminToken,
        body: {
          sourceWarehouseId: wh1Id,
          targetWarehouseId: wh2Id,
          date: '2026-02-30',
          items: [{ productId: prodId, requestedQty: 1 }],
        },
      });
      assert.equal(badDateTr.status, 400);
      assert.equal(badDateTr.json.code, 'INVALID_DATE');

      const badQtyTr = await req(baseUrl, 'POST', '/api/stock-transfers', {
        token: adminToken,
        body: {
          sourceWarehouseId: wh1Id,
          targetWarehouseId: wh2Id,
          items: [{ productId: prodId, requestedQty: 'abc' }],
        },
      });
      assert.equal(badQtyTr.status, 400);
      assert.equal(badQtyTr.json.code, 'INVALID_QTY');

      // 13b. Multi-line duplicate productId stock transfer checks cumulative total and tracks balanceBefore -> balanceAfter
      const bootSnap = await getBootstrap(baseUrl, adminToken);
      const curWh1 = Number(bootSnap.products.find((p) => p.id === prodId).stockPerWarehouse[wh1Id] || 0);
      const overHalf = Math.ceil(curWh1 / 2) + 1;
      const dupOverTr = await req(baseUrl, 'POST', '/api/stock-transfers', {
        token: adminToken,
        body: {
          sourceWarehouseId: wh1Id,
          targetWarehouseId: wh2Id,
          items: [
            { productId: prodId, requestedQty: overHalf },
            { productId: prodId, requestedQty: overHalf },
          ],
        },
      });
      assert.equal(dupOverTr.status, 201);
      await req(baseUrl, 'POST', `/api/stock-transfers/${dupOverTr.json.transfer.id}/approve`, { token: adminToken, body: {} });
      const execDupOver = await req(baseUrl, 'POST', `/api/stock-transfers/${dupOverTr.json.transfer.id}/execute`, { token: adminToken });
      assert.equal(execDupOver.status, 409, 'Duplicate lines whose sum exceeds warehouse balance must fail with 409');

      // 13c. Create rep item transfer validation (missing rep -> 400 REP_REQUIRED, missing product -> 404 PRODUCT_NOT_FOUND)
      const missingRepRit = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: adminToken,
        body: {
          sourceWarehouseId: wh1Id,
          targetWarehouseId: wh2Id,
          transferMode: 'custody_dispatch',
          items: [{ productId: prodId, requestedQty: 1 }],
        },
      });
      assert.equal(missingRepRit.status, 400);
      assert.equal(missingRepRit.json.code, 'REP_REQUIRED');

      const missingProdRit = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: adminToken,
        body: {
          representativeId: rep1Id,
          sourceWarehouseId: wh1Id,
          transferMode: 'custody_dispatch',
          items: [{ productId: 'PRD-DOES-NOT-EXIST', requestedQty: 1 }],
        },
      });
      assert.equal(missingProdRit.status, 404);
      assert.equal(missingProdRit.json.code, 'PRODUCT_NOT_FOUND');

      // 13d. Two-stage custody dispatch state machine: block premature 'received' before 'executed' & test partial receipt statement accuracy
      const bootBefore = await getBootstrap(baseUrl, adminToken);
      const rep1BeforeObj = bootBefore.representatives.find((r) => r.id === rep1Id);
      const rep1VanBefore = Number(bootBefore.products.find((p) => p.id === prodId).stockPerWarehouse[rep1BeforeObj.warehouseId] || 0);

      const twoStageCreate = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: adminToken,
        body: {
          representativeId: rep1Id,
          sourceWarehouseId: wh1Id,
          transferMode: 'custody_dispatch',
          autoDispatch: false,
          items: [{ productId: prodId, requestedQty: 4 }],
        },
      });
      assert.equal(twoStageCreate.status, 201);
      const tsId = twoStageCreate.json.request.id;

      // Receiving while pending -> 409
      const recvPendingAdmin = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${tsId}/status`, {
        token: adminToken,
        body: { status: 'received' },
      });
      assert.equal(recvPendingAdmin.status, 409);

      // Approve with omitted approvedItems preserves items cleanly
      const appNoItems = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${tsId}/status`, {
        token: adminToken,
        body: { status: 'approved' },
      });
      assert.equal(appNoItems.status, 200);
      assert.equal(appNoItems.json.status, 'approved');
      const bootAfterAppNoItems = await getBootstrap(baseUrl, adminToken);
      const savedTs = bootAfterAppNoItems.repItemTransfers.find((r) => r.id === tsId);
      assert.equal(savedTs.items.length, 1);

      // Receiving while approved (before executed) -> 409
      const recvBeforeExec = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${tsId}/status`, {
        token: rep1Token,
        body: { status: 'received' },
      });
      assert.equal(recvBeforeExec.status, 409);

      // Execute then confirm partial receipt (3 of 4 received; 1 returned to wh1)
      const execTs = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${tsId}/status`, {
        token: adminToken,
        body: { status: 'executed' },
      });
      assert.equal(execTs.status, 200);
      const recvPartial = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${tsId}/status`, {
        token: rep1Token,
        body: { status: 'received', receivedItems: [{ productId: prodId, actualReceivedQty: 3 }] },
      });
      assert.equal(recvPartial.status, 200);

      // Custody statement receivedQty must reflect actual received qty (7 initial + 3 now - 2 sent to rep2 earlier = 8), matching vanPhysicalStockQty!
      const stmtRes = await req(baseUrl, 'GET', `/api/inventory/rep-custody/statement?repId=${rep1Id}`, { token: adminToken });
      assert.equal(stmtRes.status, 200);
      const stmtItem = stmtRes.json.statement.itemsSummary.find((x) => x.productId === prodId);
      assert.equal(stmtItem.receivedQty, stmtItem.vanPhysicalStockQty + stmtItem.deliveredToCustomersQty + stmtItem.returnedToWarehouseQty + stmtItem.approvedReductionsQty);
      assert.equal(stmtItem.vanPhysicalStockQty, rep1VanBefore + 3);

      // 13e. Rep custody return request + NaN guard + filter query + partial approval
      const retReqRes = await req(baseUrl, 'POST', '/api/inventory/rep-custody/return-requests', {
        token: rep1Token,
        body: {
          representativeId: rep1Id,
          targetWarehouseId: wh1Id,
          items: [{ productId: prodId, requestedQty: 2 }],
          notes: 'إرجاع جزئي للاختبار',
        },
      });
      assert.equal(retReqRes.status, 201);
      const rcrId = retReqRes.json.request.id;

      const listPending = await req(baseUrl, 'GET', `/api/inventory/rep-custody/return-requests?status=pending&representativeId=${rep1Id}`, {
        token: adminToken,
      });
      assert.equal(listPending.status, 200);
      assert.ok(listPending.json.requests.some((r) => r.id === rcrId));

      const badApprove = await req(baseUrl, 'POST', `/api/inventory/rep-custody/return-requests/${rcrId}/approve`, {
        token: adminToken,
        body: { items: [{ productId: prodId, actualReceivedQty: 'bad', approvedQty: 1 }] },
      });
      assert.equal(badApprove.status, 400);

      const goodApprove = await req(baseUrl, 'POST', `/api/inventory/rep-custody/return-requests/${rcrId}/approve`, {
        token: adminToken,
        body: { items: [{ productId: prodId, actualReceivedQty: 1, approvedQty: 1 }] },
      });
      assert.equal(goodApprove.status, 200);
      assert.equal(goodApprove.json.request.status, 'partially_approved');

      // 13f. Chained offline sync push: create -> submit -> approve -> execute in one batch using localId
      const bootBeforeChain = await getBootstrap(baseUrl, adminToken);
      const wh2BeforeChain = Number(bootBeforeChain.products.find((p) => p.id === prodId).stockPerWarehouse[wh2Id] || 0);
      const chainOps = [
        {
          operationId: 'CHAIN-STR-1',
          operationType: 'stock_transfer_create',
          entityType: 'stock_transfer_request',
          localId: 'LOC-CHAIN-STR-1',
          payload: { sourceWarehouseId: wh1Id, targetWarehouseId: wh2Id, items: [{ productId: prodId, requestedQty: 2 }] },
        },
        {
          operationId: 'CHAIN-STR-2',
          operationType: 'stock_transfer_submit',
          entityType: 'stock_transfer_request',
          payload: { transferId: 'LOC-CHAIN-STR-1' },
        },
        {
          operationId: 'CHAIN-STR-3',
          operationType: 'stock_transfer_approve',
          entityType: 'stock_transfer_request',
          payload: { transferId: 'LOC-CHAIN-STR-1' },
        },
        {
          operationId: 'CHAIN-STR-4',
          operationType: 'stock_transfer_execute',
          entityType: 'stock_transfer_request',
          payload: { transferId: 'LOC-CHAIN-STR-1' },
        },
      ];
      const chainBlocked = await req(baseUrl, 'POST', '/api/sync/push', {
        token: adminToken,
        body: { operations: chainOps },
      });
      assert.equal(chainBlocked.status, 200);
      assert.equal(
        chainBlocked.json.results.every((r) => r.status === 'failed' && r.code === 'AUTO_TECHNICAL_SYNC_BLOCKED'),
        true,
        'All 4 chained stock transfer ops must be blocked on technical /api/sync/push'
      );

      const chainRes = await req(baseUrl, 'POST', '/api/sync/send', {
        token: adminToken,
        body: { operations: chainOps },
      });
      assert.equal(chainRes.status, 200);
      assert.equal(chainRes.json.results.every((r) => r.status === 'synced'), true, 'All 4 chained manual transfer ops should sync');
      const bootAfterChain = await getBootstrap(baseUrl, adminToken);
      const wh2AfterChain = Number(bootAfterChain.products.find((p) => p.id === prodId).stockPerWarehouse[wh2Id] || 0);
      assert.equal(wh2AfterChain, wh2BeforeChain + 2);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function testLegacyPgUpgrade() {
  console.log('\n=== Scenario 12: Legacy Pre-v20 PG Schema Upgrade ===');
  await test('Legacy PG DB without v20 columns & sequences upgrades non-destructively', async () => {
    const legacyPool = createPgMemPool();
    // Create bare legacy tables missing idempotency_key on stock_transfer_requests and received_qty/discrepancy_qty on rep_item_transfer_items,
    // while keeping standard schema tables present via schema.sql minus v20 parts — easiest: init fresh pool, drop those columns & sequences, seed rows, then re-run initializeSchema!
    setInjectedPool(legacyPool);
    resetPgModeCache();
    let init1 = await initializeSchema();
    assert.equal(init1.success, true);

    await legacyPool.query(`INSERT INTO warehouses (id, code, name, is_default) VALUES ('W1', 'W1', 'W1', true), ('W2', 'W2', 'W2', false) ON CONFLICT (id) DO NOTHING`);
    await legacyPool.query(`INSERT INTO stock_transfer_requests (id, transfer_number, source_warehouse_id, source_warehouse_name, target_warehouse_id, target_warehouse_name, status, date, created_by) VALUES ('LEG-STR-1', 'STR-LEG-1', 'W1', 'W1', 'W2', 'W2', 'draft', '2026-01-01', 'النظام')`);
    await legacyPool.query(`ALTER TABLE stock_transfer_requests DROP COLUMN IF EXISTS idempotency_key`);
    await legacyPool.query(`ALTER TABLE rep_item_transfer_items DROP COLUMN IF EXISTS received_qty`);
    await legacyPool.query(`ALTER TABLE rep_item_transfer_items DROP COLUMN IF EXISTS discrepancy_qty`);
    await legacyPool.query(`ALTER TABLE order_advance_payments DROP CONSTRAINT IF EXISTS order_advance_payments_status_check`);
    await legacyPool.query(`ALTER TABLE order_advance_payments ADD CONSTRAINT order_advance_payments_status_check CHECK (status IN ('active', 'applied', 'refunded'))`);

    const init2 = await initializeSchema();
    assert.equal(init2.success, true, `Re-running initializeSchema failed: ${init2.error}`);

    const colsRes = await legacyPool.query(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`);
    const hasCol = (t, c) => colsRes.rows.some((r) => r.table_name === t && r.column_name === c);
    assert.equal(hasCol('stock_transfer_requests', 'idempotency_key'), true);
    assert.equal(hasCol('rep_item_transfer_items', 'received_qty'), true);
    assert.equal(hasCol('rep_item_transfer_items', 'discrepancy_qty'), true);
    assert.equal(hasCol('rep_custody_return_requests', 'request_number'), true);
    assert.equal(hasCol('stock_movements', 'balance_before'), true);

    const mig09c = await legacyPool.query(`SELECT status FROM schema_migrations WHERE migration_name = '09c_v25_transfer_schema_hardening'`);
    assert.equal(mig09c.rows[0]?.status, 'applied', '09c_v25_transfer_schema_hardening must be recorded as applied');

    const preserved = await legacyPool.query(`SELECT id, transfer_number FROM stock_transfer_requests WHERE id = 'LEG-STR-1'`);
    assert.equal(preserved.rows.length, 1);
    assert.equal(preserved.rows[0].transfer_number, 'STR-LEG-1');

    // Verify order_advance_payments accepts 'credited' and customer_item_orders accepts all stage values after initializeSchema
    await legacyPool.query(`INSERT INTO cashboxes (id, name, type, current_balance, is_default) VALUES ('CB-CHK', 'خزينة اختبار', 'cash', 0, true) ON CONFLICT (id) DO NOTHING`);
    await legacyPool.query(`INSERT INTO customers (id, code, name, phone) VALUES ('C-CHK', 'C-CHK', 'عميل اختبار', '01000000999') ON CONFLICT (id) DO NOTHING`);
    await legacyPool.query(
      `INSERT INTO customer_item_orders (id, request_number, customer_id, customer_name, total_amount, advance_paid_amount, remaining_amount, status)
       VALUES ('ORD-CHK-1', 'COR-CHK-1', 'C-CHK', 'عميل اختبار', 100, 50, 50, 'preparing')`
    );
    await legacyPool.query(
      `INSERT INTO order_advance_payments (id, payment_number, order_id, customer_id, cashbox_id, cashbox_name, amount, date, status, created_by)
       VALUES ('OAD-CHK-1', 'ADV-CHK-1', 'ORD-CHK-1', 'C-CHK', 'CB-CHK', 'خزينة اختبار', 50, '2026-01-01', 'credited', 'النظام')`
    );

    const seqTest = await legacyPool.query(`SELECT nextval('seq_fin_tx_no') AS f, nextval('seq_rep_transfer_no') AS rt, nextval('seq_rep_item_transfer_no') AS rit, nextval('seq_customer_order_no') AS co, nextval('seq_rep_custody_return_req_no') AS rcr`);
    assert.ok(Number(seqTest.rows[0].f) >= 1);
    assert.ok(Number(seqTest.rows[0].rt) >= 1);
    assert.ok(Number(seqTest.rows[0].rit) >= 1);
    assert.ok(Number(seqTest.rows[0].co) >= 1);
    assert.ok(Number(seqTest.rows[0].rcr) >= 1);
  });
}

try {
  // Run JSON Ledger Suite
  setInjectedPool(null);
  resetPgModeCache();
  assert.equal(await isPgMode(), false);
  await runSuite('JSON-LEDGER', false);

  // Run Strict Postgres (pg-mem) Suite
  const pgMem = createPgMemPool();
  setInjectedPool(pgMem);
  resetPgModeCache();
  const initPg = await initializeSchema();
  assert.equal(initPg.success, true, `PG initializeSchema failed: ${initPg.error}`);
  assert.equal(await isPgMode(), true);
  await runSuite('POSTGRES-PGMEM', true);

  // Legacy upgrade test
  await testLegacyPgUpgrade();

  console.log(`\nALL COMPREHENSIVE ORDERS & TRANSFERS TESTS PASSED: ${passed}`);
} finally {
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
