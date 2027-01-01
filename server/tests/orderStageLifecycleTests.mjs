import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_selim_order_stage_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'order_stage_lifecycle_jwt_secret_key_for_awlad_selim_2026';

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema, getPool } = await import('../db/postgres.js');
const { resetPgModeCache, isPgMode } = await import('../db/stores/mode.js');
const { withJsonTransaction, readJsonDatabase } = await import('../db/jsonLedger.js');
const { errorMiddleware } = await import('../middleware/auth.js');
const { canRepAccessCustomerByRoute } = await import('../db/stores/routesStore.js');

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

await test('Representative order access denies customers assigned to orphaned routes when no routes exist', () => {
  const inactiveScope = { active: false, allowedRouteIds: new Set() };
  assert.equal(
    canRepAccessCustomerByRoute({ salesRouteId: 'legacy-orphan-route', status: 'active' }, inactiveScope),
    false
  );
  assert.equal(
    canRepAccessCustomerByRoute({ salesRouteId: null, status: 'active' }, inactiveScope),
    true
  );
  const activeScope = { active: true, allowedRouteIds: new Set(['route-rep-a']) };
  assert.equal(
    canRepAccessCustomerByRoute({ salesRouteId: 'route-rep-a', accountStatus: 'active' }, activeScope),
    true
  );
  assert.equal(
    canRepAccessCustomerByRoute({ salesRouteId: 'route-rep-b', accountStatus: 'active' }, activeScope),
    false
  );
  assert.equal(
    canRepAccessCustomerByRoute({ salesRouteId: 'route-rep-a', accountStatus: 'pending_activation' }, activeScope),
    false
  );
  const ordersStoreSource = fs.readFileSync(
    path.join(process.cwd(), 'server/db/stores/ordersStore.js'),
    'utf8'
  );
  assert.ok(ordersStoreSource.includes('canRepAccessCustomerByRoute'));
  const cancelOrderStart = ordersStoreSource.indexOf('export async function cancelOwnPendingOrder');
  const cancelOrderEnd = ordersStoreSource.indexOf('export async function reviewCustomerOrder', cancelOrderStart);
  const cancelOrderSource = ordersStoreSource.slice(cancelOrderStart, cancelOrderEnd);
  assert.ok(cancelOrderSource.includes("actor.role === 'representative'"));
  assert.ok(cancelOrderSource.includes('FORBIDDEN_REP_ORDER_CANCEL'), 'Representatives must never cancel customer orders');
  const pgRouteHelperStart = ordersStoreSource.indexOf('async function assertRepCustomerRouteAccessPgTx');
  const pgRouteHelperEnd = ordersStoreSource.indexOf('function assertRepCustomerRouteAccessJsonTx', pgRouteHelperStart);
  const pgRouteHelperSource = ordersStoreSource.slice(pgRouteHelperStart, pgRouteHelperEnd);
  assert.ok(pgRouteHelperSource.includes('client.query(\'SELECT id, representative_id, status FROM sales_routes\')'));
  assert.ok(
    !pgRouteHelperSource.includes('getRepRouteScope'),
    'Transactional route checks must not acquire another pool connection'
  );
  const createOrderStart = ordersStoreSource.indexOf('export async function createCustomerOrder');
  const createOrderEnd = ordersStoreSource.indexOf('export async function updateOwnPendingOrder', createOrderStart);
  const createOrderSource = ordersStoreSource.slice(createOrderStart, createOrderEnd);
  assert.ok(createOrderSource.includes('FORBIDDEN_CUSTOMER_ROUTE'), 'Representative order creation must enforce route ownership');
  assert.ok(createOrderSource.includes('IDEMPOTENCY_KEY_CONFLICT'), 'Idempotency replay must be scoped to the original actor and customer');
  assert.ok(createOrderSource.includes('existingOrder.user_id !== actor.id'));
  assert.ok(createOrderSource.includes('existing.userId !== actor.id'));
  assert.ok(
    ordersStoreSource.includes('assertRepCustomerRouteAccessPgTx') &&
      ordersStoreSource.includes('assertRepCustomerRouteAccessJsonTx'),
    'Representative edits and cancellations must enforce route scope in both storage modes'
  );
  const advancePaymentStart = ordersStoreSource.indexOf('export async function recordOrderAdvancePaymentPgTx');
  const advancePaymentEnd = ordersStoreSource.indexOf('export function recordOrderAdvancePaymentJsonTx', advancePaymentStart);
  assert.ok(
    ordersStoreSource.slice(advancePaymentStart, advancePaymentEnd).includes('assertRepCustomerRouteAccessPgTx'),
    'Representative advance payments must enforce route scope in PostgreSQL'
  );
  assert.ok(
    ordersStoreSource.slice(advancePaymentStart, advancePaymentEnd).includes('a.created_by_user_id !== actor?.id'),
    'PostgreSQL advance-payment idempotency replays must be scoped to their creator'
  );
  const advancePaymentJsonStart = ordersStoreSource.indexOf('export function recordOrderAdvancePaymentJsonTx');
  const advancePaymentJsonEnd = ordersStoreSource.indexOf('export async function recordOrderAdvancePayment(', advancePaymentJsonStart);
  assert.ok(
    ordersStoreSource.slice(advancePaymentJsonStart, advancePaymentJsonEnd).includes('assertRepCustomerRouteAccessJsonTx'),
    'Representative advance payments must enforce route scope in JSON'
  );
  assert.ok(
    ordersStoreSource.slice(advancePaymentJsonStart, advancePaymentJsonEnd).includes('dupAdv.createdByUserId !== actor?.id'),
    'JSON advance-payment idempotency replays must be scoped to their creator'
  );
  const advanceStageStart = ordersStoreSource.indexOf('export async function advanceOrderStage');
  const advanceStageSource = ordersStoreSource.slice(advanceStageStart);
  assert.ok(
    advanceStageSource.includes('assertRepCustomerRouteAccessPgTx') &&
      advanceStageSource.includes('assertRepCustomerRouteAccessJsonTx'),
    'Representative stage changes and collections must enforce route scope in both storage modes'
  );
  assert.ok(
    ordersStoreSource.includes('async function notifyCustomerOrderDeliveryStage') &&
      (advanceStageSource.match(/await notifyCustomerOrderDeliveryStage\(out\.order, targetStage\)/g) || []).length === 2,
    'PostgreSQL and JSON stage transitions must notify customers after successful delivery-state changes'
  );
  assert.ok(
    ordersStoreSource.includes('order_out_for_delivery') &&
      ordersStoreSource.includes('order_delivered') &&
      ordersStoreSource.includes('order_delivery_failed'),
    'Customer notifications must cover dispatch, delivery, and failed delivery without exposing representative details'
  );
  assert.ok(
    ordersStoreSource.includes('orderAlertsEnabled') &&
      ordersStoreSource.includes('notification_preferences') &&
      ordersStoreSource.includes('customerUserId || (order.requesterType'),
    'Customer delivery notifications must honor the customer account preference and resolve the customer account rather than a representative actor'
  );
  assert.ok(
    ordersStoreSource.includes("customer_id IN (SELECT id FROM customers WHERE sales_route_id IS NULL OR sales_route_id = '')") &&
      !ordersStoreSource.includes("BTRIM(sales_route_id)"),
    'PostgreSQL representative order lists must exclude customers assigned to orphaned routes'
  );
  assert.ok(
    ordersStoreSource.includes("account_status = 'active'") && ordersStoreSource.includes('SELECT sales_route_id, account_status FROM customers'),
    'PostgreSQL route checks must use the customer activation status field'
  );
  assert.doesNotMatch(
    ordersStoreSource,
    /if\s*\(\s*(?:scope|routeScope)\.active\s*\)/,
    'Order details and delivery updates must not bypass the inactive-scope rule'
  );
});


