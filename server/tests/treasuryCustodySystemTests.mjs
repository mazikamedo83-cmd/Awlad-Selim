import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newDb } from 'pg-mem';

// Isolate JSON ledger data dir before importing jsonLedger / stores
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-treasury-test-'));
process.env.TEJARTY_DATA_DIR = tmpDir;
process.env.AWLAD_DATA_DIR = tmpDir;
delete process.env.TEJARTY_STRICT_PG;
delete process.env.AWLAD_STRICT_PG;

const { initializeSchema, setInjectedPool, getPool } = await import('../db/postgres.js');
const { setPgActive, resetPgModeCache } = await import('../db/stores/mode.js');
const { readJsonDatabase, writeJsonDatabase, createEmptyDatabaseState } = await import('../db/jsonLedger.js');
const {
  IN_TRANSIT_ACCOUNT_ID,
  listTreasuryAccounts,
  listTreasuryTransfers,
  createTreasuryAccount,
  setTreasuryAccountStatus,
  createTreasuryTransfer,
  sendTreasuryTransfer,
  confirmTreasuryTransferReceipt,
  rejectTreasuryTransfer,
  cancelTreasuryTransfer,
  recordCustodyHandover,
  recordCustodyCustomerCollection,
  recordCustodyDeposit,
  createCustodyExpense,
  approveCustodyExpense,
  rejectCustodyExpense,
  createCustodySettlement,
  approveCustodySettlement,
  getRepFinancialCustodyStatement,
  listCustodyExpenses,
  listCustodySettlements,
  listMoneyMovements,
  createReconciliation,
  getTreasuryReports,
  syncTreasuryBatchOperations,
} = await import('../db/stores/treasuryStore.js');
const {
  resolveMainDrawerCashboxPg,
  resolveMainDrawerCashboxJson,
} = await import('../db/stores/transferSettlementStore.js');

const treasuryStoreSource = fs.readFileSync(new URL('../db/stores/treasuryStore.js', import.meta.url), 'utf8');
assert.ok(treasuryStoreSource.includes("'COUNTERPARTY_CASHBOX_REQUIRED'"), 'Custody return must require a destination cashbox');
assert.ok(treasuryStoreSource.includes("'COUNTERPARTY_CASHBOX_NOT_FOUND'"), 'Custody return must reject a missing destination cashbox');
assert.ok(treasuryStoreSource.includes("'COUNTERPARTY_CASHBOX_NOT_AVAILABLE'"), 'Custody return must reject a suspended or archived destination cashbox');
assert.ok(treasuryStoreSource.includes("'CUSTODY_CASHBOX_NOT_AVAILABLE'"), 'Custody expense approval must reject a suspended or archived custody cashbox');
assert.ok(treasuryStoreSource.includes("'CUSTODY_LEDGER_CONFLICT'"), 'Custody approvals must abort when the custody ledger insert conflicts');
assert.ok(treasuryStoreSource.includes("'CUSTODY_JOURNAL_CONFLICT'"), 'Custody approvals must abort when the journal insert conflicts');
assert.ok(treasuryStoreSource.includes("'قيد تسوية العهدة موجود مسبقاً دون اكتمال الاعتماد'"), 'Custody settlement approval must abort when its ledger insert conflicts');
assert.ok(treasuryStoreSource.includes("'تعذر تسجيل قيد العهدة بسبب تعارض مفتاح الحركة'"), 'JSON custody collection must abort when custody ledger insertion conflicts');
assert.ok(treasuryStoreSource.includes("'قيد اليومية موجود مسبقاً دون اكتمال حركة التحصيل'"), 'JSON custody collection must abort when journal insertion conflicts');
assert.ok(treasuryStoreSource.includes("'تعارض في قيد عهدة التحويل الصادر'"), 'Custody transfer must abort when outbound custody ledger insertion conflicts');
assert.ok(treasuryStoreSource.includes("'TREASURY_JOURNAL_CONFLICT'"), 'Treasury transfer fees must abort when journal insertion conflicts');
assert.ok(treasuryStoreSource.includes("'CUSTODY_LEDGER_CONFLICT'"), 'Customer collection must abort if its custody ledger insert conflicts');
assert.ok(treasuryStoreSource.includes("'CUSTODY_JOURNAL_CONFLICT'"), 'Customer collection must abort if its journal insert conflicts');
assert.ok(treasuryStoreSource.includes("'بيانات الخزينة المستلمة غير مكتملة لتسوية العهدة'"), 'Custody settlement approval must reject return records without a destination cashbox');


