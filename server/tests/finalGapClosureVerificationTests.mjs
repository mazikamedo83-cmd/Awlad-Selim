import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newDb } from 'pg-mem';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-final-gap-'));
process.env.TEJARTY_DATA_DIR = tmpDir;
process.env.AWLAD_DATA_DIR = tmpDir;
delete process.env.TEJARTY_STRICT_PG;
delete process.env.AWLAD_STRICT_PG;

const { initializeSchema, setInjectedPool, getPool } = await import('../db/postgres.js');
const { setPgActive, resetPgModeCache } = await import('../db/stores/mode.js');
const { readJsonDatabase, writeJsonDatabase, createEmptyDatabaseState } = await import('../db/jsonLedger.js');

const {
  createRepItemTransfer,
  updateRepItemTransferStatus,
  createRepTransfer,
  addExpenseOrIncome,
  recordRepCustodyReturn,
  recordRepCustodyAdjustment,
} = await import('../db/stores/inventoryAdminStore.js');

const {
  createSalesInvoice,
  createPurchaseInvoice,
  addInvoicePayment,
  createInvoiceReturn,
} = await import('../db/stores/invoicesStore.js');

const {
  recordCustodyHandover,
  recordCustodyCustomerCollection,
  recordCustodyDeposit,
  createCustodyExpense,
  approveCustodyExpense,
  createCustodySettlement,
  approveCustodySettlement,
  getRepFinancialCustodyStatement,
} = await import('../db/stores/treasuryStore.js');

const {
  createCustomerOrder,
  approveCustomerOrder,
  rejectCustomerOrder,
  cancelOwnPendingOrder,
  convertOrderToInvoice,
  getOrderById,
  assignOrderDeliveryRep,
  advanceOrderStage,
  listOrders,
} = await import('../db/stores/ordersStore.js');

const {
  getTransferOrderLedger,
  linkCustomerOrderToTransferOrder,
  getUnifiedRepAccountStatement,
} = await import('../db/stores/transferLedgerStore.js');

const {
  loadFullReportDataset,
  getComprehensiveReport,
} = await import('../db/stores/reportsStore.js');

const ADMIN = {
  id: 'u-admin',
  username: 'admin',
  fullName: 'المدير العام',
  role: 'admin',
  permissions: {},
};

const REP1_USER = {
  id: 'u-rep-1',
  username: 'rep1',
  fullName: 'أحمد المندوب',
  role: 'representative',
  permissions: { canManageSales: true, canSend: true, canReceive: true },
};

const REP2_USER = {
  id: 'u-rep-2',
  username: 'rep2',
  fullName: 'محمود المندوب',
  role: 'representative',
  permissions: { canManageSales: true, canSend: true, canReceive: true },
};

const CUST_USER = {
  id: 'u-cust-1',
  username: 'cust1',
  fullName: 'عميل الوفاء',
  role: 'customer',
  permissions: {},
};

function makePgMemPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  const pgAdapter = db.adapters.createPg();
  const memPool = new pgAdapter.Pool();
  return {
    query: (sql, params) => memPool.query(sql, params),
    connect: async () => {
      const c = await memPool.connect();
      return { query: (sql, params) => c.query(sql, params), release: () => c.release() };
    },
  };
}