await test('Customer order approval automatically creates a retryable credit invoice and delivery collection stays in rep custody', () => {
  const routeSource = fs.readFileSync(path.join(process.cwd(), 'server/routes/orders.js'), 'utf8');
  const invoiceSource = fs.readFileSync(path.join(process.cwd(), 'server/db/stores/invoicesStore.js'), 'utf8');
  const ordersStoreSource = fs.readFileSync(path.join(process.cwd(), 'server/db/stores/ordersStore.js'), 'utf8');
  const stageSource = ordersStoreSource;
  const deliveryUiSource = fs.readFileSync(path.join(process.cwd(), 'src/components/modules/orders/CustomerRepOrdersView.tsx'), 'utf8');
  assert.ok(routeSource.includes("currentOrder.status === 'approved'"), 'Approved orders must be retryable after an invoice creation failure');
  assert.ok(routeSource.includes("paymentType: 'credit'") && routeSource.includes("paidAtInvoice: 0"), 'Automatic COD invoices must not post fictitious cash');
  assert.ok(routeSource.includes('convertOrderToInvoice('), 'Approval must invoke the normal sales invoice converter');
  assert.ok(routeSource.includes('delivery-confirm-${orderId}'), 'Legacy delivery collection retries must have a stable fallback key');
  assert.ok(deliveryUiSource.includes('idempotencyKey: collectIdempotencyKey') && deliveryUiSource.includes('setCollectIdempotencyKey(`delivery-${selectedOrder.id}-'), 'Each delivery collection modal must retain its own retry key while allowing a later payment attempt');
  assert.ok(stageSource.includes("paymentMethod !== 'cash'") && stageSource.includes('DELIVERY_CASH_ONLY'), 'Delivery collection must be cash-only');
  assert.ok(ordersStoreSource.includes('COLLECTION_EXCEEDS_REMAINING'), 'Concurrent delivery collections must reject any amount above the locked outstanding balance');
  assert.ok(stageSource.includes('overpaymentSurplus') && stageSource.includes('customerCreditAdded'), 'Any genuine cash overpayment must be posted as customer credit, never silently discarded');
  assert.ok(invoiceSource.includes('ensureRepCustodyCashboxPg') && invoiceSource.includes('ensureRepCustodyCashboxJson'), 'Representative collections must post to their own custody cashbox in PostgreSQL and JSON test mode');
  assert.ok(invoiceSource.includes('collectionLocation = actor?.role === \'representative\' ? \'rep\' : \'branch\''), 'Representative collection location must remain explicitly tagged');
});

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

