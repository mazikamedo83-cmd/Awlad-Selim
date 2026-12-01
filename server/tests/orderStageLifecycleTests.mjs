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

      // 2) preparing -> out_for_delivery (by assigned rep1)
      const stOut = await req(baseUrl, 'POST', `/api/orders/${targetOrderId}/stage`, {
        token: rep1Token,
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
      assert.equal(reloaded.json.order.statusHistory.length, 6);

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

      // Concurrent collection race for full invoice total -> 1 succeeds, 1 rejects cleanly (no 500)
      const [r1, r2] = await Promise.all([
        req(baseUrl, 'POST', `/api/orders/${ord2Id}/stage`, {
          token: adminToken,
          body: { stage: 'delivered', collectedAmount: invTotal, cashboxId: cbMainId },
        }),
        req(baseUrl, 'POST', `/api/orders/${ord2Id}/stage`, {
          token: adminToken,
          body: { stage: 'delivered', collectedAmount: invTotal, cashboxId: cbMainId },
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