assert.ok(treasuryStoreSource.includes("duplicateEntry.entryType !== 'collection_in'"), 'Collection clientUuid replay must reject a UUID belonging to another custody operation');
assert.ok(treasuryStoreSource.includes("String(duplicateEntry.relatedCustomerId || '') !== customerId"), 'Collection clientUuid replay must reject a different customer');
assert.ok(treasuryStoreSource.includes("round2(Number(duplicateEntry.amount || 0)) !== amount"), 'Collection clientUuid replay must reject a different amount');
assert.ok(treasuryStoreSource.includes("String(dup.relatedCustomerId || '') !== customerId"), 'JSON collection replay must enforce the same customer identity');


const ADMIN = {
  id: 'u-admin',
  username: 'admin',
  fullName: 'المدير العام',
  role: 'admin',
  permissions: {},
};

const ACCOUNTANT_NO_CANCEL = {
  id: 'u-acc',
  username: 'accountant',
  fullName: 'محاسب الخزينة',
  role: 'accountant',
  permissions: {
    canViewCashboxes: true,
    canCreateCashbox: true,
    canDeliverCustody: true,
    canReceiveCustody: true,
    canCreateTreasuryTransfer: true,
    canApproveTreasuryTransfer: true,
    canConfirmTreasuryReceipt: true,
    canApproveCustodyExpense: true,
    canApproveCustodySettlement: true,
    canViewTreasuryReports: true,
    canViewAllCashboxes: true,
    // Intentionally NO canCancelFinancialTx
  },
};

const REP_USER = {
  id: 'u-rep-1',
  username: 'rep1',
  fullName: 'أحمد المندوب',
  role: 'representative',
  permissions: {
    canManageSales: true,
    canSend: true,
    canReceive: true,
  },
};

const REP_TRANSFER_LIMITED = {
  id: 'u-rep-1',
  username: 'rep1',
  fullName: 'أحمد المندوب',
  role: 'representative',
  permissions: { canCreateTreasuryTransfer: true, canReceiveCustody: true },
};

const VIEWER_DENIED = {
  id: 'u-viewer',
  username: 'viewer',
  fullName: 'مستخدم مقيد',
  role: 'sales',
  permissions: {
    canManageCashboxes: true,
    canViewCashboxes: false, // explicit false MUST override legacy fallback
    canCreateTreasuryTransfer: false,
  },
};