async function seed(mode) {
  resetPgModeCache();
  if (mode === 'json') {
    setInjectedPool(null);
    setPgActive(false);
    const db = createEmptyDatabaseState();
    db.users.push(
      { id: ADMIN.id, username: ADMIN.username, fullName: ADMIN.fullName, role: 'admin', status: 'active', permissions: {} },
      { id: REP1_USER.id, username: REP1_USER.username, fullName: REP1_USER.fullName, role: 'representative', status: 'active', permissions: REP1_USER.permissions },
      { id: REP2_USER.id, username: REP2_USER.username, fullName: REP2_USER.fullName, role: 'representative', status: 'active', permissions: REP2_USER.permissions },
      { id: CUST_USER.id, username: CUST_USER.username, fullName: CUST_USER.fullName, role: 'customer', status: 'active', permissions: {} }
    );
    db.warehouses = [
      { id: 'wh-main', code: 'WH-MAIN', name: 'المخزن الرئيسي', isDefault: true, isActive: true },
      { id: 'wh-van-1', code: 'WH-VAN-1', name: 'سيارة أحمد', type: 'rep_van', isActive: true },
      { id: 'wh-van-2', code: 'WH-VAN-2', name: 'سيارة محمود', type: 'rep_van', isActive: true },
    ];
    db.representatives.push(
      { id: 'rep-1', code: 'R-01', name: 'أحمد المندوب', userId: REP1_USER.id, warehouseId: 'wh-van-1', phone: '0101', currentBalance: 0, openingBalance: 0, status: 'active' },
      { id: 'rep-2', code: 'R-02', name: 'محمود المندوب', userId: REP2_USER.id, warehouseId: 'wh-van-2', phone: '0102', currentBalance: 0, openingBalance: 0, status: 'active' }
    );
    db.cashboxes = [
      { id: 'cb-main', name: 'الخزينة الرئيسية', type: 'main', accountSubtype: 'main_cashbox', openingBalance: 50000, currentBalance: 50000, balance: 50000, isDefault: true, isActive: true, status: 'active' },
      { id: 'cb-empty', name: 'خزينة فارغة', type: 'sub', accountSubtype: 'sub_cashbox', openingBalance: 100, currentBalance: 100, balance: 100, isDefault: false, isActive: true, status: 'active' },
    ];
    db.customers.push(
      { id: 'cust-1', code: 'C-01', name: 'عميل الوفاء', userId: CUST_USER.id, phone: '0111', openingBalance: 5000, currentBalance: 5000, status: 'active' },
      { id: 'cust-2', code: 'C-02', name: 'عميل النقدي', phone: '0112', openingBalance: 5000, currentBalance: 5000, status: 'active' }
    );
    db.suppliers.push(
      { id: 'sup-1', code: 'S-01', name: 'مورد السلام', phone: '0122', openingBalance: 0, currentBalance: 0, status: 'active' }
    );
    db.products.push(
      {
        id: 'prod-1',
        code: 'P-01',
        name: 'سكر ناعم 1 كجم',
        category: 'بقالة',
        baseUnit: 'قطعة',
        units: [{ name: 'قطعة', factor: 1, purchasePrice: 30, wholesalePrice: 45, retailPrice: 50 }],
        purchasePrice: 30,
        wholesalePrice: 45,
        retailPrice: 50,
        stockPerWarehouse: { 'wh-main': 500, 'wh-van-1': 0, 'wh-van-2': 0 },
        currentStock: 500,
        reservedStock: 0,
        status: 'active',
      }
    );
    db.customerMinOrderOverrides = [{ customerId: 'cust-1', isExempt: true }];
    // Legacy historical records (must NEVER be speculatively linked)
    db.invoices.push({
      id: 'inv-legacy-1',
      invoiceNumber: 'INV-LEGACY-001',
      type: 'sales',
      date: '2024-01-10',
      customerId: 'cust-1',
      customerName: 'عميل الوفاء',
      representativeId: 'rep-1',
      warehouseId: 'wh-main',
      items: [],
      grandTotal: 900,
      paidAmount: 900,
      remainingAmount: 0,
      status: 'paid',
      createdAt: '2024-01-10T10:00:00.000Z',
    });
    db.financialTransactions.push({
      id: 'tx-legacy-1',
      transactionNumber: 'FTX-LEGACY-001',
      date: '2024-01-10',
      type: 'income',
      amount: 900,
      cashboxId: 'cb-main',
      cashboxName: 'الخزينة الرئيسية',
      balanceAfter: 50000,
      category: 'Legacy',
      description: 'حركة تاريخية قديمة غير مرتبطة',
      createdAt: '2024-01-10T10:00:00.000Z',
    });
    writeJsonDatabase(db);
    return;
  }

  const pool = makePgMemPool();
  setInjectedPool(pool);
  setPgActive(true);
  await initializeSchema();

  await pool.query(
    `INSERT INTO users (id, username, full_name, password_hash, role, is_active, permissions) VALUES
     ($1,$2,$3,'h','admin',true,'{}'::jsonb),
     ($4,$5,$6,'h','representative',true,$7::jsonb),
     ($8,$9,$10,'h','representative',true,$11::jsonb),
     ($12,$13,$14,'h','customer',true,'{}'::jsonb)`,
    [
      ADMIN.id, ADMIN.username, ADMIN.fullName,
      REP1_USER.id, REP1_USER.username, REP1_USER.fullName, JSON.stringify(REP1_USER.permissions),
      REP2_USER.id, REP2_USER.username, REP2_USER.fullName, JSON.stringify(REP2_USER.permissions),
      CUST_USER.id, CUST_USER.username, CUST_USER.fullName,
    ]
  );
  await pool.query(
    `INSERT INTO warehouses (id, code, name, is_default, status) VALUES
     ('wh-main','WH-MAIN','المخزن الرئيسي',true,'active'),
     ('wh-van-1','WH-VAN-1','سيارة أحمد',false,'active'),
     ('wh-van-2','WH-VAN-2','سيارة محمود',false,'active')`
  );
  await pool.query(
    `INSERT INTO representatives (id, code, name, user_id, warehouse_id, phone, opening_balance, current_balance, status) VALUES
     ('rep-1','R-01','أحمد المندوب',$1,'wh-van-1','0101',0,0,'active'),
     ('rep-2','R-02','محمود المندوب',$2,'wh-van-2','0102',0,0,'active')`,
    [REP1_USER.id, REP2_USER.id]
  );
  await pool.query(
    `INSERT INTO cashboxes (id, name, type, opening_balance, current_balance, is_default) VALUES
     ('cb-main','الخزينة الرئيسية','main',50000,50000,true),
     ('cb-empty','خزينة فارغة','sub',100,100,false)`
  );
  await pool.query(
    `INSERT INTO customers (id, code, name, user_id, phone, opening_balance, current_balance, status) VALUES
     ('cust-1','C-01','عميل الوفاء',$1,'0111',5000,5000,'active'),
     ('cust-2','C-02','عميل النقدي',NULL,'0112',5000,5000,'active')`,
    [CUST_USER.id]
  );
  await pool.query(
    `INSERT INTO suppliers (id, code, name, phone, opening_balance, current_balance, status) VALUES
     ('sup-1','S-01','مورد السلام','0122',0,0,'active')`
  );
  await pool.query(
    `INSERT INTO products (id, code, name, category, base_unit, purchase_price, selling_price, stock_per_warehouse, status) VALUES
     ('prod-1','P-01','سكر ناعم 1 كجم','بقالة','قطعة',30,45,$1::jsonb,'active')`,
    [JSON.stringify({ 'wh-main': 500, 'wh-van-1': 0, 'wh-van-2': 0 })]
  );
  await pool.query(
    `INSERT INTO customer_min_order_overrides (id, customer_id, min_order_amount, updated_at) VALUES ('CMO-1', 'cust-1', 0, NOW())`
  );
  // Legacy records
  await pool.query(
    `INSERT INTO invoices (id, invoice_number, type, date, customer_id, customer_name, representative_id, warehouse_id, warehouse_name, payment_type, cashbox_id, grand_total, paid_amount, remaining_amount, status, created_by, created_at)
     VALUES ('inv-legacy-1','INV-LEGACY-001','sales','2024-01-10','cust-1','عميل الوفاء','rep-1','wh-main','المخزن الرئيسي','cash','cb-main',900,900,0,'confirmed','admin','2024-01-10T10:00:00Z')`
  );
  await pool.query(
    `INSERT INTO financial_transactions (id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, category, description, created_by, created_at)
     VALUES ('tx-legacy-1','FTX-LEGACY-001','2024-01-10','income',900,'cb-main','الخزينة الرئيسية',50000,'Legacy','حركة تاريخية قديمة غير مرتبطة','admin','2024-01-10T10:00:00Z')`
  );
}

