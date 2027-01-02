import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_final_e2e_audit_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'test_jwt_secret_key_for_final_e2e_audit_2026';
for (const k of [
  'DATABASE_URL', 'PG_CONNECTION_STRING', 'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE',
  'DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME',
]) delete process.env[k];

const { newDb } = await import('pg-mem');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { runDataMigration } = await import('../db/migrator.js');
const { computeReservedQtyByProductPgTx } = await import('../utils/stockAvailabilityGuard.js');
const MemPool = newDb({ autoCreateForeignKeyIndices: true }).adapters.createPg().Pool;
const memPool = new MemPool();
const pgPool = {
  query: (sql, params) => memPool.query(sql, params),
  async connect() { const client = await memPool.connect(); return { query: (sql, params) => client.query(sql, params), release: () => client.release() }; },
  async end() { await memPool.end(); },
};
setInjectedPool(pgPool);
resetPgModeCache();
const schemaResult = await initializeSchema();
if (!schemaResult?.success) throw new Error('Final E2E PostgreSQL schema initialization failed: ' + JSON.stringify(schemaResult));
const { createApiApp } = await import('../app.js');
const { hashPasswordBcrypt } = await import('../utils/crypto.js');
const { evaluateCartPricingAndOffers, computeOfferFeasibility } = await import('../db/stores/marketingStore.js');
const { computeReservedQtyByProductPgTx } = await import('../utils/stockAvailabilityGuard.js');

const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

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
  try { json = await res.json(); } catch { json = null; }
  return { status: res.status, json, ok: res.ok };
}

const results = [];
async function check(section, name, fn) {
  try {
    const detail = await fn();
    results.push({ section, name, status: 'PASS', detail: detail || '' });
    console.log(`[PASS] [${section}] ${name}${detail ? ` -> ${detail}` : ''}`);
  } catch (err) {
    results.push({ section, name, status: 'FAIL', detail: err?.message || String(err) });
    console.log(`[FAIL] [${section}] ${name} -> ${err?.message || String(err)}`);
  }
}