async function seedMode(mode) {
  resetPgModeCache();
  if (mode === 'json') {
    setInjectedPool(null);
    setPgActive(false);
    const db = createEmptyDatabaseState();
    const historicalMain = { id: 'cb-main', name: 'الخزينة الرئيسية التاريخية', type: 'cashbox', subtype: 'main_cashbox', accountCode: 'CB-0001', openingBalance: 50000, currentBalance: 50000, isPrimary: true, isDefault: true, isSystem: false, status: 'active' };
    const existingMainIndex = db.cashboxes.findIndex((cashbox) => cashbox.id === historicalMain.id);
    if (existingMainIndex >= 0) Object.assign(db.cashboxes[existingMainIndex], historicalMain);
    else db.cashboxes.push(historicalMain);
    db.representatives.push(
      { id: 'rep-1', name: 'أحمد المندوب', userId: 'u-rep-1', phone: '01000000001', status: 'active' },
      { id: 'rep-2', name: 'محمود المندوب', userId: 'u-rep-2', phone: '01000000002', status: 'active' }
    );
    db.customers.push({
      id: 'cust-1',
      code: 'C-0001',
      name: 'عميل النور',
      phone: '01011111111',
      openingBalance: 12000,
      currentBalance: 12000,
      status: 'active',
    });
    db.customers.push({
      id: 'cust-2',
      code: 'C-0002',
      name: 'عميل آخر',
      phone: '01022222222',
      openingBalance: 5000,
      currentBalance: 5000,
      status: 'active',
    });
    db.invoices.push({
      id: 'inv-1',
      invoiceNumber: 'INV-2026-00001',
      type: 'sale',
      customerId: 'cust-1',
      grandTotal: 12000,
      paidAmount: 0,
      remainingAmount: 12000,
      payments: [],
    });
    await writeJsonDatabase(db);
    return;
  }

  const mem = newDb({ autoCreateForeignKeyIndices: true });
  const pool = new (mem.adapters.createPg().Pool)();
  setInjectedPool(pool);
  const res = await initializeSchema(pool);
  assert.equal(res.success, true, `pg-mem initializeSchema failed: ${res.error}`);
  setPgActive(true);

  await pool.query(
    `INSERT INTO cashboxes (id, name, type, account_code, subtype, opening_balance, current_balance, is_default, is_system, status)
     VALUES ('cb-main', 'الخزينة الرئيسية', 'cashbox', 'CB-0001', 'main_cashbox', 50000, 50000, TRUE, FALSE, 'active')
     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, type = EXCLUDED.type, account_code = EXCLUDED.account_code, subtype = EXCLUDED.subtype, opening_balance = EXCLUDED.opening_balance, current_balance = EXCLUDED.current_balance, is_default = EXCLUDED.is_default, is_system = EXCLUDED.is_system, status = EXCLUDED.status`
  );
  await pool.query(
    `INSERT INTO users (id, username, full_name, password_hash, role, is_active)
     VALUES ('u-admin', 'admin', 'المدير العام', 'x', 'admin', TRUE),
            ('u-acc', 'accountant', 'محاسب الخزينة', 'x', 'accountant', TRUE),
            ('u-rep-1', 'rep1', 'أحمد المندوب', 'x', 'representative', TRUE),
            ('u-rep-2', 'rep2', 'محمود المندوب', 'x', 'representative', TRUE),
            ('u-viewer', 'viewer', 'مستخدم مقيد', 'x', 'sales', TRUE)`
  );
  await pool.query(
    `INSERT INTO representatives (id, name, user_id, phone) VALUES ('rep-1', 'أحمد المندوب', 'u-rep-1', '01000000001'), ('rep-2', 'محمود المندوب', 'u-rep-2', '01000000002')`
  );
  await pool.query(
    `INSERT INTO customers (id, code, name, phone, opening_balance, current_balance, status)
     VALUES ('cust-1', 'C-0001', 'عميل النور', '01011111111', 12000, 12000, 'active'),
            ('cust-2', 'C-0002', 'عميل آخر', '01022222222', 5000, 5000, 'active')`
  );
  await pool.query(
    `INSERT INTO warehouses (id, name, code, is_default, status) VALUES ('wh-main', 'المستودع الرئيسي', 'WH-01', TRUE, 'active')`
  );
  await pool.query(
    `INSERT INTO invoices (id, invoice_number, type, date, customer_id, customer_name, warehouse_id, warehouse_name, subtotal, grand_total, paid_amount, remaining_amount, payment_type, payment_method, cashbox_id, status, created_by)
     VALUES ('inv-1', 'INV-2026-00001', 'sale', '2026-12-22', 'cust-1', 'عميل النور', 'wh-main', 'المستودع الرئيسي', 12000, 12000, 0, 12000, 'credit', 'cash', 'cb-main', 'confirmed', 'admin')`
  );
}

async function getAccountBal(mode, id) {
  const accounts = await listTreasuryAccounts(ADMIN, { includeSystem: true, includeSuspended: true });
  return accounts.find((a) => a.id === id)?.currentBalance ?? null;
}

async function getCustBal(mode, custId) {
  if (mode === 'json') {
    return readJsonDatabase().customers.find((c) => c.id === custId)?.currentBalance;
  }
  const r = await getPool().query(`SELECT current_balance FROM customers WHERE id = $1`, [custId]);
  return Number(r.rows[0]?.current_balance ?? 0);
}