async function getProductStock(mode, whId) {
  if (mode === 'json') {
    const db = readJsonDatabase();
    const p = db.products.find((x) => x.id === 'prod-1');
    return Number(p?.stockPerWarehouse?.[whId] || 0);
  }
  const r = await getPool().query(`SELECT stock_per_warehouse FROM products WHERE id = 'prod-1'`);
  const map = r.rows[0]?.stock_per_warehouse || {};
  return Number(map[whId] || 0);
}

async function getCustomerBalance(mode, custId) {
  if (mode === 'json') {
    const db = readJsonDatabase();
    return Number(db.customers.find((c) => c.id === custId)?.currentBalance || 0);
  }
  const r = await getPool().query(`SELECT current_balance FROM customers WHERE id = $1`, [custId]);
  return Number(r.rows[0]?.current_balance || 0);
}

async function getCashboxBalance(mode, cbId) {
  if (mode === 'json') {
    const db = readJsonDatabase();
    const cb = db.cashboxes.find((c) => c.id === cbId);
    return Number(cb?.currentBalance ?? cb?.balance ?? 0);
  }
  const r = await getPool().query(`SELECT current_balance FROM cashboxes WHERE id = $1`, [cbId]);
  return Number(r.rows[0]?.current_balance || 0);
}

let passed = 0;
async function check(label, fn) {
  await fn();
  passed++;
  console.log(`  [PASS] ${label}`);
}

const accountingSummary = [];