async function runOrderStageSuite(label) {
  console.log(`\n=== ${label} ===`);
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    let adminToken = '';
    let rep1Token = '';
    let rep2Token = '';
    let viewerToken = '';
    let customerToken = '';
    let rep1Id = '';
    let rep2Id = '';
    let whMainId = '';
    let cbMainId = '';
    let custId = '';
    let prodId = '';

    const targetOrderId = 'ORD-MX3S3CPH-FA4351';
    const siblingOrderId = 'ORD-SIBLING-KEEP-1';

    await test(`${label} | 1. Setup accounts, warehouse, cashbox, customer & product`, async () => {
      const bootAdmin = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
        body: {
          fullName: 'مدير النظام للاختبار',
          username: 'stage_admin',
          password: 'StageAdminPassword!99',
          phone: '01090001001',
        },
      });
      assert.equal(bootAdmin.status, 201);

      adminToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'stage_admin', password: 'StageAdminPassword!99' },
        })
      ).json.accessToken;

      const whRes = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
        token: adminToken,
        body: { name: 'المستودع الرئيسي', code: 'WH-STG', isDefault: true },
      });
      assert.equal(whRes.status, 201);
      whMainId = whRes.json.warehouse.id;

      const cbRes = await req(baseUrl, 'POST', '/api/admin/cashboxes', {
        token: adminToken,
        body: { name: 'الخزينة الرئيسية', type: 'cash', openingBalance: 1000, isDefault: true },
      });
      assert.equal(cbRes.status, 201);
      cbMainId = cbRes.json.cashbox.id;

      await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'مندوب أول',
          username: 'stage_rep_1',
          password: 'RepPassword!11',
          phone: '01091111111',
          role: 'representative',
          permissions: { canView: true, canAdd: true, canManageSales: true },
        },
      });
      rep1Token = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'stage_rep_1', password: 'RepPassword!11' },
        })
      ).json.accessToken;

      await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'مندوب ثاني',
          username: 'stage_rep_2',
          password: 'RepPassword!22',
          phone: '01092222222',
          role: 'representative',
          permissions: { canView: true, canAdd: true, canManageSales: true },
        },
      });
      rep2Token = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'stage_rep_2', password: 'RepPassword!22' },
        })
      ).json.accessToken;

      const viewerUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'مستخدم مشاهدة فقط',
          username: 'stage_viewer',
          password: 'ViewerPassword!33',
          phone: '01093333333',
          role: 'sales',
          permissions: { canView: true, canAdd: false, canEdit: false, canManageSales: false, canManageAccounts: false, canApprove: false },
        },
      });
      assert.equal(viewerUserRes.status, 201);
      viewerToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'stage_viewer', password: 'ViewerPassword!33' },
        })
      ).json.accessToken;

      const bootData = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      rep1Id = bootData.representatives.find((r) => r.phone === '01091111111').id;
      rep2Id = bootData.representatives.find((r) => r.phone === '01092222222').id;

      const custRes = await req(baseUrl, 'POST', '/api/customers', {
        token: adminToken,
        body: { code: 'CUST-STG-1', name: 'سوبر ماركت النور', phone: '01094444444', address: 'القاهرة', openingBalance: 0, allowedRepIds: [rep1Id] },
      });
      assert.equal(custRes.status, 201);
      custId = custRes.json.customer.id;

      const custUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'حساب عميل النور',
          username: 'stage_cust_1',
          password: 'CustomerPassword!44',
          phone: '01094444444',
          role: 'customer',
          linkedEntityType: 'customer',
          linkedEntityId: custId,
        },
      });
      assert.equal(custUserRes.status, 201);
      customerToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'stage_cust_1', password: 'CustomerPassword!44' },
        })
      ).json.accessToken;

      const prodRes = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'مكرونة اختبار 400 جم',
          code: 'PRD-STG-1',
          category: 'مكرونة',
          baseUnit: 'كرتونة',
          purchasePrice: 80,
          sellingPrice: 100,
          stockPerWarehouse: { [whMainId]: 50 },
        },
      });
      assert.equal(prodRes.status, 201);
      prodId = prodRes.json.product.id;
    });

    await test(`${label} | 2. Seed target order ORD-MX3S3CPH-FA4351 (under_review) & sibling order and read via GET`, async () => {
      const now = new Date().toISOString();
      if (await isPgMode()) {
        const pool = getPool();
        await pool.query(
          `INSERT INTO customer_item_orders (id, request_number, customer_id, customer_name, customer_phone, total_amount, advance_paid_amount, remaining_amount, status, delivery_rep_id, delivery_rep_name, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,0,$6,'under_review',$7,$8,$9,$9)`,
          [targetOrderId, 'COR-90001', custId, 'سوبر ماركت النور', '01094444444', 300, rep1Id, 'مندوب أول', now]
        );
        await pool.query(
          `INSERT INTO customer_item_order_items (id, order_id, product_id, product_code, product_name, unit, unit_factor, quantity, reference_unit_price)
           VALUES ($1,$2,$3,'PRD-STG-1','مكرونة اختبار 400 جم','كرتونة',1,3,100)`,
          ['OITM-STG-1', targetOrderId, prodId]
        );
        await pool.query(
          `INSERT INTO customer_item_orders (id, request_number, customer_id, customer_name, customer_phone, total_amount, advance_paid_amount, remaining_amount, status, delivery_rep_id, delivery_rep_name, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,0,$6,'pending',$7,$8,$9,$9)`,
          [siblingOrderId, 'COR-90002', custId, 'سوبر ماركت النور', '01094444444', 200, rep2Id, 'مندوب ثاني', now]
        );
      } else {
        await withJsonTransaction((db) => {
          db.customerItemOrders.push({
            id: targetOrderId,
            requestNumber: 'COR-90001',
            customerId: custId,
            customerName: 'سوبر ماركت النور',
            customerPhone: '01094444444',
            totalAmount: 300,
            advancePaidAmount: 0,
            remainingAmount: 300,
            status: 'under_review',
            deliveryRepId: rep1Id,
            deliveryRepName: 'مندوب أول',
            items: [{ productId: prodId, productName: 'مكرونة اختبار 400 جم', unit: 'كرتونة', unitFactor: 1, quantity: 3, unitPrice: 100 }],
            statusHistory: [],
            createdAt: now,
            updatedAt: now,
          });
          db.customerItemOrders.push({
            id: siblingOrderId,
            requestNumber: 'COR-90002',
            customerId: custId,
            customerName: 'سوبر ماركت النور',
            customerPhone: '01094444444',
            totalAmount: 200,
            advancePaidAmount: 0,
            remainingAmount: 200,
            status: 'pending',
            deliveryRepId: rep2Id,
            deliveryRepName: 'مندوب ثاني',
            items: [{ productId: prodId, productName: 'مكرونة اختبار 400 جم', unit: 'كرتونة', unitFactor: 1, quantity: 2, unitPrice: 100 }],
            statusHistory: [],
            createdAt: now,
            updatedAt: now,
          });
        });
      }

      const readRes = await req(baseUrl, 'GET', `/api/orders/${targetOrderId}`, { token: adminToken });
      assert.equal(readRes.status, 200);
      assert.equal(readRes.json.order.id, targetOrderId);
      assert.equal(readRes.json.order.status, 'under_review');
    });

    await test(`${label} | 3. Error handling: 404 missing order, 400 invalid stage/amount/body, 403 unauthorized roles/ownership, 409 invalid jump`, async () => {
      // Missing order -> 404 (never 500)
      const missingRes = await req(baseUrl, 'POST', '/api/orders/ORD-DOES-NOT-EXIST-999/stage', {
        token: adminToken,
        body: { stage: 'preparing' },
      });
      assert.equal(missingRes.status, 404);
      assert.equal(missingRes.json?.code, 'ORDER_NOT_FOUND');

      // Invalid stage -> 400
      const badStageRes = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'nonexistent_stage' },
      });
      assert.equal(badStageRes.status, 400);
      assert.equal(badStageRes.json?.code, 'INVALID_ORDER_STAGE');

      // Non-object body (array) -> 400
      const badBodyRes = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: adminToken,
        body: ['invalid_array_body'],
      });
      assert.equal(badBodyRes.status, 400);
      assert.equal(badBodyRes.json?.code, 'INVALID_REQUEST_BODY');

      // Invalid negative / NaN collectedAmount -> 400
      const negAmtRes = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'preparing', collectedAmount: -25 },
      });
      assert.equal(negAmtRes.status, 400);
      assert.equal(negAmtRes.json?.code, 'INVALID_AMOUNT');

      const nanAmtRes = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'preparing', collectedAmount: 'not-a-number' },
      });
      assert.equal(nanAmtRes.status, 400);
      assert.equal(nanAmtRes.json?.code, 'INVALID_AMOUNT');

      // Customer -> 403
      const custForbidden = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: customerToken,
        body: { stage: 'preparing' },
      });
      assert.equal(custForbidden.status, 403);

      // Viewer staff without permissions -> 403
      const viewerForbidden = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: viewerToken,
        body: { stage: 'preparing' },
      });
      assert.equal(viewerForbidden.status, 403);

      // Rep cannot set stage to preparing -> 403
      const repPrepForbidden = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: rep1Token,
        body: { stage: 'preparing' },
      });
      assert.equal(repPrepForbidden.status, 403);
      assert.equal(repPrepForbidden.json?.code, 'FORBIDDEN_STAGE_BY_REP');

      // Invalid jump under_review -> delivered -> 409
      const badJump = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'delivered' },
      });
      assert.equal(badJump.status, 409);
      assert.equal(badJump.json?.code, 'INVALID_ORDER_TRANSITION');
    });

    await test(`${label} | 4. Full lifecycle transitions on ORD-MX3S3CPH-FA4351, zero unintended invoices/stock/custody mutations, idempotency & audit logs`, async () => {
      const bootBefore = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      const invoicesBefore = bootBefore.invoices.length;
      const stockBefore = Number(bootBefore.products.find((p) => p.id === prodId).stockPerWarehouse[whMainId]);
      const cashboxBefore = Number(bootBefore.cashboxes.find((c) => c.id === cbMainId).currentBalance);

      // 1) under_review -> preparing (regression test: previously failed with 409 because only 'reviewed' existed)
      const stPrep = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'preparing', notes: 'بدء تجهيز الطلب' },
      });
      assert.equal(stPrep.status, 200);
      assert.equal(stPrep.json.order.status, 'preparing');
      // Verify unrelated rep2 cannot advance rep1's order -> 403
      const rep2Forbidden = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: rep2Token,
        body: { stage: 'out_for_delivery' },
      });
      assert.equal(rep2Forbidden.status, 403);
      assert.equal(rep2Forbidden.json?.code, 'FORBIDDEN_ORDER_ACCESS');

      // 2) Admin confirms preparation and dispatches directly to out_for_delivery.
      const stOut = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'out_for_delivery' },
      });
      assert.equal(stOut.status, 200);
      assert.equal(stOut.json.order.status, 'out_for_delivery');

      // 3) out_for_delivery -> delivered
      const stDeliv = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: rep1Token,
        body: { stage: 'delivered' },
      });
      assert.equal(stDeliv.status, 200);
      assert.equal(stDeliv.json.order.status, 'delivered');
      assert.ok(stDeliv.json.order.deliveredAt, 'deliveredAt timestamp must be set');

      // 4) delivered -> collected (partial payment 100) with Idempotency-Key + duplicate replay
      const idemKey = `STG-COL-PART-${Date.now()}`;
      const stCol1 = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: adminToken,
        headers: { 'Idempotency-Key': idemKey },
        body: { stage: 'collected', collectedAmount: 100, cashboxId: cbMainId },
      });
      assert.equal(stCol1.status, 200);
      assert.equal(stCol1.json.order.status, 'collected');
      assert.equal(Number(stCol1.json.order.collectedAmount), 100);

      const stColReplay = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: adminToken,
        headers: { 'Idempotency-Key': idemKey },
        body: { stage: 'collected', collectedAmount: 100, cashboxId: cbMainId },
      });
      assert.equal(stColReplay.status, 200);
      assert.equal(stColReplay.json.deduplicated, true);

      // 5) collected -> collected (second partial payment 50)
      const stCol2 = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'collected', collectedAmount: 50, cashboxId: cbMainId },
      });
      assert.equal(stCol2.status, 200);
      assert.equal(stCol2.json.order.status, 'collected');
      assert.equal(Number(stCol2.json.order.collectedAmount), 150);

      // 6) collected -> closed
      const stClosed = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'closed', notes: 'إغلاق الطلب بعد التحصيل' },
      });
      assert.equal(stClosed.status, 200);
      assert.equal(stClosed.json.order.status, 'closed');

      // 7) Verify closed -> preparing blocked with 409
      const closedMutate = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'preparing' },
      });
      assert.equal(closedMutate.status, 409);
      assert.equal(closedMutate.json?.code, 'INVALID_ORDER_TRANSITION');

      // Verify persistence across fresh GET (reload simulation)
      const reloaded = await req(baseUrl, 'GET', `/api/orders/${targetOrderId}`, { token: adminToken });
      assert.equal(reloaded.status, 200);
      assert.equal(reloaded.json.order.status, 'closed');
      assert.equal(Number(reloaded.json.order.collectedAmount), 150);
      assert.equal(reloaded.json.order.statusHistory.length, 6, 'The new lifecycle skips the legacy ready_for_delivery stage');

      // Verify accounting/inventory isolation & zero unintended mutations
      const bootAfter = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(bootAfter.invoices.length, invoicesBefore, 'Stage transitions must NOT auto-create sales invoices');
      assert.equal(
        Number(bootAfter.products.find((p) => p.id === prodId).stockPerWarehouse[whMainId]),
        stockBefore,
        'Stage transitions must NOT mutate warehouse stock'
      );
      assert.equal(
        Number((bootAfter.cashboxes.find((c) => c.id === cbMainId).currentBalance - cashboxBefore).toFixed(2)),
        150,
        'Cashbox must increase by exact non-duplicated collected amount (150)'
      );
      if (!await isPgMode()) {
        const rawDb = readJsonDatabase();
        const advForOrder = (rawDb.orderAdvancePayments || []).filter((a) => a.orderId === targetOrderId);
        assert.equal(advForOrder.length, 2, 'Exactly 2 non-duplicated advance collection records expected');
        assert.equal((rawDb.repCustodyOperations || []).length, 0, 'Stage transitions must NOT touch rep goods custody');
      }

      // Verify sibling order was completely untouched
      const siblingAfter = await req(baseUrl, 'GET', `/api/orders/${siblingOrderId}`, { token: adminToken });
      assert.equal(siblingAfter.status, 200);
      assert.equal(siblingAfter.json.order.status, 'pending');
      assert.equal(Number(siblingAfter.json.order.collectedAmount), 0);

      // Verify audit logs contain old stage, new stage, user & timestamp
      const auditRes = await req(baseUrl, 'GET', `/api/admin/audit-logs?limit=40`, { token: adminToken });
      assert.equal(auditRes.status, 200);
      const stageAudits = (auditRes.json.logs || []).filter((l) => l.recordId === targetOrderId);
      assert.ok(stageAudits.length >= 6, 'All non-deduplicated stage transitions must be logged in audit_logs');
      const prepAudit = stageAudits.find((l) => l.newValues?.status === 'preparing');
      assert.ok(prepAudit, 'Audit log must include newValues.status=preparing');
      assert.equal(prepAudit.oldValues?.status, 'under_review', 'Audit log must include oldValues.status');
      assert.ok(prepAudit.userName && prepAudit.timestamp, 'Audit log must record actor userName and timestamp');
    });

    await test(`${label} | 5. Linked invoice stage flow: invoiced->closed stays 409, missing actor fullName safe, concurrent collection race safe`, async () => {
      const ordRes = await req(baseUrl, 'POST', '/api/orders', {
        token: adminToken,
        body: {
          customerId: custId,
          representativeId: rep1Id,
          deliveryRepId: rep1Id,
          items: [{ productId: prodId, unit: 'كرتونة', quantity: 2 }],
        },
      });
      assert.equal(ordRes.status, 201);
      const ord2Id = ordRes.json.order.id;

      const appRes = await req(baseUrl, 'POST', `/api/orders/${ord2Id}/approve`, { token: adminToken, body: { deliveryRepId: rep1Id } });
      assert.equal(appRes.status, 200);

      const convRes = await req(baseUrl, 'POST', `/api/orders/${ord2Id}/convert-to-invoice`, {
        token: adminToken,
        body: { warehouseId: whMainId, cashboxId: cbMainId, status: 'confirmed', paymentType: 'credit', paidAmount: 0 },
      });
      assert.equal(convRes.status, 201);
      const invTotal = Number(convRes.json.invoice.grandTotal);
      assert.equal(invTotal, 200);

      // invoiced -> closed must return 409 INVALID_ORDER_TRANSITION
      const invToClosed = await req(baseUrl, 'POST', `/api/orders/${ord2Id}/stage`, {
        token: adminToken,
        body: { stage: 'closed' },
      });
      assert.equal(invToClosed.status, 409);
      assert.equal(invToClosed.json?.code, 'INVALID_ORDER_TRANSITION');

      // Follow the enforced preparation and delivery lifecycle before the concurrent collection attempt.
      for (const stage of ['preparing', 'out_for_delivery', 'delivered']) {
        const stageRes = await req(baseUrl, 'POST', `/api/orders/${ord2Id}/stage`, {
          token: adminToken,
          body: { stage },
        });
        assert.equal(stageRes.status, 200, `Expected ${stage} transition to succeed: ${JSON.stringify(stageRes.json)}`);
      }

      // Concurrent collection race for full invoice total -> 1 succeeds, 1 rejects cleanly (no 500)
      const [r1, r2] = await Promise.all([
        req(baseUrl, 'POST', `/api/orders/${ord2Id}/stage`, {
          token: adminToken,
          body: { stage: 'collected', collectedAmount: invTotal, cashboxId: cbMainId },
        }),
        req(baseUrl, 'POST', `/api/orders/${ord2Id}/stage`, {
          token: adminToken,
          body: { stage: 'collected', collectedAmount: invTotal, cashboxId: cbMainId },
        }),
      ]);
      const okCount = [r1.status, r2.status].filter((s) => s === 200).length;
      const rejCount = [r1.status, r2.status].filter((s) => s === 400 || s === 409).length;
      assert.equal(okCount, 1);
      assert.equal(rejCount, 1);
      assert.ok(r1.status !== 500 && r2.status !== 500, 'Concurrent double-click must never produce 500');
    });

    await test(`${label} | 6. Error middleware never leaks raw SQL/table details on 500`, async () => {
      let capturedStatus = 0;
      let capturedBody = null;
      const mockReq = { method: 'POST', originalUrl: `/api/orders/${targetOrderId}/stage` };
      const mockRes = {
        status(code) {
          capturedStatus = code;
          return this;
        },
        json(payload) {
          capturedBody = payload;
          return this;
        },
      };
      const fakeDbCrash = Object.assign(new Error('column "nonexistent_col" of relation "customer_item_orders" does not exist'), {
        code: '42703',
      });
      errorMiddleware(fakeDbCrash, mockReq, mockRes, () => {});
      assert.equal(capturedStatus, 500);
      assert.equal(capturedBody?.code, 'INTERNAL_ERROR');
      assert.equal(capturedBody?.error, 'حدث خطأ داخلي في الخادم');
      assert.ok(!String(capturedBody?.error).includes('customer_item_orders'), '500 response must not leak DB table names');

      // PG datetime format (22007) -> 400 INVALID_INPUT (never 500)
      errorMiddleware(Object.assign(new Error('invalid input syntax for type date'), { code: '22007' }), mockReq, mockRes, () => {});
      assert.equal(capturedStatus, 400);
      assert.equal(capturedBody?.code, 'INVALID_INPUT');

      // PG lock conflict (55P03) -> 409 CONCURRENT_CONFLICT (never 500)
      errorMiddleware(Object.assign(new Error('could not obtain lock'), { code: '55P03' }), mockReq, mockRes, () => {});
      assert.equal(capturedStatus, 409);
      assert.equal(capturedBody?.code, 'CONCURRENT_CONFLICT');
    });

    await test(`${label} | 7. Malformed JSON, invalid date/paymentMethod/orderId/notes, and canApprove collection RBAC never return 500`, async () => {
      // Malformed JSON -> 400 INVALID_JSON (never 500)
      const rawBadJson = await fetch(`${baseUrl}/api/orders/${siblingOrderId}/stage`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: '{"stage": "preparing",',
      });
      const badJsonBody = await rawBadJson.json();
      assert.equal(rawBadJson.status, 400);
      assert.equal(badJsonBody?.code, 'INVALID_JSON');

      // Oversized orderId -> 400 INVALID_ORDER_ID
      const longIdRes = await req(baseUrl, 'POST', `/api/orders/${'ORD-'.padEnd(70, 'X')}/stage`, {
        token: adminToken,
        body: { stage: 'preparing' },
      });
      assert.equal(longIdRes.status, 400);
      assert.equal(longIdRes.json?.code, 'INVALID_ORDER_ID');

      // canApprove-only user cannot collect money via /stage -> 403 FORBIDDEN_PAYMENT_COLLECTION
      const approverRes = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'مراجع طلبات فقط',
          username: 'stage_approver_only',
          password: 'ApproverPassword!55',
          phone: '01095555555',
          role: 'sales',
          permissions: { canView: true, canApprove: true, canManageSales: false, canManageAccounts: false, canManageCashboxes: false },
        },
      });
      assert.equal(approverRes.status, 201);
      const approverToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'stage_approver_only', password: 'ApproverPassword!55' },
        })
      ).json.accessToken;

      const approverCollectBlocked = await req(baseUrl, 'POST', `/api/orders/${siblingOrderId}/stage`, {
        token: approverToken,
        body: { stage: 'preparing', collectedAmount: 50, cashboxId: cbMainId },
      });
      assert.equal(approverCollectBlocked.status, 403);
      assert.equal(approverCollectBlocked.json?.code, 'FORBIDDEN_PAYMENT_COLLECTION');

      // Non-string notes / idempotencyKey -> 400
      const badNotes = await req(baseUrl, 'POST', `/api/orders/${siblingOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'preparing', notes: { bad: true } },
      });
      assert.equal(badNotes.status, 400);
      assert.equal(badNotes.json?.code, 'INVALID_NOTES');

      const badIdem = await req(baseUrl, 'POST', `/api/orders/${siblingOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'preparing', idempotencyKey: ['bad'] },
      });
      assert.equal(badIdem.status, 400);
      assert.equal(badIdem.json?.code, 'INVALID_IDEMPOTENCY_KEY');

      // Advance sibling order cleanly through Arabic stages: قيد المراجعة -> معتمد -> جاري التجهيز -> خرج مع المندوب -> تم التسليم
      const arReview = await req(baseUrl, 'POST', `/api/orders/${siblingOrderId}/stage`, {
        token: approverToken,
        body: { stage: 'قيد المراجعة' },
      });
      assert.equal(arReview.status, 200);
      assert.equal(arReview.json.order.status, 'under_review');

      const arApprove = await req(baseUrl, 'POST', `/api/orders/${siblingOrderId}/stage`, {
        token: approverToken,
        body: { stage: 'معتمد' },
      });
      assert.equal(arApprove.status, 200);
      assert.equal(arApprove.json.order.status, 'approved');

      const arPrep = await req(baseUrl, 'POST', `/api/orders/${siblingOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'جاري التجهيز' },
      });
      assert.equal(arPrep.status, 200);
      assert.equal(arPrep.json.order.status, 'preparing');

      const arOut = await req(baseUrl, 'POST', `/api/orders/${siblingOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'خرج مع المندوب' },
      });
      assert.equal(arOut.status, 200);
      assert.equal(arOut.json.order.status, 'out_for_delivery');

      const arDeliv = await req(baseUrl, 'POST', `/api/orders/${siblingOrderId}/stage`, {
        token: rep2Token,
        body: { stage: 'تم التسليم' },
      });
      assert.equal(arDeliv.status, 200);
      assert.equal(arDeliv.json.order.status, 'delivered');

      // Contradictory لم يتم التحصيل with positive collectedAmount -> 400
      const badUncollected = await req(baseUrl, 'POST', `/api/orders/${siblingOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'لم يتم التحصيل', collectedAmount: 25, cashboxId: cbMainId },
      });
      assert.equal(badUncollected.status, 400);
      assert.equal(badUncollected.json?.code, 'INVALID_AMOUNT');

      // Valid لم يتم التحصيل with 0 amount -> 200 (keeps delivered status & logs note without payment)
      const okUncollected = await req(baseUrl, 'POST', `/api/orders/${siblingOrderId}/stage`, {
        token: rep2Token,
        body: { stage: 'لم يتم التحصيل', notes: 'العميل طلب التأجيل لغد' },
      });
      assert.equal(okUncollected.status, 200);
      assert.equal(okUncollected.json.order.status, 'delivered');

      // Invalid date on collection -> 400 INVALID_DATE (never PG 22007 -> 500)
      const badDate = await req(baseUrl, 'POST', `/api/orders/${siblingOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'تحصيل جزئي', collectedAmount: 50, cashboxId: cbMainId, date: '2026-02-31' },
      });
      assert.equal(badDate.status, 400);
      assert.equal(badDate.json?.code, 'INVALID_DATE');

      // Invalid paymentMethod -> 400 INVALID_PAYMENT_METHOD (never PG 22001 -> 500)
      const badMethod = await req(baseUrl, 'POST', `/api/orders/${siblingOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'تحصيل جزئي', collectedAmount: 50, cashboxId: cbMainId, paymentMethod: 'crypto_wallet_invalid_method_too_long' },
      });
      assert.equal(badMethod.status, 400);
      assert.equal(badMethod.json?.code, 'INVALID_PAYMENT_METHOD');

      // Valid تحصيل جزئي (partial collection) -> 200 collected
      const okPartial = await req(baseUrl, 'POST', `/api/orders/${siblingOrderId}/stage`, {
        token: adminToken,
        body: { stage: 'تحصيل جزئي', collectedAmount: 80, cashboxId: cbMainId, paymentMethod: 'نقدي', date: '2026-11-30' },
      });
      assert.equal(okPartial.status, 200);
      assert.equal(okPartial.json.order.status, 'collected');
      assert.equal(Number(okPartial.json.order.collectedAmount), 80);
      assert.equal(okPartial.json.order.paymentStatus, 'partial');
    });

    await test(`${label} | 8. Linked-invoice stage transition with collectedAmount=0 preserves invoice remainingAmount`, async () => {
      const ordRes = await req(baseUrl, 'POST', '/api/orders', {
        token: adminToken,
        body: {
          customerId: custId,
          representativeId: rep1Id,
          deliveryRepId: rep1Id,
          items: [{ productId: prodId, unit: 'كرتونة', quantity: 1 }],
        },
      });
      assert.equal(ordRes.status, 201);
      const ord3Id = ordRes.json.order.id;
      await req(baseUrl, 'POST', `/api/orders/${ord3Id}/approve`, { token: adminToken, body: {} });
      const convRes = await req(baseUrl, 'POST', `/api/orders/${ord3Id}/convert-to-invoice`, {
        token: adminToken,
        body: { warehouseId: whMainId, cashboxId: cbMainId, status: 'confirmed', paymentType: 'cash', paidAmount: 100 },
      });
      assert.equal(convRes.status, 201);
      assert.equal(Number(convRes.json.invoice.remainingAmount), 0);

      // Advance invoiced order to collected with collectedAmount: 0 -> remainingAmount must remain 0
      const stColZero = await req(baseUrl, 'POST', `/api/orders/${ord3Id}/stage`, {
        token: adminToken,
        body: { stage: 'collected', collectedAmount: 0 },
      });
      assert.equal(stColZero.status, 200);
      assert.equal(stColZero.json.order.status, 'collected');
      assert.equal(Number(stColZero.json.order.collectedAmount), 100);
      assert.equal(Number(stColZero.json.order.remainingAmount), 0);
    });

    await test(`${label} | 9. Assign delivery rep to invoiced order, un-invoiced overpayment via /stage, and reason fallback on cancel`, async () => {
      // 9a. Invoiced order without prior rep -> assign-rep succeeds (200) and keeps 'invoiced' status
      const invOrdRes = await req(baseUrl, 'POST', '/api/orders', {
        token: adminToken,
        body: {
          customerId: custId,
          items: [{ productId: prodId, unit: 'كرتونة', quantity: 1 }],
        },
      });
      assert.equal(invOrdRes.status, 201);
      const invOrdId = invOrdRes.json.order.id;
      const autoApproval = await req(baseUrl, 'POST', `/api/orders/${invOrdId}/approve`, { token: adminToken, body: {} });
      assert.equal(autoApproval.status, 200);
      assert.equal(autoApproval.json.invoiceCreated, true, 'Management approval must create the sales invoice automatically');
      assert.ok(autoApproval.json.invoice?.id, 'Approval response must include the created sales invoice');
      assert.equal(autoApproval.json.invoice.items?.length, 1, 'Automatic invoice must preserve the customer order item lines');
      assert.equal(autoApproval.json.invoice.items?.[0]?.productId, prodId, 'Automatic invoice must preserve the ordered product');
      assert.equal(Number(autoApproval.json.invoice.items?.[0]?.quantity), 1, 'Automatic invoice must preserve the ordered quantity');
      assert.equal(autoApproval.json.invoice.items?.[0]?.unit, 'كرتونة', 'Automatic invoice must preserve the selected sales unit');
      assert.equal(autoApproval.json.invoice.paymentType, 'credit', 'Customer-app COD invoice must start as credit until cash is collected');
      assert.equal(Number(autoApproval.json.invoice.paidAmount), 0, 'Invoice approval must not create fictitious cash collection');
      assert.equal(autoApproval.json.order.status, 'invoiced');
      const assignInvoiced = await req(baseUrl, 'POST', `/api/orders/${invOrdId}/assign-rep`, {
        token: adminToken,
        body: { repId: rep1Id, notes: 'إسناد توصيل بعد الفوترة' },
      });
      assert.equal(assignInvoiced.status, 200);
      assert.equal(assignInvoiced.json.order.status, 'invoiced');
      assert.equal(assignInvoiced.json.order.deliveryRepId, rep1Id);

      // 9b. Un-invoiced order overpayment via /stage -> collectedAmount capped at order total + surplus credited cleanly
      const overOrdRes = await req(baseUrl, 'POST', '/api/orders', {
        token: adminToken,
        body: {
          customerId: custId,
          items: [{ productId: prodId, unit: 'كرتونة', quantity: 1 }], // 100
        },
      });
      assert.equal(overOrdRes.status, 201);
      const overOrdId = overOrdRes.json.order.id;
      assert.equal((await req(baseUrl, 'POST', `/api/orders/${overOrdId}/approve`, { token: adminToken, body: {} })).status, 200);
      assert.equal((await req(baseUrl, 'POST', `/api/orders/${overOrdId}/stage`, { token: adminToken, body: { stage: 'preparing' } })).status, 200);
      assert.equal((await req(baseUrl, 'POST', `/api/orders/${overOrdId}/stage`, { token: adminToken, body: { stage: 'out_for_delivery', deliveryRepId: rep1Id } })).status, 200);
      assert.equal((await req(baseUrl, 'POST', `/api/orders/${overOrdId}/stage`, { token: rep1Token, body: { stage: 'delivered' } })).status, 200);
      const overCollect = await req(baseUrl, 'POST', `/api/orders/${overOrdId}/stage`, {
        token: adminToken,
        body: { stage: 'collected', collectedAmount: 135, cashboxId: cbMainId, paymentMethod: 'cash' },
      });
      assert.equal(overCollect.status, 200);
      assert.equal(Number(overCollect.json.overpaymentSurplus), 35);
      assert.equal(Number(overCollect.json.customerCreditAdded), 35);
      assert.equal(Number(overCollect.json.order.advancePaidAmount), 100);
      assert.equal(Number(overCollect.json.order.collectedAmount), 100);
      assert.equal(Number(overCollect.json.order.remainingAmount), 0);
      const overCollectRetry = await req(baseUrl, 'POST', `/api/orders/${overOrdId}/stage`, {
        token: adminToken,
        body: { stage: 'collected', collectedAmount: 135, cashboxId: cbMainId, paymentMethod: 'cash' },
      });
      assert.equal(overCollectRetry.status, 200);
      assert.equal(overCollectRetry.json.deduplicated, true, 'A retry without a client idempotency key must not duplicate delivery collection');
      assert.equal(Number(overCollectRetry.json.customerCreditAdded), 35, 'Retry must return the original result without adding customer credit twice');

      // 9c. Cancel via /stage with reason fallback
      const canOrdRes = await req(baseUrl, 'POST', '/api/orders', {
        token: adminToken,
        body: {
          customerId: custId,
          items: [{ productId: prodId, unit: 'كرتونة', quantity: 1 }],
        },
      });
      assert.equal(canOrdRes.status, 201);
      const canOrdId = canOrdRes.json.order.id;
      assert.equal((await req(baseUrl, 'POST', `/api/orders/${canOrdId}/approve`, { token: adminToken, body: {} })).status, 200);
      const canStage = await req(baseUrl, 'PATCH', `/api/orders/${canOrdId}/stage`, {
        token: adminToken,
        body: { status: 'cancelled', reason: 'إلغاء لعدم التوفر' },
      });
      assert.equal(canStage.status, 200);
      assert.equal(canStage.json.order.status, 'cancelled');
      assert.equal(canStage.json.order.rejectionReason, 'إلغاء لعدم التوفر');
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function main() {
  try {
    resetPgModeCache();
    await runOrderStageSuite('JSON Ledger HTTP API');

    const pgPool = createPgMemPool();
    setInjectedPool(pgPool);
    const init = await initializeSchema();
    assert.equal(init.success, true, `Postgres schema init failed: ${init.error}`);
    process.env.DB_STRICT_MODE = 'true';
    resetPgModeCache();
    await runOrderStageSuite('Strict Postgres (pg-mem) HTTP API');

    console.log(`\nALL ORDER STAGE LIFECYCLE TESTS PASSED: ${passed} / ${passed}`);
  } finally {
    delete process.env.DB_STRICT_MODE;
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nOrder stage lifecycle tests failed:', err);
  process.exit(1);
});
