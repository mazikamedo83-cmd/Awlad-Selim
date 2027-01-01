import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_full_24_e2e_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'full_transfer_custody_lifecycle_secret_2026_!#';

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { readJsonDatabase, writeJsonDatabase } = await import('../db/jsonLedger.js');

const round2 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
const round3 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 1000) / 1000;

let totalPassed = 0;

async function step(name, fn) {
  await fn();
  totalPassed += 1;
  console.log(`  [PASS] ${name}`);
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
  return data.cashboxes.find((c) => c.id === `cb-rep-${repId}` || (c.subtype === 'rep_cashbox' && (c.ownerId === repId || c.representativeId === repId)));
}

async function runSuite(label, isPg) {
  console.log(`\n=== ${label} ===`);
  if (isPg) {
    const pgPool = createPgMemPool();
    setInjectedPool(pgPool);
    resetPgModeCache();
    await initializeSchema();
  } else {
    setInjectedPool(null);
    resetPgModeCache();
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_full_24_json_'));
    process.env.AWLAD_DATA_DIR = emptyDir;
    writeJsonDatabase(readJsonDatabase());
  }

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Setup Admin
    const bootAdmin = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: { username: 'admin_full', password: 'AdminPassword@2026!', fullName: 'مدير النظام' },
    });
    assert.equal(bootAdmin.status, 201);
    const adminLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'admin_full', password: 'AdminPassword@2026!' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.accessToken;

    let snap = await fetchBootstrap(baseUrl, adminToken);
    const mainWh = snap.warehouses.find((w) => w.type === 'main') || snap.warehouses[0];
    const mainDrawer = findMainDrawerCashbox(snap);
    assert.ok(mainDrawer, 'Main drawer cashbox must exist');
    assert.ok(!snap.cashboxes.some((c) => c.id === 'cb-in-transit' || c.subtype === 'in_transit'), 'No cb-in-transit allowed');

    // Fund main drawer with 50,000 EGP
    const fundRes = await req(baseUrl, 'POST', '/api/admin/cash-operations', {
      token: adminToken,
      body: {
        cashboxId: mainDrawer.id,
        type: 'cash_deposit',
        amount: 50000,
        category: 'opening_balance',
        notes: 'تغذية الدرج للاختبار الكامل',
      },
    });
    assert.equal(fundRes.status, 201, JSON.stringify(fundRes.json));

    // Create Rep 1 & Rep 2
    const repPerms = {
      canCreateSale: true,
      canCreatePurchase: true,
      canManageSales: true,
      canManagePurchases: true,
      canCollectPayments: true,
      canManageTransfers: true,
      canSend: true,
      canManageExpenses: true,
      canManageReturns: true,
      canViewProducts: true,
      canViewCustomers: true,
      canViewSuppliers: true,
      canViewCashboxes: true,
      canViewReports: true,
    };

    const u1 = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: { username: 'rep_one', password: 'RepPassword@1', fullName: 'المندوب الأول', role: 'representative', permissions: repPerms },
    });
    assert.equal(u1.status, 201, JSON.stringify(u1.json));
    const r1Res = await req(baseUrl, 'POST', '/api/admin/representatives', {
      token: adminToken,
      body: { userId: u1.json.user.id, name: 'المندوب الأول', phone: '01011111111', vehicleNumber: 'أ ب ج 101' },
    });
    assert.equal(r1Res.status, 201, JSON.stringify(r1Res.json));
    const rep1 = r1Res.json.representative;

    const u2 = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: { username: 'rep_two', password: 'RepPassword@2', fullName: 'المندوب الثاني', role: 'representative', permissions: repPerms },
    });
    assert.equal(u2.status, 201, JSON.stringify(u2.json));
    const r2Res = await req(baseUrl, 'POST', '/api/admin/representatives', {
      token: adminToken,
      body: { userId: u2.json.user.id, name: 'المندوب الثاني', phone: '01022222222', vehicleNumber: 'د هـ و 202' },
    });
    assert.equal(r2Res.status, 201, JSON.stringify(r2Res.json));
    const rep2 = r2Res.json.representative;

    const rep1Token = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'rep_one', password: 'RepPassword@1' } })).json.accessToken;
    const rep2Token = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'rep_two', password: 'RepPassword@2' } })).json.accessToken;

    // Ensure van warehouses
    const van1Res = await req(baseUrl, 'POST', '/api/inventory/rep-van-warehouse', { token: rep1Token, body: {} });
    assert.equal(van1Res.status, 200);
    const van1Id = van1Res.json.warehouse.id;

    // Products
    const p1Res = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        name: 'فلامنكو حار 50جم',
        baseUnit: 'كرتونة',
        purchasePrice: 80,
        sellingPrice: 120,
        stockPerWarehouse: { [mainWh.id]: 100 },
      },
    });
    assert.equal(p1Res.status, 201, JSON.stringify(p1Res.json));
    const prod1 = p1Res.json.product;

    const p2Res = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        name: 'شيبسي جبنة 40جم',
        baseUnit: 'كرتونة',
        purchasePrice: 50,
        sellingPrice: 75,
        stockPerWarehouse: { [mainWh.id]: 80 },
      },
    });
    assert.equal(p2Res.status, 201, JSON.stringify(p2Res.json));
    const prod2 = p2Res.json.product;

    // Customer & Supplier
    const custRes = await req(baseUrl, 'POST', '/api/customers', {
      token: adminToken,
      body: { name: 'سوبر ماركت النور', phone: '01233333333', openingBalance: 0 },
    });
    assert.equal(custRes.status, 201, JSON.stringify(custRes.json));
    const customer = custRes.json.customer;

    const supRes = await req(baseUrl, 'POST', '/api/admin/suppliers', {
      token: adminToken,
      body: { name: 'شركة التوريد الكبرى', phone: '01144444444', openingBalance: 0 },
    });
    assert.equal(supRes.status, 201, JSON.stringify(supRes.json));
    const supplier = supRes.json.supplier;

    const snapBefore = await fetchBootstrap(baseUrl, adminToken);
    const drawerBefore = findMainDrawerCashbox(snapBefore);

    // 1. Admin creates transfer order with goods + attached cash (1,000 EGP)
    let transferOrder;
    await step(`[${label}] 1. Admin creates transfer order (RTR/TINV/TVCH) with ZERO premature rep custody/stock`, async () => {
      const trRes = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: adminToken,
        headers: { 'Idempotency-Key': `CREATE-TR-${label}` },
        body: {
          representativeId: rep1.id,
          sourceWarehouseId: mainWh.id,
          targetWarehouseId: van1Id,
          transferMode: 'custody_dispatch',
          attachedCashAmount: 1000,
          cashboxId: mainDrawer.id,
          items: [
            { productId: prod1.id, requestedQty: 30, unit: 'كرتونة', referencePrice: 120 },
            { productId: prod2.id, requestedQty: 20, unit: 'كرتونة', referencePrice: 75 },
          ],
          notes: 'تحويل افتتاحي شامل للاختبار',
        },
      });
      assert.equal(trRes.status, 201, JSON.stringify(trRes.json));
      transferOrder = trRes.json.request;
      assert.ok(transferOrder.requestNumber.startsWith('RTR-'));
      assert.ok(transferOrder.goodsTransferInvoiceNumber.startsWith('TINV-'));
      assert.ok(transferOrder.financialVoucherNumber.startsWith('TVCH-'));
      assert.equal(round2(transferOrder.goodsTotalValue), 5100);
      assert.equal(round2(transferOrder.attachedCashAmount), 1000);

      const s = await fetchBootstrap(baseUrl, adminToken);
      const p1Now = s.products.find((p) => p.id === prod1.id);
      assert.equal(Number(p1Now.stockPerWarehouse[van1Id] || 0), 0, 'Van stock must stay 0 before rep receipt');
      assert.equal(round2(findMainDrawerCashbox(s).currentBalance), round2(drawerBefore.currentBalance), 'Drawer must not be debited before receipt');
      const repCb = findRepPersonalCashbox(s, rep1.id);
      assert.equal(round2(repCb?.currentBalance || 0), 0, 'Rep cashbox must stay 0 before receipt');
    });

    // 2. Dispatch & Rep confirms receipt + retry duplicate receipt
    await step(`[${label}] 2. Dispatch -> Rep receives goods & attached cash atomically; duplicate receipt rejected`, async () => {
      const disp = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${transferOrder.id}/status`, {
        token: adminToken,
        body: { status: 'executed' },
      });
      assert.equal(disp.status, 200, JSON.stringify(disp.json));

      // Still zero in van & zero cash in rep cashbox after dispatch
      const sMid = await fetchBootstrap(baseUrl, adminToken);
      assert.equal(Number(sMid.products.find((p) => p.id === prod1.id).stockPerWarehouse[van1Id] || 0), 0);
      assert.equal(round2(findRepPersonalCashbox(sMid, rep1.id)?.currentBalance || 0), 0);

      // Rep 2 cannot receive Rep 1's transfer (RBAC)
      const rbacBad = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${transferOrder.id}/status`, {
        token: rep2Token,
        body: { status: 'received' },
      });
      assert.equal(rbacBad.status, 403);

      // Rep 1 receives with idempotency key
      const rec = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${transferOrder.id}/status`, {
        token: rep1Token,
        headers: { 'Idempotency-Key': `REC-TR-${label}` },
        body: { status: 'received', receivedItems: [{ productId: prod1.id, unit: 'كرتونة', actualReceivedQty: 30 }, { productId: prod2.id, unit: 'كرتونة', actualReceivedQty: 20 }] },
      });
      assert.equal(rec.status, 200, JSON.stringify(rec.json));

      // Retry receipt without idem key -> 409 ALREADY_RECEIVED
      const recDup = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${transferOrder.id}/status`, {
        token: rep1Token,
        body: { status: 'received' },
      });
      assert.equal(recDup.status, 409);

      const sAfter = await fetchBootstrap(baseUrl, adminToken);
      assert.equal(Number(sAfter.products.find((p) => p.id === prod1.id).stockPerWarehouse[van1Id]), 30);
      assert.equal(Number(sAfter.products.find((p) => p.id === prod2.id).stockPerWarehouse[van1Id]), 20);
      assert.equal(round2(findMainDrawerCashbox(sAfter).currentBalance), round2(drawerBefore.currentBalance - 1000));
      assert.equal(round2(findRepPersonalCashbox(sAfter, rep1.id).currentBalance), 1000);
    });

    // 3. Execute FULL 24-step operation mix:
    //    5 sales invoices, 3 purchase invoices, 4 collections, 1 sales return (cash), 1 purchase return, 1 standalone expense, 1 financial transfer
    const createdSaleIds = [];
    const createdPurchaseIds = [];
    let salesReturnDoc;
    let purchaseReturnDoc;
    let standaloneExpenseDoc;
    let repCashTransferDoc;
    const collectionIds = [];

    const snapAtOps = await fetchBootstrap(baseUrl, adminToken);
    const rep1Cb = findRepPersonalCashbox(snapAtOps, rep1.id);
    assert.ok(rep1Cb, 'Rep 1 personal cashbox must exist');

    await step(`[${label}] 3. Rep executes 5 sales, 3 purchases, 4 collections, sales return, purchase return, standalone expense & transfer`, async () => {
      // 5 sales invoices (each sells 2 prod1 @ 120 = 240; credit so we collect separately + 1 cash)
      for (let i = 1; i <= 5; i++) {
        const isCash = i === 1;
        const saleRes = await req(baseUrl, 'POST', '/api/invoices/sales', {
          token: rep1Token,
          body: {
            customerId: customer.id,
            warehouseId: van1Id,
            representativeId: rep1.id,
            cashboxId: rep1Cb.id,
            paymentType: isCash ? 'cash' : 'credit',
            paidAmount: isCash ? 240 : 0,
            items: [{ productId: prod1.id, productName: prod1.name, unit: 'كرتونة', quantity: 2, unitPrice: 120 }],
            notes: `فاتورة بيع رقم ${i}`,
          },
        });
        assert.equal(saleRes.status, 201, `sale ${i} failed: ${JSON.stringify(saleRes.json)}`);
        createdSaleIds.push(saleRes.json.invoice.id);
      }

      // 3 purchase invoices (each buys 5 prod2 @ 50 = 250 into van1Id, credit)
      for (let i = 1; i <= 3; i++) {
        const purRes = await req(baseUrl, 'POST', '/api/invoices/purchase', {
          token: rep1Token,
          body: {
            supplierId: supplier.id,
            warehouseId: van1Id,
            representativeId: rep1.id,
            cashboxId: rep1Cb.id,
            paymentType: 'credit',
            paidAmount: 0,
            items: [{ productId: prod2.id, productName: prod2.name, unit: 'كرتونة', quantity: 5, unitPrice: 50 }],
            notes: `فاتورة شراء رقم ${i}`,
          },
        });
        assert.equal(purRes.status, 201, `purchase ${i} failed: ${JSON.stringify(purRes.json)}`);
        const pid = purRes.json.invoice.id;
        createdPurchaseIds.push(pid);
        if (purRes.json.invoice.status === 'draft') {
          const confRes = await req(baseUrl, 'POST', `/api/invoices/${pid}/confirm`, {
            token: adminToken,
            body: {},
          });
          assert.equal(confRes.status, 200, `confirm purchase ${i} failed: ${JSON.stringify(confRes.json)}`);
        }
      }

      // 4 customer collections (via custody collections endpoint: 4 x 100 = 400 EGP)
      for (let i = 1; i <= 4; i++) {
        const colRes = await req(baseUrl, 'POST', '/api/treasury/custody/collections', {
          token: rep1Token,
          body: {
            representativeId: rep1.id,
            customerId: customer.id,
            invoiceId: createdSaleIds[i],
            amount: 100,
            relatedDocType: 'sales',
            relatedDocId: createdSaleIds[i],
            relatedDocNumber: `SOURCE-SALE-${i}`,
            notes: `تحصيل عميل رقم ${i}`,
          },
        });
        assert.equal(colRes.status, 201, `collection ${i} failed: ${JSON.stringify(colRes.json)}`);
        assert.equal(colRes.json.entry?.relatedDocType, 'rep_custody_collection', 'Standalone rep collection must not masquerade as an invoice payment');
        assert.equal(colRes.json.entry?.relatedDocId, colRes.json.entry?.id, 'Standalone custody receipt must reference its own ledger entry');
        assert.equal(colRes.json.entry?.relatedDocNumber, colRes.json.entry?.entryNumber);
        collectionIds.push(colRes.json.entry?.id || colRes.json.id);
      }
      const afterIndependentCollections = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      for (const saleId of createdSaleIds.slice(1)) {
        const untouchedSale = afterIndependentCollections.invoices.find((inv) => inv.id === saleId);
        assert.ok(untouchedSale, `expected source invoice ${saleId}`);
        assert.equal(Number(untouchedSale.paidAmount || 0), 0, 'rep customer-balance collection must not update invoice paid amount');
        assert.equal(Number(untouchedSale.remainingAmount || 0), Number(untouchedSale.grandTotal || 0), 'rep customer-balance collection must not update invoice remaining amount');
        assert.equal((untouchedSale.payments || []).length, 0, 'rep customer-balance collection must not create invoice payment rows');
      }

      // 1 sales return (cash refund on sale 1: 1 carton prod1 = 120)
      const srRes = await req(baseUrl, 'POST', '/api/invoices/returns', {
        token: adminToken,
        body: {
          originalInvoiceId: createdSaleIds[0],
          type: 'sales_return',
          refundType: 'cash',
          cashboxId: rep1Cb.id,
          items: [{ productId: prod1.id, quantity: 1, unit: 'كرتونة', unitPrice: 120 }],
          reason: 'مرتجع مبيعات نقدي للاختبار',
        },
      });
      assert.equal(srRes.status, 201, `sales return failed: ${JSON.stringify(srRes.json)}`);
      salesReturnDoc = srRes.json.returnRecord || srRes.json.invoiceReturn || srRes.json;
      assert.equal(salesReturnDoc.relatedDocType, 'sales');
      assert.equal(salesReturnDoc.relatedDocId, createdSaleIds[0]);

      // 1 purchase return (credit on purchase 1: 2 cartons prod2 = 100 — must NOT be subtracted from cash netSettlementAmount!)
      const prRes = await req(baseUrl, 'POST', '/api/invoices/returns', {
        token: adminToken,
        body: {
          originalInvoiceId: createdPurchaseIds[0],
          type: 'purchase_return',
          refundType: 'credit',
          items: [{ productId: prod2.id, quantity: 2, unit: 'كرتونة', unitPrice: 50 }],
          reason: 'مرتجع مشتريات آجل للاختبار',
        },
      });
      assert.equal(prRes.status, 201, `purchase return failed: ${JSON.stringify(prRes.json)}`);
      purchaseReturnDoc = prRes.json.returnRecord || prRes.json.invoiceReturn || prRes.json;
      assert.equal(purchaseReturnDoc.relatedDocType, 'purchase');
      assert.equal(purchaseReturnDoc.relatedDocId, createdPurchaseIds[0]);

      // 1 custody expense submitted by rep1 via rep custody endpoint
      const expRes = await req(baseUrl, 'POST', '/api/treasury/custody/expenses', {
        token: rep1Token,
        body: {
          representativeId: rep1.id,
          category: 'وقود ومواصلات',
          amount: 50,
          relatedDocType: 'purchase',
          relatedDocId: createdPurchaseIds[0],
          relatedDocNumber: 'SOURCE-PURCHASE-001',
          notes: 'مصروف عهدة ميداني للاختبار',
        },
      });
      assert.equal(expRes.status, 201, `custody expense failed: ${JSON.stringify(expRes.json)}`);
      standaloneExpenseDoc = expRes.json.expense || expRes.json.record || expRes.json;
      assert.equal(standaloneExpenseDoc.relatedDocType, 'purchase');
      assert.equal(standaloneExpenseDoc.relatedDocId, createdPurchaseIds[0]);
      assert.equal(standaloneExpenseDoc.relatedDocNumber, 'SOURCE-PURCHASE-001');

      // 1 financial transfer (rep1 -> owner: 200 EGP awaiting_receipt)
      const ftRes = await req(baseUrl, 'POST', '/api/inventory/rep-transfers', {
        token: rep1Token,
        body: {
          representativeId: rep1.id,
          direction: 'rep_to_owner',
          amount: 200,
          cashboxId: mainDrawer.id,
          notes: 'توريد جزئي من المندوب',
        },
      });
      assert.equal(ftRes.status, 201, `rep transfer failed: ${JSON.stringify(ftRes.json)}`);
      repCashTransferDoc = ftRes.json.transfer || ftRes.json;
    });

    // 4. Verify pending summary WITHOUT passing transferOrderId captures standalone expense + all docs + remaining goods reconciliation
    let pendingSummary;
    await step(`[${label}] 4. Pending summary captures ALL 16 ops including standalone expense & reconciled remaining goods`, async () => {
      const sumRes = await req(baseUrl, 'GET', `/api/inventory/rep-settlements/pending-summary?representativeId=${rep1.id}`, {
        token: rep1Token,
      });
      assert.equal(sumRes.status, 200, JSON.stringify(sumRes.json));
      pendingSummary = sumRes.json.summary;
      assert.equal(pendingSummary.counts.salesInvoices, 5, 'Must include all 5 sales invoices');
      assert.equal(pendingSummary.counts.purchaseInvoices, 3, 'Must include all 3 purchase invoices');
      assert.ok(pendingSummary.counts.collections >= 4, 'Must include at least 4 collections');
      assert.equal(pendingSummary.counts.returns, 2, 'Must include sales return + purchase return');
      assert.equal(pendingSummary.counts.expenses, 1, 'Must include standalone expenses_incomes row!');
      assert.ok(pendingSummary.counts.transfers >= 1, 'Must include financial transfer');

      // Check remainingGoods reconciliation columns:
      // prod1: received 30, sold 10 (5x2), inbound sales return 1 => remaining = 21
      const rg1 = pendingSummary.remainingGoods.find((g) => g.productId === prod1.id);
      assert.ok(rg1, 'prod1 must be in remainingGoods');
      assert.equal(round3(rg1.receivedQty), 30);
      assert.equal(round3(rg1.soldQty), 10);
      assert.equal(round3(rg1.inboundReturnQty), 1);
      assert.equal(round3(rg1.remainingQty), 21);
      assert.equal(round3(rg1.reconciledRemainingQty), 21);

      // prod2: received 20, purchased 15 (3x5), outbound purchase return 2 => remaining = 33
      const rg2 = pendingSummary.remainingGoods.find((g) => g.productId === prod2.id);
      assert.ok(rg2, 'prod2 must be in remainingGoods');
      assert.equal(round3(rg2.receivedQty), 20);
      assert.equal(round3(rg2.purchasedQty), 15);
      assert.equal(round3(rg2.outboundReturnQty), 2);
      assert.equal(round3(rg2.remainingQty), 33);
      assert.equal(round3(rg2.reconciledRemainingQty), 33);

      // Check netSettlementAmount excludes credit purchase return (100 EGP)
      assert.equal(round2(pendingSummary.totals.cashSalesReturnsAmount), 120, JSON.stringify(pendingSummary.operations.filter((o) => o.kind === 'return')));
      assert.equal(round2(pendingSummary.totals.creditReturnsAmount), 100);
    });

    // 5. Rep clicks send-all (linked to transferOrder) + idempotent retry + empty resend blocked
    let batch;
    await step(`[${label}] 5. Rep sends ALL operations in one batch; retry deduplicated; empty second send blocked`, async () => {
      const sendKey = `SENDALL-24-${label}`;
      const sendRes = await req(baseUrl, 'POST', '/api/inventory/rep-settlements/send-all', {
        token: rep1Token,
        headers: { 'Idempotency-Key': sendKey },
        body: { representativeId: rep1.id, transferOrderId: transferOrder.id, notes: 'إرسال الكل للاعتماد' },
      });
      assert.equal(sendRes.status, 201, JSON.stringify(sendRes.json));
      batch = sendRes.json.batch;
      assert.equal(batch.lifecycleStatus, 'sent');
      assert.equal(batch.repCopyRetained, true);
      assert.ok(batch.operationsCount >= 16, `Expected operationsCount >= 16, got ${batch.operationsCount}`);

      // Retry same idempotency key
      const dupRes = await req(baseUrl, 'POST', '/api/inventory/rep-settlements/send-all', {
        token: rep1Token,
        headers: { 'Idempotency-Key': sendKey },
        body: { representativeId: rep1.id, transferOrderId: transferOrder.id },
      });
      assert.equal(dupRes.status, 200);
      assert.equal(dupRes.json.deduplicated, true);

      // Rep 2 cannot view Rep 1's batch
      const crossView = await req(baseUrl, 'GET', `/api/inventory/rep-settlements/${batch.id}`, { token: rep2Token });
      assert.equal(crossView.status, 403);

      // Fresh send-all with no new operations fails with 400 NO_PENDING_OPERATIONS
      const emptyRes = await req(baseUrl, 'POST', '/api/inventory/rep-settlements/send-all', {
        token: rep1Token,
        headers: { 'Idempotency-Key': `SENDALL-EMPTY-${label}` },
        body: { representativeId: rep1.id },
      });
      assert.equal(emptyRes.status, 400);
      assert.equal(emptyRes.json.code, 'NO_PENDING_OPERATIONS');
    });

    // 6. Admin reviews batch (sent -> received) then settles partial cash (250 EGP) using cashAmountToSettle + cashboxId
    const snapBeforeSettle = await fetchBootstrap(baseUrl, adminToken);
    const drawerBeforeSettle = round2(findMainDrawerCashbox(snapBeforeSettle).currentBalance);
    const repCbBeforeSettle = round2(findRepPersonalCashbox(snapBeforeSettle, rep1.id).currentBalance);

    await step(`[${label}] 6. Admin reviews (sent -> received) & settles partial cash (250 EGP) directly into drawer; idempotent retry`, async () => {
      // Rep forbidden from reviewing or settling
      assert.equal((await req(baseUrl, 'POST', `/api/inventory/rep-settlements/${batch.id}/review`, { token: rep1Token, body: {} })).status, 403);
      assert.equal((await req(baseUrl, 'POST', `/api/inventory/rep-settlements/${batch.id}/settle`, { token: rep1Token, body: {} })).status, 403);

      // Admin reviews
      const revRes = await req(baseUrl, 'POST', `/api/inventory/rep-settlements/${batch.id}/review`, {
        token: adminToken,
        body: { notes: 'جاري المراجعة' },
      });
      assert.equal(revRes.status, 200, JSON.stringify(revRes.json));
      assert.equal(revRes.json.batch.lifecycleStatus, 'received');

      // Balances unchanged during review!
      const sRev = await fetchBootstrap(baseUrl, adminToken);
      assert.equal(round2(findMainDrawerCashbox(sRev).currentBalance), drawerBeforeSettle);
      assert.equal(round2(findRepPersonalCashbox(sRev, rep1.id).currentBalance), repCbBeforeSettle);

      // Admin settles partial 250 EGP using cashAmountToSettle + cashboxId
      const stlRes = await req(baseUrl, 'POST', `/api/inventory/rep-settlements/${batch.id}/settle`, {
        token: adminToken,
        headers: { 'Idempotency-Key': `SETTLE-24-${label}` },
        body: { cashAmountToSettle: 250, cashboxId: mainDrawer.id, notes: 'تسوية جزئية 250' },
      });
      assert.equal(stlRes.status, 200, JSON.stringify(stlRes.json));
      assert.equal(stlRes.json.batch.lifecycleStatus, 'settled');
      assert.equal(stlRes.json.batch.repCopyRetained, false);
      assert.equal(round2(stlRes.json.cashSettledAmount), 250, 'Exact custom partial amount (250) must be settled!');

      // Retry settle -> deduplicated, zero double cash
      const stlDup = await req(baseUrl, 'POST', `/api/inventory/rep-settlements/${batch.id}/settle`, {
        token: adminToken,
        headers: { 'Idempotency-Key': `SETTLE-24-${label}` },
        body: { cashAmountToSettle: 250, cashboxId: mainDrawer.id },
      });
      assert.equal(stlDup.status, 200);
      assert.equal(stlDup.json.deduplicated, true);

      const sAfter = await fetchBootstrap(baseUrl, adminToken);
      assert.equal(round2(findMainDrawerCashbox(sAfter).currentBalance), round2(drawerBeforeSettle + 250));
      assert.equal(round2(findRepPersonalCashbox(sAfter, rep1.id).currentBalance), round2(repCbBeforeSettle - 250));
    });

    // 7. Verify EVERY document appears in its ORIGINAL native registry with linkedRepTransferId and ZERO duplicate rows or stock effects
    await step(`[${label}] 7. All 16+ documents appear in original native registries with zero duplicates & exact stock`, async () => {
      const sFinal = await fetchBootstrap(baseUrl, adminToken);

      // The native financial ledger must carry the same transfer reference as
      // the source invoice/return; linking only the business document is incomplete.
      const financialRes = await req(baseUrl, 'GET', '/api/records/financial_transactions?limit=500', { token: adminToken });
      assert.equal(financialRes.status, 200, JSON.stringify(financialRes.json));
      const financialRows = financialRes.json.items || financialRes.json.rows || financialRes.json.data?.items || financialRes.json.data?.rows || [];
      const saleCashRows = financialRows.filter((tx) => tx.relatedDocId === createdSaleIds[0]);
      assert.ok(saleCashRows.length > 0, 'Cash-at-invoice must create a native financial transaction');
      for (const tx of saleCashRows) {
        assert.equal(tx.linkedRepTransferId, transferOrder.id, 'Invoice cash transaction must link to the transfer order');
      }
      const returnCashRows = financialRows.filter((tx) => tx.relatedDocId === salesReturnDoc.id);
      assert.ok(returnCashRows.length > 0, 'Cash sales return must create a native financial transaction');
      for (const tx of returnCashRows) {
        assert.equal(tx.linkedRepTransferId, transferOrder.id, 'Sales-return financial transaction must link to the transfer order');
      }

      const salesInRegistry = sFinal.invoices.filter((i) => createdSaleIds.includes(i.id));
      assert.equal(salesInRegistry.length, 5, 'All 5 sales invoices must appear in native invoices registry');
      for (const inv of salesInRegistry) {
        assert.equal(inv.linkedRepTransferId, transferOrder.id);
      }

      const purchasesInRegistry = sFinal.invoices.filter((i) => createdPurchaseIds.includes(i.id));
      assert.equal(purchasesInRegistry.length, 3, 'All 3 purchase invoices must appear in native invoices registry');
      for (const inv of purchasesInRegistry) {
        assert.equal(inv.linkedRepTransferId, transferOrder.id);
      }

      const retIds = [salesReturnDoc.id, purchaseReturnDoc.id].filter(Boolean);
      const returnsInRegistry = sFinal.invoiceReturns.filter((r) => retIds.includes(r.id));
      assert.equal(returnsInRegistry.length, 2, 'Both returns must appear in native invoiceReturns registry');
      for (const r of returnsInRegistry) {
        assert.equal(r.linkedRepTransferId, transferOrder.id);
      }

      const expId = standaloneExpenseDoc.id;
      const expRegRes = await req(baseUrl, 'GET', `/api/treasury/custody/expenses?representativeId=${rep1.id}`, { token: adminToken });
      assert.equal(expRegRes.status, 200, JSON.stringify(expRegRes.json));
      const expList = expRegRes.json.expenses || expRegRes.json.records || expRegRes.json.items || [];
      const expInRegistry = expList.find((e) => e.id === expId);
      assert.ok(expInRegistry, `Custody expense ${expId} must appear in native /api/treasury/custody/expenses registry`);
      assert.equal(expInRegistry.relatedDocType, 'purchase');
      assert.equal(expInRegistry.relatedDocId, createdPurchaseIds[0]);
      assert.equal(expInRegistry.relatedDocNumber, 'SOURCE-PURCHASE-001');
      assert.equal(expInRegistry.linkedRepTransferId, transferOrder.id);

      const trId = repCashTransferDoc.id;
      const trInRegistry = sFinal.repTransfers.find((t) => t.id === trId);
      assert.ok(trInRegistry, 'Financial transfer must appear in native repTransfers registry');
      assert.equal(trInRegistry.linkedRepTransferId, transferOrder.id);

      // Stock unchanged by settlement!
      assert.equal(Number(sFinal.products.find((p) => p.id === prod1.id).stockPerWarehouse[van1Id]), 21);
      assert.equal(Number(sFinal.products.find((p) => p.id === prod2.id).stockPerWarehouse[van1Id]), 33);

      // Original source document endpoint works for custody_expense and sales_invoice
      const srcExp = await req(baseUrl, 'GET', `/api/sync/source-document?docType=custody_expense&docId=${encodeURIComponent(expId)}`, { token: adminToken });
      assert.equal(srcExp.status, 200, JSON.stringify(srcExp.json));
      assert.equal(srcExp.json.document?.id, expId);

      const srcSale = await req(baseUrl, 'GET', `/api/sync/source-document?docType=sales_invoice&docId=${encodeURIComponent(createdSaleIds[0])}`, { token: adminToken });
      assert.equal(srcSale.status, 200);
      assert.equal(srcSale.json.document?.id, createdSaleIds[0]);

      const srcPurchase = await req(baseUrl, 'GET', `/api/sync/source-document?docType=purchase_invoice&docId=${encodeURIComponent(createdPurchaseIds[0])}`, { token: adminToken });
      assert.equal(srcPurchase.status, 200);
      assert.equal(srcPurchase.json.document?.id, createdPurchaseIds[0]);

      const srcSalesReturn = await req(baseUrl, 'GET', `/api/sync/source-document?docType=sales_return&docId=${encodeURIComponent(salesReturnDoc.id)}`, { token: adminToken });
      assert.equal(srcSalesReturn.status, 200);
      assert.equal(srcSalesReturn.json.document?.id, salesReturnDoc.id);

      const srcPurchaseReturn = await req(baseUrl, 'GET', `/api/sync/source-document?docType=purchase_return&docId=${encodeURIComponent(purchaseReturnDoc.id)}`, { token: adminToken });
      assert.equal(srcPurchaseReturn.status, 200);
      assert.equal(srcPurchaseReturn.json.document?.id, purchaseReturnDoc.id);

      const srcRepTransfer = await req(baseUrl, 'GET', `/api/sync/source-document?docType=rep_transfer&docId=${encodeURIComponent(repCashTransferDoc.id)}`, { token: adminToken });
      assert.equal(srcRepTransfer.status, 200);
      assert.equal(srcRepTransfer.json.document?.id, repCashTransferDoc.id);

      // Integrated report deduplicates expenses and computes cash-only net settlement
      const repReport = await req(baseUrl, 'GET', `/api/inventory/rep-item-transfers/report?search=${encodeURIComponent(transferOrder.requestNumber)}`, { token: adminToken });
      assert.equal(repReport.status, 200);
      const row = repReport.json.rows.find((r) => r.id === transferOrder.id);
      assert.ok(row);
      assert.equal(row.lifecycleStatus, 'settled');
      assert.equal(round2(row.expensesTotal), 50);
    });

    // 8. Verify legacy settle payload alias (cashSettledAmount + targetCashboxId) also works cleanly
    await step(`[${label}] 8. Legacy settle payload alias (cashSettledAmount + targetCashboxId) supported without silent ignore`, async () => {
      const exp2 = await req(baseUrl, 'POST', '/api/treasury/custody/expenses', {
        token: rep1Token,
        body: { representativeId: rep1.id, category: 'اتصالات', amount: 10, notes: 'اختبار التوافق' },
      });
      assert.equal(exp2.status, 201, JSON.stringify(exp2.json));
      const send2 = await req(baseUrl, 'POST', '/api/inventory/rep-settlements/send-all', {
        token: rep1Token,
        headers: { 'Idempotency-Key': `SENDALL-ALIAS-${label}` },
        body: { representativeId: rep1.id },
      });
      assert.equal(send2.status, 201, JSON.stringify(send2.json));
      const b2 = send2.json.batch;

      const sBefore2 = await fetchBootstrap(baseUrl, adminToken);
      const drBefore2 = round2(findMainDrawerCashbox(sBefore2).currentBalance);
      const stl2 = await req(baseUrl, 'POST', `/api/inventory/rep-settlements/${b2.id}/settle`, {
        token: adminToken,
        headers: { 'Idempotency-Key': `SETTLE-ALIAS-${label}` },
        body: { cashSettledAmount: 75, targetCashboxId: mainDrawer.id },
      });
      assert.equal(stl2.status, 200, JSON.stringify(stl2.json));
      assert.equal(round2(stl2.json.cashSettledAmount), 75);
      const sAfter2 = await fetchBootstrap(baseUrl, adminToken);
      assert.equal(round2(findMainDrawerCashbox(sAfter2).currentBalance), round2(drBefore2 + 75));
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

await runSuite('JSON-LEDGER', false);
await runSuite('POSTGRES-PGMEM', true);
console.log(`\nALL FULL TRANSFER ORDERS & CUSTODY LIFECYCLE TESTS PASSED (${totalPassed}/16 checks).`);