try {
  // Seed minimal isolated JSON DB
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const adminPw = await hashPasswordBcrypt('Admin@12345');
  const repPw = await hashPasswordBcrypt('Rep@12345');
  const custPw = await hashPasswordBcrypt('Cust@12345');

  const db = {
  db.users = [
    { id: 'u-admin', username: 'admin', passwordHash: adminPw, name: 'المدير', role: 'admin', isActive: true, status: 'active', permissions: {}, createdAt: now },
    { id: 'u-rep1', username: 'rep1', passwordHash: repPw, name: 'أحمد مندوب', role: 'representative', isActive: true, status: 'active', permissions: { canCreateSales: true, canCreateCollection: true, canCreateExpense: true, canCreateReturns: true }, createdAt: now },
    { id: 'u-cust1', username: 'cust1', passwordHash: custPw, name: 'متجر الهدى', role: 'customer', isActive: true, status: 'active', permissions: {}, createdAt: now },
  ];
  db.warehouses = [
    { id: 'wh-main', name: 'المخزن الرئيسي', code: 'MAIN', isDefault: true, status: 'active', createdAt: now },
    { id: 'wh-van1', name: 'سيارة أحمد', code: 'VAN-1', isDefault: false, status: 'active', createdAt: now },
  ];
  db.representatives = [
    { id: 'rep-1', userId: 'u-rep1', name: 'أحمد مندوب', code: 'REP-01', phone: '01000000001', warehouseId: 'wh-van1', currentBalance: 0, status: 'active', createdAt: now },
  ];
  db.customers = [
    { id: 'cust-1', userId: 'u-cust1', name: 'متجر الهدى', shopName: 'متجر الهدى', phone: '01111111111', currentBalance: 5000, creditLimit: 50000, allowCredit: true, defaultSaleChannel: 'wholesale', accountStatus: 'active', status: 'active', createdAt: now },
  ];
  db.customerMinOrderOverrides = [
    { customerId: 'cust-1', minOrderAmount: 1000, isExempt: false, isTargeted: true, updatedAt: now },
  ];
  db.cashboxes = [
    { id: 'cb-drawer', name: 'الدرج', code: 'CB-DRAWER', subtype: 'drawer', accountType: 'cashbox', openingBalance: 20000, currentBalance: 20000, isDefault: true, isActive: true, status: 'active', createdAt: now },
    { id: 'cb-rep-1', name: 'عهدة أحمد مندوب', code: 'CB-REP-1', subtype: 'rep_cashbox', accountType: 'cashbox', representativeId: 'rep-1', openingBalance: 0, currentBalance: 0, isDefault: false, isActive: true, status: 'active', createdAt: now },
  ];
  db.productGroups = [
    { id: 'grp-food', name: 'مواد غذائية', status: 'active', sortOrder: 1, createdAt: now },
    { id: 'grp-drinks', name: 'مشروبات', status: 'active', sortOrder: 2, createdAt: now },
  ];
  db.categories = [
    { id: 'cat-chips', name: 'شيبسي', groupId: 'grp-food', groupName: 'مواد غذائية', status: 'active', sortOrder: 1, createdAt: now },
    { id: 'cat-soda', name: 'مياه غازية', groupId: 'grp-drinks', groupName: 'مشروبات', status: 'active', sortOrder: 1, createdAt: now },
  ];
  db.products = [
    { id: 'prd-a', code: 'P-A', name: 'شيبسي عائلي طماطم', category: 'شيبسي', categoryId: 'cat-chips', groupId: 'grp-food', groupName: 'مواد غذائية', baseUnit: 'كرتونة', purchasePrice: 100, sellingPrice: 150, wholesaleSellingPrice: 150, retailSellingPrice: 165, wholesaleVisible: true, retailVisible: true, stockPerWarehouse: { 'wh-main': 500, 'wh-van1': 0 }, status: 'active', createdAt: now },
    { id: 'prd-b', code: 'P-B', name: 'كولا لتر', category: 'مياه غازية', categoryId: 'cat-soda', groupId: 'grp-drinks', groupName: 'مشروبات', baseUnit: 'كرتونة', purchasePrice: 50, sellingPrice: 80, wholesaleSellingPrice: 80, retailSellingPrice: 90, wholesaleVisible: true, retailVisible: true, stockPerWarehouse: { 'wh-main': 300, 'wh-van1': 0 }, status: 'active', createdAt: now },
  ];
  db.invoices = [];
  db.invoiceReturns = [];
  db.orders = [];
  db.repItemTransfers = [];
  db.repCustodyOperations = [];
  db.repCustodyReturnRequests = [];
  db.stockMovements = [];
  db.financialTransactions = [];
  db.treasuryTransfers = [];
  db.repCustodyLedger = [];
  db.custodyExpenses = [];
  db.employees = [];
  db.offers = [];
  };
  const migration = await runDataMigration(db, 'Final E2E PostgreSQL fixture', { targetPool: pgPool });
  assert.equal(migration.success, true, 'Final E2E PostgreSQL fixture migration failed: ' + JSON.stringify(migration.errors || migration));

  const readPgSnapshot = async () => {
    const [products, cashboxes, customers, transfers, groups, categories, offers] = await Promise.all([
      pgPool.query('SELECT * FROM products ORDER BY id'),
      pgPool.query('SELECT * FROM cashboxes ORDER BY id'),
      pgPool.query('SELECT * FROM customers ORDER BY id'),
      pgPool.query('SELECT * FROM treasury_transfers ORDER BY created_at, id'),
      pgPool.query('SELECT * FROM product_groups ORDER BY id'),
      pgPool.query('SELECT * FROM product_categories ORDER BY id'),
      pgPool.query('SELECT * FROM marketing_offers ORDER BY priority DESC, created_at DESC'),
    ]);
    return {
      products: products.rows.map(p => ({ id:p.id, name:p.name, code:p.code, category:p.category, categoryId:p.category_id, groupId:p.group_id, groupName:p.group_name, baseUnit:p.base_unit, purchasePrice:Number(p.purchase_price||0), sellingPrice:Number(p.selling_price||0), wholesaleSellingPrice:Number(p.wholesale_selling_price??p.selling_price??0), retailSellingPrice:Number(p.retail_selling_price??p.selling_price??0), stockPerWarehouse:p.stock_per_warehouse||{}, status:p.status })),
      cashboxes: cashboxes.rows.map(x => ({ id:x.id, currentBalance:Number(x.current_balance||0), subtype:x.subtype, representativeId:x.representative_id })),
      customers: customers.rows.map(x => ({ id:x.id, currentBalance:Number(x.current_balance||0) })),
      treasuryTransfers: transfers.rows.map(x => ({ id:x.id, sourceCashboxId:x.source_cashbox_id, targetCashboxId:x.target_cashbox_id })),
      productGroups: groups.rows.map(x => ({ id:x.id, name:x.name, image:x.image })),
      categories: categories.rows.map(x => ({ id:x.id, name:x.name, image:x.image, groupId:x.group_id })),
      marketingOffers: offers.rows.map(x => ({ ...x, bundleItems:x.bundle_items, saleChannel:x.sale_channel, isActive:x.is_active, isPublished:x.is_published, offerType:x.offer_type, discountValue:Number(x.discount_value||0), targetBrandIds:x.target_brand_ids, targetCustomerGroups:x.target_customer_groups })),
    };
  };
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  // Login tokens
  const adminLogin = await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'admin', password: 'Admin@12345' } });
  const repLogin = await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'rep1', password: 'Rep@12345' } });
  const custLogin = await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'cust1', password: 'Cust@12345' } });
  assert.equal(adminLogin.status, 200, `admin login failed: ${JSON.stringify(adminLogin.json)}`);
  assert.equal(repLogin.status, 200, `rep login failed: ${JSON.stringify(repLogin.json)}`);
  assert.equal(custLogin.status, 200, `cust login failed: ${JSON.stringify(custLogin.json)}`);
  const adminToken = adminLogin.json.accessToken;
  const repToken = repLogin.json.accessToken;
  const custToken = custLogin.json.accessToken;

  // =========================================================================
  // SEC 4: GOODS CUSTODY SCENARIO (100 delivered -> 35 sold -> 15 sales return -> return request -> approve/reject)
  // =========================================================================
  let transferId1 = null;
  let saleInvId1 = null;

  await check('Sec4', 'Transfer 100 units admin->rep (execute then manual receive; double receive blocked)', async () => {
    const createRes = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
      token: adminToken,
      body: {
        representativeId: 'rep-1',
        sourceWarehouseId: 'wh-main',
        targetWarehouseId: 'wh-van1',
        transferMode: 'custody_dispatch',
        items: [{ productId: 'prd-a', requestedQty: 100, unit: 'كرتونة' }],
        autoDispatch: true,
        notes: 'صرف عهدة 100 كرتونة',
      },
    });
    assert.equal(createRes.status, 201, `create transfer failed: ${JSON.stringify(createRes.json)}`);
    transferId1 = createRes.json.request?.id || createRes.json.id;

    // Confirm receipt by rep
    const recv1 = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${transferId1}/status`, {
      token: repToken,
      body: { status: 'received', receivedItems: [{ productId: 'prd-a', unit: 'قطعة', actualReceivedQty: 100 }] },
    });
    assert.equal(recv1.status, 200, `rep receive failed: ${JSON.stringify(recv1.json)}`);

    // Double receive must be blocked
    const recv2 = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${transferId1}/status`, {
      token: repToken,
      body: { status: 'received' },
    });
    assert.ok(recv2.status >= 400, `double receive should fail, got ${recv2.status}`);

    const snap = await readPgSnapshot();
    const prdA = snap.products.find((p) => p.id === 'prd-a');
    assert.equal(prdA.stockPerWarehouse['wh-main'], 400, `main should be 400, got ${prdA.stockPerWarehouse['wh-main']}`);
    assert.equal(prdA.stockPerWarehouse['wh-van1'], 100, `van should be 100, got ${prdA.stockPerWarehouse['wh-van1']}`);
    return `transfer=${transferId1}, main=400, van=100, doubleReceive=${recv2.status}`;
  });

  await check('Sec4', 'Sell 35 units from van -> van stock 65, custody remaining 65', async () => {
    const saleRes = await req(baseUrl, 'POST', '/api/invoices/sales', {
      token: repToken,
      body: {
        customerId: 'cust-1',
        warehouseId: 'wh-van1',
        saleChannel: 'wholesale',
        paymentType: 'cash',
        paidAmount: 5250,
        linkedRepTransferId: transferId1,
        items: [{ productId: 'prd-a', productName: 'شيبسي عائلي طماطم', quantity: 35, unit: 'كرتونة', unitFactor: 1, unitPrice: 150 }],
      },
    });
    assert.equal(saleRes.status, 201, `sale failed: ${JSON.stringify(saleRes.json)}`);
    saleInvId1 = saleRes.json.invoice?.id || saleRes.json.id;

    const stmtRes = await req(baseUrl, 'GET', '/api/inventory/rep-custody/statement?repId=rep-1', { token: adminToken });
    assert.equal(stmtRes.status, 200);
    const itA = stmtRes.json.statement.itemsSummary.find((i) => i.productId === 'prd-a');
    assert.equal(itA.receivedQty, 100);
    assert.equal(itA.deliveredToCustomersQty, 35);
    assert.equal(itA.remainingCustodyQty, 65);
    assert.equal(itA.vanPhysicalStockQty, 65);
    return `inv=${saleInvId1}, received=100, delivered=35, remaining=65, van=65`;
  });

  await check('Sec4', 'Sales return 15 units into van -> van stock 80, custody remaining 80', async () => {
    const retRes = await req(baseUrl, 'POST', '/api/invoices/returns', {
      token: adminToken,
      body: {
        type: 'sales_return',
        originalInvoiceId: saleInvId1,
        warehouseId: 'wh-van1',
        items: [{ productId: 'prd-a', productName: 'شيبسي عائلي طماطم', quantity: 15, unit: 'كرتونة', unitFactor: 1, unitPrice: 150 }],
        reason: 'مرتجع عميل اختبار',
      },
    });
    assert.equal(retRes.status, 201, `sales return failed: ${JSON.stringify(retRes.json)}`);
    const stmtRes = await req(baseUrl, 'GET', '/api/inventory/rep-custody/statement?repId=rep-1', { token: adminToken });
    const itA = stmtRes.json.statement.itemsSummary.find((i) => i.productId === 'prd-a');
    assert.equal(itA.vanPhysicalStockQty, 80, `van should be 80, got ${itA.vanPhysicalStockQty}`);
    assert.equal(itA.remainingCustodyQty, 80, `remaining custody should be 80, got ${itA.remainingCustodyQty}`);
    return `van=80, remainingCustody=80 (received=${itA.receivedQty}, delivered=${itA.deliveredToCustomersQty})`;
  });

  await check('Sec4', 'Return request 30 units van->main: reject preserves stock; approve moves ONCE (van 50, main 430)', async () => {
    const rejReq = await req(baseUrl, 'POST', '/api/inventory/rep-custody/return-requests', {
      token: repToken,
      body: { productId: 'prd-a', quantity: 10, targetWarehouseId: 'wh-main', notes: 'طلب مرفوض' },
    });
    assert.equal(rejReq.status, 201, `return req failed: ${JSON.stringify(rejReq.json)}`);
    const rejId = rejReq.json.request?.id;
    const rejRes = await req(baseUrl, 'POST', `/api/inventory/rep-custody/return-requests/${rejId}/reject`, {
      token: adminToken,
      body: { rejectionReason: 'كمية غير مطابقة' },
    });
    assert.equal(rejRes.status, 200);
    let snap = await readPgSnapshot();
    assert.equal(snap.products.find((p) => p.id === 'prd-a').stockPerWarehouse['wh-van1'], 80);

    // Approve 30 units return request
    const appReq = await req(baseUrl, 'POST', '/api/inventory/rep-custody/return-requests', {
      token: repToken,
      body: { productId: 'prd-a', quantity: 30, targetWarehouseId: 'wh-main', notes: 'مرتجع 30 كرتونة' },
    });
    assert.equal(appReq.status, 201, `app return req failed: ${JSON.stringify(appReq.json)}`);
    const appId = appReq.json.request?.id;
    const appRes = await req(baseUrl, 'POST', `/api/inventory/rep-custody/return-requests/${appId}/approve`, {
      token: adminToken,
      body: { approvedNotes: 'تم الاستلام الفعلي' },
    });
    assert.equal(appRes.status, 200, `approve failed: ${JSON.stringify(appRes.json)}`);

    // Double approve blocked
    const dupApp = await req(baseUrl, 'POST', `/api/inventory/rep-custody/return-requests/${appId}/approve`, {
      token: adminToken,
      body: {},
    });
    assert.ok(dupApp.status >= 400, `double approve must fail, got ${dupApp.status}`);

    snap = await readPgSnapshot();
    const prdA = snap.products.find((p) => p.id === 'prd-a');
    assert.equal(prdA.stockPerWarehouse['wh-van1'], 50, `van should be 50, got ${prdA.stockPerWarehouse['wh-van1']}`);
    assert.equal(prdA.stockPerWarehouse['wh-main'], 430, `main should be 430, got ${prdA.stockPerWarehouse['wh-main']}`);

    const stmtRes = await req(baseUrl, 'GET', '/api/inventory/rep-custody/statement?repId=rep-1', { token: adminToken });
    const itA = stmtRes.json.statement.itemsSummary.find((i) => i.productId === 'prd-a');
    assert.equal(itA.remainingCustodyQty, 50, `remainingCustodyQty should be 50, got ${itA.remainingCustodyQty}`);
    return `main=430, van=50, remainingCustody=50, doubleApprove=${dupApp.status}`;
  });

  // Check RBAC cost leak on rep-custody/statement
  await check('Sec6-RBAC', 'Rep cannot see purchasePrice/custodyValueAtCost in /api/inventory/rep-custody/statement', async () => {
    const res = await req(baseUrl, 'GET', '/api/inventory/rep-custody/statement?repId=rep-1', { token: repToken });
    assert.equal(res.status, 200);
    const itA = res.json.statement.itemsSummary.find((i) => i.productId === 'prd-a');
    const leaked = (itA?.purchasePrice || 0) > 0 || (itA?.custodyValueAtCost || 0) > 0 || (res.json.statement.totals?.totalCustodyCostValue || 0) > 0;
    assert.equal(leaked, false, `COST LEAKED TO REP: purchasePrice=${itA?.purchasePrice}, custodyValueAtCost=${itA?.custodyValueAtCost}, totalCustodyCostValue=${res.json.statement.totals?.totalCustodyCostValue}`);
    return `purchasePrice=${itA?.purchasePrice}, custodyValueAtCost=${itA?.custodyValueAtCost}`;
  });

  // Check dateFrom filter bug in getRepCustodyStatement
  await check('Sec6-DateFilter', 'getRepCustodyStatement respects future dateFrom for repItemTransfers', async () => {
    const res = await req(baseUrl, 'GET', '/api/inventory/rep-custody/statement?repId=rep-1&dateFrom=2099-01-01', { token: adminToken });
    assert.equal(res.status, 200);
    const transferRows = res.json.statement.ledger.filter((r) => r.docType === 'custody_dispatch' || r.docType === 'rep_item_transfer');
    assert.equal(transferRows.length, 0, `BUG: dateFrom=2099-01-01 still returned ${transferRows.length} repItemTransfers rows!`);
    return `transferRows=0`;
  });

  // =========================================================================
  // SEC 5: FINANCIAL CUSTODY EXACT NUMBERS (5000 + 2000 - 300 - 4000 = 2700)
  // =========================================================================
  await check('Sec5', 'Financial custody exact flow: +5000 handover, +2000 collection, -300 approved exp, -4000 remittance -> 2700', async () => {
    const h = await req(baseUrl, 'POST', '/api/treasury/custody/handovers', {
      token: adminToken,
      body: { sourceCashboxId: 'cb-drawer', targetRepId: 'rep-1', targetCashboxId: 'cb-rep-1', amount: 5000, date: today, notes: 'صرف عهدة 5000' },
    });
    assert.equal(h.status, 201, `handover failed: ${JSON.stringify(h.json)}`);
    const hId = h.json.transfer?.id;
    if (hId && h.json.transfer?.status !== 'completed') {
      if (h.json.transfer?.status === 'pending_approval') {
        await req(baseUrl, 'POST', `/api/treasury/transfers/${hId}/approve`, { token: adminToken, body: {} });
      }
      await req(baseUrl, 'POST', `/api/treasury/transfers/${hId}/confirm-receipt`, { token: repToken, body: {} });
    }

    const col = await req(baseUrl, 'POST', '/api/treasury/custody/collections', {
      token: repToken,
      body: { representativeId: 'rep-1', customerId: 'cust-1', amount: 2000, date: today, notes: 'تحصيل عميل 2000' },
    });
    assert.equal(col.status, 201, `collection failed: ${JSON.stringify(col.json)}`);

    const exp = await req(baseUrl, 'POST', '/api/treasury/custody/expenses', {
      token: repToken,
      body: { representativeId: 'rep-1', amount: 300, category: 'وقود', description: 'بنزين', expenseDate: today },
    });
    assert.equal(exp.status, 201, `expense failed: ${JSON.stringify(exp.json)}`);
    const expId = exp.json.expense?.id || exp.json.id;
    const expApp = await req(baseUrl, 'POST', `/api/treasury/custody/expenses/${expId}/approve`, {
      token: adminToken,
      body: { notes: 'معتمد' },
    });
    assert.equal(expApp.status, 200, `expense approve failed: ${JSON.stringify(expApp.json)}`);

    const dep = await req(baseUrl, 'POST', '/api/treasury/custody/deposits', {
      token: adminToken,
      body: { sourceRepId: 'rep-1', sourceCashboxId: 'cb-rep-1', targetCashboxId: 'cb-drawer', amount: 4000, date: today, notes: 'توريد للدرج' },
    });
    assert.equal(dep.status, 201, `deposit failed: ${JSON.stringify(dep.json)}`);
    const dId = dep.json.transfer?.id;
    if (dId && dep.json.transfer?.status !== 'completed') {
      if (dep.json.transfer?.status === 'pending_approval') {
        await req(baseUrl, 'POST', `/api/treasury/transfers/${dId}/approve`, { token: adminToken, body: {} });
      }
      await req(baseUrl, 'POST', `/api/treasury/transfers/${dId}/confirm-receipt`, { token: adminToken, body: {} });
    }

    const stmt = await req(baseUrl, 'GET', `/api/treasury/custody/statement?representativeId=rep-1`, { token: adminToken });
    assert.equal(stmt.status, 200, `custody stmt failed: ${JSON.stringify(stmt.json)}`);
    const closing = stmt.json.statement.summary.closingBalance;
    const cbBal = stmt.json.statement.currentCashboxBalance;
    const snap = await readPgSnapshot();
    const drawerBal = snap.cashboxes.find((c) => c.id === 'cb-drawer').currentBalance;
    const custBal = snap.customers.find((c) => c.id === 'cust-1').currentBalance;
    const inTransitRows = (snap.treasuryTransfers || []).filter((t) => t.sourceCashboxId === 'cb-in-transit' || t.targetCashboxId === 'cb-in-transit');

    assert.equal(closing, 2700, `closing expected 2700 got ${closing}`);
    assert.equal(cbBal, 2700, `cbBal expected 2700 got ${cbBal}`);
    // Drawer started at 20,000 + Sec4 cash sale (35*150=5,250) - 5,000 handover + 4,000 remittance = 24,250
    assert.equal(drawerBal, 24250, `drawer expected 24250 (20000+5250-5000+4000) got ${drawerBal}`);
    // Customer started at 5,000 - Sec4 sales return (15*150=2,250) - 2,000 collection = 750
    assert.equal(custBal, 750, `customer debt expected 750 (5000-2250-2000) got ${custBal}`);
    assert.equal(inTransitRows.length, 0, `unexpected cb-in-transit rows: ${inTransitRows.length}`);
    return `custodyClosing=${closing}, drawer=${drawerBal}, customerDebt=${custBal}, inTransitRows=0`;
  });

  // =========================================================================
  // SEC 7: CUSTOMER ORDERS E2E
  // =========================================================================
  await check('Sec7', 'Customer order: min order block, edit pending, approve/reserve, assign rep, convert once, double-convert blocked, cancel releases', async () => {
    const lowOrd = await req(baseUrl, 'POST', '/api/orders', {
      token: custToken,
      body: { items: [{ productId: 'prd-b', quantity: 5, unit: 'كرتونة' }], notes: 'أقل من الحد الأدنى' },
    });
    assert.equal(lowOrd.status, 400, `below min order should return 400, got ${lowOrd.status}`);
    assert.equal(lowOrd.json.code, 'MIN_ORDER_NOT_MET');

    const createOrd = await req(baseUrl, 'POST', '/api/orders', {
      token: custToken,
      body: {
        items: [{ productId: 'prd-b', quantity: 20, unit: 'كرتونة' }],
        notes: 'طلب اختبار',
      },
    });
    assert.equal(createOrd.status, 201, `create order failed: ${JSON.stringify(createOrd.json)}`);
    const ordId = createOrd.json.order?.id;

    const editRes = await req(baseUrl, 'PUT', `/api/orders/${ordId}`, {
      token: custToken,
      body: { items: [{ productId: 'prd-b', quantity: 25, unit: 'كرتونة' }], notes: 'معدل' },
    });
    assert.equal(editRes.status, 200, `edit order failed: ${JSON.stringify(editRes.json)}`);

    const appRes = await req(baseUrl, 'POST', `/api/orders/${ordId}/approve`, { token: adminToken, body: {} });
    assert.equal(appRes.status, 200, `approve order failed: ${JSON.stringify(appRes.json)}`);
    assert.equal(await computeReservedQtyByProductPgTx(pgPool, ['prd-b']).get('prd-b'), 25);

    const assignRes = await req(baseUrl, 'POST', `/api/orders/${ordId}/assign-rep`, {
      token: adminToken,
      body: { repId: 'rep-1' },
    });
    assert.equal(assignRes.status, 200, `assign rep failed: ${JSON.stringify(assignRes.json)}`);

    const conv1 = await req(baseUrl, 'POST', `/api/orders/${ordId}/convert-to-invoice`, {
      token: adminToken,
      body: { warehouseId: 'wh-main', paymentType: 'credit', paidAmount: 0 },
    });
    assert.equal(conv1.status, 201, `convert failed: ${JSON.stringify(conv1.json)}`);
    const conv2 = await req(baseUrl, 'POST', `/api/orders/${ordId}/convert-to-invoice`, {
      token: adminToken,
      body: { warehouseId: 'wh-main', paymentType: 'credit', paidAmount: 0 },
    });
    assert.ok(conv2.status >= 400, `double convert must fail, got ${conv2.status}`);
    // Verify reservation released after conversion
    assert.equal(await computeReservedQtyByProductPgTx(pgPool, ['prd-b']).get('prd-b') || 0, 0);

    // Cancel flow releases reservation
    const ord2Res = await req(baseUrl, 'POST', '/api/orders', {
      token: custToken,
      body: { items: [{ productId: 'prd-b', quantity: 20, unit: 'كرتونة' }] },
    });
    assert.equal(ord2Res.status, 201, `ord2 create failed: ${JSON.stringify(ord2Res.json)}`);
    const ord2Id = ord2Res.json.order?.id;
    await req(baseUrl, 'POST', `/api/orders/${ord2Id}/approve`, { token: adminToken, body: {} });
    assert.equal(await computeReservedQtyByProductPgTx(pgPool, ['prd-b']).get('prd-b'), 20);
    await req(baseUrl, 'POST', `/api/orders/${ord2Id}/reject`, { token: adminToken, body: { reason: 'رفض اختبار' } });
    assert.equal(await computeReservedQtyByProductPgTx(pgPool, ['prd-b']).get('prd-b') || 0, 0);

    // Oversell blocked
    const overOrd = await req(baseUrl, 'POST', '/api/orders', {
      token: custToken,
      body: { items: [{ productId: 'prd-b', quantity: 9999, unit: 'كرتونة' }] },
    });
    let oversellStatus = overOrd.status;
    if (overOrd.status === 201) {
      const overApp = await req(baseUrl, 'POST', `/api/orders/${overOrd.json.order.id}/approve`, { token: adminToken, body: {} });
      oversellStatus = overApp.status;
    }
    assert.ok(oversellStatus >= 400, `oversell should be blocked, got ${oversellStatus}`);

    return `minOrderBlocked=400, ord1=${ordId}, doubleConvert=${conv2.status}, reservedAfterReject=0, oversellBlocked=${oversellStatus}`;
  });

  // =========================================================================
  // SEC 8: PERSONAL 1:1 CASHBOXES (employee & rep auto-create, disable, reactivate)
  // =========================================================================
  await check('Sec8', 'Employee add/disable/reactivate maintains exact 1:1 cashbox without duplicates', async () => {
    const addEmp = await req(baseUrl, 'POST', '/api/admin/employees', {
      token: adminToken,
      body: { name: 'محمود موظف', phone: '01200000001', jobTitle: 'أمين مخزن' },
    });
    assert.equal(addEmp.status, 201, `add emp failed: ${JSON.stringify(addEmp.json)}`);
    const empId = addEmp.json.employee?.id;

    let accRes = await req(baseUrl, 'GET', '/api/treasury/accounts', { token: adminToken });
    const cb1 = (accRes.json.accounts || []).filter((a) => a.employeeId === empId && a.subtype === 'employee_cashbox');
    assert.equal(cb1.length, 1, `expected 1 employee cashbox, got ${cb1.length}`);

    await req(baseUrl, 'PUT', `/api/admin/employees/${empId}`, { token: adminToken, body: { status: 'inactive' } });
    await req(baseUrl, 'PUT', `/api/admin/employees/${empId}`, { token: adminToken, body: { status: 'active' } });

    accRes = await req(baseUrl, 'GET', '/api/treasury/accounts', { token: adminToken });
    const cbAfter = (accRes.json.accounts || []).filter((a) => a.employeeId === empId && a.subtype === 'employee_cashbox');
    assert.equal(cbAfter.length, 1, `duplicate employee cashbox created: ${cbAfter.length}`);
    assert.equal(cbAfter[0].id, cb1[0].id);
    return `emp=${empId}, cashbox=${cb1[0].id}, countAfterReactivate=1`;
  });

  // =========================================================================
  // SEC 9: PURCHASE INVOICE INLINE NEW PRODUCT IMAGE
  // =========================================================================
  await check('Sec9', 'Purchase invoice inline new product saves product, group, and category images', async () => {
    const purRes = await req(baseUrl, 'POST', '/api/invoices/purchase', {
      token: adminToken,
      body: {
        warehouseId: 'wh-main',
        paymentType: 'cash',
        paidAmount: 400,
        items: [{
          productName: 'بسكويت فانيليا جديد',
          quantity: 10,
          unit: 'كرتونة',
          unitFactor: 1,
          unitPrice: 40,
          newProduct: {
            name: 'بسكويت فانيليا جديد',
            groupName: 'مخبوزات اختبار',
            category: 'بسكويت اختبار',
            baseUnit: 'كرتونة',
            purchasePrice: 40,
            sellingPrice: 60,
            image: PNG_DATA_URL,
            groupImage: PNG_DATA_URL,
            categoryImage: PNG_DATA_URL,
          },
        }],
      },
    });
    assert.equal(purRes.status, 201, `purchase failed: ${JSON.stringify(purRes.json)}`);
    const snap = await readPgSnapshot();
    const created = snap.products.find((p) => p.name === 'بسكويت فانيليا جديد');
    assert.ok(created, 'inline product not created');
    assert.ok(created.image && String(created.image).length > 0, `inline product image missing: ${created.image}`);
    const grp = snap.productGroups.find((g) => g.name === 'مخبوزات اختبار');
    const cat = snap.categories.find((c) => c.name === 'بسكويت اختبار');
    assert.ok(grp?.image, 'inline group image missing');
    assert.ok(cat?.image, 'inline category image missing');
    return `prd=${created.id}, prdImg=${created.image}, grpImg=${grp.image}, catImg=${cat.image}`;
  });

  // =========================================================================
  // SEC 10: CUSTOMER INVOICE API REDACTION
  // =========================================================================
  await check('Sec10', 'GET /api/invoices/:id?copy=customer strictly redacts item/flavor/unitPrice/cost details', async () => {
    const res = await req(baseUrl, 'GET', `/api/invoices/${saleInvId1}?copy=customer`, { token: adminToken });
    assert.equal(res.status, 200, `redacted fetch failed: ${JSON.stringify(res.json)}`);
    const bodyStr = JSON.stringify(res.json);
    assert.ok(!bodyStr.includes('شيبسي عائلي طماطم'), 'LEAKED productName in customer copy!');
    assert.ok(!bodyStr.includes('"purchasePrice"'), 'LEAKED purchasePrice in customer copy!');
    assert.ok(!bodyStr.includes('"unitPrice"'), 'LEAKED unitPrice in customer copy!');
    const groups = res.json.invoice?.consolidatedGroups || [];
    assert.ok(groups.length > 0, 'missing consolidatedGroups');
    assert.equal(res.json.invoice?.items?.length, 0, 'items must be empty in customer copy');
    return `consolidatedGroups=${groups.length}, items=0, redacted=true`;
  });

  // =========================================================================
  // SEC 11: CROSS-SECTION MULTI-ITEM BUNDLE OFFER (offerUnitPrice + real eval)
  // =========================================================================
  await check('Sec11', 'Cross-section bundle offer applies per-item offerUnitPrice, preserves catalog prices, computes feasibility', async () => {
    const offRes = await req(baseUrl, 'POST', '/api/marketing/offers', {
      token: adminToken,
      body: {
        title: 'عرض عائلي عبر الأقسام',
        offerType: 'bundle',
        discountValue: 45,
        isActive: true,
        isPublished: true,
        status: 'published',
        saleChannel: 'both',
        bundleItems: [
          { productId: 'prd-a', quantity: 1, offerUnitPrice: 120 },
          { productId: 'prd-b', quantity: 1, offerUnitPrice: 65 },
        ],
      },
    });
    assert.equal(offRes.status, 201, `create offer failed: ${JSON.stringify(offRes.json)}`);
    const offer = offRes.json.offer;
    const feas = computeOfferFeasibility(offer, await readPgSnapshot().products);
    assert.equal(feas.totalCost, 150);
    assert.equal(feas.totalRegularPrice, 230);
    assert.equal(feas.totalOfferPrice, 185);
    assert.equal(feas.customerSavings, 45);
    assert.equal(feas.expectedProfit, 35);
    assert.equal(feas.isLossMaking, false);

    const snap = await readPgSnapshot();
    const allOffers = Array.isArray(snap.marketingOffers) && snap.marketingOffers.length > 0 ? snap.marketingOffers : (snap.offers || [offer]);
    const evalRes = evaluateCartPricingAndOffers({
      items: [
        { productId: 'prd-a', quantity: 1, unit: 'كرتونة', unitFactor: 1, unitPrice: 150 },
        { productId: 'prd-b', quantity: 1, unit: 'كرتونة', unitFactor: 1, unitPrice: 80 },
      ],
      productsById: new Map(snap.products.map((p) => [p.id, p])),
      marketingLookup: { offers: allOffers },
      saleChannel: 'wholesale',
      customerId: 'cust-1',
    });
    const appliedDiscount = Number(evalRes.offerDiscountTotal ?? 0);
    assert.equal(appliedDiscount, 45, `expected discount 45 got ${appliedDiscount} (offersCount=${allOffers.length}, grandTotal=${evalRes.grandTotal}, appliedOfferIds=${JSON.stringify(evalRes.appliedOfferIds)})`);
    assert.equal(evalRes.grandTotal, 185, `expected grandTotal 185 got ${evalRes.grandTotal}`);

    // Verify 2 prd-a + 1 prd-b applies ONLY 1 full set (45, not 90)
    const evalPartial = evaluateCartPricingAndOffers({
      items: [
        { productId: 'prd-a', quantity: 2, unit: 'كرتونة', unitFactor: 1, unitPrice: 150 },
        { productId: 'prd-b', quantity: 1, unit: 'كرتونة', unitFactor: 1, unitPrice: 80 },
      ],
      productsById: new Map(snap.products.map((p) => [p.id, p])),
      marketingLookup: { offers: allOffers },
      saleChannel: 'wholesale',
      customerId: 'cust-1',
    });
    assert.equal(Number(evalPartial.offerDiscountTotal ?? 0), 45, 'partial extra item must NOT trigger extra bundle discount');
    assert.equal(evalPartial.grandTotal, 335, `expected 380-45=335 got ${evalPartial.grandTotal}`);

    assert.equal(snap.products.find((p) => p.id === 'prd-a').sellingPrice, 150);
    assert.equal(snap.products.find((p) => p.id === 'prd-b').sellingPrice, 80);
    return `cost=150, regular=230, offer=185, savings=45, profit=35, margin=${feas.marginPct}%, 1setDiscount=45, partialExtraDiscount=45`;
  });

} finally {
  server?.close();
  await pgPool.end();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}

const failed = results.filter((r) => r.status === 'FAIL');
console.log(`\n=== FINAL E2E AUDIT SUMMARY: ${results.length - failed.length}/${results.length} PASSED, ${failed.length} FAILED ===`);
if (failed.length > 0) {
  for (const f of failed) console.log(`  FAILED [${f.section}] ${f.name}: ${f.detail}`);
  process.exit(1);
}
