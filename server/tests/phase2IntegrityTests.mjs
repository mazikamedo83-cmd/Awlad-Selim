import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_selim_phase2_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'test_jwt_secret_key_for_phase2_integrity_verification_2026';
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
const { readJsonDatabase, writeJsonDatabase, createEmptyDatabaseState } = await import('../db/jsonLedger.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');

let totalPassed = 0;

async function test(label, fn) {
  await fn();
  totalPassed++;
  console.log(`  [PASS] ${label}`);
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
  let txQueue = Promise.resolve();
  return {
    async query(sql, params) {
      return memPool.query(sql, params);
    },
    async connect() {
      const client = await memPool.connect();
      let txRelease = null;
      let txBackup = null;
      return {
        async query(sql, params) {
          const trimmed = String(sql || '').trim().toUpperCase();
          if (trimmed === 'BEGIN') {
            await new Promise((resolve) => {
              const prev = txQueue;
              let done = null;
              txQueue = new Promise((r) => { done = r; });
              prev.then(() => {
                txRelease = done;
                txBackup = db.backup();
                resolve();
              });
            });
            return { rows: [], rowCount: 0 };
          }
          if (trimmed === 'COMMIT') {
            txBackup = null;
            if (txRelease) {
              const r = txRelease;
              txRelease = null;
              r();
            }
            return { rows: [], rowCount: 0 };
          }
          if (trimmed === 'ROLLBACK') {
            if (txBackup) {
              txBackup.restore();
              txBackup = null;
            }
            if (txRelease) {
              const r = txRelease;
              txRelease = null;
              r();
            }
            return { rows: [], rowCount: 0 };
          }
          return client.query(sql, params);
        },
        release() {
          if (txBackup) {
            txBackup.restore();
            txBackup = null;
          }
          if (txRelease) {
            const r = txRelease;
            txRelease = null;
            r();
          }
          client.release();
        },
      };
    },
  };
}