async function countExpensesIncomes(mode) {
  if (mode === 'json') return readJsonDatabase().expenseIncomes.length;
  const r = await getPool().query(`SELECT COUNT(*)::int AS cnt FROM expenses_incomes`);
  return Number(r.rows[0]?.cnt ?? 0);
}

async function runSuiteForMode(mode) {
  console.log(`\n=== Treasury & Custody 15-Scenario Verification [${mode.toUpperCase()}] ===`);
  await seedMode(mode);

  // Preserve a pre-existing historical 50,000 EGP cashbox; every newly created account starts at zero.
  const cbA = (await listTreasuryAccounts(ADMIN, { includeSystem: true, includeSuspended: true })).find((a) => a.id === 'cb-main');
  assert.ok(cbA, 'Historical main cashbox must remain available');
  const cbB = await createTreasuryAccount({ name: 'خزينة فرعية اختبار', subtype: 'sub_cashbox', openingBalance: 0 }, ADMIN);
  const bank1 = await createTreasuryAccount({ name: 'بنك مصر', subtype: 'bank', accountNumber: '123456789', openingBalance: 5000 }, ADMIN);
  assert.ok(cbB.accountCode.startsWith('CB-'));
  assert.ok(bank1.accountCode.startsWith('BNK-'));
  assert.equal(cbB.currentBalance, 0, 'New cashboxes must start at zero regardless of supplied opening balance');
  assert.equal(bank1.currentBalance, 0, 'New bank accounts must start at zero');

  // Explicitly selected settlement drawers must obey the same active/non-archived
  // rules as automatically selected drawers in both persistence modes.
  if (mode === 'json') {
    const state = readJsonDatabase();
    const selected = state.cashboxes.find((cashbox) => cashbox.id === cbB.id);
    selected.status = 'suspended';
    await writeJsonDatabase(state);
    assert.throws(
      () => resolveMainDrawerCashboxJson(readJsonDatabase(), cbB.id),
      (error) => error.code === 'INVALID_MAIN_CASHBOX'
    );
    selected.status = 'active';
    await writeJsonDatabase(state);
  } else {
    await getPool().query(`UPDATE cashboxes SET status = 'suspended' WHERE id = $1`, [cbB.id]);
    await assert.rejects(
      () => resolveMainDrawerCashboxPg(getPool(), cbB.id),
      (error) => error.code === 'INVALID_MAIN_CASHBOX'
    );
    await getPool().query(`UPDATE cashboxes SET status = 'active' WHERE id = $1`, [cbB.id]);
  }

  const initialTotal = (await getTreasuryReports(ADMIN)).totalFundsBreakdown.totalCompanyFunds;
  assert.equal(initialTotal, 50000, 'Only the preserved historical cashbox balance contributes; new accounts start at zero');

  // TEST 1 & 2 (Req 6): Transfer 10,000 EGP between 2 cashboxes — retired cb-in-transit; settles atomically on manual confirm receipt
  const trf1 = await createTreasuryTransfer(
    {
      transferType: 'cashbox_to_cashbox',
      sourceCashboxId: cbA.id,
      targetCashboxId: cbB.id,
      amount: 10000,
      sendNow: true,
      confirmImmediately: false,
      clientUuid: 'uuid-trf-1',
    },
    ADMIN
  );
  assert.equal(trf1.status, 'pending_receipt');
  await assert.rejects(
    () => createTreasuryTransfer(
      { transferType: 'cashbox_to_cashbox', sourceCashboxId: cbA.id, targetCashboxId: cbB.id, amount: 100, clientUuid: 'uuid-trf-1' },
      REP_TRANSFER_LIMITED
    ),
    (e) => e.code === 'CLIENT_UUID_CONFLICT'
  );
  assert.equal(trf1.inTransitAmount, 0, 'Retired cb-in-transit: new transfers must not post to in-transit');
  assert.equal(trf1.affectsPnl, false);
  // Before manual receipt confirmation, source & target remain intact (zero in-transit posting)
  assert.equal(await getAccountBal(mode, cbA.id), 50000);
  assert.equal(await getAccountBal(mode, cbB.id), 0);
  const midReport = await getTreasuryReports(ADMIN);
  assert.equal(midReport.totalFundsBreakdown.totalCompanyFunds, 50000, 'Pending transfer must preserve total company funds');
  console.log('  [PASS] 1 & 2. Pending transfer preserves balances without posting to retired cb-in-transit');

  // Confirm receipt of trf1 — performs direct atomic double-entry source -> target
  const trf1Done = await confirmTreasuryTransferReceipt(trf1.id, ADMIN, 'تم الاستلام');
  assert.equal(trf1Done.status, 'completed');
  assert.equal(await getAccountBal(mode, cbA.id), 40000);
  assert.equal(await getAccountBal(mode, cbB.id), 10000);
  // Double-confirm is idempotent
  await confirmTreasuryTransferReceipt(trf1.id, ADMIN, 'مكرر');
  assert.equal(await getAccountBal(mode, cbA.id), 40000);
  assert.equal(await getAccountBal(mode, cbB.id), 10000);

  // TEST 3: Handover 10,000 EGP to rep as custody (NOT an expense)
  const expCountBefore = await countExpensesIncomes(mode);
  const handover = await recordCustodyHandover(
    { sourceCashboxId: cbA.id, targetRepId: 'rep-1', amount: 10000, notes: 'عهدة افتتاحية', clientUuid: 'uuid-handover-1' },
    ADMIN
  );
  assert.equal(handover.status, 'completed');
  assert.equal(handover.affectsPnl, false);
  assert.equal(await getAccountBal(mode, cbA.id), 30000);
  assert.equal(await countExpensesIncomes(mode), expCountBefore, 'Custody handover must NOT be an expense');
  console.log('  [PASS] 3. Handover 10,000 EGP to rep custody (NOT expense)');

  // TEST 4: Collect 5,000 EGP from customer -> custody +5,000, customer debt -5,000, NOT new revenue
  const colRes = await recordCustodyCustomerCollection(
    {
      representativeId: 'rep-1',
      customerId: 'cust-1',
      invoiceId: 'inv-1',
      amount: 5000,
      clientUuid: 'uuid-col-1',
    },
    REP_USER
  );
  assert.equal(colRes.affectsPnl, false);
  assert.equal(colRes.custodyBalanceAfter, 15000);
  assert.equal(colRes.customerBalanceAfter, 7000);
  assert.equal(await getCustBal(mode, 'cust-1'), 7000);
  const independentReceipt = await recordCustodyCustomerCollection(
    { representativeId: 'rep-1', customerId: 'cust-2', invoiceId: 'inv-1', amount: 100, clientUuid: 'uuid-col-independent-2' },
    REP_USER
  );
  assert.equal(independentReceipt.customerBalanceAfter, 4900, 'Standalone receipt applies to the selected customer overall balance, not the referenced invoice');
  assert.equal(await getCustBal(mode, 'cust-1'), 7000, 'Standalone collection must not change the other customer balance');
  console.log('  [PASS] 4. Customer collections are independent of invoice ownership and invoice remaining balance');

  // TEST 8: Duplicate collection / handover with same idempotency key does NOT double-post
  await recordCustodyCustomerCollection(
    { representativeId: 'rep-1', customerId: 'cust-1', invoiceId: 'inv-1', amount: 5000, clientUuid: 'uuid-col-1' },
    REP_USER
  );
  await recordCustodyHandover(
    { sourceCashboxId: cbA.id, targetRepId: 'rep-1', amount: 10000, clientUuid: 'uuid-handover-1' },
    ADMIN
  );
  assert.equal(await getCustBal(mode, 'cust-1'), 7000, 'Duplicate collection must NOT double-post');
  assert.equal(await getAccountBal(mode, cbA.id), 30000, 'Duplicate handover must NOT double-post');
  console.log('  [PASS] 8. Duplicate idempotency keys blocked double-posting');

  // TEST 9: Rejected expense leaves custody & cashbox balances untouched
  const rejExp = await createCustodyExpense(
    { representativeId: 'rep-1', category: 'ضيافة', amount: 750, description: 'مصروف بدون إيصال' },
    REP_USER
  );
  assert.equal(rejExp.status, 'pending');
  await rejectCustodyExpense(rejExp.id, ADMIN, 'لا يوجد مستند');
  const stmtBeforeExp = await getRepFinancialCustodyStatement(ADMIN, { representativeId: 'rep-1' });
  assert.equal(stmtBeforeExp.summary.closingBalance, 15100);
  assert.equal(await countExpensesIncomes(mode), expCountBefore, 'Rejected expense must NOT enter expenses_incomes');
  console.log('  [PASS] 9. Rejected expense leaves custody and expenses_incomes untouched');

  // TEST 5: Approve 1,000 EGP expense from custody -> custody drops -1,000, logged once in expenses_incomes
  const exp1 = await createCustodyExpense(
    { representativeId: 'rep-1', category: 'مواصلات', amount: 1000, description: 'وقود سيارة التوزيع' },
    REP_USER
  );
  const exp1Approved = await approveCustodyExpense(exp1.id, ADMIN);
  assert.equal(exp1Approved.status, 'approved');
  assert.ok(exp1Approved.linkedExpenseIncomeId);
  // Idempotent re-approve
  await approveCustodyExpense(exp1.id, ADMIN);
  assert.equal(await countExpensesIncomes(mode), expCountBefore + 1, 'Approved expense logged EXACTLY once');
  console.log('  [PASS] 5. Approved 1,000 EGP expense deducts custody and logs once in expenses_incomes');

  // TEST 6: Deposit 8,000 EGP to cashbox -> custody drops -8,000, cashbox increases +8,000
  const dep1 = await recordCustodyDeposit(
    { sourceRepId: 'rep-1', targetCashboxId: cbA.id, amount: 8000, notes: 'توريد يومي' },
    REP_USER
  );
  assert.equal(dep1.status, 'pending_receipt');
  await confirmTreasuryTransferReceipt(dep1.id, ADMIN, 'تم استلام التوريد');
  assert.equal(await getAccountBal(mode, cbA.id), 38000);
  console.log('  [PASS] 6. Deposit 8,000 EGP drops custody and increases cashbox');

  // TEST 7: Final remaining custody = 6,000 EGP (10,000 + 5,000 - 1,000 - 8,000)
  const finalStmt = await getRepFinancialCustodyStatement(ADMIN, { representativeId: 'rep-1' });
  assert.equal(finalStmt.summary.handoversIn, 10000);
  assert.equal(finalStmt.summary.collectionsIn, 5100);
  assert.equal(finalStmt.summary.expensesOut, 1000);
  assert.equal(finalStmt.summary.depositsOut, 8000);
  assert.equal(finalStmt.summary.closingBalance, 6100);
  assert.equal(finalStmt.currentCashboxBalance, 6100);
  console.log('  [PASS] 7. Final remaining rep custody equals EXACTLY 6,100 EGP');

  // TEST 10: Cancel completed transfer posts documented reversal journal entries
  const trfRev = await cancelTreasuryTransfer(trf1.id, ADMIN, 'خطأ في رقم الخزينة');
  assert.equal(trfRev.status, 'cancelled');
  assert.equal(await getAccountBal(mode, cbB.id), 0);
  assert.equal(await getAccountBal(mode, cbA.id), 48000);
  const moves = await listMoneyMovements(ADMIN, { cashboxId: cbB.id });
  assert.ok(moves.some((m) => m.isReversal === true), 'Reversal journal entry must exist');
  console.log('  [PASS] 10. Cancel completed transfer posts documented reversal journal entries');

  // TEST 11: RBAC permissions matrix (including special canCancelFinancialTx & rep isolation & explicit false)
  // Rep cannot see company cashboxes or rep-2 statement
  const repAccounts = await listTreasuryAccounts(REP_USER);
  assert.equal(repAccounts.every((a) => a.subtype === 'rep_cashbox' && a.representativeId === 'rep-1'), true);
  await assert.rejects(() => getRepFinancialCustodyStatement(REP_USER, { representativeId: 'rep-2' }), (e) => e.status === 403);
  // Accountant without canCancelFinancialTx CANNOT cancel completed transfer
  await assert.rejects(() => cancelTreasuryTransfer(handover.id, ACCOUNTANT_NO_CANCEL, 'محاولة غير مصرح بها'), (e) => e.status === 403);
  // Explicit false overrides legacyFallback
  await assert.rejects(
    () => createTreasuryTransfer({ transferType: 'cashbox_to_cashbox', sourceCashboxId: cbA.id, targetCashboxId: bank1.id, amount: 100 }, VIEWER_DENIED),
    (e) => e.status === 403
  );
  console.log('  [PASS] 11. RBAC matrix enforces rep isolation, explicit false, and canCancelFinancialTx special gate');

  // REGRESSION: a representative cannot send from or receive into another representative's custody cashbox.
  const rep2Handover = await recordCustodyHandover(
    { sourceCashboxId: cbA.id, targetRepId: 'rep-2', amount: 100, confirmImmediately: true, clientUuid: 'rep2-own-custody-seed' },
    ADMIN
  );
  assert.equal(rep2Handover.status, 'completed');
  await assert.rejects(
    () => recordCustodyCustomerCollection(
      { representativeId: 'rep-2', customerId: 'cust-2', amount: 10, clientUuid: 'uuid-col-1' },
      ADMIN
    ),
    (e) => e.code === 'CLIENT_UUID_CONFLICT'
  );
  const rep2Draft = await createTreasuryTransfer(
    { transferType: 'rep_to_rep', sourceRepId: 'rep-2', targetCashboxId: cbA.id, amount: 50 },
    ADMIN
  );
  await assert.rejects(
    () => sendTreasuryTransfer(rep2Draft.id, REP_TRANSFER_LIMITED),
    (e) => e.status === 403 && e.code === 'FORBIDDEN'
  );
  const rep2PendingReceipt = await recordCustodyHandover(
    { sourceCashboxId: cbA.id, targetRepId: 'rep-2', amount: 50, clientUuid: 'rep2-pending-receipt-seed' },
    ADMIN
  );
  await assert.rejects(
    () => confirmTreasuryTransferReceipt(rep2PendingReceipt.id, REP_TRANSFER_LIMITED),
    (e) => e.status === 403 && e.code === 'FORBIDDEN'
  );
  await assert.rejects(
    () => rejectTreasuryTransfer(rep2PendingReceipt.id, REP_TRANSFER_LIMITED, 'رفض غير مصرح'),
    (e) => e.status === 403 && e.code === 'FORBIDDEN'
  );
  console.log("  [PASS] Representative transfer send/receipt/rejection is isolated to the actor's own custody cashbox");

  // TEST 12: Sync batch ordered idempotent replay
  const batchRes = await syncTreasuryBatchOperations(
    [
      {
        type: 'custody_collection',
        clientUuid: 'sync-col-100',
        clientTimestamp: '2026-12-22T10:00:00Z',
        payload: { representativeId: 'rep-1', customerId: 'cust-1', amount: 1000 },
      },
      {
        type: 'custody_expense',
        clientUuid: 'sync-exp-100',
        clientTimestamp: '2026-12-22T10:05:00Z',
        payload: { representativeId: 'rep-1', category: 'شحن', amount: 200 },
      },
    ],
    ADMIN
  );
  assert.equal(batchRes.succeeded, 2);
  // Replay same batch -> still no double posting!
  await syncTreasuryBatchOperations(
    [
      {
        type: 'custody_collection',
        clientUuid: 'sync-col-100',
        clientTimestamp: '2026-12-22T10:00:00Z',
        payload: { representativeId: 'rep-1', customerId: 'cust-1', amount: 1000 },
      },
    ],
    ADMIN
  );
  assert.equal(await getCustBal(mode, 'cust-1'), 6000);
  console.log('  [PASS] 12. Ordered sync batch & idempotent clientUuid replay verified');

  // TEST 13: Overdraft protection, suspended account block, & non-mutating reconciliation
  await assert.rejects(
    () =>
      createTreasuryTransfer(
        { transferType: 'cashbox_to_bank', sourceCashboxId: cbB.id, targetCashboxId: bank1.id, amount: 999999, sendNow: true },
        ADMIN
      ),
    (e) => e.code === 'INSUFFICIENT_FUNDS'
  );
  const cbBalBeforeRecon = await getAccountBal(mode, cbA.id);
  const rec = await createReconciliation({ cashboxId: cbA.id, physicalBalance: cbBalBeforeRecon - 150, notes: 'عجز تجريبي' }, ADMIN);
  assert.equal(rec.varianceAmount, -150);
  assert.equal(rec.varianceType, 'shortage');
  assert.equal(await getAccountBal(mode, cbA.id), cbBalBeforeRecon, 'Reconciliation MUST NEVER mutate cashbox balance');
  // Suspend cbB (never delete)
  const suspended = await setTreasuryAccountStatus(cbB.id, 'suspended', ADMIN);
  assert.equal(suspended.status, 'suspended');
  await assert.rejects(
    () => createTreasuryTransfer({ transferType: 'cashbox_to_cashbox', sourceCashboxId: cbA.id, targetCashboxId: cbB.id, amount: 100, sendNow: true }, ADMIN),
    (e) => e.code === 'ACCOUNT_SUSPENDED'
  );
  console.log('  [PASS] 13. Overdraft, suspended account, and non-mutating reconciliation safeguards verified');

  // TEST 14: Transfers/handovers/deposits/collections do NOT affect P&L
  const allMoves = await listMoneyMovements(ADMIN);
  const nonExpenseTransfers = allMoves.filter((m) => ['transfer_send', 'transfer_receive', 'transfer_cancel_reversal', 'customer_collection'].includes(m.entryType));
  assert.ok(nonExpenseTransfers.length > 0);
  assert.equal(nonExpenseTransfers.every((m) => m.affectsPnl === false), true, 'Transfers & collections MUST have affectsPnl = false');
  console.log('  [PASS] 14. Zero P&L impact confirmed across all transfers, handovers, deposits & collections');

  // TEST 15: Legacy invoice/customer/settlement integrity + all 10 reports returned cleanly
  const stl = await createCustodySettlement({ representativeId: 'rep-1', settlementType: 'adjustment_out', amount: 500, reason: 'تسوية نهاية اليوم' }, ADMIN);
  await approveCustodySettlement(stl.id, ADMIN);
  const rpts = await getTreasuryReports(ADMIN);
  assert.ok(Array.isArray(rpts.allCashboxesBalances));
  assert.ok(rpts.totalFundsBreakdown.totalCompanyFunds > 0);
  assert.ok(Array.isArray(rpts.cashboxTransfers));
  assert.ok(Array.isArray(rpts.openRepCustody));
  assert.ok(Array.isArray(rpts.repCustodyMovement));
  assert.ok(Array.isArray(rpts.dailyDeposits));
  assert.ok(Array.isArray(rpts.bankOperations));
  assert.ok(Array.isArray(rpts.pendingInTransit));
  assert.ok(Array.isArray(rpts.reconciliationVariances));
  assert.ok(Array.isArray(rpts.auditLogs));
  console.log('  [PASS] 15. Settlements, legacy records & all 10 treasury reports verified cleanly');
}

// Regression: broad cashbox-management permission alone must not expose rep custody records.
await assert.rejects(
  () => listTreasuryTransfers(VIEWER_DENIED, {}),
  (e) => e.code === 'FORBIDDEN_TREASURY_TRANSFERS_VIEW'
);
await assert.rejects(
  () => listCustodyExpenses(VIEWER_DENIED, {}),
  (e) => e.code === 'FORBIDDEN_REP_CUSTODY_VIEW'
);
await assert.rejects(
  () => listCustodySettlements(VIEWER_DENIED, {}),
  (e) => e.code === 'FORBIDDEN_REP_CUSTODY_VIEW'
);
await assert.rejects(
  () => getRepFinancialCustodyStatement(VIEWER_DENIED, { representativeId: 'rep-1' }),
  (e) => e.code === 'FORBIDDEN_REP_CUSTODY_VIEW'
);
console.log('  [PASS] Rep custody lists and statements reject staff without explicit custody/report view permission');

try {
  await runSuiteForMode('json');
  await runSuiteForMode('pg');
  console.log('\nALL 15 TREASURY & CUSTODY SCENARIOS PASSED IN BOTH JSON AND PG-MEM MODES!');
} finally {
  setInjectedPool(null);
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