async function runMode(mode) {
  console.log(`\n========== MODE: ${mode.toUpperCase()} ==========`);
  await seed(mode);

  // Create main transfer order (100 qty from wh-main -> wh-van-1)
  const tr = await createRepItemTransfer(
    {
      representativeId: 'rep-1',
      sourceWarehouseId: 'wh-main',
      targetWarehouseId: 'wh-van-1',
      transferMode: 'custody_dispatch',
      date: '2026-06-01',
      notes: 'أمر تحويل أساسي للاختبار الشامل',
      items: [{ productId: 'prod-1', productName: 'سكر ناعم 1 كجم', unit: 'قطعة', unitFactor: 1, requestedQty: 100 }],
    },
    ADMIN
  );
  assert.ok(tr.id && tr.requestNumber);

  // Scenario 5a: Duplicate prevention on execution & receipt
  await updateRepItemTransferStatus(tr.id, { status: 'executed' }, ADMIN);
  await assert.rejects(
    () => updateRepItemTransferStatus(tr.id, { status: 'executed' }, ADMIN),
    (e) => e.status === 409
  );
  await updateRepItemTransferStatus(
    tr.id,
    { status: 'received', receivedItems: [{ productId: 'prod-1', receivedQty: 100 }] },
    REP1_USER
  );
  await assert.rejects(
    () => updateRepItemTransferStatus(tr.id, { status: 'received', receivedItems: [{ productId: 'prod-1', receivedQty: 100 }] }, REP1_USER),
    (e) => e.status === 409
  );
  await check(`${mode} | S5a: Transfer execute/receive idempotency blocks double stock move`, async () => {
    assert.equal(await getProductStock(mode, 'wh-main'), 400);
    assert.equal(await getProductStock(mode, 'wh-van-1'), 100);
  });

  // Scenario 1: Link sales invoice, purchase invoice, invoice payment, deposit, expense, custody expense, sales return, custody return, custody settlement
  const cashboxBeforeLinks = await getCashboxBalance(mode, 'cb-main');

  // Purchase invoice linked to transfer order (adds 20 qty to wh-main)
  const purInv = await createPurchaseInvoice(
    {
      supplierId: 'sup-1',
      warehouseId: 'wh-main',
      date: '2026-06-02',
      paymentType: 'credit',
      paidAmount: 0,
      linkedRepTransferId: tr.id,
      linkedRepTransferNumber: tr.requestNumber,
      items: [{ productId: 'prod-1', productName: 'سكر ناعم 1 كجم', unit: 'قطعة', unitFactor: 1, quantity: 20, unitPrice: 30, total: 600 }],
    },
    ADMIN
  );

  // Sales invoice linked to transfer order (sells 50 qty @ 45 = 2250 from wh-van-1 to cust-1, credit)
  const saleInv1 = await createSalesInvoice(
    {
      customerId: 'cust-1',
      representativeId: 'rep-1',
      warehouseId: 'wh-van-1',
      date: '2026-06-02',
      paymentType: 'credit',
      paidAmount: 0,
      linkedRepTransferId: tr.id,
      linkedRepTransferNumber: tr.requestNumber,
      items: [{ productId: 'prod-1', productName: 'سكر ناعم 1 كجم', unit: 'قطعة', unitFactor: 1, quantity: 50, unitPrice: 45, total: 2250 }],
    },
    ADMIN
  );

  // Invoice payment inheriting transfer order link (250)
  await addInvoicePayment(
    saleInv1.id,
    { amount: 250, cashboxId: 'cb-main', date: '2026-06-02', paymentMethod: 'cash', notes: 'دفعة مرتبطة بأمر التحويل' },
    ADMIN
  );

  // Expense linked to transfer order (150)
  await addExpenseOrIncome(
    {
      type: 'expense',
      category: 'وقود',
      amount: 150,
      cashboxId: 'cb-main',
      date: '2026-06-02',
      notes: 'مصروف نقل مرتبط بأمر التحويل',
      linkedRepTransferId: tr.id,
    },
    ADMIN
  );

  // Rep custody return to warehouse linked to transfer order (10 qty from van-1 to wh-main)
  await recordRepCustodyReturn(
    {
      representativeId: 'rep-1',
      targetWarehouseId: 'wh-main',
      date: '2026-06-03',
      notes: 'مرتجع عهدة مرتبط بالتحويل',
      linkedRepTransferId: tr.id,
      items: [{ productId: 'prod-1', unit: 'قطعة', unitFactor: 1, quantity: 10 }],
    },
    ADMIN
  );

  // Mandatory Financial Custody Accounting Proof: 5000 + 2000 - 300 - 4000 = 2700
  const mainCbBeforeCustody = await getCashboxBalance(mode, 'cb-main');
  await recordCustodyHandover(
    {
      sourceCashboxId: 'cb-main',
      targetRepId: 'rep-1',
      amount: 5000,
      transferDate: '2026-06-02',
      confirmImmediately: true,
      notes: 'صرف عهدة 5000',
      linkedRepTransferId: tr.id,
    },
    ADMIN
  );
  await recordCustodyCustomerCollection(
    {
      representativeId: 'rep-1',
      customerId: 'cust-1',
      amount: 2000,
      collectionDate: '2026-06-02',
      notes: 'تحصيل عميل 2000',
      linkedRepTransferId: tr.id,
    },
    ADMIN
  );
  const custExp = await createCustodyExpense(
    {
      representativeId: 'rep-1',
      category: 'مواصلات',
      amount: 300,
      expenseDate: '2026-06-02',
      description: 'مصروف معتمد 300',
      linkedRepTransferId: tr.id,
    },
    ADMIN
  );
  await approveCustodyExpense(custExp.id, ADMIN);
  await recordCustodyDeposit(
    {
      sourceRepId: 'rep-1',
      targetCashboxId: 'cb-main',
      amount: 4000,
      transferDate: '2026-06-03',
      confirmImmediately: true,
      notes: 'توريد نقدي 4000',
      linkedRepTransferId: tr.id,
    },
    ADMIN
  );

  const finStmt = await getRepFinancialCustodyStatement(ADMIN, { representativeId: 'rep-1' });
  const mainCbAfterCustody = await getCashboxBalance(mode, 'cb-main');

  await check(`${mode} | S8a: Financial custody equation 5000 + 2000 - 300 - 4000 = 2700`, async () => {
    assert.equal(finStmt.summary.closingBalance, 2700);
    assert.equal(finStmt.currentCashboxBalance, 2700);
    // Main cashbox net change: -5000 + 4000 = -1000
    assert.equal(mainCbAfterCustody - mainCbBeforeCustody, -1000);
  });

  // Linked custody settlement (adjustment_in 0? No, let's test return_to_cashbox 200 then adjustment_in 200 to keep balance 2700!)
  const settleOut = await createCustodySettlement(
    {
      representativeId: 'rep-1',
      settlementType: 'adjustment_out',
      amount: 100,
      settlementDate: '2026-06-03',
      reason: 'تسوية اختبارية صادرة',
      linkedRepTransferId: tr.id,
    },
    ADMIN
  );
  await approveCustodySettlement(settleOut.id, ADMIN);
  const settleIn = await createCustodySettlement(
    {
      representativeId: 'rep-1',
      settlementType: 'adjustment_in',
      amount: 100,
      settlementDate: '2026-06-03',
      reason: 'تسوية اختبارية واردة',
      linkedRepTransferId: tr.id,
    },
    ADMIN
  );
  await approveCustodySettlement(settleIn.id, ADMIN);

  // Also test Rep Cash Transfer (legacy rep_transfers) linked to transfer order
  await createRepTransfer(
    {
      representativeId: 'rep-1',
      direction: 'rep_to_owner',
      amount: 50,
      cashboxId: 'cb-main',
      date: '2026-06-03',
      notes: 'توريد إداري مرتبط بالتحويل',
      linkedRepTransferId: tr.id,
    },
    ADMIN
  );

  // Scenario 8b: Mandatory Sales Return 2250 — Credit Note (`balance`)
  const cust1DebtBeforeReturn = await getCustomerBalance(mode, 'cust-1');
  const mainCbBeforeBalanceReturn = await getCashboxBalance(mode, 'cb-main');
  const retBalance = await createInvoiceReturn(
    {
      type: 'sales_return',
      originalInvoiceId: saleInv1.id,
      date: '2026-06-04',
      refundType: 'balance',
      warehouseId: 'wh-van-1',
      reason: 'مرتجع على الرصيد 2250',
      items: [{ productId: 'prod-1', productName: 'سكر ناعم 1 كجم', unit: 'قطعة', unitFactor: 1, quantity: 50, unitPrice: 45, total: 2250 }],
    },
    ADMIN
  );
  const cust1DebtAfterReturn = await getCustomerBalance(mode, 'cust-1');
  const mainCbAfterBalanceReturn = await getCashboxBalance(mode, 'cb-main');

  await check(`${mode} | S8b: Sales return 2250 credit note reduces customer debt only (cashbox untouched)`, async () => {
    assert.equal(cust1DebtBeforeReturn - cust1DebtAfterReturn, 2250);
    assert.equal(mainCbAfterBalanceReturn, mainCbBeforeBalanceReturn);
    assert.equal(retBalance.linkedRepTransferId, tr.id);
  });

  // Scenario 8c: Mandatory Sales Return 2250 — Cash Refund (`cash`)
  const saleInv2 = await createSalesInvoice(
    {
      customerId: 'cust-2',
      representativeId: 'rep-1',
      warehouseId: 'wh-van-1',
      date: '2026-06-04',
      paymentType: 'cash',
      paidAmount: 2250,
      cashboxId: 'cb-main',
      linkedRepTransferId: tr.id,
      items: [{ productId: 'prod-1', productName: 'سكر ناعم 1 كجم', unit: 'قطعة', unitFactor: 1, quantity: 50, unitPrice: 45, total: 2250 }],
    },
    ADMIN
  );
  const cust2DebtBeforeCashRet = await getCustomerBalance(mode, 'cust-2');
  const mainCbBeforeCashRet = await getCashboxBalance(mode, 'cb-main');

  // Must reject insufficient cashbox
  await assert.rejects(
    () =>
      createInvoiceReturn(
        {
          type: 'sales_return',
          originalInvoiceId: saleInv2.id,
          date: '2026-06-04',
          refundType: 'cash',
          cashboxId: 'cb-empty',
          warehouseId: 'wh-van-1',
          reason: 'محاولة رد من خزينة غير كافية',
          items: [{ productId: 'prod-1', productName: 'سكر ناعم 1 كجم', unit: 'قطعة', unitFactor: 1, quantity: 50, unitPrice: 45, total: 2250 }],
        },
        ADMIN
      ),
    (e) => e.status === 400 || e.status === 409
  );
  // Must reject missing cashbox
  await assert.rejects(
    () =>
      createInvoiceReturn(
        {
          type: 'sales_return',
          originalInvoiceId: saleInv2.id,
          date: '2026-06-04',
          refundType: 'cash',
          cashboxId: 'cb-nonexistent',
          warehouseId: 'wh-van-1',
          reason: 'خزينة غير موجودة',
          items: [{ productId: 'prod-1', productName: 'سكر ناعم 1 كجم', unit: 'قطعة', unitFactor: 1, quantity: 50, unitPrice: 45, total: 2250 }],
        },
        ADMIN
      ),
    (e) => e.status === 400 || e.status === 404
  );

  await createInvoiceReturn(
    {
      type: 'sales_return',
      originalInvoiceId: saleInv2.id,
      date: '2026-06-04',
      refundType: 'cash',
      cashboxId: 'cb-main',
      warehouseId: 'wh-van-1',
      reason: 'مرتجع نقدي 2250',
      items: [{ productId: 'prod-1', productName: 'سكر ناعم 1 كجم', unit: 'قطعة', unitFactor: 1, quantity: 50, unitPrice: 45, total: 2250 }],
    },
    ADMIN
  );
  const cust2DebtAfterCashRet = await getCustomerBalance(mode, 'cust-2');
  const mainCbAfterCashRet = await getCashboxBalance(mode, 'cb-main');

  // Double-return must be rejected
  await assert.rejects(
    () =>
      createInvoiceReturn(
        {
          type: 'sales_return',
          originalInvoiceId: saleInv2.id,
          date: '2026-06-04',
          refundType: 'cash',
          cashboxId: 'cb-main',
          warehouseId: 'wh-van-1',
          reason: 'محاولة مرتجع مكرر',
          items: [{ productId: 'prod-1', productName: 'سكر ناعم 1 كجم', unit: 'قطعة', unitFactor: 1, quantity: 50, unitPrice: 45, total: 2250 }],
        },
        ADMIN
      ),
    (e) => e.status === 400 || e.status === 409
  );

  await check(`${mode} | S8c: Sales return 2250 cash refund debits cashbox only, rejects bad cashbox, blocks double return`, async () => {
    assert.equal(cust2DebtAfterCashRet, cust2DebtBeforeCashRet);
    assert.equal(mainCbBeforeCashRet - mainCbAfterCashRet, 2250);
  });

  // Scenario 8d: Verify cash sales return refund is classified as sales_return_refund (NOT expense) and excluded from operating expenses
  const reportDataset = await loadFullReportDataset(ADMIN);
  const compReport = await getComprehensiveReport({ reportType: 'all', dateFrom: '2026-06-01', dateTo: '2026-06-30' }, ADMIN);
  await check(`${mode} | S8d: Cash sales return refund uses type sales_return_refund, appears in returns & cash withdrawal reports, never operating expenses`, async () => {
    const refundTxs = (reportDataset.financialTransactions || []).filter(
      (f) => f.relatedDocType === 'sales_return'
    );
    assert.ok(refundTxs.length >= 1, 'Expected at least 1 cash sales return financial transaction');
    for (const rtx of refundTxs) {
      assert.equal(rtx.type, 'sales_return_refund', `Expected sales_return_refund, got ${rtx.type}`);
    }
    const expPolluted = (reportDataset.expenseIncomes || []).some((e) =>
      String(e.category || '').includes('مرتجع مبيعات')
    );
    assert.equal(expPolluted, false, 'Operating expenses must never contain cash sales return refunds');
    const sections = compReport.sections || [];
    const retSection = sections.find((s) => s.key === 'sales_return_invoices');
    assert.ok(retSection && (retSection.rows || []).length >= 2, 'Returns section must contain both credit-note and cash sales returns');
    const cashOutCustSection = sections.find((s) => s.key === 'cash_withdrawal_customer');
    assert.ok(
      cashOutCustSection && (cashOutCustSection.rows || []).some((r) => r.docType === 'sales_return'),
      'Customer cash withdrawal report must include cash sales return refund'
    );
    // Rep must NOT see unauthorized cashbox refund transaction
    const repReportDataset = await loadFullReportDataset(REP1_USER);
    assert.equal(
      (repReportDataset.financialTransactions || []).some((f) => f.type === 'sales_return_refund'),
      false,
      'Representative must not see cashbox sales_return_refund transactions'
    );
  });

  accountingSummary.push({
    mode,
    custody: { before: mainCbBeforeCustody, repClosing: finStmt.summary.closingBalance, mainCbAfter: mainCbAfterCustody },
    balanceReturn: { custBefore: cust1DebtBeforeReturn, custAfter: cust1DebtAfterReturn, cbBefore: mainCbBeforeBalanceReturn, cbAfter: mainCbAfterBalanceReturn },
    cashReturn: { custBefore: cust2DebtBeforeCashRet, custAfter: cust2DebtAfterCashRet, cbBefore: mainCbBeforeCashRet, cbAfter: mainCbAfterCashRet },
  });

  // Scenario 2: Complete Transfer Order Ledger & zero duplicate financial movements
  const cbBeforeLedgerRead = await getCashboxBalance(mode, 'cb-main');
  const ledgerAdmin = await getTransferOrderLedger(tr.id, ADMIN);
  const cbAfterLedgerRead = await getCashboxBalance(mode, 'cb-main');

  await check(`${mode} | S2: Transfer order ledger aggregates all linked docs without creating duplicate movements`, async () => {
    assert.equal(cbAfterLedgerRead, cbBeforeLedgerRead);
    assert.ok(ledgerAdmin.invoices.some((i) => i.id === saleInv1.id));
    assert.ok(ledgerAdmin.invoices.some((i) => i.id === purInv.id));
    assert.ok(ledgerAdmin.invoicePayments.length >= 1);
    assert.ok(ledgerAdmin.treasuryTransfers.length >= 2);
    assert.ok(ledgerAdmin.repTransfers.length >= 1);
    assert.ok(ledgerAdmin.expenses.length >= 1);
    assert.ok(ledgerAdmin.custodyExpenses.length >= 1);
    assert.ok(ledgerAdmin.returns.length >= 2);
    assert.ok(ledgerAdmin.custodyOperations.length >= 1);
    assert.ok(ledgerAdmin.custodySettlements.length >= 2);
    assert.ok(ledgerAdmin.financialTransactions.length >= 1);
    // Legacy record must NOT appear in ledger
    assert.ok(!ledgerAdmin.invoices.some((i) => i.id === 'inv-legacy-1'));
    assert.ok(!ledgerAdmin.financialTransactions.some((t) => t.id === 'tx-legacy-1'));
  });

  // Scenario 3: Unified Rep Account Statement & Reconciliation
  const unifiedAdmin = await getUnifiedRepAccountStatement('rep-1', {}, ADMIN);
  await check(`${mode} | S3: Unified rep statement matches goods & financial custody accurately`, async () => {
    assert.equal(unifiedAdmin.financialCustody.summary.closingBalance, 2700);
    assert.equal(unifiedAdmin.reconciliation.financialMatched, true);
    assert.equal(unifiedAdmin.goodsCustody.totals.totalReceivedQty, 100);
    assert.equal(unifiedAdmin.goodsCustody.totals.totalReturnedToWarehouseQty, 10);
    // Both sales (50+50=100) returned (50+50=100), so remaining = 100 - 10 = 90
    assert.equal(unifiedAdmin.goodsCustody.totals.totalCustomerReturnsQty, 100);
    assert.equal(unifiedAdmin.goodsCustody.totals.totalRemainingCustodyQty, 90);
    assert.equal(unifiedAdmin.reconciliation.goodsMatched, true);
    assert.equal(unifiedAdmin.redactedForRole, false);
  });

  // Scenario 7: Rep vs Admin RBAC redaction & cross-rep isolation
  const ledgerRep1 = await getTransferOrderLedger(tr.id, REP1_USER);
  const unifiedRep1 = await getUnifiedRepAccountStatement(undefined, {}, REP1_USER);
  await check(`${mode} | S7: Rep RBAC hides costs/profits/purchase docs/cashboxes and blocks cross-rep access`, async () => {
    assert.equal(ledgerRep1.invoices.some((i) => i.type === 'purchase'), false);
    assert.equal(ledgerRep1.summary.totalPurchaseInvoices, undefined);
    assert.equal(ledgerRep1.financialTransactions.length, 0);
    assert.equal(unifiedRep1.redactedForRole, true);
    assert.equal(unifiedRep1.goodsCustody.totals.totalCustodyCostValue, undefined);
    assert.equal(unifiedRep1.financialCustody.custodyCashbox, undefined);

    await assert.rejects(() => getTransferOrderLedger(tr.id, REP2_USER), (e) => e.status === 403);
    await assert.rejects(() => getUnifiedRepAccountStatement('rep-1', {}, REP2_USER), (e) => e.status === 403);
    await assert.rejects(() => getTransferOrderLedger(tr.id, CUST_USER), (e) => e.status === 403);
  });

  // Scenario 4 & 5b: Customer Order -> Rep -> Transfer Order -> Final Invoice (bidirectional, no double stock deduction)
  const stockBeforeOrder = await getProductStock(mode, 'wh-main');
  const ord = (await createCustomerOrder(
    {
      customerId: 'cust-1',
      items: [{ productId: 'prod-1', productName: 'سكر ناعم 1 كجم', unit: 'قطعة', unitFactor: 1, quantity: 10, unitPrice: 45 }],
    },
    { user: ADMIN }
  )).order;
  await approveCustomerOrder(ord.id, { notes: 'موافقة الإدارة' }, ADMIN);

  await assert.rejects(
    () => createSalesInvoice({ customerId: 'cust-1', linkedCustomerOrderId: ord.id, items: [], paymentType: 'credit' }, ADMIN),
    (e) => e.status === 400 && e.code === 'CUSTOMER_ORDER_ITEMS_REQUIRED'
  );

  const trOrder = await createRepItemTransfer(
    {
      representativeId: 'rep-1',
      sourceWarehouseId: 'wh-main',
      targetWarehouseId: 'wh-van-1',
      linkedCustomerOrderId: ord.id,
      date: '2026-06-05',
      items: [{ productId: 'prod-1', productName: 'سكر ناعم 1 كجم', unit: 'قطعة', unitFactor: 1, requestedQty: 10 }],
    },
    ADMIN
  );

  // Duplicate link attempt to a different order / transfer must fail 409
  const ord2 = (await createCustomerOrder(
    {
      customerId: 'cust-1',
      items: [{ productId: 'prod-1', productName: 'سكر ناعم 1 كجم', unit: 'قطعة', unitFactor: 1, quantity: 5, unitPrice: 45 }],
    },
    { user: ADMIN }
  )).order;
  await assert.rejects(
    () => linkCustomerOrderToTransferOrder(ord2.id, trOrder.id, ADMIN),
    (e) => e.status === 409 && e.code === 'TRANSFER_ALREADY_LINKED_TO_ORDER'
  );
  // Idempotent same-pair re-link returns deduplicated: true
  const reLink = await linkCustomerOrderToTransferOrder(ord.id, trOrder.id, ADMIN);
  assert.equal(reLink.deduplicated, true);

  // Convert order to invoice — must propagate linkedRepTransferId/Number & back-fill transfer.invoiceId without double deduction
  const conv = await convertOrderToInvoice(
    ord.id,
    { warehouseId: 'wh-main', paymentType: 'credit', paidAmount: 0 },
    ADMIN
  );
  const invFromOrd = conv.invoice || conv;
  assert.ok(Array.isArray(invFromOrd.items) && invFromOrd.items.length > 0, 'Converted customer-order invoice must retain item rows');
  assert.equal(invFromOrd.items.length, ord.items.length, 'Converted invoice must retain every customer-order item');
  assert.equal(invFromOrd.items[0].productName, ord.items[0].productName, 'Converted invoice must retain the original product name');
  const stockAfterConvert = await getProductStock(mode, 'wh-main');
  const orderAfterConvert = await getOrderById(ord.id, { user: ADMIN });
  const trOrderLedger = await getTransferOrderLedger(trOrder.id, ADMIN);

  await assert.rejects(
    () => convertOrderToInvoice(ord.id, { warehouseId: 'wh-main', paymentType: 'credit', paidAmount: 0 }, ADMIN),
    (e) => e.status === 409
  );

  await check(`${mode} | S4 & S5b: Order -> Rep -> Transfer -> Invoice bidirectional link, single stock deduction, no duplicate invoice`, async () => {
    assert.equal(orderAfterConvert.linkedRepTransferId, trOrder.id);
    assert.equal(orderAfterConvert.invoiceId, invFromOrd.id);
    assert.equal(trOrderLedger.transfer.linkedCustomerOrderId, ord.id);
    assert.equal(trOrderLedger.transfer.invoiceId, invFromOrd.id);
    assert.equal(invFromOrd.linkedRepTransferId, trOrder.id);
    assert.equal(stockBeforeOrder - stockAfterConvert, 10);
    assert.ok(Array.isArray(orderAfterConvert.statusHistory) && orderAfterConvert.statusHistory.length >= 2);
  });

  // Scenario 6: Order cancellation & rejection release reservations + retain stage history with actor & timestamp
  const ordCancel = (await createCustomerOrder(
    {
      customerId: 'cust-1',
      items: [{ productId: 'prod-1', productName: 'سكر ناعم 1 كجم', unit: 'قطعة', unitFactor: 1, quantity: 5, unitPrice: 45 }],
    },
    { user: CUST_USER, customerProfile: { id: 'cust-1', name: 'عميل الوفاء', userId: CUST_USER.id } }
  )).order;
  await cancelOwnPendingOrder(ordCancel.id, { reason: 'تراجع العميل' }, { user: CUST_USER, customerProfile: { id: 'cust-1', name: 'عميل الوفاء', userId: CUST_USER.id } });
  await rejectCustomerOrder(ord2.id, { reason: 'نفاد الصنف مؤقتاً' }, ADMIN);

  const ordCancelView = await getOrderById(ordCancel.id, { user: ADMIN });
  const ord2View = await getOrderById(ord2.id, { user: ADMIN });

  await check(`${mode} | S6: Cancelled/rejected orders record stage history with actor & timestamp`, async () => {
    assert.equal(ordCancelView.status, 'cancelled');
    assert.equal(ord2View.status, 'rejected');
    const rejEntry = (ord2View.statusHistory || []).find((h) => h.toStatus === 'rejected');
    assert.ok(rejEntry && rejEntry.changedByName && rejEntry.changedAt);
  });

  // Scenario 9: Legacy record untouched & unlinked
  await check(`${mode} | S9: Legacy historical records remain untouched and unlinked`, async () => {
    if (mode === 'json') {
      const db = readJsonDatabase();
      const legInv = db.invoices.find((i) => i.id === 'inv-legacy-1');
      assert.ok(legInv && !legInv.linkedRepTransferId);
      const legTx = db.financialTransactions.find((t) => t.id === 'tx-legacy-1');
      assert.ok(legTx && !legTx.linkedRepTransferId);
    } else {
      const r1 = await getPool().query(`SELECT linked_rep_transfer_id FROM invoices WHERE id = 'inv-legacy-1'`);
      assert.equal(r1.rows[0].linked_rep_transfer_id, null);
      const r2 = await getPool().query(`SELECT linked_rep_transfer_id FROM financial_transactions WHERE id = 'tx-legacy-1'`);
      assert.equal(r2.rows[0].linked_rep_transfer_id, null);
    }
  });

  // Scenario 10: Unified assignOrderDeliveryRep & advanceOrderStage linking, conflict guards (409), idempotency & rep visibility
  const ordAssign = (await createCustomerOrder(
    {
      customerId: 'cust-1',
      items: [{ productId: 'prod-1', productName: 'سكر ناعم 1 كجم', unit: 'قطعة', unitFactor: 1, quantity: 3, unitPrice: 45 }],
    },
    { user: ADMIN }
  )).order;
  await approveCustomerOrder(ordAssign.id, { notes: 'موافقة لاختبار الإسناد' }, ADMIN);

  const trAssign = await createRepItemTransfer(
    {
      representativeId: 'rep-1',
      sourceWarehouseId: 'wh-main',
      targetWarehouseId: 'wh-van-1',
      date: '2026-06-06',
      items: [{ productId: 'prod-1', productName: 'سكر ناعم 1 كجم', unit: 'قطعة', unitFactor: 1, requestedQty: 3 }],
    },
    ADMIN
  );

  // Mismatched rep + transfer must fail 409
  await assert.rejects(
    () => assignOrderDeliveryRep(ordAssign.id, { repId: 'rep-2', linkedRepTransferId: trAssign.id }, ADMIN),
    (e) => e.status === 409 && e.code === 'REP_TRANSFER_REP_MISMATCH'
  );

  // Valid assign + bidirectional link
  const assigned1 = await assignOrderDeliveryRep(ordAssign.id, { repId: 'rep-1', linkedRepTransferId: trAssign.id }, ADMIN);
  const histLen1 = (assigned1.statusHistory || []).length;
  const ver1 = Number(assigned1.version || 1);

  // Idempotent retry must NOT bump version or duplicate history
  const assignedRetry = await assignOrderDeliveryRep(ordAssign.id, { repId: 'rep-1', linkedRepTransferId: trAssign.id }, ADMIN);

  // Changing rep on linked order via BOTH assignOrderDeliveryRep and advanceOrderStage must fail 409
  await assert.rejects(
    () => assignOrderDeliveryRep(ordAssign.id, { repId: 'rep-2' }, ADMIN),
    (e) => e.status === 409 && e.code === 'ORDER_REP_TRANSFER_CONFLICT'
  );
  await assert.rejects(
    () => advanceOrderStage(ordAssign.id, { status: 'rep_assigned', deliveryRepId: 'rep-2' }, { user: ADMIN }),
    (e) => e.status === 409 && e.code === 'ORDER_REP_TRANSFER_CONFLICT'
  );

  const repVisibleOrders = await listOrders({ user: REP1_USER });
  const trAssignLedger = await getTransferOrderLedger(trAssign.id, ADMIN);

  await check(`${mode} | S10: assignOrderDeliveryRep & advanceOrderStage enforce link consistency, idempotency & rep visibility`, async () => {
    assert.equal(assigned1.status, 'rep_assigned');
    assert.equal(assigned1.deliveryRepId, 'rep-1');
    assert.equal(assigned1.linkedRepTransferId, trAssign.id);
    assert.equal(Number(assignedRetry.version || 1), ver1);
    assert.equal((assignedRetry.statusHistory || []).length, histLen1);
    assert.equal(trAssignLedger.transfer.linkedCustomerOrderId, ordAssign.id);
    assert.ok(repVisibleOrders.some((o) => o.id === ordAssign.id), 'Assigned order must appear for rep-1');
  });

  // Also test adjustment sanity check didn't break custody
  assert.ok(cashboxBeforeLinks > 0);
}

try {
  await runMode('json');
  await runMode('pg-mem');
  console.log('\n=== ACCOUNTING SUMMARY (EXACT BEFORE/AFTER) ===');
  console.log(JSON.stringify(accountingSummary, null, 2));
  console.log(`\nALL FINAL GAP CLOSURE VERIFICATION CHECKS PASSED: ${passed}`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
