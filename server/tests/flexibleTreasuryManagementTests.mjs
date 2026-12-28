/**
 * TEJARTY STORE — Flexible Treasury Management Comprehensive Tests
 *
 * Covers ALL 13 mandatory user scenarios against BOTH:
 *   1. PostgreSQL SQL engine (via pg-mem in-memory PostgreSQL dialect)
 *   2. Isolated temporary JSON ledger (never touches server/data/database.json)
 *
 * Run: node server/tests/flexibleTreasuryManagementTests.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newDb } from 'pg-mem';

function createPgMemPool() {
  const mem = newDb({ autoCreateForeignKeyIndices: true });
  mem.public.registerFunction({
    name: 'clock_timestamp',
    args: [],
    returns: 'timestamptz',
    implementation: () => new Date(),
  });
  const pgAdapter = mem.adapters.createPg();
  const basePool = new pgAdapter.Pool();
  const origQuery = basePool.query.bind(basePool);
  const patchClient = (client) => {
    const cq = client.query.bind(client);
    client.query = async (text, params) => {
      if (typeof text === 'string' && text.includes('pg_advisory_xact_lock')) {
        return { rows: [], rowCount: 0 };
      }
      if (typeof text === 'string') {
        text = text.replace(/\bFOR\s+UPDATE\b/gi, '');
        text = text.replace(/::\s*text\[\]/gi, '');
      }
      return cq(text, params);
    };
    return client;
  };
  basePool.query = async (text, params) => {
    if (typeof text === 'string' && text.includes('pg_advisory_xact_lock')) {
      return { rows: [], rowCount: 0 };
    }
    if (typeof text === 'string') {
      text = text.replace(/\bFOR\s+UPDATE\b/gi, '');
      text = text.replace(/::\s*text\[\]/gi, '');
    }
    return origQuery(text, params);
  };
  const origConnect = basePool.connect.bind(basePool);
  basePool.connect = async () => patchClient(await origConnect());
  return basePool;
}

const origTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-flex-treasury-'));
process.env.AWLAD_DATA_DIR = origTempDir;
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-flex-treasury-secret-2026';

const pgMod = await import('../db/postgres.js');
const modeMod = await import('../db/stores/mode.js');
const jsonMod = await import('../db/jsonLedger.js');
const authMod = await import('../db/stores/authStore.js');
const treasuryMod = await import('../db/stores/treasuryStore.js');
const invAdminMod = await import('../db/stores/inventoryAdminStore.js');
const reportsMod = await import('../db/stores/reportsStore.js');
const transferSettleMod = await import('../db/stores/transferSettlementStore.js');

const {
  setInjectedPool,
  getPool,
  initializeSchema,
} = pgMod;
const { resetPgModeCache } = modeMod;
const {
  listTreasuryAccounts,
  createTreasuryAccount,
  updateTreasuryAccount,
  setPrimaryTreasuryAccount,
  setTreasuryAccountStatus,
  archiveTreasuryAccount,
  deleteTreasuryAccount,
  createTreasuryTransfer,
  listMoneyMovements,
  getTreasuryReports,
  ensureRepCustodyCashboxPg,
  ensureRepCustodyCashboxJson,
  ensureEmployeeCashboxPg,
  ensureEmployeeCashboxJson,
} = treasuryMod;
const { bootstrapAdmin } = authMod;
const { createCashbox, addRepresentative, updateRepresentative, addEmployee, updateEmployee, createAdminUser, updateAdminUser, getSyncSourceDocument, transferCashbox, executeCashOperation } = invAdminMod;
const { getSourceDocumentForReport } = reportsMod;
const { resolveMainDrawerCashboxPg, resolveMainDrawerCashboxJson } = transferSettleMod;

const results = [];
async function runTest(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.error(`  [FAIL] ${name}:`, err?.message || err);
  }
}

async function runAll13Scenarios(modeLabel, mode) {
  console.log(`\n=== Running 13 Mandatory Scenarios [${modeLabel}] ===`);
  let adminActor = null;
  let ahmedId = '';
  let mohamedId = '';
  let emptyId = '';
  let transferId = '';

  if (mode === 'pg') {
    const pool = createPgMemPool();
    setInjectedPool(pool);
    resetPgModeCache();
    await initializeSchema();
    adminActor = await bootstrapAdmin({
      companyName: 'تجارتي ستور',
      fullName: 'مدير النظام',
      username: 'flex_admin_pg',
      password: 'FlexPassword#2026',
    });
  } else {
    const dbPath = path.join(origTempDir, 'database.json');
    if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
    setInjectedPool(null);
    resetPgModeCache();
    jsonMod.readJsonDatabase();
    adminActor = await bootstrapAdmin({
      companyName: 'تجارتي ستور',
      fullName: 'مدير النظام',
      username: 'flex_admin_json',
      password: 'FlexPassword#2026',
    });
  }

  const actor = {
    id: adminActor.id,
    fullName: adminActor.fullName || 'مدير النظام',
    username: adminActor.username,
    role: 'admin',
    permissions: {
      canCreateCashbox: true,
      canCreateTreasuryTransfer: true,
      canApproveTreasuryTransfer: true,
      canConfirmTreasuryReceipt: true,
      canViewTreasuryReports: true,
      canViewAllCashboxes: true,
      canManageCashboxes: true,
    },
  };

  await runTest(`${modeLabel}: rep/employee cashboxes are created only on activation and suspended without deleting history`, async () => {
    await assert.rejects(
      () => addRepresentative({ name: 'مندوب برقم غير صالح', phone: '0101234567' }, actor),
      (err) => err?.code === 'INVALID_PHONE_FORMAT'
    );
    await assert.rejects(
      () => addEmployee({ name: 'موظف برقم غير صالح', code: `EMP-BAD-${modeLabel}`, jobTitle: 'اختبار', phone: '0101234567' }, actor),
      (err) => err?.code === 'INVALID_PHONE_FORMAT'
    );
    const inactiveRep = await addRepresentative({
      name: `مندوب اختبار ${modeLabel}`,
      phone: '01012345670',
      status: 'inactive',
      openingBalance: 5000, // Legacy caller input must never seed a new representative or custody cashbox.
    }, actor);
    assert.equal(Number(inactiveRep.openingBalance || 0), 0, 'New representative opening balance must be zero even when a legacy amount is submitted');
    assert.equal(Number(inactiveRep.currentBalance || 0), 0, 'New representative current balance must be zero before a recorded deposit');
    let accounts = await listTreasuryAccounts(actor, { includeSuspended: true, includeArchived: true });
    assert.equal(accounts.some((a) => a.subtype === 'rep_cashbox' && a.representativeId === inactiveRep.id), false,
      'Inactive representative must not receive an active personal cashbox');

    await updateRepresentative(inactiveRep.id, { status: 'active', openingBalance: 5000, currentBalance: 5000 }, actor);
    accounts = await listTreasuryAccounts(actor, { includeSuspended: true, includeArchived: true });
    const repBox = accounts.find((a) => a.subtype === 'rep_cashbox' && a.representativeId === inactiveRep.id);
    assert.ok(repBox, 'Activating a representative must create the personal cashbox');
    assert.equal(repBox.status, 'active');
    assert.equal(Number(repBox.openingBalance), 0, 'A newly activated representative cashbox must have zero opening balance');
    assert.equal(Number(repBox.currentBalance), 0, 'A newly activated representative cashbox must have zero current balance');
    await updateRepresentative(inactiveRep.id, { status: 'inactive' }, actor);
    accounts = await listTreasuryAccounts(actor, { includeSuspended: true, includeArchived: true });
    const suspendedRepBox = accounts.find((a) => a.id === repBox.id);
    assert.ok(suspendedRepBox, 'Suspension must preserve the original cashbox record');
    assert.equal(suspendedRepBox.status, 'suspended');
    await updateRepresentative(inactiveRep.id, { status: 'active' }, actor);
    accounts = await listTreasuryAccounts(actor, { includeSuspended: true, includeArchived: true });
    assert.equal(accounts.find((a) => a.id === repBox.id)?.status, 'active',
      'Reactivation must reuse the same cashbox and its ledger identity');

    const inactiveEmployee = await addEmployee({
      name: `موظف اختبار ${modeLabel}`,
      jobTitle: 'اختبار',
      phone: '01012345671',
      status: 'inactive',
    }, actor);
    accounts = await listTreasuryAccounts(actor, { includeSuspended: true, includeArchived: true });
    assert.equal(accounts.some((a) => a.subtype === 'employee_cashbox' && a.employeeId === inactiveEmployee.id), false,
      'Inactive employee must not receive a personal cashbox before activation');

    await updateEmployee(inactiveEmployee.id, { status: 'active' }, actor);
    accounts = await listTreasuryAccounts(actor, { includeSuspended: true, includeArchived: true });
    const employeeBox = accounts.find((a) => a.subtype === 'employee_cashbox' && a.employeeId === inactiveEmployee.id);
    assert.ok(employeeBox, 'Activating an employee must create the personal cashbox');
    assert.equal(employeeBox.status, 'active');
    assert.equal(Number(employeeBox.openingBalance), 0, 'A newly activated employee cashbox must have zero opening balance');
    assert.equal(Number(employeeBox.currentBalance), 0, 'A newly activated employee cashbox must have zero current balance');
    await updateEmployee(inactiveEmployee.id, { status: 'inactive' }, actor);
    accounts = await listTreasuryAccounts(actor, { includeSuspended: true, includeArchived: true });
    assert.equal(accounts.find((a) => a.id === employeeBox.id)?.status, 'suspended');
    await updateEmployee(inactiveEmployee.id, { status: 'active' }, actor);
    accounts = await listTreasuryAccounts(actor, { includeSuspended: true, includeArchived: true });
    assert.equal(accounts.find((a) => a.id === employeeBox.id)?.status, 'active');
  });

  await runTest(`${modeLabel}: financial transaction source document lookup returns the original cashbox transfer`, async () => {
    const sourceBox = await createTreasuryAccount({
      name: `خزنة مصدر مستند ${modeLabel}`,
      subtype: 'sub_cashbox',
    }, actor);
    assert.equal(Number(sourceBox.currentBalance), 0, 'New cashboxes must start at zero');
    await executeCashOperation({ type: 'cash_deposit', cashboxId: sourceBox.id, amount: 100, date: '2026-12-22', notes: 'إيداع فعلي لاختبار ربط المستند' }, actor, `flex-deposit-source-${mode}`);
    const targetBox = await createTreasuryAccount({
      name: `خزنة وجهة مستند ${modeLabel}`,
      subtype: 'sub_cashbox',
      openingBalance: 9876,
    }, actor);
    assert.equal(Number(targetBox.openingBalance), 0, 'Treasury account creation must ignore submitted opening balances');
    assert.equal(Number(targetBox.currentBalance), 0, 'Treasury account creation must start at zero');
    const financialTransfer = await transferCashbox({
      fromId: sourceBox.id,
      toId: targetBox.id,
      amount: 25,
      notes: 'اختبار رابط المستند الأصلي',
    }, actor);
    assert.ok(financialTransfer?.txId);
    const sourceDoc = await getSyncSourceDocument('financial_transaction', financialTransfer.txId, actor);
    assert.equal(sourceDoc?.docType, 'financial_transaction');
    assert.equal(sourceDoc?.document?.id, financialTransfer.txId);
    assert.equal(sourceDoc?.document?.type, 'transfer');
    assert.equal(sourceDoc?.document?.amount, 25);
    const reportSource = await getSourceDocumentForReport('financial_transaction', financialTransfer.txId, actor);
    assert.equal(reportSource?.docType, 'cash_tx');
    assert.equal(reportSource?.document?.id, financialTransfer.txId);

    const cashExpense = await executeCashOperation({
      type: 'expense',
      cashboxId: sourceBox.id,
      amount: 10,
      date: '2026-12-22',
      category: 'اختبار ربط المستند',
      notes: 'مصروف مرتبط بفاتورة أصلية',
      relatedDocType: 'sales',
      relatedDocId: 'SOURCE-SALES-001',
      relatedDocNumber: 'INV-SOURCE-001',
    }, actor);
    assert.ok(cashExpense?.expenseIncomeRecord?.id);
    const expenseSyncSource = await getSyncSourceDocument('expense_income', cashExpense.expenseIncomeRecord.id, actor);
    assert.equal(expenseSyncSource?.document?.relatedDocType, 'sales');
    assert.equal(expenseSyncSource?.document?.relatedDocId, 'SOURCE-SALES-001');
    assert.equal(expenseSyncSource?.document?.relatedDocNumber, 'INV-SOURCE-001');
    const expenseReportSource = await getSourceDocumentForReport('expense_income', cashExpense.expenseIncomeRecord.id, actor);
    assert.equal(expenseReportSource?.docType, 'expense_income');
    assert.equal(expenseReportSource?.document?.relatedDocId, 'SOURCE-SALES-001');

  });

  // Scenario 10 (Fresh DB check first): cb-in-transit must NEVER be auto-created
  await runTest(`${modeLabel} #10: Fresh DB never auto-creates cb-in-transit (أموال بالطريق)`, async () => {
    const accounts = await listTreasuryAccounts(actor, { includeSystem: true, includeArchived: true });
    assert.equal(accounts.some((a) => a.id === 'cb-in-transit'), false, 'cb-in-transit must never be auto-created');
    assert.equal(accounts.some((a) => String(a.name || '').includes('بالطريق')), false, 'No cashbox named أموال بالطريق may be auto-created');
    assert.equal(accounts.filter((a) => a.isPrimary).length, 1, 'Fresh DB must have exactly one primary cashbox');
  });

  await runTest(`${modeLabel}: legacy cashbox API ignores any submitted opening balance`, async () => {
    const legacyCreated = await createCashbox({
      name: `خزنة اختبار صفر ${modeLabel}`,
      subtype: 'sub_cashbox',
      openingBalance: 9876,
    }, actor);
    assert.equal(Number(legacyCreated.openingBalance), 0, 'Legacy cashbox API must return zero opening balance');
    assert.equal(Number(legacyCreated.currentBalance), 0, 'Legacy cashbox API must create zero current balance');
    const saved = (await listTreasuryAccounts(actor, { includeArchived: true })).find((a) => a.id === legacyCreated.id);
    assert.equal(Number(saved?.openingBalance), 0);
    assert.equal(Number(saved?.currentBalance), 0);
    await deleteTreasuryAccount(legacyCreated.id, actor);
  });

  // Scenario 1: Create cashbox "أحمد"
  await runTest(`${modeLabel} #1: Create cashbox "أحمد"`, async () => {
    const ahmed = await createTreasuryAccount({
      name: 'أحمد',
      subtype: 'sub_cashbox',
      openingBalance: 15000, // Legacy caller input must be ignored; fund only via a recorded deposit.
      responsibleUserName: 'أحمد',
    }, actor);
    ahmedId = ahmed.id;
    assert.equal(ahmed.name, 'أحمد');
    assert.equal(Number(ahmed.currentBalance), 0, 'New cashboxes must start at zero even if a legacy openingBalance is submitted');
    await executeCashOperation({ type: 'cash_deposit', cashboxId: ahmedId, amount: 15000, date: '2026-12-22', notes: 'إيداع فعلي لخزنة أحمد' }, actor, `flex-deposit-ahmed-${mode}`);
    assert.equal(ahmed.isPrimary, false);
    assert.equal(ahmed.isArchived, false);
  });

  // Scenario 2: Set "أحمد" as primary
  await runTest(`${modeLabel} #2: Set "أحمد" as primary`, async () => {
    const updated = await setPrimaryTreasuryAccount(ahmedId, actor);
    assert.equal(updated.id, ahmedId);
    assert.equal(updated.isPrimary, true);
    assert.equal(updated.isDefault, true);
  });

  // Scenario 3: Verify primary moved to "أحمد" & only one primary exists
  await runTest(`${modeLabel} #3: Verify only "أحمد" is primary and synced with is_default`, async () => {
    const accounts = await listTreasuryAccounts(actor, { includeArchived: true });
    const primaries = accounts.filter((a) => a.isPrimary);
    const defaults = accounts.filter((a) => a.isDefault);
    assert.equal(primaries.length, 1, 'Exactly one primary cashbox allowed');
    assert.equal(primaries[0].id, ahmedId);
    assert.equal(defaults.length, 1, 'isDefault must stay synced with isPrimary');
    assert.equal(defaults[0].id, ahmedId);
  });

  // Scenario 4: Create cashbox "محمد"
  await runTest(`${modeLabel} #4: Create cashbox "محمد"`, async () => {
    const mohamed = await createTreasuryAccount({
      name: 'محمد',
      subtype: 'sub_cashbox',
      openingBalance: 5000, // Legacy caller input must be ignored; fund only via a recorded deposit.
      responsibleUserName: 'محمد',
    }, actor);
    mohamedId = mohamed.id;
    assert.equal(mohamed.name, 'محمد');
    assert.equal(Number(mohamed.currentBalance), 0, 'New cashboxes must start at zero');
    await executeCashOperation({ type: 'cash_deposit', cashboxId: mohamedId, amount: 5000, date: '2026-12-22', notes: 'إيداع فعلي لخزنة محمد' }, actor, `flex-deposit-mohamed-${mode}`);
    assert.equal(mohamed.isPrimary, false);
  });

  // Scenario 5: Switch primary from "أحمد" to "محمد"
  await runTest(`${modeLabel} #5: Switch primary from "أحمد" to "محمد"`, async () => {
    await setPrimaryTreasuryAccount(mohamedId, actor);
    const accounts = await listTreasuryAccounts(actor, { includeArchived: true });
    const primaries = accounts.filter((a) => a.isPrimary);
    assert.equal(primaries.length, 1);
    assert.equal(primaries[0].id, mohamedId);
    const ahmed = accounts.find((a) => a.id === ahmedId);
    assert.equal(ahmed.isPrimary, false);
    assert.equal(ahmed.isDefault, false);
  });

  // Scenario 7 (before rename to verify old transactions survive rename in #6): Transfer between cashboxes
  await runTest(`${modeLabel} #7: Direct transfer between cashboxes (no in-transit, idempotent)`, async () => {
    const idemKey = `flex-trf-${mode}-001`;
    const trf1 = await createTreasuryTransfer({
      transferType: 'cashbox_to_cashbox',
      sourceCashboxId: ahmedId,
      targetCashboxId: mohamedId,
      amount: 3000,
      relatedDocType: 'sales_invoice',
      relatedDocId: 'SOURCE-SALES-TRF-001',
      relatedDocNumber: 'INV-TRF-001',
      clientUuid: idemKey,
      sendNow: true,
      confirmImmediately: true,
      notes: 'تحويل مباشر من أحمد إلى محمد',
    }, actor, { idempotencyKey: idemKey });
    transferId = trf1.id;
    assert.equal(trf1.inTransitAmount, 0, 'Must never route through in-transit');
    assert.equal(trf1.status, 'completed');
    const sourceDoc = await getSyncSourceDocument('treasury_transfer', trf1.id, actor);
    assert.equal(sourceDoc?.document?.id, trf1.id, 'Treasury transfer must be available through original-source lookup');
    assert.equal(sourceDoc?.docType, 'treasury_transfer');
    assert.equal(sourceDoc?.document?.relatedDocType, 'sales_invoice');
    assert.equal(sourceDoc?.document?.relatedDocId, 'SOURCE-SALES-TRF-001');
    assert.equal(sourceDoc?.document?.relatedDocNumber, 'INV-TRF-001');
    const reportSource = await getSourceDocumentForReport('treasury_transfer', trf1.id, actor);
    assert.equal(reportSource?.docType, 'treasury_transfer');
    assert.equal(reportSource?.document?.id, trf1.id);
    assert.equal(reportSource?.document?.relatedDocId, 'SOURCE-SALES-TRF-001');

    // Repeat with same idempotency key — must not double charge
    const trfDup = await createTreasuryTransfer({
      transferType: 'cashbox_to_cashbox',
      sourceCashboxId: ahmedId,
      targetCashboxId: mohamedId,
      amount: 3000,
      clientUuid: idemKey,
      sendNow: true,
      confirmImmediately: true,
    }, actor, { idempotencyKey: idemKey });
    assert.equal(trfDup.id, trf1.id);

    const accounts = await listTreasuryAccounts(actor, { includeArchived: true });
    assert.equal(Number(accounts.find((a) => a.id === ahmedId).currentBalance), 12000);
    assert.equal(Number(accounts.find((a) => a.id === mohamedId).currentBalance), 8000);
  });

  // Scenario 6: Rename cashboxes and verify previous transactions stay intact
  await runTest(`${modeLabel} #6: Rename cashboxes & verify past ledger/transactions stay linked by ID`, async () => {
    await updateTreasuryAccount(ahmedId, { name: 'خزنة أحمد الفرعية الجديدة' }, actor);
    await updateTreasuryAccount(mohamedId, { name: 'خزنة محمد الرئيسية' }, actor);

    const movesAhmed = await listMoneyMovements(actor, { cashboxId: ahmedId });
    const movesMohamed = await listMoneyMovements(actor, { cashboxId: mohamedId });
    assert.ok(movesAhmed.length >= 1, 'Previous ledger movements for renamed ahmed cashbox must remain');
    assert.ok(movesMohamed.length >= 1, 'Previous ledger movements for renamed mohamed cashbox must remain');
    assert.ok(movesAhmed.some((m) => m.credit === 3000 || m.debit === 3000 || m.cashboxId === ahmedId));

    const accounts = await listTreasuryAccounts(actor, { includeArchived: true });
    assert.equal(accounts.find((a) => a.id === ahmedId).name, 'خزنة أحمد الفرعية الجديدة');
    assert.equal(accounts.find((a) => a.id === mohamedId).name, 'خزنة محمد الرئيسية');
    assert.equal(Number(accounts.find((a) => a.id === ahmedId).currentBalance), 12000);
    assert.equal(Number(accounts.find((a) => a.id === mohamedId).currentBalance), 8000);
  });

  // Scenario 8: Block deleting/archiving cashbox with balance & protect primary from disable/delete
  await runTest(`${modeLabel} #8: Block deleting non-zero balance & protect primary cashbox`, async () => {
    // Non-zero balance must reject delete & archive
    await assert.rejects(
      () => deleteTreasuryAccount(ahmedId, actor),
      (e) => e?.code === 'CASHBOX_HAS_BALANCE'
    );
    await assert.rejects(
      () => archiveTreasuryAccount(ahmedId, actor),
      (e) => e?.code === 'CASHBOX_HAS_BALANCE'
    );

    // Primary cashbox must reject delete, archive, and suspend
    await assert.rejects(
      () => deleteTreasuryAccount(mohamedId, actor),
      (e) => e?.code === 'PRIMARY_CASHBOX_PROTECTED'
    );
    await assert.rejects(
      () => archiveTreasuryAccount(mohamedId, actor),
      (e) => e?.code === 'PRIMARY_CASHBOX_PROTECTED'
    );
    await assert.rejects(
      () => setTreasuryAccountStatus(mohamedId, 'suspended', actor),
      (e) => e?.code === 'PRIMARY_CASHBOX_PROTECTED'
    );
  });

  // Scenario 9: Settle balance to zero -> archive (with history); empty zero-balance -> physical delete
  await runTest(`${modeLabel} #9: Archive cashbox after zeroing balance & physically delete truly empty cashbox`, async () => {
    // Transfer remaining 12000 out of ahmed to mohamed
    await createTreasuryTransfer({
      transferType: 'cashbox_to_cashbox',
      sourceCashboxId: ahmedId,
      targetCashboxId: mohamedId,
      amount: 12000,
      clientUuid: `flex-zero-${mode}`,
      sendNow: true,
      confirmImmediately: true,
    }, actor, { idempotencyKey: `flex-zero-${mode}` });

    const delRes = await deleteTreasuryAccount(ahmedId, actor);
    assert.equal(delRes.mode, 'archived', 'Cashbox with historical ledger entries must be archived, never physically deleted');
    assert.equal(delRes.account.isArchived, true);
    assert.equal(delRes.account.status, 'suspended');

    const movesAfterArchive = await listMoneyMovements(actor, { cashboxId: ahmedId });
    assert.ok(movesAfterArchive.length >= 2, 'Archived cashbox history must remain intact');

    // Now test truly empty cashbox with 0 balance & 0 references -> physical delete
    const emptyCb = await createTreasuryAccount({
      name: 'خزينة مؤقتة فارغة',
      subtype: 'sub_cashbox',
      openingBalance: 0,
    }, actor);
    emptyId = emptyCb.id;
    const emptyDel = await deleteTreasuryAccount(emptyId, actor);
    assert.equal(emptyDel.mode, 'deleted', 'Truly empty cashbox with 0 history should be physically deleted');
    const afterAll = await listTreasuryAccounts(actor, { includeArchived: true });
    assert.equal(afterAll.some((a) => a.id === emptyId), false);
  });

  // Scenario 11: Create representative -> exactly 1 personal cashbox, not primary, not duplicated, preserved on deactivate
  await runTest(`${modeLabel} #11: Representative gets 1 personal non-primary cashbox (no duplicate, preserved on deactivate)`, async () => {
    const repRes = await addRepresentative({
      name: 'مندوب اختبار مرن',
      phone: mode === 'pg' ? '01099110011' : '01099110022',
      status: 'active',
    }, actor);
    const repId = repRes.representative?.id || repRes.id;
    assert.ok(repId, 'Rep ID must exist');

    if (mode === 'pg') {
      const pool = getPool();
      const client = await pool.connect();
      try {
        await ensureRepCustodyCashboxPg(client, repId, 'مندوب اختبار مرن');
        await ensureRepCustodyCashboxPg(client, repId, 'مندوب اختبار مرن');
      } finally {
        client.release();
      }
    } else {
      await jsonMod.withJsonTransaction((db) => {
        ensureRepCustodyCashboxJson(db, repId);
        ensureRepCustodyCashboxJson(db, repId);
      });
    }

    let accounts = await listTreasuryAccounts(actor, { includeArchived: true });
    let repCbs = accounts.filter((a) => a.subtype === 'rep_cashbox' && a.representativeId === repId);
    assert.equal(repCbs.length, 1, 'Rep must have exactly 1 personal cashbox');
    assert.equal(Number(repCbs[0].openingBalance || 0), 0, 'Representative personal cashbox must have zero opening balance');
    assert.equal(Number(repCbs[0].currentBalance || 0), 0, 'Representative personal cashbox must start at zero before any deposit');
    assert.equal(repCbs[0].isPrimary, false, 'Rep personal cashbox must never become primary automatically');

    // Deactivate rep -> personal cashbox must NOT be deleted
    await updateRepresentative(repId, { name: 'مندوب اختبار مرن', status: 'inactive' }, actor);
    accounts = await listTreasuryAccounts(actor, { includeArchived: true, includeSuspended: true });
    repCbs = accounts.filter((a) => a.subtype === 'rep_cashbox' && a.representativeId === repId);
    assert.equal(repCbs.length, 1, 'Deactivating rep must not delete their personal cashbox');
    assert.equal(repCbs[0].status, 'suspended', 'Deactivation must suspend, not erase, the rep cashbox');
  });

  // Scenario 12: Create employee -> exactly 1 personal cashbox, not primary, not duplicated, preserved on deactivate
  await runTest(`${modeLabel} #12: Employee gets 1 personal non-primary cashbox (no duplicate, preserved on deactivate)`, async () => {
    const empRes = await addEmployee({
      name: 'موظف اختبار مرن',
      code: mode === 'pg' ? 'EMP-FLX-PG' : 'EMP-FLX-JS',
      jobTitle: 'محاسب',
      phone: mode === 'pg' ? '01188220011' : '01188220022',
      status: 'active',
    }, actor);
    const empId = empRes.employee?.id || empRes.id;
    assert.ok(empId, 'Employee ID must exist');

    if (mode === 'pg') {
      const pool = getPool();
      const client = await pool.connect();
      try {
        await ensureEmployeeCashboxPg(client, empId, 'موظف اختبار مرن');
        await ensureEmployeeCashboxPg(client, empId, 'موظف اختبار مرن');
      } finally {
        client.release();
      }
    } else {
      await jsonMod.withJsonTransaction((db) => {
        ensureEmployeeCashboxJson(db, empId);
        ensureEmployeeCashboxJson(db, empId);
      });
    }

    let accounts = await listTreasuryAccounts(actor, { includeArchived: true });
    let empCbs = accounts.filter((a) => a.subtype === 'employee_cashbox' && a.employeeId === empId);
    assert.equal(empCbs.length, 1, 'Employee must have exactly 1 personal cashbox');
    assert.equal(Number(empCbs[0].openingBalance || 0), 0, 'Employee personal cashbox must have zero opening balance');
    assert.equal(Number(empCbs[0].currentBalance || 0), 0, 'Employee personal cashbox must start at zero before any deposit');
    assert.equal(empCbs[0].isPrimary, false, 'Employee personal cashbox must never become primary automatically');

    // Deactivate employee -> personal cashbox must NOT be deleted
    await updateEmployee(empId, { name: 'موظف اختبار مرن', status: 'inactive' }, actor);
    accounts = await listTreasuryAccounts(actor, { includeArchived: true, includeSuspended: true });
    empCbs = accounts.filter((a) => a.subtype === 'employee_cashbox' && a.employeeId === empId);
    assert.equal(empCbs.length, 1, 'Deactivating employee must not delete their personal cashbox');
    assert.equal(empCbs[0].status, 'suspended', 'Deactivation must suspend, not erase, the employee cashbox');
  });

  // Scenario 13: Verify reports, balances, and default drawer resolver reflect the new primary cashbox
  await runTest(`${modeLabel} #13: Reports, balances & default drawer resolver match selected primary cashbox`, async () => {
    const reports = await getTreasuryReports(actor);
    assert.equal(reports.primaryCashboxId, mohamedId, 'Reports must point to the newly chosen primary cashbox');
    assert.equal(reports.primaryCashboxName, 'خزنة محمد الرئيسية');
    assert.equal(Number(reports.totalFundsBreakdown.companyCashBalance), 20090, 'Total company cash reflects 20,100 in explicit deposits less the 10 recorded expense; inter-cashbox transfers preserve the aggregate');
    assert.equal(Number(reports.totalFundsBreakdown.inTransitBalance), 0, 'In-transit balance must remain 0');

    if (mode === 'pg') {
      const pool = getPool();
      const client = await pool.connect();
      try {
        const resolved = await resolveMainDrawerCashboxPg(client, '');
        assert.equal(resolved.id, mohamedId, 'Transfer settlement resolver must follow selected primary cashbox');
      } finally {
        client.release();
      }
    } else {
      await jsonMod.withJsonTransaction((db) => {
        const resolved = resolveMainDrawerCashboxJson(db, '');
        assert.equal(resolved.id, mohamedId, 'JSON transfer settlement resolver must follow selected primary cashbox');
      });
    }
  });

  // Scenario 14: Linked login activation must synchronize the existing profile cashbox without duplication.
  await runTest(`${modeLabel} #14: Creating inactive linked staff accounts suspends custody; reactivation restores the same cashbox`, async () => {
    const emp = await addEmployee({
      name: `موظف ربط حساب ${modeLabel}`,
      code: `EMP-LINK-${mode}`,
      jobTitle: 'اختبار ربط الحساب',
      phone: mode === 'pg' ? '01088223344' : '01088223345',
      status: 'active',
    }, actor);
    const employeeId = emp.employee?.id || emp.id;
    if (mode === 'pg') {
      const client = await getPool().connect();
      try { await ensureEmployeeCashboxPg(client, employeeId, 'موظف ربط الحساب'); }
      finally { client.release(); }
    } else {
      await jsonMod.withJsonTransaction((db) => ensureEmployeeCashboxJson(db, employeeId));
    }
    const employeeAccount = await createAdminUser({
      username: `link_emp_${mode}`,
      fullName: 'حساب موظف ربط',
      password: 'LinkPassword#2026',
      role: 'sales',
      phone: '',
      isActive: false,
      linkedEmployeeId: employeeId,
    }, actor);
    let accounts = await listTreasuryAccounts(actor, { includeSuspended: true, includeArchived: true });
    const employeeBox = accounts.find((a) => a.subtype === 'employee_cashbox' && a.employeeId === employeeId);
    assert.ok(employeeBox, 'Existing employee cashbox must be retained');
    assert.equal(employeeBox.status, 'suspended', 'Inactive linked account must suspend employee custody');
    await updateAdminUser(employeeAccount.id, { isActive: true }, actor);
    accounts = await listTreasuryAccounts(actor, { includeSuspended: true, includeArchived: true });
    assert.equal(accounts.filter((a) => a.subtype === 'employee_cashbox' && a.employeeId === employeeId).length, 1,
      'Reactivation must not duplicate the employee cashbox');
    assert.equal(accounts.find((a) => a.id === employeeBox.id)?.status, 'active',
      'Reactivation must restore the same employee cashbox');

    const rep = await addRepresentative({
      name: `مندوب ربط حساب ${modeLabel}`,
      phone: mode === 'pg' ? '01088223346' : '01088223347',
      status: 'active',
    }, actor);
    const representativeId = rep.representative?.id || rep.id;
    if (mode === 'pg') {
      const client = await getPool().connect();
      try { await ensureRepCustodyCashboxPg(client, representativeId, 'مندوب ربط الحساب'); }
      finally { client.release(); }
    } else {
      await jsonMod.withJsonTransaction((db) => ensureRepCustodyCashboxJson(db, representativeId));
    }
    const repAccount = await createAdminUser({
      username: `link_rep_${mode}`,
      fullName: 'حساب مندوب ربط',
      password: 'LinkPassword#2026',
      role: 'representative',
      phone: '',
      isActive: false,
      linkedRepId: representativeId,
      autoCreateRepProfile: false,
    }, actor);
    accounts = await listTreasuryAccounts(actor, { includeSuspended: true, includeArchived: true });
    const repBox = accounts.find((a) => a.subtype === 'rep_cashbox' && a.representativeId === representativeId);
    assert.ok(repBox, 'Existing representative cashbox must be retained');
    assert.equal(repBox.status, 'suspended', 'Inactive linked account must suspend representative custody');
    await updateAdminUser(repAccount.id, { isActive: true }, actor);
    accounts = await listTreasuryAccounts(actor, { includeSuspended: true, includeArchived: true });
    assert.equal(accounts.filter((a) => a.subtype === 'rep_cashbox' && a.representativeId === representativeId).length, 1,
      'Reactivation must not duplicate the representative cashbox');
    assert.equal(accounts.find((a) => a.id === repBox.id)?.status, 'active',
      'Reactivation must restore the same representative cashbox');
  });
}

// Legacy cb-in-transit upgrade test (PG SQL engine)
async function runLegacyInTransitUnlockTest() {
  console.log('\n=== Legacy cb-in-transit Migration Check [pg-mem] ===');
  await runTest('pg-mem: Existing legacy cb-in-transit is retained as suspended system history with balance preserved', async () => {
    const pool = createPgMemPool();
    setInjectedPool(pool);
    resetPgModeCache();
    await initializeSchema();
    // Simulate a legacy DB containing system-locked cb-in-transit with historical balance
    await pool.query(
      `INSERT INTO cashboxes (id, name, type, account_code, subtype, opening_balance, current_balance, is_default, is_primary, is_system, status, is_archived)
       VALUES ('cb-in-transit', 'أموال بالطريق', 'cashbox', 'INTRANSIT-0001', 'in_transit', 1000, 750.25, TRUE, TRUE, TRUE, 'suspended', FALSE)`
    );
    // Re-run migration step by re-initializing schema (idempotent)
    await pool.query(`DELETE FROM schema_migrations WHERE version = '09n_v35_flexible_primary_cashboxes'`);
    await initializeSchema();

    const row = (await pool.query(`SELECT id, name, subtype, is_system, is_primary, is_default, status, current_balance FROM cashboxes WHERE id = 'cb-in-transit'`)).rows[0];
    assert.ok(row, 'Legacy row must be preserved');
    assert.equal(Number(row.current_balance), 750.25, 'Legacy balance must remain untouched');
    assert.equal(row.is_system, true, 'Legacy cb-in-transit must remain system-protected');
    assert.equal(row.status, 'suspended', 'Legacy cb-in-transit must remain suspended');
    assert.equal(row.is_primary, false, 'Legacy cb-in-transit must never be primary');
    assert.equal(row.is_default, false, 'Legacy cb-in-transit must never be default');
    assert.equal(row.subtype, 'in_transit', 'Legacy cb-in-transit subtype must be retained for audit');

    // Now test renaming & transferring out using normal treasury APIs
    const actor = {
      id: 'usr-admin-leg',
      fullName: 'مدير النظام',
      role: 'admin',
      permissions: { canCreateCashbox: true, canCreateTreasuryTransfer: true, canConfirmTreasuryReceipt: true, canViewAllCashboxes: true },
    };
    // Verify legacy cb-in-transit cannot be made primary even after unlock (suspended or active)
    await assert.rejects(
      () => setPrimaryTreasuryAccount('cb-in-transit', actor),
      /INVALID_PRIMARY_CASHBOX|PRIMARY_MUST_BE_ACTIVE|أموال بالطريق|تفعيل الخزنة/
    );
    await assert.rejects(
      () => updateTreasuryAccount('cb-in-transit', { status: 'active', isPrimary: true }, actor),
      /INVALID_PRIMARY_CASHBOX|أموال بالطريق/
    );

    const renamed = await updateTreasuryAccount('cb-in-transit', { name: 'خزنة تسوية قديمة' }, actor);
    assert.equal(renamed.name, 'خزنة تسوية قديمة');
  });

  await runTest('pg-mem: Active legacy cb-in-transit flagged primary is demoted in favor of real operational cashbox', async () => {
    const pool = createPgMemPool();
    setInjectedPool(pool);
    resetPgModeCache();
    await initializeSchema();
    // Simulate a legacy DB where cb-in-transit was mistakenly active and primary alongside a real cashbox
    await pool.query(
      `INSERT INTO cashboxes (id, name, type, account_code, subtype, opening_balance, current_balance, is_default, is_primary, is_system, status, is_archived)
       VALUES
         ('cb-in-transit', 'أموال بالطريق', 'cashbox', 'INTRANSIT-0001', 'in_transit', 500, 500, TRUE, TRUE, FALSE, 'active', FALSE),
         ('cb-real-1', 'خزنة المحل', 'cashbox', 'CB-0001', 'main_cashbox', 2000, 2000, FALSE, FALSE, FALSE, 'active', FALSE)`
    );
    await pool.query(`DELETE FROM schema_migrations WHERE version = '09n_v35_flexible_primary_cashboxes'`);
    await initializeSchema();

    const rows = (await pool.query(`SELECT id, is_primary, is_default, subtype, is_system, current_balance FROM cashboxes ORDER BY id ASC`)).rows;
    const transitRow = rows.find((r) => r.id === 'cb-in-transit');
    const realRow = rows.find((r) => r.id === 'cb-real-1');
    assert.ok(transitRow && realRow);
    assert.equal(transitRow.is_primary, false, 'Legacy cb-in-transit MUST NOT stay primary');
    assert.equal(transitRow.is_default, false, 'Legacy cb-in-transit MUST NOT stay default');
    assert.equal(transitRow.subtype, 'in_transit', 'Historical transit identity must remain intact while operational use is suspended');
    assert.equal(Number(transitRow.current_balance), 500, 'Legacy balance preserved intact');
    assert.equal(realRow.is_primary, true, 'Real operational cashbox MUST be promoted to primary');
    assert.equal(realRow.is_default, true, 'Real operational cashbox MUST be synced with is_default');

    const actor = {
      id: 'usr-admin-leg2',
      fullName: 'مدير النظام',
      role: 'admin',
      permissions: { canCreateCashbox: true, canCreateTreasuryTransfer: true, canConfirmTreasuryReceipt: true, canViewAllCashboxes: true },
    };
    await assert.rejects(
      () => setPrimaryTreasuryAccount('cb-in-transit', actor),
      /INVALID_PRIMARY_CASHBOX|أموال بالطريق/
    );
  });
}

await runAll13Scenarios('pg-mem', 'pg');
await runAll13Scenarios('json', 'json');
await runLegacyInTransitUnlockTest();

fs.rmSync(origTempDir, { recursive: true, force: true });

const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok).length;
console.log(`\nSUMMARY: ${passed} PASS | ${failed} FAIL (Total: ${results.length})`);
if (failed > 0) process.exit(1);