async function runModeSuite(modeLabel, usePg) {
  console.log(`\n=== Phase 2 Integrity Suite (${modeLabel}) ===`);
  let memPool = null;
  if (usePg) {
    memPool = createPgMemPool();
    setInjectedPool(memPool);
    await initializeSchema(memPool);
  } else {
    setInjectedPool(null);
    writeJsonDatabase(createEmptyDatabaseState());
  }
  resetPgModeCache();

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const bootRes = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: { fullName: 'مالك النظام', username: 'owner_p2', password: 'OwnerPassword!2026', phone: '01000000100' },
    });
    assert.equal(bootRes.status, 201);
    const adminToken = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'owner_p2', password: 'OwnerPassword!2026' },
      })
    ).json.accessToken;

    // Seed second staff user with full cashbox permissions to test cross-user idempotency isolation
    const staff2Res = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'محاسب ثانٍ',
        username: 'acc_p2',
        password: 'AccPassword!2026',
        role: 'accountant',
        permissions: {
          canView: true,
          canAdd: true,
          canEdit: true,
          canManageCashboxes: true,
          canManageAccounts: true,
          canManageSales: true,
          canManagePurchases: true,
          canManageInventory: true,
          canViewReports: true,
        },
      },
    });
    assert.equal(staff2Res.status, 201);
    const staff2Token = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'acc_p2', password: 'AccPassword!2026' },
      })
    ).json.accessToken;

    // Create Rep user (auto-creates representative profile) WITHOUT initial van warehouse to test autoDispatch van creation
    const repRes = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'مندوب اختبار المرحلة',
        username: 'rep_p2',
        password: 'RepPassword!2026',
        role: 'representative',
        phone: '01099988877',
        permissions: {
          canView: true,
          canAdd: true,
          canCreateSale: true,
          canManageSales: true,
          canCreatePurchase: true,
          canManageInventory: true,
        },
      },
    });
    assert.equal(repRes.status, 201);
    const repToken = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'rep_p2', password: 'RepPassword!2026' },
      })
    ).json.accessToken;

    const bootData = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const whMainId = bootData.warehouses[0].id;
    const cashboxMainId = bootData.cashboxes[0].id;
    const repProfile = bootData.representatives.find((r) => r.userId === repRes.json.user.id);
    assert.ok(repProfile, 'Rep profile must exist');

    // Create second cashbox for cash sales returns testing
    const cbTightRes = await req(baseUrl, 'POST', '/api/admin/cashboxes', {
      token: adminToken,
      body: { name: 'خزينة نقدية اختبارية', type: 'cashbox', openingBalance: 0 },
    });
    assert.equal(cbTightRes.status, 201);
    const tightCashboxId = cbTightRes.json.cashbox.id;

    // Seed Product with multiple units
    const prodRes = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        code: 'P2-01',
        name: 'زيت طعام 1 لتر',
        category: 'زيوت',
        baseUnit: 'قطعة',
        units: [{ id: 'u-ctn', name: 'كرتونة', conversionFactor: 12, sellingPrice: 120, purchasePrice: 90 }],
        purchasePrice: 8,
        sellingPrice: 10,
        minStockLevel: 5,
        stockPerWarehouse: { [whMainId]: 100 },
        status: 'active',
      },
    });
    assert.equal(prodRes.status, 201);
    const prodId = prodRes.json.product.id;

    // Seed Customer & Suppliers
    const custRes = await req(baseUrl, 'POST', '/api/customers', {
      token: adminToken,
      body: { code: 'C-P2-1', name: 'عميل اختبارات', phone: '01111111222' },
    });
    assert.equal(custRes.status, 201);
    const custId = custRes.json.customer.id;

    const suppARes = await req(baseUrl, 'POST', '/api/admin/suppliers', {
      token: adminToken,
      body: { code: 'S-P2-A', name: 'مورد ألف', phone: '01222222111' },
    });
    assert.equal(suppARes.status, 201);
    const suppAId = suppARes.json.supplier.id;

    const suppBRes = await req(baseUrl, 'POST', '/api/admin/suppliers', {
      token: adminToken,
      body: { code: 'S-P2-B', name: 'مورد باء', phone: '01222222222' },
    });
    assert.equal(suppBRes.status, 201);
    const suppBId = suppBRes.json.supplier.id;

    // ------------------------------------------------------------------
    // TEST 1: Item 3 — Negative cashbox guard on sales returns & requests
    // ------------------------------------------------------------------
    await test(`[${modeLabel}] Item 3: Negative cashbox guard blocks overdraw cash returns, approval & concurrent returns without partial state`, async () => {
      // Confirmed credit sale of 10 pieces @ 10 = 100 (and another @ 60 + 60)
      const inv1Res = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: custId,
          representativeId: repProfile.id,
          warehouseId: whMainId,
          cashboxId: tightCashboxId,
          status: 'confirmed',
          paymentType: 'credit',
          paidAmount: 0,
          items: [{ productId: prodId, productName: 'زيت طعام 1 لتر', unit: 'قطعة', unitFactor: 1, quantity: 20, unitPrice: 15 }],
        },
      });
      assert.equal(inv1Res.status, 201);
      const inv1 = inv1Res.json.invoice; // stock 100 -> 80, total 300

      // Try cash sales return of 150 while tightCashboxId has zero -> MUST fail 409 INSUFFICIENT_CASHBOX!
      const badCashRet = await req(baseUrl, 'POST', '/api/invoices/returns', {
        token: adminToken,
        body: {
          type: 'sales_return',
          originalInvoiceId: inv1.id,
          originalInvoiceNumber: inv1.invoiceNumber,
          partyId: custId,
          partyName: 'عميل اختبارات',
          warehouseId: whMainId,
          refundType: 'cash',
          cashboxId: tightCashboxId,
          reason: 'اختبار رصيد غير كاف',
          items: [{ productId: prodId, productName: 'زيت طعام 1 لتر', unit: 'قطعة', unitFactor: 1, quantity: 10, unitPrice: 15, total: 150 }],
          grandTotal: 150,
        },
      });
      assert.equal(badCashRet.status, 409);
      assert.equal(badCashRet.json.code, 'INSUFFICIENT_CASHBOX');

      // Verify ZERO partial returns, ZERO stock change, ZERO cashbox change
      let snap = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(snap.invoiceReturns.length, 0);
      assert.equal(snap.products.find((p) => p.id === prodId).stockPerWarehouse[whMainId], 80);
      assert.equal(snap.cashboxes.find((c) => c.id === tightCashboxId).currentBalance, 0);

      // Fund the cashbox explicitly only after proving the zero-balance guard.
      const fundTightCashbox = await req(baseUrl, 'POST', '/api/admin/cash-operations', {
        token: adminToken,
        body: { type: 'cash_deposit', cashboxId: tightCashboxId, amount: 100, category: 'إيداع فعلي لاختبار حد المرتجعات' },
      });
      assert.equal(fundTightCashbox.status, 201, JSON.stringify(fundTightCashbox.json));

      // Submit a Rep sales return request for 120 cash, then admin attempts approve -> MUST fail 409 INSUFFICIENT_CASHBOX
      const srrRes = await req(baseUrl, 'POST', '/api/invoices/sales-return-requests', {
        token: repToken,
        body: {
          originalInvoiceId: inv1.id,
          refundType: 'cash',
          reason: 'مرتجع مندوب يتجاوز الخزينة',
          items: [{ productId: prodId, productName: 'زيت طعام 1 لتر', unit: 'قطعة', unitFactor: 1, quantity: 8, unitPrice: 15, total: 120 }],
        },
      });
      assert.equal(srrRes.status, 201);
      const srrId = srrRes.json.request.id;

      const badApproveSrr = await req(baseUrl, 'POST', `/api/invoices/sales-return-requests/${srrId}/approve`, {
        token: adminToken,
        body: { cashboxId: tightCashboxId },
      });
      assert.equal(badApproveSrr.status, 409);
      assert.equal(badApproveSrr.json.code, 'INSUFFICIENT_CASHBOX');

      snap = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(snap.salesReturnRequests.find((r) => r.id === srrId).status, 'pending');
      assert.equal(snap.cashboxes.find((c) => c.id === tightCashboxId).currentBalance, 100);

      // Concurrent cash sales returns: tightCashboxId has 100; launch 3 concurrent cash returns of 60 each -> max 1 succeeds!
      // Balance sales return on inv1 (no cashbox deduction) must still work cleanly
      const balRetRes = await req(baseUrl, 'POST', '/api/invoices/returns', {
        token: adminToken,
        body: {
          type: 'sales_return',
          originalInvoiceId: inv1.id,
          originalInvoiceNumber: inv1.invoiceNumber,
          partyId: custId,
          warehouseId: whMainId,
          refundType: 'balance',
          reason: 'خصم من الرصيد',
          items: [{ productId: prodId, productName: 'زيت طعام 1 لتر', unit: 'قطعة', unitFactor: 1, quantity: 2, unitPrice: 15, total: 30 }],
          grandTotal: 30,
        },
      });
      assert.equal(balRetRes.status, 201);

      const concurrentCalls = [1, 2, 3].map((idx) =>
        req(baseUrl, 'POST', '/api/invoices/returns', {
          token: adminToken,
          body: {
            type: 'sales_return',
            originalInvoiceId: inv1.id,
            originalInvoiceNumber: inv1.invoiceNumber,
            partyId: custId,
            warehouseId: whMainId,
            refundType: 'cash',
            cashboxId: tightCashboxId,
            reason: `مرتجع متزامن #${idx}`,
            items: [{ productId: prodId, productName: 'زيت طعام 1 لتر', unit: 'قطعة', unitFactor: 1, quantity: 4, unitPrice: 15, total: 60 }],
            grandTotal: 60,
          },
        })
      );
      const concResults = await Promise.all(concurrentCalls);
      const okCount = concResults.filter((r) => r.status === 201).length;
      const failCount = concResults.filter((r) => r.status === 409).length;
      assert.equal(okCount, 1, 'Exactly one concurrent 60-EGP return should succeed from 100-EGP cashbox');
      assert.equal(failCount, 2, 'Remaining concurrent returns must get 409 INSUFFICIENT_CASHBOX');

      // Exact balance equality test: remaining cashbox balance is 40; create cash sale & return 40 cash -> goes cleanly to 0
      const invEqRes = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: custId,
          warehouseId: whMainId,
          cashboxId: tightCashboxId,
          status: 'confirmed',
          paymentType: 'credit',
          paidAmount: 0,
          items: [{ productId: prodId, productName: 'زيت طعام 1 لتر', unit: 'قطعة', unitFactor: 1, quantity: 4, unitPrice: 10 }],
        },
      });
      assert.equal(invEqRes.status, 201);
      const exactRetRes = await req(baseUrl, 'POST', '/api/invoices/returns', {
        token: adminToken,
        body: {
          type: 'sales_return',
          originalInvoiceId: invEqRes.json.invoice.id,
          originalInvoiceNumber: invEqRes.json.invoice.invoiceNumber,
          partyId: custId,
          warehouseId: whMainId,
          refundType: 'cash',
          cashboxId: tightCashboxId,
          reason: 'مطابقة الرصيد المتبقي بالكامل',
          items: [{ productId: prodId, productName: 'زيت طعام 1 لتر', unit: 'قطعة', unitFactor: 1, quantity: 4, unitPrice: 10, total: 40 }],
          grandTotal: 40,
        },
      });
      assert.equal(exactRetRes.status, 201);

      snap = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(snap.cashboxes.find((c) => c.id === tightCashboxId).currentBalance, 0);
    });

    // ------------------------------------------------------------------
    // TEST 2: Item 4 — Rep Item Transfers atomicity & stock movements
    // ------------------------------------------------------------------
    await test(`[${modeLabel}] Item 4: Rep item transfers autoDispatch rollback on failure + atomic dispatch + stock_movements symmetry`, async () => {
      const beforeSnap = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      const startStock = beforeSnap.products.find((p) => p.id === prodId).stockPerWarehouse[whMainId]; // 80 - 2 + 2 + 4 - 4 + 4 = 84? Let's just use relative delta!

      // 2A. Failing autoDispatch (999 units > stock) MUST roll back completely (0 transfers created!)
      const failAutoRes = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: adminToken,
        body: {
          representativeId: repProfile.id,
          sourceWarehouseId: whMainId,
          transferMode: 'custody_dispatch',
          autoDispatch: true,
          items: [{ productId: prodId, unit: 'قطعة', unitFactor: 1, requestedQty: 999 }],
          notes: 'تحويل فاشل بكمية كبيرة',
        },
      });
      assert.equal(failAutoRes.status, 409);

      const midSnap = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(midSnap.repItemTransfers.length, 0, 'Failed autoDispatch MUST NOT leave orphan pending transfer!');
      assert.equal(midSnap.products.find((p) => p.id === prodId).stockPerWarehouse[whMainId], startStock);

      // 2B. Valid two-stage custody dispatch (creates rep van warehouse automatically + deducts main warehouse -> status executed)
      const okAutoRes = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: adminToken,
        body: {
          representativeId: repProfile.id,
          sourceWarehouseId: whMainId,
          transferMode: 'custody_dispatch',
          autoDispatch: true,
          items: [{ productId: prodId, unit: 'قطعة', unitFactor: 1, requestedQty: 10 }],
          notes: 'صرف عهدة صالحة',
        },
      });
      assert.equal(okAutoRes.status, 201);
      const okReq = okAutoRes.json.request || okAutoRes.json.transfer;
      assert.equal(okReq.status, 'executed');
      const vanWhId = okReq.targetWarehouseId;
      assert.ok(vanWhId, 'Target van warehouse ID should be set');

      let snap = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(snap.products.find((p) => p.id === prodId).stockPerWarehouse[whMainId], startStock - 10);
      assert.equal(snap.products.find((p) => p.id === prodId).stockPerWarehouse[vanWhId] || 0, 0);

      // Check transfer_out stock_movement has balanceBefore & balanceAfter
      const mvOut = snap.stockMovements.find((m) => m.referenceId === okReq.id && m.type === 'transfer_out');
      assert.ok(mvOut, 'transfer_out stock movement must exist');
      assert.equal(mvOut.warehouseId, whMainId);
      assert.equal(mvOut.targetWarehouseId, vanWhId);
      assert.equal(mvOut.balanceBefore, startStock);
      assert.equal(mvOut.balanceAfter, startStock - 10);

      // Rep receives custody -> creates transfer_in on vanWhId with balanceBefore & balanceAfter
      const rcvRes = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${okReq.id}/status`, {
        token: repToken,
        body: { status: 'received', receivedItems: [{ productId: prodId, unit: 'قطعة', actualReceivedQty: 10 }] },
      });
      assert.equal(rcvRes.status, 200);
      assert.equal(rcvRes.json.status || rcvRes.json.request?.status, 'received');

      snap = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(snap.products.find((p) => p.id === prodId).stockPerWarehouse[vanWhId], 10);
      const mvIn = snap.stockMovements.find((m) => m.referenceId === okReq.id && m.type === 'transfer_in');
      assert.ok(mvIn, 'transfer_in stock movement must exist on receipt');
      assert.equal(mvIn.warehouseId, vanWhId);
      assert.equal(mvIn.balanceBefore, 0);
      assert.equal(mvIn.balanceAfter, 10);

      // 2C. Direct reject on executed transfer restores source warehouse & sets targetWarehouseId/balances properly
      const tr2Res = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: adminToken,
        body: {
          representativeId: repProfile.id,
          sourceWarehouseId: whMainId,
          targetWarehouseId: vanWhId,
          transferMode: 'custody_dispatch',
          autoDispatch: true,
          items: [{ productId: prodId, unit: 'قطعة', unitFactor: 1, requestedQty: 5 }],
        },
      });
      assert.equal(tr2Res.status, 201);
      const tr2Req = tr2Res.json.request || tr2Res.json.transfer;
      const rejRes = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${tr2Req.id}/status`, {
        token: adminToken,
        body: { status: 'rejected', notes: 'رفض وإعادة للمخزن' },
      });
      assert.equal(rejRes.status, 200);
      snap = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(snap.products.find((p) => p.id === prodId).stockPerWarehouse[whMainId], startStock - 10);
      const revIn = snap.stockMovements.find(
        (m) => m.referenceId === tr2Req.id && m.type === 'transfer_in'
      );
      assert.ok(revIn, 'Rejection reversal transfer_in movement must exist');
      assert.equal(revIn.warehouseId, whMainId);
      assert.equal(revIn.targetWarehouseId, vanWhId);
      assert.equal(revIn.balanceBefore, startStock - 15);
      assert.equal(revIn.balanceAfter, startStock - 10);

      // 2D. Same source and target warehouse across custody_dispatch must reject with 400 SAME_WAREHOUSE
      const sameWhRes = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: adminToken,
        body: {
          representativeId: repProfile.id,
          sourceWarehouseId: vanWhId,
          targetWarehouseId: vanWhId,
          transferMode: 'custody_dispatch',
          autoDispatch: false,
          items: [{ productId: prodId, unit: 'قطعة', unitFactor: 1, requestedQty: 1 }],
        },
      });
      assert.equal(sameWhRes.status, 400);
      assert.equal(sameWhRes.json.code, 'SAME_WAREHOUSE');

      // 2E. createStockTransferRequest with missing product rolls back auto-created rep van warehouse atomically
      const freshRepUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'مندوب تراجع مستودع',
          username: `rep_rb_${Date.now()}`,
          password: 'RepPassword!2026',
          role: 'representative',
        },
      });
      assert.equal(freshRepUserRes.status, 201);
      const snapPreSt = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      const whCountBefore = snapPreSt.warehouses.length;
      const freshRep = snapPreSt.representatives.find((r) => r.userId === freshRepUserRes.json.user.id);
      assert.ok(freshRep);
      const failStrRes = await req(baseUrl, 'POST', '/api/stock-transfers', {
        token: adminToken,
        body: {
          sourceWarehouseId: whMainId,
          targetRepId: freshRep.id,
          targetRepName: freshRep.name,
          items: [{ productId: 'PROD-MISSING-XYZ', requestedQty: 2 }],
        },
      });
      assert.equal(failStrRes.status, 404);
      const snapPostSt = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(snapPostSt.warehouses.length, whCountBefore, 'Van warehouse creation MUST roll back when stock transfer creation fails');
    });

    // ------------------------------------------------------------------
    // TEST 3: Item 5 — Cash Operations scoped idempotency & conflict detection
    // ------------------------------------------------------------------
    await test(`[${modeLabel}] Item 5: Cash operations scoped idempotency isolates users/keys & rejects 409 payload conflict`, async () => {
      // Admin deposits 500 with key 'shared-k-1'
      const rAdmin = await req(baseUrl, 'POST', '/api/admin/cash-operations', {
        token: adminToken,
        headers: { 'Idempotency-Key': 'shared-k-1' },
        body: { type: 'cash_deposit', cashboxId: cashboxMainId, amount: 500, notes: 'إيداع المالك' },
      });
      assert.equal(rAdmin.status, 201);
      assert.equal(rAdmin.json.deduplicated, false);

      // Different user (staff2) with SAME raw key 'shared-k-1' MUST execute cleanly (isolated scope!)
      const rStaff2 = await req(baseUrl, 'POST', '/api/admin/cash-operations', {
        token: staff2Token,
        headers: { 'Idempotency-Key': 'shared-k-1' },
        body: { type: 'cash_deposit', cashboxId: cashboxMainId, amount: 250, notes: 'إيداع المحاسب' },
      });
      assert.equal(rStaff2.status, 201);
      assert.equal(rStaff2.json.deduplicated, false);
      assert.notEqual(rStaff2.json.transaction.id, rAdmin.json.transaction.id);

      // Re-trying Admin's exact same key + payload after disconnect -> 200 deduplicated
      const rAdminDup = await req(baseUrl, 'POST', '/api/admin/cash-operations', {
        token: adminToken,
        headers: { 'Idempotency-Key': 'shared-k-1' },
        body: { type: 'cash_deposit', cashboxId: cashboxMainId, amount: 500, notes: 'إيداع المالك' },
      });
      assert.equal(rAdminDup.status, 200);
      assert.equal(rAdminDup.json.deduplicated, true);

      // Reusing Admin's key 'shared-k-1' with DIFFERENT amount -> 409 IDEMPOTENCY_KEY_CONFLICT!
      const rConflict = await req(baseUrl, 'POST', '/api/admin/cash-operations', {
        token: adminToken,
        headers: { 'Idempotency-Key': 'shared-k-1' },
        body: { type: 'cash_deposit', cashboxId: cashboxMainId, amount: 999, notes: 'بيانات مختلفة' },
      });
      assert.equal(rConflict.status, 409);
      assert.equal(rConflict.json.code, 'IDEMPOTENCY_KEY_CONFLICT');

      const snap = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(snap.cashboxes.find((c) => c.id === cashboxMainId).currentBalance, 750);
    });

    // ------------------------------------------------------------------
    // TEST 4: Item 6 — updateCashbox 404/validation/audit + addCheque server validation
    // ------------------------------------------------------------------
    await test(`[${modeLabel}] Item 6: updateCashbox (404/validation/audit) & addCheque strict validation`, async () => {
      // Missing cashbox -> 404
      const missingCb = await req(baseUrl, 'PUT', '/api/admin/cashboxes/CASH-DOES-NOT-EXIST', {
        token: adminToken,
        body: { name: 'خزينة معدلة' },
      });
      assert.equal(missingCb.status, 404);
      assert.equal(missingCb.json.code, 'CASHBOX_NOT_FOUND');

      // Invalid type -> 400
      const badCbType = await req(baseUrl, 'PUT', `/api/admin/cashboxes/${cashboxMainId}`, {
        token: adminToken,
        body: { type: 'crypto_wallet' },
      });
      assert.equal(badCbType.status, 400);

      // Valid update -> 200 & balance preserved
      const okCbUpd = await req(baseUrl, 'PUT', `/api/admin/cashboxes/${cashboxMainId}`, {
        token: adminToken,
        body: { name: 'الخزينة الرئيسية المحدثة', currentBalance: 999999 },
      });
      assert.equal(okCbUpd.status, 200);
      assert.equal(okCbUpd.json.cashbox.name, 'الخزينة الرئيسية المحدثة');
      assert.equal(okCbUpd.json.cashbox.currentBalance, 750, 'updateCashbox must never overwrite balance directly');

      // addCheque negative cases
      const invalidCheques = [
        { chequeNumber: 'CHK-01', type: 'incoming', amount: 0, bankName: 'بنك مصر', partyName: 'عميل', cashboxId: cashboxMainId },
        { chequeNumber: 'CHK-02', type: 'incoming', amount: -50, bankName: 'بنك مصر', partyName: 'عميل', cashboxId: cashboxMainId },
        { chequeNumber: '   ', type: 'incoming', amount: 100, bankName: 'بنك مصر', partyName: 'عميل', cashboxId: cashboxMainId },
        { chequeNumber: 'CHK-03', type: 'wire', amount: 100, bankName: 'بنك مصر', partyName: 'عميل', cashboxId: cashboxMainId },
        { chequeNumber: 'CHK-04', type: 'incoming', status: 'bounced_fake', amount: 100, bankName: 'بنك مصر', partyName: 'عميل', cashboxId: cashboxMainId },
        { chequeNumber: 'CHK-05', type: 'incoming', amount: 100, bankName: 'بنك مصر', partyName: 'عميل', cashboxId: 'CASH-MISSING' },
      ];
      for (const badBody of invalidCheques) {
        const resBad = await req(baseUrl, 'POST', '/api/admin/cheques', { token: adminToken, body: badBody });
        assert.ok(resBad.status === 400 || resBad.status === 404, `Expected 400/404 for invalid cheque ${badBody.chequeNumber}, got ${resBad.status}`);
      }

      // Valid cheque -> 201 & default status 'pending'
      const okCheque = await req(baseUrl, 'POST', '/api/admin/cheques', {
        token: adminToken,
        body: {
          chequeNumber: 'CHK-1001',
          type: 'incoming',
          amount: 1200,
          bankName: 'البنك الأهلي المصري',
          partyName: 'عميل اختبارات',
          cashboxId: cashboxMainId,
          issueDate: '2026-11-01',
          dueDate: '2026-12-01',
        },
      });
      assert.equal(okCheque.status, 201);
      assert.equal(okCheque.json.cheque.status, 'pending');
      assert.equal(okCheque.json.cheque.amount, 1200);
    });

    // ------------------------------------------------------------------
    // TEST 5: Item 7 — Supplier Last 3 Prices (Multi-unit + Returns + Isolation)
    // ------------------------------------------------------------------
    await test(`[${modeLabel}] Item 7: getSupplierProductPriceHistory preserves units separately, handles returns & isolates suppliers`, async () => {
      // Purchase 1 from Supplier A: piece @ 8 (4 pcs)
      const p1 = await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        body: {
          supplierId: suppAId,
          warehouseId: whMainId,
          cashboxId: cashboxMainId,
          status: 'confirmed',
          date: '2026-11-01',
          items: [{ productId: prodId, productName: 'زيت طعام 1 لتر', unit: 'قطعة', unitFactor: 1, quantity: 4, unitPrice: 8 }],
        },
      });
      assert.equal(p1.status, 201);

      // Purchase 2 from Supplier A: piece @ 90 AND carton @ 90 (same numeric unitPrice 90 across TWO different units!)
      const p2 = await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        body: {
          supplierId: suppAId,
          warehouseId: whMainId,
          cashboxId: cashboxMainId,
          status: 'confirmed',
          date: '2026-11-02',
          items: [
            { productId: prodId, productName: 'زيت طعام 1 لتر', unit: 'قطعة', unitFactor: 1, quantity: 3, unitPrice: 90 },
            { productId: prodId, productName: 'زيت طعام 1 لتر', unit: 'كرتونة', unitFactor: 12, quantity: 2, unitPrice: 90 },
          ],
        },
      });
      assert.equal(p2.status, 201);

      // Purchase 3 from Supplier A: carton @ 105 (will be 100% returned -> excluded from net history!)
      const p3 = await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        body: {
          supplierId: suppAId,
          warehouseId: whMainId,
          cashboxId: cashboxMainId,
          status: 'confirmed',
          date: '2026-11-03',
          items: [{ productId: prodId, productName: 'زيت طعام 1 لتر', unit: 'كرتونة', unitFactor: 12, quantity: 1, unitPrice: 105 }],
        },
      });
      assert.equal(p3.status, 201);

      // Return 100% of p3
      const pretRes = await req(baseUrl, 'POST', '/api/invoices/returns', {
        token: adminToken,
        body: {
          type: 'purchase_return',
          originalInvoiceId: p3.json.invoice.id,
          originalInvoiceNumber: p3.json.invoice.invoiceNumber,
          partyId: suppAId,
          warehouseId: whMainId,
          refundType: 'balance',
          reason: 'إرجاع كامل الكرتونة',
          items: [{ productId: prodId, productName: 'زيت طعام 1 لتر', unit: 'كرتونة', unitFactor: 12, quantity: 1, unitPrice: 105, total: 105 }],
          grandTotal: 105,
        },
      });
      assert.equal(pretRes.status, 201);

      // Purchase from Supplier B: must stay completely isolated from Supplier A!
      const pB = await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        body: {
          supplierId: suppBId,
          warehouseId: whMainId,
          cashboxId: cashboxMainId,
          status: 'confirmed',
          date: '2026-11-04',
          items: [{ productId: prodId, productName: 'زيت طعام 1 لتر', unit: 'قطعة', unitFactor: 1, quantity: 5, unitPrice: 777 }],
        },
      });
      assert.equal(pB.status, 201);

      const histARes = await req(baseUrl, 'GET', `/api/admin/suppliers/${suppAId}/price-history?productId=${prodId}`, {
        token: adminToken,
      });
      assert.equal(histARes.status, 200);
      const listA = histARes.json.history[prodId] || [];
      assert.equal(listA.length, 3, 'Should contain 3 distinct price+unit entries (8/قطعة, 90/قطعة, 90/كرتونة) and exclude returned 105');
      assert.ok(listA.some((x) => x.price === 90 && x.unit === 'قطعة'), '90/قطعة preserved');
      assert.ok(listA.some((x) => x.price === 90 && x.unit === 'كرتونة'), '90/كرتونة preserved separately from 90/قطعة!');
      assert.ok(listA.some((x) => x.price === 8 && x.unit === 'قطعة'), '8/قطعة preserved');
      assert.ok(!listA.some((x) => x.price === 105), '100%-returned line (105) must be excluded');
      assert.ok(!listA.some((x) => x.price === 777), 'Supplier B price (777) must NEVER mix into Supplier A history');
      for (const entry of listA) {
        assert.equal(entry.supplierId, suppAId);
        assert.ok(entry.date);
        assert.ok(entry.invoiceNumber);
        assert.ok(entry.unit);
      }
    });

    // ------------------------------------------------------------------
    // TEST 6: Item 8 — Schema Constraints Idempotency & Data Preservation
    // ------------------------------------------------------------------
    await test(`[${modeLabel}] Item 8: schema.sql contains schema/table/constraint + integrity-guarded DO $$ blocks & preserves existing DB data`, async () => {
      const schemaSql = fs.readFileSync(path.join(process.cwd(), 'server', 'db', 'schema.sql'), 'utf8');
      assert.ok(/DO\s+\$\$/i.test(schemaSql), 'schema.sql must use DO $$ ... $$ guard blocks');
      assert.ok(schemaSql.includes("constraint_schema = current_schema()"), 'DO block must check current_schema()');
      assert.ok(schemaSql.includes("'fk_users_employee_id'"), 'DO block must guard fk_users_employee_id');
      assert.ok(schemaSql.includes("'fk_employees_user_id'"), 'DO block must guard fk_employees_user_id');
      assert.ok(schemaSql.includes("idx_users_employee_id_unique"), 'DO block must guard unique index idx_users_employee_id_unique');
      assert.ok(schemaSql.includes("idx_employees_user_id_unique"), 'DO block must guard unique index idx_employees_user_id_unique');
      assert.ok(schemaSql.includes('LEFT JOIN employees e ON e.id = u.employee_id'), 'DO block must verify user->employee integrity');
      assert.ok(schemaSql.includes('LEFT JOIN users u ON u.id = e.user_id'), 'DO block must verify employee->user integrity');

      if (usePg && memPool) {
        // Insert linked employee & user inside existing DB, then verify re-running initializeSchema twice preserves 1:1 link cleanly
        await memPool.query(
          `INSERT INTO employees (id, code, full_name, job_title, phone, hire_date, user_id, created_at) VALUES ('EMP-KEEP-1', 'EMP-K-1', 'موظف محفوظ', 'مبيعات', '01055566677', '2026-01-01', NULL, NOW())`
        );
        await memPool.query(
          `INSERT INTO users (id, full_name, username, password_hash, role, employee_id, is_active, permissions, created_at)
           VALUES ('USR-KEEP-1', 'موظف محفوظ', 'keep_emp_1', 'x', 'sales', 'EMP-KEEP-1', TRUE, '{}'::jsonb, NOW())`
        );
        await memPool.query(`UPDATE employees SET user_id = 'USR-KEEP-1' WHERE id = 'EMP-KEEP-1'`);

        await initializeSchema(memPool);
        await initializeSchema(memPool);

        const uCheck = await memPool.query(`SELECT employee_id FROM users WHERE id = 'USR-KEEP-1'`);
        const eCheck = await memPool.query(`SELECT user_id FROM employees WHERE id = 'EMP-KEEP-1'`);
        assert.equal(uCheck.rows[0].employee_id, 'EMP-KEEP-1');
        assert.equal(eCheck.rows[0].user_id, 'USR-KEEP-1');
      }
    });
  } finally {
    await new Promise((r) => server.close(r));
    setInjectedPool(null);
    resetPgModeCache();
  }
}

try {
  await runModeSuite('JSON Ledger', false);
  await runModeSuite('PostgreSQL pg-mem', true);
  console.log(`\nALL PHASE 2 INTEGRITY TESTS PASSED (${totalPassed}/${totalPassed})`);
} finally {
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
