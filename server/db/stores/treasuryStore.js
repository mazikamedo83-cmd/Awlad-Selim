import { getPool, withTransaction } from '../postgres.js';
import { readJsonDatabase, withJsonTransaction } from '../jsonLedger.js';
import { generateServerId } from '../../utils/crypto.js';
import { AppError, nowIso, todayIso, round2 } from '../../utils/errors.js';
import { isPgMode, isoDateOnly, isoTimestamp } from './mode.js';
import { recordAuditLog } from './authStore.js';
import { hasGranularPermission } from '../../utils/permissions.js';
import {
  buildScopedIdemKey,
  findPgIdempotency,
  savePgIdempotency,
  findJsonIdempotency,
  saveJsonIdempotency,
} from '../../utils/idempotency.js';

export const IN_TRANSIT_ACCOUNT_ID = 'cb-in-transit';

export const TRANSFER_TYPES = Object.freeze([
  'cashbox_to_cashbox',
  'cashbox_to_bank',
  'bank_to_cashbox',
  'custody_handover',
  'custody_return',
  'rep_to_rep',
  'branch_to_branch',
]);

export const ACCOUNT_SUBTYPES = Object.freeze([
  'main_cashbox',
  'sub_cashbox',
  'branch_cashbox',
  'rep_cashbox',
  'employee_cashbox',
  'bank',
  'ewallet',
  'in_transit',
]);

const TRANSFER_TYPE_LABELS = Object.freeze({
  cashbox_to_cashbox: 'تحويل بين خزائن',
  cashbox_to_bank: 'إيداع بنكي (خزينة إلى بنك)',
  bank_to_cashbox: 'سحب بنكي (بنك إلى خزينة)',
  custody_handover: 'تسليم عهدة لمندوب',
  custody_return: 'توريد عهدة إلى خزينة',
  rep_to_rep: 'تحويل بين مندوبين',
  branch_to_branch: 'تحويل بين فروع',
});

const SUBTYPE_CODE_PREFIX = Object.freeze({
  main_cashbox: 'CB',
  sub_cashbox: 'CB',
  branch_cashbox: 'CB',
  rep_cashbox: 'REP',
  employee_cashbox: 'EMP',
  bank: 'BNK',
  ewallet: 'EW',
  in_transit: 'INTRANSIT',
});

function cleanStr(v, max = 500) {
  return String(v ?? '').trim().slice(0, max);
}

function posAmount(v, label = 'المبلغ') {
  const n = round2(Number(v));
  if (!Number.isFinite(n) || n <= 0) {
    throw new AppError(400, `${label} يجب أن يكون رقمًا أكبر من صفر`, 'INVALID_AMOUNT');
  }
  return n;
}

function nonNegAmount(v, label = 'القيمة') {
  const n = round2(Number(v ?? 0));
  if (!Number.isFinite(n) || n < 0) {
    throw new AppError(400, `${label} لا يمكن أن تكون سالبة`, 'INVALID_AMOUNT');
  }
  return n;
}

function deriveLegacyType(subtype, rawType) {
  if (subtype === 'bank' || subtype === 'ewallet') return 'bank';
  if (rawType === 'bank') return 'bank';
  return 'cashbox';
}

function deriveSubtype(rawSubtype, rawType) {
  const clean = cleanStr(rawSubtype, 32);
  if (ACCOUNT_SUBTYPES.includes(clean)) return clean;
  return rawType === 'bank' ? 'bank' : 'main_cashbox';
}

function ensureJsonTreasuryState(db) {
  if (!Array.isArray(db.cashboxes)) db.cashboxes = [];
  if (!Array.isArray(db.treasuryTransfers)) db.treasuryTransfers = [];
  if (!Array.isArray(db.treasuryLedgerEntries)) db.treasuryLedgerEntries = [];
  if (!Array.isArray(db.repCustodyLedger)) db.repCustodyLedger = [];
  if (!Array.isArray(db.repCustodyExpenses)) db.repCustodyExpenses = [];
  if (!Array.isArray(db.repCustodySettlements)) db.repCustodySettlements = [];
  if (!Array.isArray(db.treasuryReconciliations)) db.treasuryReconciliations = [];
  if (!Array.isArray(db.financialTransactions)) db.financialTransactions = [];
  if (!Array.isArray(db.expenseIncomes)) db.expenseIncomes = [];
  if (!Array.isArray(db.representatives)) db.representatives = [];
  if (!Array.isArray(db.customers)) db.customers = [];
  if (!Array.isArray(db.invoices)) db.invoices = [];
  if (!db.sequences || typeof db.sequences !== 'object') db.sequences = {};
  for (const k of [
    'treasuryAccountCode',
    'treasuryTransferNo',
    'custodyEntryNo',
    'custodyExpenseNo',
    'custodySettlementNo',
    'treasuryReconciliationNo',
    'finTxNo',
    'expenseNo',
  ]) {
    if (!Number.isFinite(Number(db.sequences[k]))) db.sequences[k] = 0;
  }

  // Upgrade legacy cashbox rows lazily without changing balances or deleting ledger history.
  // Historical in-transit accounts remain visible for audit, but are system-protected and suspended.
  let cbIdx = db.cashboxes.length;
  for (const cb of db.cashboxes) {
    if (!cb.subtype) cb.subtype = deriveSubtype('', cb.type);
    if (cb.id === IN_TRANSIT_ACCOUNT_ID || String(cb.subtype || '').toLowerCase() === 'in_transit') {
      cb.subtype = 'in_transit';
      cb.isSystem = true;
      cb.isPrimary = false;
      cb.isDefault = false;
      cb.status = 'suspended';
    }
    if (!cb.status) cb.status = 'active';
    if (!Array.isArray(cb.allowedUserIds)) cb.allowedUserIds = [];
    if (cb.isSystem === undefined) cb.isSystem = false;
    if (cb.isPrimary === undefined) cb.isPrimary = Boolean(cb.isDefault);
    if (cb.isArchived === undefined) cb.isArchived = false;
    if (!cb.accountCode) {
      const pfx = SUBTYPE_CODE_PREFIX[cb.subtype] || 'CB';
      cb.accountCode = `${pfx}-${String(cbIdx++).padStart(4, '0')}`;
    }
  }
  if (db.cashboxes.length > 0) {
    const isEligible = (c) =>
      !c.isArchived &&
      (c.status || 'active') === 'active' &&
      c.id !== IN_TRANSIT_ACCOUNT_ID &&
      !['in_transit', 'rep_cashbox', 'employee_cashbox'].includes(String(c.subtype || '').toLowerCase());
    const chosen =
      db.cashboxes.find((c) => Boolean(c.isPrimary) && isEligible(c)) ||
      db.cashboxes.find((c) => Boolean(c.isDefault) && isEligible(c)) ||
      db.cashboxes.find(isEligible) ||
      null;
    for (const c of db.cashboxes) {
      const match = chosen ? c.id === chosen.id : false;
      c.isPrimary = match;
      c.isDefault = match;
    }
  }
}

function nextJsonSeq(db, key) {
  db.sequences[key] = Number(db.sequences[key] || 0) + 1;
  return db.sequences[key];
}

async function nextPgSeq(client, seqName) {
  const res = await client.query(`SELECT nextval('${seqName}') AS n`);
  return Number(res.rows[0]?.n || 1);
}

export async function allocateUniquePgAccountCode(client, prefix) {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const seq = await nextPgSeq(client, 'seq_treasury_account_code');
    const candidate = `${prefix}-${String(seq).padStart(4, '0')}`;
    const exists = await client.query(
      `SELECT 1 FROM cashboxes WHERE account_code = $1 LIMIT 1`,
      [candidate]
    );
    if (exists.rowCount === 0 && (!exists.rows || exists.rows.length === 0)) {
      return candidate;
    }
  }
  return `${prefix}-${Date.now().toString(36).toUpperCase()}`;
}

function formatYearDocNo(prefix, n, width = 5) {
  const year = new Date().getFullYear();
  return `${prefix}-${year}-${String(n).padStart(width, '0')}`;
}

function mapPgCashbox(r) {
  if (!r) return null;
  const subtype = deriveSubtype(r.subtype, r.type);
  const isPrimary = Boolean(r.is_primary !== undefined ? r.is_primary : r.is_default);
  return {
    id: r.id,
    name: r.name,
    type: r.type === 'bank' ? 'bank' : 'cashbox',
    accountCode: r.account_code || '',
    subtype,
    accountNumber: r.account_number || '',
    branchId: r.branch_id || null,
    representativeId: r.representative_id || null,
    employeeId: r.employee_id || null,
    responsibleUserId: r.responsible_user_id || null,
    responsibleUserName: r.responsible_user_name || '',
    status: r.status === 'suspended' ? 'suspended' : 'active',
    allowedUserIds: Array.isArray(r.allowed_user_ids) ? r.allowed_user_ids.map(String) : [],
    notes: r.notes || '',
    isSystem: Boolean(r.is_system),
    isPrimary,
    isDefault: Boolean(isPrimary || r.is_default),
    isArchived: Boolean(r.is_archived),
    archivedAt: r.archived_at ? isoTimestamp(r.archived_at) : null,
    openingBalance: round2(Number(r.opening_balance || 0)),
    currentBalance: round2(Number(r.current_balance || 0)),
    createdAt: r.created_at ? isoTimestamp(r.created_at) : nowIso(),
    updatedAt: r.updated_at ? isoTimestamp(r.updated_at) : isoTimestamp(r.created_at),
  };
}

function mapJsonCashbox(cb) {
  if (!cb) return null;
  const subtype = deriveSubtype(cb.subtype, cb.type);
  const isPrimary = Boolean(cb.isPrimary !== undefined ? cb.isPrimary : cb.isDefault);
  return {
    id: cb.id,
    name: cb.name,
    type: cb.type === 'bank' ? 'bank' : 'cashbox',
    accountCode: cb.accountCode || '',
    subtype,
    accountNumber: cb.accountNumber || '',
    branchId: cb.branchId || null,
    representativeId: cb.representativeId || null,
    employeeId: cb.employeeId || null,
    responsibleUserId: cb.responsibleUserId || null,
    responsibleUserName: cb.responsibleUserName || '',
    status: cb.status === 'suspended' ? 'suspended' : 'active',
    allowedUserIds: Array.isArray(cb.allowedUserIds) ? cb.allowedUserIds.map(String) : [],
    notes: cb.notes || '',
    isSystem: Boolean(cb.isSystem),
    isPrimary,
    isDefault: Boolean(isPrimary || cb.isDefault),
    isArchived: Boolean(cb.isArchived),
    archivedAt: cb.archivedAt || null,
    openingBalance: round2(Number(cb.openingBalance || 0)),
    currentBalance: round2(Number(cb.currentBalance || 0)),
    createdAt: cb.createdAt || nowIso(),
    updatedAt: cb.updatedAt || cb.createdAt || nowIso(),
  };
}

function mapPgTransfer(r) {
  if (!r) return null;
  return {
    id: r.id,
    transferNumber: r.transfer_number,
    clientUuid: r.client_uuid || null,
    transferType: r.transfer_type,
    transferTypeLabel: TRANSFER_TYPE_LABELS[r.transfer_type] || r.transfer_type,
    sourceCashboxId: r.source_cashbox_id,
    sourceCashboxName: r.source_cashbox_name || '',
    targetCashboxId: r.target_cashbox_id,
    targetCashboxName: r.target_cashbox_name || '',
    sourceRepId: r.source_rep_id || null,
    sourceRepName: r.source_rep_name || '',
    targetRepId: r.target_rep_id || null,
    targetRepName: r.target_rep_name || '',
    branchFromId: r.branch_from_id || null,
    branchToId: r.branch_to_id || null,
    amount: round2(Number(r.amount || 0)),
    feeAmount: round2(Number(r.fee_amount || 0)),
    inTransitAmount: round2(Number(r.in_transit_amount || 0)),
    transferDate: isoDateOnly(r.transfer_date),
    status: r.status,
    executedByUserId: r.executed_by_user_id || null,
    executedByName: r.executed_by_name || '',
    receiverUserId: r.receiver_user_id || null,
    receiverName: r.receiver_name || '',
    approvedByUserId: r.approved_by_user_id || null,
    approvedByName: r.approved_by_name || '',
    sentAt: r.sent_at ? isoTimestamp(r.sent_at) : null,
    approvedAt: r.approved_at ? isoTimestamp(r.approved_at) : null,
    receivedAt: r.received_at ? isoTimestamp(r.received_at) : null,
    rejectedByUserId: r.rejected_by_user_id || null,
    rejectedByName: r.rejected_by_name || '',
    rejectedAt: r.rejected_at ? isoTimestamp(r.rejected_at) : null,
    rejectionReason: r.rejection_reason || '',
    cancelledByUserId: r.cancelled_by_user_id || null,
    cancelledByName: r.cancelled_by_name || '',
    cancelledAt: r.cancelled_at ? isoTimestamp(r.cancelled_at) : null,
    cancelReason: r.cancel_reason || '',
    reversalOfTransferId: r.reversal_of_transfer_id || null,
    isReversal: Boolean(r.is_reversal),
    affectsPnl: Boolean(r.affects_pnl),
    notes: r.notes || '',
    attachmentName: r.attachment_name || '',
    attachmentDataRef: r.attachment_data_ref || '',
    auditTrail: Array.isArray(r.audit_trail) ? r.audit_trail : [],
    originDeviceId: r.origin_device_id || null,
    syncStatus: r.sync_status || 'synced',
    linkedRepTransferId: r.linked_rep_transfer_id || null,
    linkedRepTransferNumber: r.linked_rep_transfer_number || '',
    relatedDocType: r.related_doc_type || null,
    relatedDocId: r.related_doc_id || null,
    relatedDocNumber: r.related_doc_number || null,
    version: Number(r.version || 1),
    createdAt: isoTimestamp(r.created_at),
    updatedAt: isoTimestamp(r.updated_at || r.created_at),
  };
}

function mapPgLedgerEntry(r) {
  if (!r) return null;
  return {
    id: r.id,
    entryNumber: r.entry_number,
    journalGroupId: r.journal_group_id,
    sourceKey: r.source_key || null,
    cashboxId: r.cashbox_id,
    cashboxName: r.cashbox_name || '',
    debit: round2(Number(r.debit || 0)),
    credit: round2(Number(r.credit || 0)),
    balanceAfter: round2(Number(r.balance_after || 0)),
    entryType: r.entry_type,
    affectsPnl: Boolean(r.affects_pnl),
    relatedDocType: r.related_doc_type || '',
    relatedDocId: r.related_doc_id || '',
    relatedDocNumber: r.related_doc_number || '',
    representativeId: r.representative_id || null,
    isReversal: Boolean(r.is_reversal),
    reversalOfEntryId: r.reversal_of_entry_id || null,
    description: r.description || '',
    createdByUserId: r.created_by_user_id || null,
    createdByName: r.created_by_name || '',
    entryDate: isoDateOnly(r.entry_date),
    createdAt: isoTimestamp(r.created_at),
  };
}

function mapPgCustodyEntry(r) {
  if (!r) return null;
  return {
    id: r.id,
    entryNumber: r.entry_number,
    sourceKey: r.source_key || null,
    clientUuid: r.client_uuid || null,
    representativeId: r.representative_id,
    representativeName: r.representative_name || '',
    custodyCashboxId: r.custody_cashbox_id,
    entryType: r.entry_type,
    direction: r.direction,
    amount: round2(Number(r.amount || 0)),
    paymentMethod: r.payment_method || 'cash',
    balanceAfter: round2(Number(r.balance_after || 0)),
    status: r.status || 'posted',
    affectsPnl: Boolean(r.affects_pnl),
    relatedTransferId: r.related_transfer_id || null,
    relatedTransferNumber: r.related_transfer_number || '',
    relatedInvoiceId: r.related_invoice_id || null,
    relatedInvoiceNumber: r.related_invoice_number || '',
    relatedDocType: r.related_doc_type || '',
    relatedDocId: r.related_doc_id || '',
    relatedDocNumber: r.related_doc_number || '',
    relatedCustomerId: r.related_customer_id || null,
    relatedCustomerName: r.related_customer_name || '',
    relatedExpenseId: r.related_expense_id || null,
    relatedSettlementId: r.related_settlement_id || null,
    linkedRepTransferId: r.linked_rep_transfer_id || null,
    linkedRepTransferNumber: r.linked_rep_transfer_number || '',
    entryDate: isoDateOnly(r.entry_date),
    notes: r.notes || '',
    createdByUserId: r.created_by_user_id || null,
    createdByName: r.created_by_name || '',
    createdAt: isoTimestamp(r.created_at),
  };
}

function mapPgCustodyExpense(r) {
  if (!r) return null;
  return {
    id: r.id,
    expenseNumber: r.expense_number,
    clientUuid: r.client_uuid || null,
    representativeId: r.representative_id,
    representativeName: r.representative_name || '',
    custodyCashboxId: r.custody_cashbox_id,
    category: r.category || 'مصروف ميداني',
    amount: round2(Number(r.amount || 0)),
    expenseDate: isoDateOnly(r.expense_date),
    description: r.description || '',
    attachmentName: r.attachment_name || '',
    attachmentDataRef: r.attachment_data_ref || '',
    status: r.status,
    linkedExpenseIncomeId: r.linked_expense_income_id || null,
    relatedDocType: r.related_doc_type || '',
    relatedDocId: r.related_doc_id || '',
    relatedDocNumber: r.related_doc_number || '',
    requestedByUserId: r.requested_by_user_id || null,
    requestedByName: r.requested_by_name || '',
    reviewedByUserId: r.reviewed_by_user_id || null,
    reviewedByName: r.reviewed_by_name || '',
    reviewedAt: r.reviewed_at ? isoTimestamp(r.reviewed_at) : null,
    rejectionReason: r.rejection_reason || '',
    linkedRepTransferId: r.linked_rep_transfer_id || null,
    linkedRepTransferNumber: r.linked_rep_transfer_number || '',
    createdAt: isoTimestamp(r.created_at),
    updatedAt: isoTimestamp(r.updated_at || r.created_at),
  };
}

function mapPgCustodySettlement(r) {
  if (!r) return null;
  return {
    id: r.id,
    settlementNumber: r.settlement_number,
    clientUuid: r.client_uuid || null,
    representativeId: r.representative_id,
    representativeName: r.representative_name || '',
    custodyCashboxId: r.custody_cashbox_id,
    counterpartyCashboxId: r.counterparty_cashbox_id || null,
    settlementType: r.settlement_type,
    amount: round2(Number(r.amount || 0)),
    settlementDate: isoDateOnly(r.settlement_date),
    relatedDocType: r.related_doc_type || '',
    relatedDocId: r.related_doc_id || '',
    relatedDocNumber: r.related_doc_number || '',
    reason: r.reason || '',
    notes: r.notes || '',
    status: r.status,
    requestedByUserId: r.requested_by_user_id || null,
    requestedByName: r.requested_by_name || '',
    reviewedByUserId: r.reviewed_by_user_id || null,
    reviewedByName: r.reviewed_by_name || '',
    reviewedAt: r.reviewed_at ? isoTimestamp(r.reviewed_at) : null,
    rejectionReason: r.rejection_reason || '',
    linkedRepTransferId: r.linked_rep_transfer_id || null,
    linkedRepTransferNumber: r.linked_rep_transfer_number || '',
    createdAt: isoTimestamp(r.created_at),
    updatedAt: isoTimestamp(r.updated_at || r.created_at),
  };
}

function mapPgReconciliation(r) {
  if (!r) return null;
  return {
    id: r.id,
    reconciliationNumber: r.reconciliation_number,
    cashboxId: r.cashbox_id,
    cashboxName: r.cashbox_name || '',
    bookBalance: round2(Number(r.book_balance || 0)),
    physicalBalance: round2(Number(r.physical_balance || 0)),
    varianceAmount: round2(Number(r.variance_amount || 0)),
    varianceType: r.variance_type,
    reconciliationDate: isoDateOnly(r.reconciliation_date),
    status: r.status,
    notes: r.notes || '',
    countedByUserId: r.counted_by_user_id || null,
    countedByName: r.counted_by_name || '',
    reviewedByUserId: r.reviewed_by_user_id || null,
    reviewedByName: r.reviewed_by_name || '',
    reviewedAt: r.reviewed_at ? isoTimestamp(r.reviewed_at) : null,
    createdAt: isoTimestamp(r.created_at),
    updatedAt: isoTimestamp(r.updated_at || r.created_at),
  };
}

function appendTrail(trail, actor, action, note = '') {
  const arr = Array.isArray(trail) ? [...trail] : [];
  arr.push({
    action,
    byUserId: actor?.id || null,
    byName: actor?.fullName || actor?.username || 'النظام',
    at: nowIso(),
    note: cleanStr(note, 500),
  });
  return arr;
}

function assertCanViewTreasuryTransfers(actor) {
  if (
    !actor ||
    (actor.role !== 'admin' &&
      actor.role !== 'representative' &&
      !hasGranularPermission(actor, 'canViewCashboxes') &&
      !hasGranularPermission(actor, 'canViewTreasuryReports'))
  ) {
    throw new AppError(403, 'ليس لديك صلاحية عرض تحويلات الخزائن', 'FORBIDDEN_TREASURY_TRANSFERS_VIEW');
  }
}

function canViewRepCustodyRecords(actor) {
  if (!actor || actor.role === 'customer') return false;
  if (actor.role === 'admin' || actor.role === 'representative') return true;
  return (
    hasGranularPermission(actor, 'canViewRepCustody') ||
    hasGranularPermission(actor, 'canViewRepStatement') ||
    hasGranularPermission(actor, 'canViewTreasuryReports')
  );
}

function assertCanViewRepCustodyRecords(actor) {
  if (!canViewRepCustodyRecords(actor)) {
    throw new AppError(403, 'ليس لديك صلاحية عرض سجلات عهدة المناديب', 'FORBIDDEN_REP_CUSTODY_VIEW');
  }
}

function assertAccountAccessible(account, actor, repProfileId = null) {
  if (!actor) throw new AppError(401, 'يجب تسجيل الدخول', 'UNAUTHORIZED');
  if (actor.role === 'admin') return;
  if (hasGranularPermission(actor, 'canViewAllCashboxes')) return;

  // Representatives strictly see ONLY their own custody cashbox
  if (actor.role === 'representative') {
    if (account.subtype === 'rep_cashbox' && repProfileId && account.representativeId === repProfileId) {
      return;
    }
    throw new AppError(403, 'غير مصرح للمندوب بالاطلاع على خزائن الشركة أو عهد مندوبين آخرين', 'FORBIDDEN');
  }

  if (account.subtype === 'employee_cashbox' && (account.responsibleUserId === actor.id || (actor.employeeId && account.employeeId === actor.employeeId))) {
    return;
  }

  // Staff restricted by allowedUserIds if set
  if (Array.isArray(account.allowedUserIds) && account.allowedUserIds.length > 0) {
    if (!account.allowedUserIds.includes(actor.id) && account.responsibleUserId !== actor.id) {
      throw new AppError(403, 'غير مصرح لك بالوصول إلى هذه الخزينة', 'FORBIDDEN');
    }
  }
}

function canActorSeeAccount(account, actor, repProfileId = null) {
  if (!actor) return false;
  if (actor.role === 'admin') return true;
  if (hasGranularPermission(actor, 'canViewAllCashboxes')) return true;
  if (actor.role === 'representative') {
    return account.subtype === 'rep_cashbox' && Boolean(repProfileId) && account.representativeId === repProfileId;
  }
  if (account.subtype === 'employee_cashbox' && (account.responsibleUserId === actor.id || (actor.employeeId && account.employeeId === actor.employeeId))) {
    return true;
  }
  if (Array.isArray(account.allowedUserIds) && account.allowedUserIds.length > 0) {
    return account.allowedUserIds.includes(actor.id) || account.responsibleUserId === actor.id;
  }
  return hasGranularPermission(actor, 'canViewCashboxes');
}

function resolveRepIdForActor(actor, representatives = []) {
  if (!actor) return null;
  const byUser = representatives.find((r) => r && (r.userId === actor.id || r.user_id === actor.id));
  return byUser?.id || null;
}

async function resolveRepProfilePg(client, actor) {
  if (!actor?.id) return null;
  const res = await client.query(`SELECT id, name FROM representatives WHERE user_id = $1 LIMIT 1`, [actor.id]);
  return res.rows[0] || null;
}



export async function ensureRepCustodyCashboxPg(client, repId, repNameFallback = '') {
  const repRes = await client.query(`SELECT id, name, user_id, status FROM representatives WHERE id = $1 LIMIT 1`, [repId]);
  const rep = repRes.rows[0];
  if (!rep) {
    throw new AppError(404, 'المندوب غير موجود', 'NOT_FOUND');
  }
  const existing = await client.query(
    `SELECT * FROM cashboxes WHERE representative_id = $1 AND subtype = 'rep_cashbox' LIMIT 1`,
    [rep.id]
  );
  if (existing.rows[0]) {
    // Re-activating or linking rep never duplicates the cashbox; sync linked user & keep history intact
    const cur = mapPgCashbox(existing.rows[0]);
    const nextResponsibleUserId = rep.user_id ? String(rep.user_id) : (cur.responsibleUserId || null);
    const nextResponsibleUserName = cur.responsibleUserName || rep.name || repNameFallback || '';
    const nextAllowed = Array.isArray(cur.allowedUserIds) ? [...cur.allowedUserIds] : [];
    const userNeedsLink = Boolean(rep.user_id) && !nextAllowed.includes(String(rep.user_id));
    if (userNeedsLink) nextAllowed.push(String(rep.user_id));
    const shouldReactivate = cur.status === 'suspended' && String(rep.status || '').toLowerCase() === 'active';
    const needsSync =
      shouldReactivate ||
      userNeedsLink ||
      (Boolean(rep.user_id) && cur.responsibleUserId !== String(rep.user_id)) ||
      (!cur.responsibleUserName && Boolean(nextResponsibleUserName));
    if (needsSync) {
      const nextStatus = shouldReactivate ? 'active' : cur.status;
      const upd = await client.query(
        `UPDATE cashboxes
         SET status = $1,
             responsible_user_id = $2,
             responsible_user_name = $3,
             allowed_user_ids = $4::jsonb,
             updated_at = NOW()
         WHERE id = $5
         RETURNING *`,
        [nextStatus, nextResponsibleUserId, nextResponsibleUserName, JSON.stringify(Array.from(new Set(nextAllowed))), cur.id]
      );
      if (upd.rows[0]) return mapPgCashbox(upd.rows[0]);
    }
    return cur;
  }

  if (String(rep.status || '').toLowerCase() !== 'active') {
    throw new AppError(409, 'لا يتم إنشاء خزنة المندوب إلا بعد تفعيله إداريًا', 'REP_NOT_ACTIVE');
  }
  const id = `cb-rep-${rep.id}`;
  const code = await allocateUniquePgAccountCode(client, 'REP');
  const name = `خزنة المندوب - ${rep.name || repNameFallback || rep.id}`;
  const allowedUserIds = rep.user_id ? [String(rep.user_id)] : [];
  await client.query(
    `INSERT INTO cashboxes (
      id, name, type, account_code, subtype, representative_id, responsible_user_id, responsible_user_name,
      allowed_user_ids, opening_balance, current_balance, is_primary, is_default, is_system, is_archived, status, notes
    ) VALUES ($1, $2, 'cashbox', $3, 'rep_cashbox', $4, $5, $6, $7::jsonb, 0, 0, FALSE, FALSE, FALSE, FALSE, 'active', 'خزينة عهدة مالية مستقلة للمندوب')
    ON CONFLICT (id) DO NOTHING`,
    [id, name, code, rep.id, rep.user_id || null, rep.name || repNameFallback || '', JSON.stringify(allowedUserIds)]
  );
  const inserted = await client.query(`SELECT * FROM cashboxes WHERE id = $1 LIMIT 1`, [id]);
  return mapPgCashbox(inserted.rows[0]);
}

export function ensureRepCustodyCashboxJson(db, repId) {
  ensureJsonTreasuryState(db);
  const rep = db.representatives.find((r) => r.id === repId);
  if (!rep) {
    throw new AppError(404, 'المندوب غير موجود', 'NOT_FOUND');
  }
  let cb = db.cashboxes.find((c) => c.representativeId === rep.id && c.subtype === 'rep_cashbox');
  if (cb) {
    if (cb.status === 'suspended' && String(rep.status || '').toLowerCase() === 'active') cb.status = 'active';
    if (rep.userId) {
      cb.responsibleUserId = rep.userId;
      const allowed = Array.isArray(cb.allowedUserIds) ? [...cb.allowedUserIds] : [];
      if (!allowed.includes(rep.userId)) {
        allowed.push(rep.userId);
        cb.allowedUserIds = allowed;
      }
    }
    if (!cb.responsibleUserName && rep.name) cb.responsibleUserName = rep.name;
    cb.updatedAt = nowIso();
    return cb;
  }
  if (String(rep.status || '').toLowerCase() !== 'active') {
    throw new AppError(409, 'لا يتم إنشاء خزنة المندوب إلا بعد تفعيله إداريًا', 'REP_NOT_ACTIVE');
  }
  const seq = nextJsonSeq(db, 'treasuryAccountCode');
  cb = {
    id: `cb-rep-${rep.id}`,
    name: `خزنة المندوب - ${rep.name}`,
    type: 'cashbox',
    accountCode: `REP-${String(seq).padStart(4, '0')}`,
    subtype: 'rep_cashbox',
    accountNumber: '',
    branchId: null,
    representativeId: rep.id,
    employeeId: null,
    responsibleUserId: rep.userId || null,
    responsibleUserName: rep.name || '',
    status: 'active',
    allowedUserIds: rep.userId ? [rep.userId] : [],
    notes: 'خزينة عهدة مالية مستقلة للمندوب',
    isSystem: false,
    isPrimary: false,
    isArchived: false,
    openingBalance: 0,
    currentBalance: 0,
    isDefault: false,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  db.cashboxes.push(cb);
  return cb;
}

export async function ensureEmployeeCashboxPg(client, employeeId, employeeNameFallback = '', linkedUserIdFallback = null) {
  const empRes = await client.query(`SELECT id, full_name, user_id, status FROM employees WHERE id = $1 LIMIT 1`, [employeeId]);
  const emp = empRes.rows[0];
  if (!emp) {
    throw new AppError(404, 'الموظف غير موجود', 'EMPLOYEE_NOT_FOUND');
  }
  const existing = await client.query(
    `SELECT * FROM cashboxes WHERE employee_id = $1 AND subtype = 'employee_cashbox' LIMIT 1`,
    [emp.id]
  );
  if (existing.rows[0]) {
    const cur = mapPgCashbox(existing.rows[0]);
    const linkedUserId = emp.user_id || linkedUserIdFallback || cur.responsibleUserId || null;
    const nextAllowed = linkedUserId
      ? Array.from(new Set([...(cur.allowedUserIds || []), String(linkedUserId)]))
      : cur.allowedUserIds || [];
    const nextName = cur.name || `خزنة الموظف - ${emp.full_name || employeeNameFallback || emp.id}`;
    if (emp.status === 'active' && cur.status === 'suspended') {
      await client.query(
        `UPDATE cashboxes SET status = 'active', responsible_user_id = $2, responsible_user_name = $3, allowed_user_ids = $4::jsonb, updated_at = NOW() WHERE id = $1`,
        [cur.id, linkedUserId, emp.full_name || employeeNameFallback || '', JSON.stringify(nextAllowed)]
      );
      cur.status = 'active';
    } else if (linkedUserId && cur.responsibleUserId !== linkedUserId) {
      await client.query(
        `UPDATE cashboxes SET responsible_user_id = $2, responsible_user_name = $3, allowed_user_ids = $4::jsonb, updated_at = NOW() WHERE id = $1`,
        [cur.id, linkedUserId, emp.full_name || employeeNameFallback || '', JSON.stringify(nextAllowed)]
      );
    }
    cur.name = nextName;
    return cur;
  }

  if (String(emp.status || '').toLowerCase() !== 'active') {
    throw new AppError(409, 'لا يتم إنشاء خزنة الموظف إلا بعد تفعيله إداريًا', 'EMPLOYEE_NOT_ACTIVE');
  }
  const id = `cb-emp-${emp.id}`;
  const code = await allocateUniquePgAccountCode(client, 'EMP');
  const displayName = emp.full_name || employeeNameFallback || emp.id;
  const name = `خزنة الموظف - ${displayName}`;
  const linkedUserId = emp.user_id || linkedUserIdFallback || null;
  const allowedUserIds = linkedUserId ? [String(linkedUserId)] : [];
  await client.query(
    `INSERT INTO cashboxes (
      id, name, type, account_code, subtype, employee_id, responsible_user_id, responsible_user_name,
      allowed_user_ids, opening_balance, current_balance, is_primary, is_default, is_system, is_archived, status, notes
    ) VALUES ($1, $2, 'cashbox', $3, 'employee_cashbox', $4, $5, $6, $7::jsonb, 0, 0, FALSE, FALSE, FALSE, FALSE, 'active', 'خزينة شخصية مستقلة للموظف')
    ON CONFLICT (id) DO NOTHING`,
    [id, name, code, emp.id, linkedUserId, displayName, JSON.stringify(allowedUserIds)]
  );
  const inserted = await client.query(`SELECT * FROM cashboxes WHERE id = $1 LIMIT 1`, [id]);
  return mapPgCashbox(inserted.rows[0]);
}

export function ensureEmployeeCashboxJson(db, employeeId) {
  ensureJsonTreasuryState(db);
  const emp = (db.employees || []).find((e) => e.id === employeeId);
  if (!emp) {
    throw new AppError(404, 'الموظف غير موجود', 'EMPLOYEE_NOT_FOUND');
  }
  let cb = db.cashboxes.find((c) => c.employeeId === emp.id && c.subtype === 'employee_cashbox');
  if (cb) {
    if (emp.status === 'active' && cb.status === 'suspended') cb.status = 'active';
    if (emp.userId) {
      cb.responsibleUserId = emp.userId;
      cb.allowedUserIds = Array.from(new Set([...(cb.allowedUserIds || []), emp.userId]));
    }
    cb.responsibleUserName = emp.name || emp.fullName || cb.responsibleUserName || '';
    return cb;
  }
  if (String(emp.status || '').toLowerCase() !== 'active') {
    throw new AppError(409, 'لا يتم إنشاء خزنة الموظف إلا بعد تفعيله إداريًا', 'EMPLOYEE_NOT_ACTIVE');
  }
  const seq = nextJsonSeq(db, 'treasuryAccountCode');
  const displayName = emp.name || emp.fullName || emp.id;
  cb = {
    id: `cb-emp-${emp.id}`,
    name: `خزنة الموظف - ${displayName}`,
    type: 'cashbox',
    accountCode: `EMP-${String(seq).padStart(4, '0')}`,
    subtype: 'employee_cashbox',
    accountNumber: '',
    branchId: null,
    representativeId: null,
    employeeId: emp.id,
    responsibleUserId: emp.userId || null,
    responsibleUserName: displayName,
    status: 'active',
    allowedUserIds: emp.userId ? [emp.userId] : [],
    notes: 'خزينة شخصية مستقلة للموظف',
    isSystem: false,
    isPrimary: false,
    isArchived: false,
    openingBalance: 0,
    currentBalance: 0,
    isDefault: false,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  db.cashboxes.push(cb);
  return cb;
}

export async function insertPgLedgerPair(client, {
  journalGroupId,
  debitCashbox,
  creditCashbox,
  amount,
  entryType,
  affectsPnl = false,
  relatedDocType,
  relatedDocId,
  relatedDocNumber,
  representativeId = null,
  isReversal = false,
  reversalOfEntryId = null,
  description,
  actor,
  entryDate,
  sourceKeyBase,
}) {
  const amt = round2(amount);
  const entryNoD = formatYearDocNo('JRN', await nextPgSeq(client, 'seq_custody_entry_no'));
  const entryNoC = formatYearDocNo('JRN', await nextPgSeq(client, 'seq_custody_entry_no'));
  const actorName = actor?.fullName || actor?.username || 'النظام';

  const idD = generateServerId('TLE');
  const res = await client.query(
    `INSERT INTO treasury_ledger_entries (
      id, entry_number, journal_group_id, source_key, cashbox_id, cashbox_name,
      debit, credit, balance_after, entry_type, affects_pnl,
      related_doc_type, related_doc_id, related_doc_number, representative_id,
      is_reversal, reversal_of_entry_id, description, created_by_user_id, created_by_name, entry_date
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
    [
      idD, entryNoD, journalGroupId, `${sourceKeyBase}:dr`, debitCashbox.id, debitCashbox.name,
      amt, round2(debitCashbox.currentBalance), entryType, Boolean(affectsPnl),
      relatedDocType, relatedDocId, relatedDocNumber, representativeId,
      Boolean(isReversal), reversalOfEntryId, description, actor?.id || null, actorName, entryDate,
    ]
  );

  const idC = generateServerId('TLE');
  await client.query(
    `INSERT INTO treasury_ledger_entries (
      id, entry_number, journal_group_id, source_key, cashbox_id, cashbox_name,
      debit, credit, balance_after, entry_type, affects_pnl,
      related_doc_type, related_doc_id, related_doc_number, representative_id,
      is_reversal, reversal_of_entry_id, description, created_by_user_id, created_by_name, entry_date
    ) VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
    [
      idC, entryNoC, journalGroupId, `${sourceKeyBase}:cr`, creditCashbox.id, creditCashbox.name,
      amt, round2(creditCashbox.currentBalance), entryType, Boolean(affectsPnl),
      relatedDocType, relatedDocId, relatedDocNumber, representativeId,
      Boolean(isReversal), reversalOfEntryId, description, actor?.id || null, actorName, entryDate,
    ]
  );
  return { debitEntryId: idD, creditEntryId: idC };
}

export function pushJsonLedgerPair(db, {
  journalGroupId,
  debitCashbox,
  creditCashbox,
  amount,
  entryType,
  affectsPnl = false,
  relatedDocType,
  relatedDocId,
  relatedDocNumber,
  representativeId = null,
  isReversal = false,
  reversalOfEntryId = null,
  description,
  actor,
  entryDate,
  sourceKeyBase,
}) {
  const amt = round2(amount);
  const actorName = actor?.fullName || actor?.username || 'النظام';
  const ts = nowIso();
  const drKey = `${sourceKeyBase}:dr`;
  const crKey = `${sourceKeyBase}:cr`;
  if (db.treasuryLedgerEntries.some((e) => e.sourceKey === drKey || e.sourceKey === crKey)) {
    throw new AppError(409, 'تعارض في قيد اليومية المزدوج', 'TREASURY_JOURNAL_CONFLICT');
  }
  const dr = {
    id: generateServerId('TLE'),
    entryNumber: formatYearDocNo('JRN', nextJsonSeq(db, 'custodyEntryNo')),
    journalGroupId,
    sourceKey: drKey,
    cashboxId: debitCashbox.id,
    cashboxName: debitCashbox.name,
    debit: amt,
    credit: 0,
    balanceAfter: round2(debitCashbox.currentBalance),
    entryType,
    affectsPnl: Boolean(affectsPnl),
    relatedDocType,
    relatedDocId,
    relatedDocNumber,
    representativeId,
    isReversal: Boolean(isReversal),
    reversalOfEntryId,
    description,
    createdByUserId: actor?.id || null,
    createdByName: actorName,
    entryDate,
    createdAt: ts,
  };
  const cr = {
    id: generateServerId('TLE'),
    entryNumber: formatYearDocNo('JRN', nextJsonSeq(db, 'custodyEntryNo')),
    journalGroupId,
    sourceKey: crKey,
    cashboxId: creditCashbox.id,
    cashboxName: creditCashbox.name,
    debit: 0,
    credit: amt,
    balanceAfter: round2(creditCashbox.currentBalance),
    entryType,
    affectsPnl: Boolean(affectsPnl),
    relatedDocType,
    relatedDocId,
    relatedDocNumber,
    representativeId,
    isReversal: Boolean(isReversal),
    reversalOfEntryId,
    description,
    createdByUserId: actor?.id || null,
    createdByName: actorName,
    entryDate,
    createdAt: ts,
  };
  db.treasuryLedgerEntries.push(dr, cr);
  return { debitEntryId: dr.id, creditEntryId: cr.id };
}

async function insertPgSingleLedgerEntry(client, {
  journalGroupId,
  sourceKey,
  cashbox,
  debit = 0,
  credit = 0,
  entryType,
  affectsPnl = false,
  relatedDocType,
  relatedDocId,
  relatedDocNumber,
  representativeId = null,
  isReversal = false,
  description,
  actor,
  entryDate,
}) {
  const entryNo = formatYearDocNo('JRN', await nextPgSeq(client, 'seq_custody_entry_no'));
  const id = generateServerId('TLE');
  const actorName = actor?.fullName || actor?.username || 'النظام';
  const res = await client.query(
    `INSERT INTO treasury_ledger_entries (
      id, entry_number, journal_group_id, source_key, cashbox_id, cashbox_name,
      debit, credit, balance_after, entry_type, affects_pnl,
      related_doc_type, related_doc_id, related_doc_number, representative_id,
      is_reversal, description, created_by_user_id, created_by_name, entry_date
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
    ON CONFLICT (source_key) DO NOTHING RETURNING id`,
    [
      id, entryNo, journalGroupId, sourceKey, cashbox.id, cashbox.name,
      round2(debit), round2(credit), round2(cashbox.currentBalance), entryType, Boolean(affectsPnl),
      relatedDocType, relatedDocId, relatedDocNumber, representativeId,
      Boolean(isReversal), description, actor?.id || null, actorName, entryDate,
    ]
  );
  const insertedId = res.rows[0]?.id || null;
  if (!insertedId) throw new AppError(409, 'قيد اليومية موجود مسبقاً', 'TREASURY_JOURNAL_CONFLICT');
  return insertedId;
}

function pushJsonSingleLedgerEntry(db, {
  journalGroupId,
  sourceKey,
  cashbox,
  debit = 0,
  credit = 0,
  entryType,
  affectsPnl = false,
  relatedDocType,
  relatedDocId,
  relatedDocNumber,
  representativeId = null,
  isReversal = false,
  description,
  actor,
  entryDate,
}) {
  if (db.treasuryLedgerEntries.some((e) => e.sourceKey === sourceKey)) {
    throw new AppError(409, 'قيد اليومية موجود مسبقاً', 'TREASURY_JOURNAL_CONFLICT');
  }
  const entry = {
    id: generateServerId('TLE'),
    entryNumber: formatYearDocNo('JRN', nextJsonSeq(db, 'custodyEntryNo')),
    journalGroupId,
    sourceKey,
    cashboxId: cashbox.id,
    cashboxName: cashbox.name,
    debit: round2(debit),
    credit: round2(credit),
    balanceAfter: round2(cashbox.currentBalance),
    entryType,
    affectsPnl: Boolean(affectsPnl),
    relatedDocType,
    relatedDocId,
    relatedDocNumber,
    representativeId,
    isReversal: Boolean(isReversal),
    reversalOfEntryId: null,
    description,
    createdByUserId: actor?.id || null,
    createdByName: actor?.fullName || actor?.username || 'النظام',
    entryDate,
    createdAt: nowIso(),
  };
  db.treasuryLedgerEntries.push(entry);
  return entry.id;
}

async function insertPgCustodyLedger(client, payload) {
  const entryNo = formatYearDocNo('CL', await nextPgSeq(client, 'seq_custody_entry_no'));
  const id = generateServerId('CLD');
  const res = await client.query(
    `INSERT INTO rep_custody_ledger (
      id, entry_number, source_key, client_uuid, representative_id, representative_name,
      custody_cashbox_id, entry_type, direction, amount, payment_method, balance_after, status, affects_pnl,
      related_transfer_id, related_transfer_number, related_invoice_id, related_invoice_number,
      related_customer_id, related_customer_name, related_expense_id, related_settlement_id,
      linked_rep_transfer_id, linked_rep_transfer_number,
      entry_date, notes, created_by_user_id, created_by_name,
      related_doc_type, related_doc_id, related_doc_number
    ) VALUES (
      $1,$2,$3,$4,$5,$6,
      $7,$8,$9,$10,$11,$12,$13,$14,
      $15,$16,$17,$18,
      $19,$20,$21,$22,
      $23,$24,
      $25,$26,$27,$28,$29,$30,$31
    ) ON CONFLICT (source_key) DO NOTHING
    RETURNING *`,
    [
      id,
      entryNo,
      payload.sourceKey || null,
      payload.clientUuid || null,
      payload.representativeId,
      payload.representativeName || '',
      payload.custodyCashboxId,
      payload.entryType,
      payload.direction,
      round2(payload.amount),
      ['cash', 'bank', 'cheque'].includes(payload.paymentMethod) ? payload.paymentMethod : 'cash',
      round2(payload.balanceAfter),
      payload.status || 'posted',
      Boolean(payload.affectsPnl),
      payload.relatedTransferId || null,
      payload.relatedTransferNumber || '',
      payload.relatedInvoiceId || null,
      payload.relatedInvoiceNumber || '',
      payload.relatedCustomerId || null,
      payload.relatedCustomerName || '',
      payload.relatedExpenseId || null,
      payload.relatedSettlementId || null,
      payload.linkedRepTransferId || null,
      payload.linkedRepTransferNumber || '',
      payload.entryDate || todayIso(),
      payload.notes || '',
      payload.actor?.id || null,
      payload.actor?.fullName || payload.actor?.username || 'النظام',
      payload.relatedDocType || '',
      payload.relatedDocId || id,
      payload.relatedDocNumber || entryNo,
    ]
  );
  if (!res.rows[0]) throw new AppError(409, 'قيد العهدة موجود مسبقاً', 'CUSTODY_LEDGER_CONFLICT');
  return mapPgCustodyEntry(res.rows[0]);
}

function pushJsonCustodyLedger(db, payload) {
  if (payload.sourceKey && db.repCustodyLedger.some((e) => e.sourceKey === payload.sourceKey)) {
    throw new AppError(409, 'قيد العهدة موجود مسبقاً', 'CUSTODY_LEDGER_CONFLICT');
  }
  if (payload.clientUuid && db.repCustodyLedger.some((e) => e.clientUuid === payload.clientUuid)) {
    throw new AppError(409, 'معرف عملية العهدة مستخدم مسبقاً', 'CUSTODY_LEDGER_CONFLICT');
  }
  const id = generateServerId('CLD');
  const entryNumber = formatYearDocNo('CL', nextJsonSeq(db, 'custodyEntryNo'));
  const entry = {
    id,
    entryNumber,
    sourceKey: payload.sourceKey || null,
    clientUuid: payload.clientUuid || null,
    representativeId: payload.representativeId,
    representativeName: payload.representativeName || '',
    custodyCashboxId: payload.custodyCashboxId,
    entryType: payload.entryType,
    direction: payload.direction,
    amount: round2(payload.amount),
    paymentMethod: ['cash', 'bank', 'cheque'].includes(payload.paymentMethod) ? payload.paymentMethod : 'cash',
    balanceAfter: round2(payload.balanceAfter),
    status: payload.status || 'posted',
    affectsPnl: Boolean(payload.affectsPnl),
    relatedTransferId: payload.relatedTransferId || null,
    relatedTransferNumber: payload.relatedTransferNumber || '',
    relatedInvoiceId: payload.relatedInvoiceId || null,
    relatedInvoiceNumber: payload.relatedInvoiceNumber || '',
    relatedDocType: payload.relatedDocType || '',
    relatedDocId: payload.relatedDocId || id,
    relatedDocNumber: payload.relatedDocNumber || entryNumber,
    relatedCustomerId: payload.relatedCustomerId || null,
    relatedCustomerName: payload.relatedCustomerName || '',
    relatedExpenseId: payload.relatedExpenseId || null,
    relatedSettlementId: payload.relatedSettlementId || null,
    linkedRepTransferId: payload.linkedRepTransferId || null,
    linkedRepTransferNumber: payload.linkedRepTransferNumber || '',
    entryDate: payload.entryDate || todayIso(),
    notes: payload.notes || '',
    createdByUserId: payload.actor?.id || null,
    createdByName: payload.actor?.fullName || payload.actor?.username || 'النظام',
    createdAt: nowIso(),
  };
  db.repCustodyLedger.push(entry);
  return entry;
}

async function resolveOptionalRepTransferPg(client, rawId, rawNumber = '') {
  const tid = cleanStr(rawId, 64);
  const tnum = cleanStr(rawNumber, 64);
  if (!tid && !tnum) return { id: null, requestNumber: '' };
  const r = tid
    ? await client.query(`SELECT id, request_number FROM rep_item_transfers WHERE id = $1 LIMIT 1`, [tid])
    : await client.query(`SELECT id, request_number FROM rep_item_transfers WHERE request_number = $1 LIMIT 1`, [tnum]);
  if (!r.rows[0]) {
    throw new AppError(404, `أمر التحويل المحدد (${tid || tnum}) غير موجود`, 'TRANSFER_ORDER_NOT_FOUND');
  }
  return { id: r.rows[0].id, requestNumber: r.rows[0].request_number || tnum };
}

function resolveOptionalRepTransferJson(db, rawId, rawNumber = '') {
  const tid = cleanStr(rawId, 64);
  const tnum = cleanStr(rawNumber, 64);
  if (!tid && !tnum) return { id: null, requestNumber: '' };
  const list = Array.isArray(db.repItemTransfers) ? db.repItemTransfers : [];
  const row = tid ? list.find((x) => x.id === tid) : list.find((x) => x.requestNumber === tnum);
  if (!row) {
    throw new AppError(404, `أمر التحويل المحدد (${tid || tnum}) غير موجود`, 'TRANSFER_ORDER_NOT_FOUND');
  }
  return { id: row.id, requestNumber: row.requestNumber || tnum };
}

// =========================================================================
// 1. Unified Cashboxes & Bank Accounts
// =========================================================================

export async function listTreasuryAccounts(
  actor,
  { includeSystem = false, includeSuspended = true, includeArchived = true, includeLegacyInTransit = false, subtype = '' } = {}
) {
  const showRetiredInTransit = Boolean(includeLegacyInTransit);
  if (await isPgMode()) {
    const pool = getPool();
    const repRes = actor?.id
      ? await pool.query(`SELECT id FROM representatives WHERE user_id = $1 LIMIT 1`, [actor.id])
      : { rows: [] };
    const repProfileId = repRes.rows[0]?.id || null;

    const params = [];
    const wheres = [];
    if (!showRetiredInTransit) {
      wheres.push(`(id <> '${IN_TRANSIT_ACCOUNT_ID}' OR COALESCE(is_system, FALSE) = FALSE)`);
      wheres.push(`COALESCE(subtype, 'main_cashbox') <> 'in_transit'`);
    }
    if (!includeSystem && !showRetiredInTransit) wheres.push(`COALESCE(is_system, FALSE) = FALSE`);
    if (!includeSuspended) wheres.push(`COALESCE(status, 'active') = 'active'`);
    if (!includeArchived) wheres.push(`COALESCE(is_archived, FALSE) = FALSE`);
    if (subtype) {
      params.push(subtype);
      wheres.push(`subtype = $${params.length}`);
    }
    const whereSql = wheres.length ? `WHERE ${wheres.join(' AND ')}` : '';
    const res = await pool.query(
      `SELECT * FROM cashboxes ${whereSql} ORDER BY COALESCE(is_archived, FALSE) ASC, COALESCE(is_primary, FALSE) DESC, COALESCE(is_default, FALSE) DESC, is_system ASC, created_at ASC`,
      params
    );
    const all = res.rows.map(mapPgCashbox);
    return all.filter((acc) => canActorSeeAccount(acc, actor, repProfileId));
  }

  const db = readJsonDatabase();
  ensureJsonTreasuryState(db);
  const repProfileId = resolveRepIdForActor(actor, db.representatives);
  return db.cashboxes
    .map(mapJsonCashbox)
    .filter((acc) => (showRetiredInTransit ? true : (acc.id !== IN_TRANSIT_ACCOUNT_ID || !acc.isSystem) && acc.subtype !== 'in_transit'))
    .filter((acc) => (includeSystem || showRetiredInTransit ? true : !acc.isSystem))
    .filter((acc) => (includeSuspended ? true : acc.status === 'active'))
    .filter((acc) => (includeArchived ? true : !acc.isArchived))
    .filter((acc) => (subtype ? acc.subtype === subtype : true))
    .filter((acc) => canActorSeeAccount(acc, actor, repProfileId))
    .sort((a, b) => {
      if (Boolean(a.isArchived) !== Boolean(b.isArchived)) return a.isArchived ? 1 : -1;
      if (Boolean(a.isPrimary) !== Boolean(b.isPrimary)) return a.isPrimary ? -1 : 1;
      if (Boolean(a.isDefault) !== Boolean(b.isDefault)) return a.isDefault ? -1 : 1;
      return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    });
}

export async function createTreasuryAccount(input, actor) {
  if (!hasGranularPermission(actor, 'canCreateCashbox')) {
    throw new AppError(403, 'غير مصرح لك بإنشاء خزينة أو حساب بنكي جديد', 'FORBIDDEN');
  }
  const name = cleanStr(input.name, 160);
  if (!name) throw new AppError(400, 'اسم الخزينة أو الحساب البنكي مطلوب', 'VALIDATION_ERROR');
  const subtype = deriveSubtype(input.subtype, input.type);
  if (subtype === 'in_transit') {
    throw new AppError(400, 'تم إلغاء نوع حساب أموال بالطريق ولا يمكن إنشاء خزنة بهذا النوع', 'INVALID_SUBTYPE');
  }
  if (subtype === 'rep_cashbox' || subtype === 'employee_cashbox') {
    throw new AppError(400, 'الخزائن الشخصية تُنشأ تلقائيًا عند تفعيل المندوب أو الموظف فقط', 'PERSONAL_CASHBOX_AUTO_MANAGED');
  }
  const legacyType = deriveLegacyType(subtype, input.type);
  // Every newly created treasury account starts at zero. Funding must be recorded as an explicit deposit/transfer.
  const openingBalance = 0;
  const accountNumber = cleanStr(input.accountNumber, 128);
  const branchId = cleanStr(input.branchId, 64) || null;
  const representativeId = cleanStr(input.representativeId, 64) || null;
  const employeeId = cleanStr(input.employeeId, 64) || null;
  const responsibleUserId = cleanStr(input.responsibleUserId, 64) || null;
  const responsibleUserName = cleanStr(input.responsibleUserName, 160);
  const allowedUserIds = Array.isArray(input.allowedUserIds)
    ? Array.from(new Set(input.allowedUserIds.map((u) => cleanStr(u, 64)).filter(Boolean)))
    : [];
  const notes = cleanStr(input.notes, 1000);
  const status = input.status === 'suspended' ? 'suspended' : 'active';
  const requestedPrimary = Boolean(input.isPrimary || input.isDefault);
  if (requestedPrimary && status !== 'active') {
    throw new AppError(400, 'لا يمكن تعيين خزنة موقوفة كخزنة رئيسية', 'PRIMARY_MUST_BE_ACTIVE');
  }

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      if (subtype === 'rep_cashbox' && representativeId) {
        const dupRepCb = await client.query(
          `SELECT id FROM cashboxes WHERE representative_id = $1 AND subtype = 'rep_cashbox' LIMIT 1`,
          [representativeId]
        );
        if (dupRepCb.rows[0]) {
          throw new AppError(409, 'توجد خزنة شخصية مسبقًا لهذا المندوب ولا يمكن إنشاء خزنتين لنفس المندوب', 'DUPLICATE_REP_CASHBOX');
        }
      }
      if (subtype === 'employee_cashbox' && employeeId) {
        const dupEmpCb = await client.query(
          `SELECT id FROM cashboxes WHERE employee_id = $1 AND subtype = 'employee_cashbox' LIMIT 1`,
          [employeeId]
        );
        if (dupEmpCb.rows[0]) {
          throw new AppError(409, 'توجد خزنة شخصية مسبقًا لهذا الموظف ولا يمكن إنشاء خزنتين لنفس الموظف', 'DUPLICATE_EMPLOYEE_CASHBOX');
        }
      }
      if (requestedPrimary) {
        await client.query(`UPDATE cashboxes SET is_primary = FALSE, is_default = FALSE WHERE COALESCE(is_primary, FALSE) = TRUE OR COALESCE(is_default, FALSE) = TRUE`);
      }
      const prefix = SUBTYPE_CODE_PREFIX[subtype] || 'CB';
      const accountCode = cleanStr(input.accountCode, 64) || await allocateUniquePgAccountCode(client, prefix);
      const id = generateServerId(subtype === 'bank' ? 'BNK' : subtype === 'ewallet' ? 'EW' : 'CB');

      const inserted = await client.query(
        `INSERT INTO cashboxes (
          id, name, type, account_code, subtype, account_number, branch_id, representative_id, employee_id,
          responsible_user_id, responsible_user_name, status, allowed_user_ids, notes,
          is_system, is_primary, is_default, is_archived, opening_balance, current_balance
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,FALSE,$15,$15,FALSE,$16,$16)
        RETURNING *`,
        [
          id, name, legacyType, accountCode, subtype, accountNumber, branchId, representativeId, employeeId,
          responsibleUserId, responsibleUserName, status, JSON.stringify(allowedUserIds), notes,
          requestedPrimary, openingBalance,
        ]
      );
      const account = mapPgCashbox(inserted.rows[0]);
      await recordAuditLog({
        client,
        userId: actor?.id,
        userName: actor?.fullName || actor?.username,
        action: 'treasury_account_created',
        module: 'treasury',
        recordId: id,
        newValues: account,
        notes: `إنشاء حساب خزينة/بنك جديد: ${name} (${accountCode})${requestedPrimary ? ' وتعيينه كخزنة رئيسية' : ''}`,
      });
      return account;
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    if (subtype === 'rep_cashbox' && representativeId) {
      if (db.cashboxes.some((c) => c.representativeId === representativeId && c.subtype === 'rep_cashbox')) {
        throw new AppError(409, 'توجد خزنة شخصية مسبقًا لهذا المندوب ولا يمكن إنشاء خزنتين لنفس المندوب', 'DUPLICATE_REP_CASHBOX');
      }
    }
    if (subtype === 'employee_cashbox' && employeeId) {
      if (db.cashboxes.some((c) => c.employeeId === employeeId && c.subtype === 'employee_cashbox')) {
        throw new AppError(409, 'توجد خزنة شخصية مسبقًا لهذا الموظف ولا يمكن إنشاء خزنتين لنفس الموظف', 'DUPLICATE_EMPLOYEE_CASHBOX');
      }
    }
    if (requestedPrimary) {
      for (const existing of db.cashboxes) {
        existing.isPrimary = false;
        existing.isDefault = false;
      }
    }
    const seq = nextJsonSeq(db, 'treasuryAccountCode');
    const prefix = SUBTYPE_CODE_PREFIX[subtype] || 'CB';
    const accountCode = cleanStr(input.accountCode, 64) || `${prefix}-${String(seq).padStart(4, '0')}`;
    if (db.cashboxes.some((c) => c.accountCode === accountCode)) {
      throw new AppError(409, 'كود الحساب مستخدم بالفعل', 'DUPLICATE_ACCOUNT_CODE');
    }
    const id = generateServerId(subtype === 'bank' ? 'BNK' : subtype === 'ewallet' ? 'EW' : 'CB');
    const account = {
      id,
      name,
      type: legacyType,
      accountCode,
      subtype,
      accountNumber,
      branchId,
      representativeId,
      employeeId,
      responsibleUserId,
      responsibleUserName,
      status,
      allowedUserIds,
      notes,
      isSystem: false,
      isPrimary: requestedPrimary,
      isDefault: requestedPrimary,
      isArchived: false,
      archivedAt: null,
      openingBalance,
      currentBalance: openingBalance,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    db.cashboxes.push(account);
    return mapJsonCashbox(account);
  });
}

export async function updateTreasuryAccount(accountId, input, actor) {
  if (!hasGranularPermission(actor, 'canCreateCashbox')) {
    throw new AppError(403, 'غير مصرح لك بتعديل الخزينة أو الحساب البنكي', 'FORBIDDEN');
  }
  const id = cleanStr(accountId, 64);
  if (!id) throw new AppError(400, 'معرّف الحساب مطلوب', 'VALIDATION_ERROR');

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const existingRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [id]);
      if (!existingRes.rows[0]) throw new AppError(404, 'الخزينة أو الحساب غير موجود', 'NOT_FOUND');
      const oldAcc = mapPgCashbox(existingRes.rows[0]);
      if (oldAcc.isSystem && oldAcc.id !== IN_TRANSIT_ACCOUNT_ID) {
        throw new AppError(400, 'حساب النظام محمي ولا يمكن تعديله', 'SYSTEM_ACCOUNT_LOCKED');
      }

      const name = input.name !== undefined ? cleanStr(input.name, 160) : oldAcc.name;
      if (!name) throw new AppError(400, 'الاسم مطلوب', 'VALIDATION_ERROR');
      const subtype = input.subtype !== undefined ? deriveSubtype(input.subtype, input.type || oldAcc.type) : oldAcc.subtype;
      if (subtype === 'in_transit' && oldAcc.subtype !== 'in_transit') {
        throw new AppError(400, 'نوع غير مسموح', 'INVALID_SUBTYPE');
      }
      if (subtype === 'rep_cashbox' && oldAcc.representativeId && oldAcc.subtype !== 'rep_cashbox') {
        const dupRepCb = await client.query(
          `SELECT id FROM cashboxes WHERE representative_id = $1 AND subtype = 'rep_cashbox' AND id <> $2 LIMIT 1`,
          [oldAcc.representativeId, id]
        );
        if (dupRepCb.rows[0]) {
          throw new AppError(409, 'توجد خزنة شخصية مسبقًا لهذا المندوب ولا يمكن إنشاء خزنتين لنفس المندوب', 'DUPLICATE_REP_CASHBOX');
        }
      }
      if (subtype === 'employee_cashbox' && oldAcc.employeeId && oldAcc.subtype !== 'employee_cashbox') {
        const dupEmpCb = await client.query(
          `SELECT id FROM cashboxes WHERE employee_id = $1 AND subtype = 'employee_cashbox' AND id <> $2 LIMIT 1`,
          [oldAcc.employeeId, id]
        );
        if (dupEmpCb.rows[0]) {
          throw new AppError(409, 'توجد خزنة شخصية مسبقًا لهذا الموظف ولا يمكن إنشاء خزنتين لنفس الموظف', 'DUPLICATE_EMPLOYEE_CASHBOX');
        }
      }
      const type = deriveLegacyType(subtype, oldAcc.type);
      const accountNumber = input.accountNumber !== undefined ? cleanStr(input.accountNumber, 128) : oldAcc.accountNumber;
      const branchId = input.branchId !== undefined ? (cleanStr(input.branchId, 64) || null) : oldAcc.branchId;
      const responsibleUserId = input.responsibleUserId !== undefined ? (cleanStr(input.responsibleUserId, 64) || null) : oldAcc.responsibleUserId;
      const responsibleUserName = input.responsibleUserName !== undefined ? cleanStr(input.responsibleUserName, 160) : oldAcc.responsibleUserName;
      const allowedUserIds = Array.isArray(input.allowedUserIds)
        ? Array.from(new Set(input.allowedUserIds.map((u) => cleanStr(u, 64)).filter(Boolean)))
        : oldAcc.allowedUserIds;
      const notes = input.notes !== undefined ? cleanStr(input.notes, 1000) : oldAcc.notes;
      const status = input.status === 'suspended' ? 'suspended' : input.status === 'active' ? 'active' : oldAcc.status;
      const wantsPrimary = input.isPrimary === true || input.isDefault === true;
      const nextPrimary = wantsPrimary ? true : oldAcc.isPrimary;
      const nextArchived = status === 'active' ? false : oldAcc.isArchived;
      const nextArchivedAt = status === 'active' ? null : oldAcc.archivedAt;

      if (oldAcc.isPrimary && status === 'suspended') {
        throw new AppError(400, 'لا يمكن تعطيل الخزنة الرئيسية قبل تعيين خزنة رئيسية بديلة', 'PRIMARY_CASHBOX_PROTECTED');
      }
      if (wantsPrimary && (id === IN_TRANSIT_ACCOUNT_ID || subtype === 'in_transit')) {
        throw new AppError(400, 'لا يمكن تعيين حساب أموال بالطريق الملغى كخزنة رئيسية', 'INVALID_PRIMARY_CASHBOX');
      }
      if (wantsPrimary && status !== 'active') {
        throw new AppError(400, 'يجب تفعيل الخزنة أولًا قبل تعيينها كخزنة رئيسية', 'PRIMARY_MUST_BE_ACTIVE');
      }
      if (wantsPrimary) {
        await client.query(`UPDATE cashboxes SET is_primary = FALSE, is_default = FALSE WHERE id <> $1 AND (COALESCE(is_primary, FALSE) = TRUE OR COALESCE(is_default, FALSE) = TRUE)`, [id]);
      }

      const updatedRes = await client.query(
        `UPDATE cashboxes SET
          name = $1, type = $2, subtype = $3, account_number = $4, branch_id = $5,
          responsible_user_id = $6, responsible_user_name = $7, allowed_user_ids = $8::jsonb,
          notes = $9, status = $10, is_system = FALSE, is_primary = $11, is_default = $11,
          is_archived = $12, archived_at = $13, updated_at = NOW()
        WHERE id = $14 RETURNING *`,
        [
          name, type, subtype, accountNumber, branchId,
          responsibleUserId, responsibleUserName, JSON.stringify(allowedUserIds),
          notes, status, nextPrimary, nextArchived, nextArchivedAt, id,
        ]
      );
      const updated = mapPgCashbox(updatedRes.rows[0]);
      await recordAuditLog({
        client,
        userId: actor?.id,
        userName: actor?.fullName || actor?.username,
        action: wantsPrimary && !oldAcc.isPrimary ? 'treasury_primary_changed' : 'treasury_account_updated',
        module: 'treasury',
        recordId: id,
        oldValues: oldAcc,
        newValues: updated,
        notes: `تعديل حساب ${updated.name}${wantsPrimary && !oldAcc.isPrimary ? ' وتعيينه كخزنة رئيسية' : ''}`,
      });
      return updated;
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    const cb = db.cashboxes.find((c) => c.id === id);
    if (!cb) throw new AppError(404, 'الخزينة أو الحساب غير موجود', 'NOT_FOUND');
    if (cb.isSystem && cb.id !== IN_TRANSIT_ACCOUNT_ID) {
      throw new AppError(400, 'حساب النظام محمي ولا يمكن تعديله', 'SYSTEM_ACCOUNT_LOCKED');
    }
    const nextStatus = input.status === 'suspended' ? 'suspended' : input.status === 'active' ? 'active' : cb.status;
    if ((cb.isPrimary || cb.isDefault) && nextStatus === 'suspended') {
      throw new AppError(400, 'لا يمكن تعطيل الخزنة الرئيسية قبل تعيين خزنة رئيسية بديلة', 'PRIMARY_CASHBOX_PROTECTED');
    }
    const wantsPrimary = input.isPrimary === true || input.isDefault === true;
    if (wantsPrimary && (id === IN_TRANSIT_ACCOUNT_ID || cb.subtype === 'in_transit')) {
      throw new AppError(400, 'لا يمكن تعيين حساب أموال بالطريق الملغى كخزنة رئيسية', 'INVALID_PRIMARY_CASHBOX');
    }
    if (wantsPrimary && nextStatus !== 'active') {
      throw new AppError(400, 'يجب تفعيل الخزنة أولًا قبل تعيينها كخزنة رئيسية', 'PRIMARY_MUST_BE_ACTIVE');
    }
    if (input.name !== undefined) {
      const nextName = cleanStr(input.name, 160);
      if (!nextName) throw new AppError(400, 'الاسم مطلوب', 'VALIDATION_ERROR');
      cb.name = nextName;
    }
    if (input.subtype !== undefined) {
      const nextSub = deriveSubtype(input.subtype, input.type || cb.type);
      if (nextSub === 'in_transit' && cb.subtype !== 'in_transit') throw new AppError(400, 'نوع غير مسموح', 'INVALID_SUBTYPE');
      if (nextSub === 'rep_cashbox' && cb.representativeId && cb.subtype !== 'rep_cashbox') {
        if (db.cashboxes.some((c) => c.id !== id && c.representativeId === cb.representativeId && c.subtype === 'rep_cashbox')) {
          throw new AppError(409, 'توجد خزنة شخصية مسبقًا لهذا المندوب ولا يمكن إنشاء خزنتين لنفس المندوب', 'DUPLICATE_REP_CASHBOX');
        }
      }
      if (nextSub === 'employee_cashbox' && cb.employeeId && cb.subtype !== 'employee_cashbox') {
        if (db.cashboxes.some((c) => c.id !== id && c.employeeId === cb.employeeId && c.subtype === 'employee_cashbox')) {
          throw new AppError(409, 'توجد خزنة شخصية مسبقًا لهذا الموظف ولا يمكن إنشاء خزنتين لنفس الموظف', 'DUPLICATE_EMPLOYEE_CASHBOX');
        }
      }
      cb.subtype = nextSub;
      cb.type = deriveLegacyType(nextSub, cb.type);
    }
    if (input.accountNumber !== undefined) cb.accountNumber = cleanStr(input.accountNumber, 128);
    if (input.branchId !== undefined) cb.branchId = cleanStr(input.branchId, 64) || null;
    if (input.responsibleUserId !== undefined) cb.responsibleUserId = cleanStr(input.responsibleUserId, 64) || null;
    if (input.responsibleUserName !== undefined) cb.responsibleUserName = cleanStr(input.responsibleUserName, 160);
    if (Array.isArray(input.allowedUserIds)) {
      cb.allowedUserIds = Array.from(new Set(input.allowedUserIds.map((u) => cleanStr(u, 64)).filter(Boolean)));
    }
    if (input.notes !== undefined) cb.notes = cleanStr(input.notes, 1000);
    cb.isSystem = false;
    cb.status = nextStatus;
    if (nextStatus === 'active') {
      cb.isArchived = false;
      cb.archivedAt = null;
    }
    if (wantsPrimary) {
      for (const other of db.cashboxes) {
        other.isPrimary = false;
        other.isDefault = false;
      }
      cb.isPrimary = true;
      cb.isDefault = true;
    }
    cb.updatedAt = nowIso();
    return mapJsonCashbox(cb);
  });
}

export async function setTreasuryAccountStatus(accountId, status, actor) {
  const cleanStatus = status === 'suspended' ? 'suspended' : status === 'active' ? 'active' : null;
  if (!cleanStatus) throw new AppError(400, 'حالة الحساب غير صالحة', 'INVALID_STATUS');
  return updateTreasuryAccount(accountId, { status: cleanStatus }, actor);
}

export async function setPrimaryTreasuryAccount(accountId, actor) {
  if (!actor || (actor.role !== 'admin' && !hasGranularPermission(actor, 'canCreateCashbox'))) {
    throw new AppError(403, 'تعيين الخزنة الرئيسية مخصص لمدير النظام فقط', 'FORBIDDEN');
  }
  const id = cleanStr(accountId, 64);
  if (!id) throw new AppError(400, 'معرّف الخزنة مطلوب', 'VALIDATION_ERROR');

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const targetRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [id]);
      if (!targetRes.rows[0]) throw new AppError(404, 'الخزينة غير موجودة', 'NOT_FOUND');
      const target = mapPgCashbox(targetRes.rows[0]);
      if (target.id === IN_TRANSIT_ACCOUNT_ID || target.subtype === 'in_transit' || target.isSystem) {
        throw new AppError(400, 'لا يمكن تعيين حساب أموال بالطريق الملغى أو حساب نظام كخزنة رئيسية', 'INVALID_PRIMARY_CASHBOX');
      }
      if (target.isArchived || target.status !== 'active') {
        throw new AppError(400, 'يجب تفعيل الخزنة وإخراجها من الأرشيف قبل تعيينها كخزنة رئيسية', 'PRIMARY_MUST_BE_ACTIVE');
      }
      const prevRes = await client.query(`SELECT id, name FROM cashboxes WHERE COALESCE(is_primary, FALSE) = TRUE OR COALESCE(is_default, FALSE) = TRUE`);
      const prevPrimary = prevRes.rows[0] || null;
      await client.query(`UPDATE cashboxes SET is_primary = FALSE, is_default = FALSE, updated_at = NOW() WHERE COALESCE(is_primary, FALSE) = TRUE OR COALESCE(is_default, FALSE) = TRUE`);
      const updRes = await client.query(
        `UPDATE cashboxes SET is_primary = TRUE, is_default = TRUE, is_system = FALSE, updated_at = NOW() WHERE id = $1 RETURNING *`,
        [id]
      );
      const updated = mapPgCashbox(updRes.rows[0]);
      await recordAuditLog({
        client,
        userId: actor.id,
        userName: actor.fullName || actor.username,
        action: 'treasury_primary_changed',
        module: 'treasury',
        recordId: id,
        oldValues: prevPrimary,
        newValues: { id: updated.id, name: updated.name },
        notes: `تعيين الخزنة «${updated.name}» كخزنة رئيسية بدلًا من «${prevPrimary?.name || 'غير محدد'}»`,
      });
      return updated;
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    const target = db.cashboxes.find((c) => c.id === id);
    if (!target) throw new AppError(404, 'الخزينة غير موجودة', 'NOT_FOUND');
    if (target.isArchived || target.status !== 'active') {
      throw new AppError(400, 'يجب تفعيل الخزنة وإخراجها من الأرشيف قبل تعيينها كخزنة رئيسية', 'PRIMARY_MUST_BE_ACTIVE');
    }
    if (target.id === IN_TRANSIT_ACCOUNT_ID || target.subtype === 'in_transit' || target.isSystem) {
      throw new AppError(400, 'لا يمكن تعيين حساب أموال بالطريق الملغى أو حساب نظام كخزنة رئيسية', 'INVALID_PRIMARY_CASHBOX');
    }
    for (const c of db.cashboxes) {
      c.isPrimary = false;
      c.isDefault = false;
    }
    target.isPrimary = true;
    target.isDefault = true;
    target.isSystem = false;
    target.updatedAt = nowIso();
    return mapJsonCashbox(target);
  });
}

async function countPgCashboxReferences(client, cashboxId) {
  const checks = [
    [`SELECT COUNT(*)::int AS c FROM treasury_transfers WHERE source_cashbox_id = $1 OR target_cashbox_id = $1`, [cashboxId]],
    [`SELECT COUNT(*)::int AS c FROM treasury_ledger_entries WHERE cashbox_id = $1`, [cashboxId]],
    [`SELECT COUNT(*)::int AS c FROM rep_custody_ledger WHERE custody_cashbox_id = $1`, [cashboxId]],
    [`SELECT COUNT(*)::int AS c FROM rep_custody_expenses WHERE custody_cashbox_id = $1`, [cashboxId]],
    [`SELECT COUNT(*)::int AS c FROM rep_custody_settlements WHERE custody_cashbox_id = $1 OR counterparty_cashbox_id = $1`, [cashboxId]],
    [`SELECT COUNT(*)::int AS c FROM treasury_reconciliations WHERE cashbox_id = $1`, [cashboxId]],
    [`SELECT COUNT(*)::int AS c FROM financial_transactions WHERE cashbox_id = $1`, [cashboxId]],
    [`SELECT COUNT(*)::int AS c FROM invoices WHERE cashbox_id = $1`, [cashboxId]],
    [`SELECT COUNT(*)::int AS c FROM expense_incomes WHERE cashbox_id = $1`, [cashboxId]],
    [`SELECT COUNT(*)::int AS c FROM order_advance_payments WHERE cashbox_id = $1`, [cashboxId]],
  ];
  let total = 0;
  for (const [sql, params] of checks) {
    try {
      const r = await client.query(sql, params);
      total += Number(r.rows[0]?.c || 0);
    } catch {
      // Optional table may not exist in minimal schemas
    }
  }
  return total;
}

function countJsonCashboxReferences(db, cashboxId) {
  let total = 0;
  total += (db.treasuryTransfers || []).filter((t) => t.sourceCashboxId === cashboxId || t.targetCashboxId === cashboxId).length;
  total += (db.treasuryLedgerEntries || []).filter((e) => e.cashboxId === cashboxId).length;
  total += (db.repCustodyLedger || []).filter((e) => e.custodyCashboxId === cashboxId).length;
  total += (db.repCustodyExpenses || []).filter((e) => e.custodyCashboxId === cashboxId).length;
  total += (db.repCustodySettlements || []).filter((e) => e.custodyCashboxId === cashboxId || e.counterpartyCashboxId === cashboxId).length;
  total += (db.treasuryReconciliations || []).filter((e) => e.cashboxId === cashboxId).length;
  total += (db.financialTransactions || []).filter((e) => e.cashboxId === cashboxId).length;
  total += (db.invoices || []).filter((e) => e.cashboxId === cashboxId).length;
  total += (db.expenseIncomes || []).filter((e) => e.cashboxId === cashboxId).length;
  total += (db.orderAdvancePayments || []).filter((e) => e.cashboxId === cashboxId).length;
  return total;
}

export async function archiveTreasuryAccount(accountId, actor, reason = '') {
  if (!actor || (actor.role !== 'admin' && !hasGranularPermission(actor, 'canCreateCashbox'))) {
    throw new AppError(403, 'أرشفة الخزينة مخصصة لمدير النظام فقط', 'FORBIDDEN');
  }
  const id = cleanStr(accountId, 64);
  if (!id) throw new AppError(400, 'معرّف الخزينة مطلوب', 'VALIDATION_ERROR');
  const cleanReason = cleanStr(reason, 500);

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const existingRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [id]);
      if (!existingRes.rows[0]) throw new AppError(404, 'الخزينة غير موجودة', 'NOT_FOUND');
      const acc = mapPgCashbox(existingRes.rows[0]);
      if (acc.isPrimary) {
        throw new AppError(400, 'لا يمكن أرشفة أو حذف الخزنة الرئيسية قبل تعيين خزنة رئيسية بديلة', 'PRIMARY_CASHBOX_PROTECTED');
      }
      if (Math.abs(round2(acc.currentBalance)) > 0.001) {
        throw new AppError(
          400,
          `لا يمكن أرشفة الخزينة لوجود رصيد غير صفري (${round2(acc.currentBalance)}). يرجى تحويل وتسوية الرصيد إلى خزنة أخرى أولًا.`,
          'CASHBOX_HAS_BALANCE'
        );
      }
      const nextNotes = cleanReason ? [acc.notes, `أرشفة: ${cleanReason}`].filter(Boolean).join(' | ').slice(0, 1000) : acc.notes;
      const updRes = await client.query(
        `UPDATE cashboxes SET status = 'suspended', is_archived = TRUE, archived_at = NOW(), is_system = FALSE, notes = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
        [nextNotes, id]
      );
      const updated = mapPgCashbox(updRes.rows[0]);
      await recordAuditLog({
        client,
        userId: actor.id,
        userName: actor.fullName || actor.username,
        action: 'treasury_account_archived',
        module: 'treasury',
        recordId: id,
        oldValues: acc,
        newValues: updated,
        notes: cleanReason || `أرشفة الخزينة ${updated.name} مع الاحتفاظ الكامل بالتاريخ`,
      });
      return { mode: 'archived', account: updated, message: `تمت أرشفة الخزينة «${updated.name}» مع الاحتفاظ بكامل سجلها التاريخي.` };
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    const cb = db.cashboxes.find((c) => c.id === id);
    if (!cb) throw new AppError(404, 'الخزينة غير موجودة', 'NOT_FOUND');
    if (cb.isPrimary || cb.isDefault) {
      throw new AppError(400, 'لا يمكن أرشفة أو حذف الخزنة الرئيسية قبل تعيين خزنة رئيسية بديلة', 'PRIMARY_CASHBOX_PROTECTED');
    }
    if (Math.abs(round2(cb.currentBalance || 0)) > 0.001) {
      throw new AppError(
        400,
        `لا يمكن أرشفة الخزينة لوجود رصيد غير صفري (${round2(cb.currentBalance)}). يرجى تحويل وتسوية الرصيد إلى خزنة أخرى أولًا.`,
        'CASHBOX_HAS_BALANCE'
      );
    }
    cb.status = 'suspended';
    cb.isArchived = true;
    cb.archivedAt = nowIso();
    cb.isSystem = false;
    if (cleanReason) cb.notes = [cb.notes, `أرشفة: ${cleanReason}`].filter(Boolean).join(' | ').slice(0, 1000);
    cb.updatedAt = nowIso();
    const mapped = mapJsonCashbox(cb);
    return { mode: 'archived', account: mapped, message: `تمت أرشفة الخزينة «${mapped.name}» مع الاحتفاظ بكامل سجلها التاريخي.` };
  });
}

export async function deleteTreasuryAccount(accountId, actor) {
  if (!actor || (actor.role !== 'admin' && !hasGranularPermission(actor, 'canCreateCashbox'))) {
    throw new AppError(403, 'حذف الخزينة مخصص لمدير النظام فقط', 'FORBIDDEN');
  }
  const id = cleanStr(accountId, 64);
  if (!id) throw new AppError(400, 'معرّف الخزينة مطلوب', 'VALIDATION_ERROR');

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const existingRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [id]);
      if (!existingRes.rows[0]) throw new AppError(404, 'الخزينة غير موجودة', 'NOT_FOUND');
      const acc = mapPgCashbox(existingRes.rows[0]);
      if (acc.isPrimary) {
        throw new AppError(400, 'لا يمكن حذف الخزنة الرئيسية قبل تعيين خزنة رئيسية بديلة', 'PRIMARY_CASHBOX_PROTECTED');
      }
      if (Math.abs(round2(acc.currentBalance)) > 0.001) {
        throw new AppError(
          400,
          `لا يمكن حذف الخزينة لوجود رصيد (${round2(acc.currentBalance)}). يرجى تسوية وتحويل الرصيد إلى خزنة أخرى أولًا ثم الأرشفة أو الحذف.`,
          'CASHBOX_HAS_BALANCE'
        );
      }
      const refCount = await countPgCashboxReferences(client, id);
      if (refCount > 0) {
        const updRes = await client.query(
          `UPDATE cashboxes SET status = 'suspended', is_archived = TRUE, archived_at = NOW(), is_system = FALSE, updated_at = NOW() WHERE id = $1 RETURNING *`,
          [id]
        );
        const archived = mapPgCashbox(updRes.rows[0]);
        await recordAuditLog({
          client,
          userId: actor.id,
          userName: actor.fullName || actor.username,
          action: 'treasury_account_archived_instead_of_delete',
          module: 'treasury',
          recordId: id,
          oldValues: acc,
          newValues: archived,
          notes: `أرشفة تلقائية للحفاظ على ${refCount} حركة/سجل مالي تاريخي مرتبط بالخزينة ${acc.name}`,
        });
        return {
          mode: 'archived',
          refCount,
          account: archived,
          message: `تحتوي الخزينة «${acc.name}» على ${refCount} سجل/حركة تاريخية؛ تم أرشفتها وتعطيلها بدل الحذف المادي للحفاظ على سلامة الحسابات.`,
        };
      }

      await client.query(`DELETE FROM cashboxes WHERE id = $1`, [id]);
      await recordAuditLog({
        client,
        userId: actor.id,
        userName: actor.fullName || actor.username,
        action: 'treasury_account_deleted',
        module: 'treasury',
        recordId: id,
        oldValues: acc,
        notes: `حذف خزينة فارغة بلا حركات: ${acc.name} (${acc.accountCode})`,
      });
      return {
        mode: 'deleted',
        refCount: 0,
        deletedId: id,
        message: `تم حذف الخزينة «${acc.name}» نهائيًا لعدم وجود أي رصيد أو حركات مرتبطة بها.`,
      };
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    const idx = db.cashboxes.findIndex((c) => c.id === id);
    if (idx < 0) throw new AppError(404, 'الخزينة غير موجودة', 'NOT_FOUND');
    const cb = db.cashboxes[idx];
    if (cb.isPrimary || cb.isDefault) {
      throw new AppError(400, 'لا يمكن حذف الخزنة الرئيسية قبل تعيين خزنة رئيسية بديلة', 'PRIMARY_CASHBOX_PROTECTED');
    }
    if (Math.abs(round2(cb.currentBalance || 0)) > 0.001) {
      throw new AppError(
        400,
        `لا يمكن حذف الخزينة لوجود رصيد (${round2(cb.currentBalance)}). يرجى تسوية وتحويل الرصيد إلى خزنة أخرى أولًا ثم الأرشفة أو الحذف.`,
        'CASHBOX_HAS_BALANCE'
      );
    }
    const refCount = countJsonCashboxReferences(db, id);
    if (refCount > 0) {
      cb.status = 'suspended';
      cb.isArchived = true;
      cb.archivedAt = nowIso();
      cb.isSystem = false;
      cb.updatedAt = nowIso();
      return {
        mode: 'archived',
        refCount,
        account: mapJsonCashbox(cb),
        message: `تحتوي الخزينة «${cb.name}» على ${refCount} سجل/حركة تاريخية؛ تم أرشفتها وتعطيلها بدل الحذف المادي للحفاظ على سلامة الحسابات.`,
      };
    }
    const removed = db.cashboxes.splice(idx, 1)[0];
    return {
      mode: 'deleted',
      refCount: 0,
      deletedId: removed.id,
      message: `تم حذف الخزينة «${removed.name}» نهائيًا لعدم وجود أي رصيد أو حركات مرتبطة بها.`,
    };
  });
}

// =========================================================================
// 2. Standalone Financial Transfers (All 7 Types + In-Transit + Reversals)
// =========================================================================

async function recordTransferCustodyEffectPg(client, transfer, sourceCb, targetCb, actor) {
  const isSrcRep = sourceCb.subtype === 'rep_cashbox' || Boolean(transfer.sourceRepId);
  const isTgtRep = targetCb.subtype === 'rep_cashbox' || Boolean(transfer.targetRepId);

  if (isSrcRep) {
    const repId = transfer.sourceRepId || sourceCb.representativeId;
    if (repId) {
      const entryType = transfer.transferType === 'rep_to_rep' ? 'transfer_out' : 'deposit_out';
      const entry = await insertPgCustodyLedger(client, {
        sourceKey: `custody_trf_out:${transfer.id}:${repId}`,
        representativeId: repId,
        representativeName: transfer.sourceRepName || sourceCb.name,
        custodyCashboxId: sourceCb.id,
        entryType,
        direction: 'out',
        amount: transfer.amount,
        balanceAfter: sourceCb.currentBalance,
        status: 'posted',
        affectsPnl: false,
        relatedTransferId: transfer.id,
        relatedTransferNumber: transfer.transferNumber,
        linkedRepTransferId: transfer.linkedRepTransferId || null,
        linkedRepTransferNumber: transfer.linkedRepTransferNumber || '',
        entryDate: transfer.transferDate,
        notes: transfer.notes || `${TRANSFER_TYPE_LABELS[transfer.transferType] || 'تحويل'} إلى ${targetCb.name}`,
        actor,
      });
      if (!entry) throw new AppError(409, 'تعارض في قيد عهدة التحويل الصادر', 'CUSTODY_LEDGER_CONFLICT');
    }
  }

  if (isTgtRep) {
    const repId = transfer.targetRepId || targetCb.representativeId;
    if (repId) {
      const entryType = transfer.transferType === 'rep_to_rep' ? 'transfer_in' : 'handover_in';
      const entry = await insertPgCustodyLedger(client, {
        sourceKey: `custody_trf_in:${transfer.id}:${repId}`,
        representativeId: repId,
        representativeName: transfer.targetRepName || targetCb.name,
        custodyCashboxId: targetCb.id,
        entryType,
        direction: 'in',
        amount: transfer.amount,
        balanceAfter: targetCb.currentBalance,
        status: 'posted',
        affectsPnl: false,
        relatedTransferId: transfer.id,
        relatedTransferNumber: transfer.transferNumber,
        linkedRepTransferId: transfer.linkedRepTransferId || null,
        linkedRepTransferNumber: transfer.linkedRepTransferNumber || '',
        entryDate: transfer.transferDate,
        notes: transfer.notes || `${TRANSFER_TYPE_LABELS[transfer.transferType] || 'تحويل'} من ${sourceCb.name}`,
        actor,
      });
      if (!entry) throw new AppError(409, 'تعارض في قيد عهدة التحويل الوارد', 'CUSTODY_LEDGER_CONFLICT');
    }
  }
}

function recordTransferCustodyEffectJson(db, transfer, sourceCb, targetCb, actor) {
  const isSrcRep = sourceCb.subtype === 'rep_cashbox' || Boolean(transfer.sourceRepId);
  const isTgtRep = targetCb.subtype === 'rep_cashbox' || Boolean(transfer.targetRepId);

  if (isSrcRep) {
    const repId = transfer.sourceRepId || sourceCb.representativeId;
    if (repId) {
      const entry = pushJsonCustodyLedger(db, {
        sourceKey: `custody_trf_out:${transfer.id}:${repId}`,
        representativeId: repId,
        representativeName: transfer.sourceRepName || sourceCb.name,
        custodyCashboxId: sourceCb.id,
        entryType: transfer.transferType === 'rep_to_rep' ? 'transfer_out' : 'deposit_out',
        direction: 'out',
        amount: transfer.amount,
        balanceAfter: sourceCb.currentBalance,
        status: 'posted',
        affectsPnl: false,
        relatedTransferId: transfer.id,
        relatedTransferNumber: transfer.transferNumber,
        linkedRepTransferId: transfer.linkedRepTransferId || null,
        linkedRepTransferNumber: transfer.linkedRepTransferNumber || '',
        entryDate: transfer.transferDate,
        notes: transfer.notes || `${TRANSFER_TYPE_LABELS[transfer.transferType] || 'تحويل'} إلى ${targetCb.name}`,
        actor,
      });
      if (!entry) throw new AppError(409, 'تعارض في قيد عهدة التحويل الصادر', 'CUSTODY_LEDGER_CONFLICT');
    }
  }

  if (isTgtRep) {
    const repId = transfer.targetRepId || targetCb.representativeId;
    if (repId) {
      const entry = pushJsonCustodyLedger(db, {
        sourceKey: `custody_trf_in:${transfer.id}:${repId}`,
        representativeId: repId,
        representativeName: transfer.targetRepName || targetCb.name,
        custodyCashboxId: targetCb.id,
        entryType: transfer.transferType === 'rep_to_rep' ? 'transfer_in' : 'handover_in',
        direction: 'in',
        amount: transfer.amount,
        balanceAfter: targetCb.currentBalance,
        status: 'posted',
        affectsPnl: false,
        relatedTransferId: transfer.id,
        relatedTransferNumber: transfer.transferNumber,
        linkedRepTransferId: transfer.linkedRepTransferId || null,
        linkedRepTransferNumber: transfer.linkedRepTransferNumber || '',
        entryDate: transfer.transferDate,
        notes: transfer.notes || `${TRANSFER_TYPE_LABELS[transfer.transferType] || 'تحويل'} من ${sourceCb.name}`,
        actor,
      });
      if (!entry) throw new AppError(409, 'تعارض في قيد عهدة التحويل الوارد', 'CUSTODY_LEDGER_CONFLICT');
    }
  }
}

export async function listTreasuryTransfers(actor, filters = {}) {
  assertCanViewTreasuryTransfers(actor);
  const { status, transferType, dateFrom, dateTo, cashboxId, representativeId, search } = filters;
  if (await isPgMode()) {
    const pool = getPool();
    const repRes = actor?.id
      ? await pool.query(`SELECT id FROM representatives WHERE user_id = $1 LIMIT 1`, [actor.id])
      : { rows: [] };
    const repProfileId = repRes.rows[0]?.id || null;

    const params = [];
    const wheres = [];
    if (status) {
      params.push(status);
      wheres.push(`status = $${params.length}`);
    }
    if (transferType) {
      params.push(transferType);
      wheres.push(`transfer_type = $${params.length}`);
    }
    if (dateFrom) {
      params.push(dateFrom);
      wheres.push(`transfer_date >= $${params.length}`);
    }
    if (dateTo) {
      params.push(dateTo);
      wheres.push(`transfer_date <= $${params.length}`);
    }
    if (cashboxId) {
      params.push(cashboxId);
      const p = `$${params.length}`;
      wheres.push(`(source_cashbox_id = ${p} OR target_cashbox_id = ${p})`);
    }
    if (representativeId) {
      params.push(representativeId);
      const p = `$${params.length}`;
      wheres.push(`(source_rep_id = ${p} OR target_rep_id = ${p})`);
    }

    // Strict rep isolation
    if (actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes')) {
      if (!repProfileId) return [];
      params.push(repProfileId);
      const p = `$${params.length}`;
      wheres.push(`(source_rep_id = ${p} OR target_rep_id = ${p})`);
    }

    const whereSql = wheres.length ? `WHERE ${wheres.join(' AND ')}` : '';
    const res = await pool.query(
      `SELECT * FROM treasury_transfers ${whereSql} ORDER BY created_at DESC LIMIT 500`,
      params
    );
    let rows = res.rows.map(mapPgTransfer);
    if (search) {
      const q = String(search).trim().toLowerCase();
      rows = rows.filter((t) =>
        `${t.transferNumber} ${t.sourceCashboxName} ${t.targetCashboxName} ${t.sourceRepName} ${t.targetRepName} ${t.notes}`.toLowerCase().includes(q)
      );
    }
    return rows;
  }

  const db = readJsonDatabase();
  ensureJsonTreasuryState(db);
  const repProfileId = resolveRepIdForActor(actor, db.representatives);
  let rows = [...db.treasuryTransfers].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes')) {
    if (!repProfileId) return [];
    rows = rows.filter((t) => t.sourceRepId === repProfileId || t.targetRepId === repProfileId);
  }
  if (status) rows = rows.filter((t) => t.status === status);
  if (transferType) rows = rows.filter((t) => t.transferType === transferType);
  if (dateFrom) rows = rows.filter((t) => t.transferDate >= dateFrom);
  if (dateTo) rows = rows.filter((t) => t.transferDate <= dateTo);
  if (cashboxId) rows = rows.filter((t) => t.sourceCashboxId === cashboxId || t.targetCashboxId === cashboxId);
  if (representativeId) rows = rows.filter((t) => t.sourceRepId === representativeId || t.targetRepId === representativeId);
  if (search) {
    const q = String(search).trim().toLowerCase();
    rows = rows.filter((t) =>
      `${t.transferNumber} ${t.sourceCashboxName} ${t.targetCashboxName} ${t.sourceRepName} ${t.targetRepName} ${t.notes}`.toLowerCase().includes(q)
    );
  }
  return rows;
}

export async function createTreasuryTransfer(input, actor, { idempotencyKey = null } = {}) {
  const transferType = cleanStr(input.transferType || 'cashbox_to_cashbox', 32);
  if (!TRANSFER_TYPES.includes(transferType)) {
    throw new AppError(400, 'نوع التحويل المالي غير صالح', 'INVALID_TRANSFER_TYPE');
  }

  // Permission check matching transfer type
  const allowedByPerm =
    hasGranularPermission(actor, 'canCreateTreasuryTransfer') ||
    (transferType === 'custody_handover' && hasGranularPermission(actor, 'canDeliverCustody')) ||
    (transferType === 'custody_return' && (hasGranularPermission(actor, 'canReceiveCustody') || actor?.role === 'representative'));
  if (!allowedByPerm) {
    throw new AppError(403, 'غير مصرح لك بإنشاء هذا التحويل المالي', 'FORBIDDEN');
  }

  const amount = posAmount(input.amount, 'مبلغ التحويل');
  const feeAmount = nonNegAmount(input.feeAmount ?? 0, 'رسوم التحويل');
  const transferDate = cleanStr(input.transferDate || todayIso(), 16);
  const clientUuid = cleanStr(input.clientUuid, 128) || null;
  const rawIdem = cleanStr(idempotencyKey || input.idempotencyKey || clientUuid, 128) || null;
  const scopedIdem = buildScopedIdemKey('POST:/api/treasury/transfers', actor, rawIdem);
  const notes = cleanStr(input.notes, 1000);
  const relatedDocType = cleanStr(input.relatedDocType, 64) || null;
  const relatedDocId = cleanStr(input.relatedDocId, 64) || null;
  const relatedDocNumber = cleanStr(input.relatedDocNumber, 64) || null;
  if ((relatedDocId && !relatedDocType) || (relatedDocNumber && !relatedDocType)) {
    throw new AppError(400, 'يجب تحديد نوع المستند عند ربط التحويل بمستند أصلي', 'INVALID_SOURCE_DOCUMENT_LINK');
  }
  const attachmentName = cleanStr(input.attachmentName, 200);
  const attachmentDataRef = cleanStr(input.attachmentDataRef, 2000);
  const originDeviceId = cleanStr(input.originDeviceId, 64) || null;
  const requestedStatus = cleanStr(input.status, 24);
  const sendNow = Boolean(input.sendNow || requestedStatus === 'sent' || requestedStatus === 'pending_receipt');
  const confirmImmediately = Boolean(input.confirmImmediately);

  if (confirmImmediately && !hasGranularPermission(actor, 'canConfirmTreasuryReceipt')) {
    throw new AppError(403, 'غير مصرح لك بتأكيد الاستلام الفوري للتحويل', 'FORBIDDEN');
  }

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      if (scopedIdem) {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup) return dup;
      }
      if (clientUuid) {
        const dupRow = await client.query(`SELECT * FROM treasury_transfers WHERE client_uuid = $1 LIMIT 1`, [clientUuid]);
        if (dupRow.rows[0]) {
          if (String(dupRow.rows[0].executed_by_user_id || '') !== String(actor?.id || '')) {
            throw new AppError(409, 'معرّف التحويل مستخدم بالفعل بواسطة مستخدم آخر', 'CLIENT_UUID_CONFLICT');
          }
          return mapPgTransfer(dupRow.rows[0]);
        }
      }

      const repProfile = await resolveRepProfilePg(client, actor);

      let sourceCashboxId = cleanStr(input.sourceCashboxId, 64);
      let targetCashboxId = cleanStr(input.targetCashboxId, 64);
      let sourceRepId = cleanStr(input.sourceRepId, 64) || null;
      let targetRepId = cleanStr(input.targetRepId, 64) || null;

      if (transferType === 'custody_handover' && targetRepId && !targetCashboxId) {
        const repCb = await ensureRepCustodyCashboxPg(client, targetRepId);
        targetCashboxId = repCb.id;
      }
      if (transferType === 'custody_return' && sourceRepId && !sourceCashboxId) {
        const repCb = await ensureRepCustodyCashboxPg(client, sourceRepId);
        sourceCashboxId = repCb.id;
      }
      if (transferType === 'rep_to_rep') {
        if (sourceRepId && !sourceCashboxId) sourceCashboxId = (await ensureRepCustodyCashboxPg(client, sourceRepId)).id;
        if (targetRepId && !targetCashboxId) targetCashboxId = (await ensureRepCustodyCashboxPg(client, targetRepId)).id;
      }

      if (!sourceCashboxId || !targetCashboxId) {
        throw new AppError(400, 'يجب تحديد الحساب المصدر والحساب المستهدف', 'VALIDATION_ERROR');
      }
      if (sourceCashboxId === targetCashboxId) {
        throw new AppError(400, 'لا يمكن التحويل من نفس الحساب إلى نفسه', 'SAME_ACCOUNT_TRANSFER');
      }

      // Lock ONLY source & target in deterministic order to avoid deadlocks
      const lockIds = [sourceCashboxId, targetCashboxId].sort();
      const lockedMap = new Map();
      for (const lid of lockIds) {
        const lRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [lid]);
        if (lRes.rows[0]) lockedMap.set(lid, mapPgCashbox(lRes.rows[0]));
      }
      const sourceCb = lockedMap.get(sourceCashboxId);
      const targetCb = lockedMap.get(targetCashboxId);

      if (!sourceCb || !targetCb) {
        throw new AppError(404, 'الخزينة المصدر أو المستهدفة غير موجودة', 'NOT_FOUND');
      }
      if (sourceCb.subtype === 'in_transit' || targetCb.subtype === 'in_transit') {
        throw new AppError(400, 'لا يمكن استخدام هذا الحساب الوسيط في التحويلات الجديدة', 'LEGACY_ACCOUNT_RETIRED');
      }
      if (sourceCb.isArchived || targetCb.isArchived) {
        throw new AppError(400, 'لا يمكن التحويل من أو إلى خزينة مؤرشفة', 'ACCOUNT_ARCHIVED');
      }
      if (sourceCb.status !== 'active' || targetCb.status !== 'active') {
        throw new AppError(400, 'أحد الحسابين موقوف حاليًا ولا يقبل تحويلات', 'ACCOUNT_SUSPENDED');
      }

      // Representative can only initiate transfers FROM their own custody cashbox
      if (actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes')) {
        if (!repProfile || sourceCb.representativeId !== repProfile.id) {
          throw new AppError(403, 'لا يمكن للمندوب التحويل من خزينة لا تخصه', 'FORBIDDEN');
        }
      }

      sourceRepId = sourceRepId || sourceCb.representativeId || null;
      targetRepId = targetRepId || targetCb.representativeId || null;
      let sourceRepName = cleanStr(input.sourceRepName, 160);
      let targetRepName = cleanStr(input.targetRepName, 160);
      if (sourceRepId && !sourceRepName) {
        const r = await client.query(`SELECT name FROM representatives WHERE id = $1 LIMIT 1`, [sourceRepId]);
        sourceRepName = r.rows[0]?.name || '';
      }
      if (targetRepId && !targetRepName) {
        const r = await client.query(`SELECT name FROM representatives WHERE id = $1 LIMIT 1`, [targetRepId]);
        targetRepName = r.rows[0]?.name || '';
      }

      const id = generateServerId('TRF');
      const seq = await nextPgSeq(client, 'seq_treasury_transfer_no');
      const transferNumber = formatYearDocNo('TRF', seq);
      const actorName = actor?.fullName || actor?.username || 'النظام';
      const ts = nowIso();
      let status = requestedStatus === 'pending_send' ? 'pending_send' : 'draft';
      const inTransitAmount = 0; // Retired cb-in-transit: never post new transfers into in-transit account
      let sentAt = null;
      let receivedAt = null;
      let receiverUserId = null;
      let receiverName = '';
      let approvedByUserId = null;
      let approvedByName = '';
      let approvedAt = null;
      let trail = appendTrail([], actor, 'created', notes || `إنشاء تحويل ${TRANSFER_TYPE_LABELS[transferType]}`);

      if (sendNow || confirmImmediately) {
        const totalRequired = round2(amount + feeAmount);
        if (sourceCb.currentBalance < totalRequired) {
          await recordAuditLog({
            client,
            userId: actor?.id,
            userName: actorName,
            action: 'treasury_transfer_blocked_insufficient_funds',
            module: 'treasury',
            recordId: id,
            newValues: { sourceCashboxId, sourceBalance: sourceCb.currentBalance, amount, feeAmount },
            notes: `رفض تحويل بسبب عدم كفاية الرصيد في ${sourceCb.name}`,
          });
          throw new AppError(
            400,
            `الرصيد غير كافٍ في "${sourceCb.name}". المتاح: ${sourceCb.currentBalance}، المطلوب: ${totalRequired}`,
            'INSUFFICIENT_FUNDS'
          );
        }
        if (sendNow && !confirmImmediately) {
          status = 'pending_receipt';
          sentAt = ts;
          trail = appendTrail(trail, actor, 'sent', `إرسال أمر تحويل ${amount} من ${sourceCb.name} إلى ${targetCb.name} بانتظار تأكيد الاستلام`);
        }
      }

      if (confirmImmediately) {
        const totalRequired = round2(amount + feeAmount);
        sourceCb.currentBalance = round2(sourceCb.currentBalance - totalRequired);
        targetCb.currentBalance = round2(targetCb.currentBalance + amount);
        await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [sourceCb.currentBalance, sourceCb.id]);
        await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [targetCb.currentBalance, targetCb.id]);

        await insertPgLedgerPair(client, {
          journalGroupId: generateServerId('JGRP'),
          debitCashbox: targetCb,
          creditCashbox: sourceCb,
          amount,
          entryType: 'transfer_receive',
          affectsPnl: false,
          relatedDocType: 'treasury_transfer',
          relatedDocId: id,
          relatedDocNumber: transferNumber,
          representativeId: targetRepId || sourceRepId,
          description: `تحويل مباشر ${transferNumber} من ${sourceCb.name} إلى ${targetCb.name}`,
          actor,
          entryDate: transferDate,
          sourceKeyBase: `trf_direct:${id}`,
        });

        if (feeAmount > 0) {
          const feeJournalId = await insertPgSingleLedgerEntry(client, {
            journalGroupId: generateServerId('JGRP'),
            sourceKey: `trf_fee:${id}`,
            cashbox: sourceCb,
            debit: 0,
            credit: feeAmount,
            entryType: 'transfer_fee',
            affectsPnl: true,
            relatedDocType: 'treasury_transfer',
            relatedDocId: id,
            relatedDocNumber: transferNumber,
            representativeId: sourceRepId,
            description: `رسوم تحويل مالي ${transferNumber}`,
            actor,
            entryDate: transferDate,
          });
          if (!feeJournalId) throw new AppError(409, 'قيد رسوم التحويل موجود مسبقاً دون اكتمال التحويل', 'TREASURY_JOURNAL_CONFLICT');
          const expId = generateServerId('EXP');
          const expNo = formatYearDocNo('EXP', await nextPgSeq(client, 'seq_cash_op_no'));
          await client.query(
            `INSERT INTO expenses_incomes (id, voucher_number, type, category, amount, date, cashbox_id, cashbox_name, payment_method, notes, created_by, created_by_user_id, related_doc_type, related_doc_id, related_doc_number)
             VALUES ($1,$2,'expense','رسوم تحويلات بنكية ومالية',$3,$4,$5,$6,'cash',$7,$8,$9,'treasury_transfer',$10,$11)`,
            [expId, expNo, feeAmount, transferDate, sourceCb.id, sourceCb.name, `رسوم تحويل مالي ${transferNumber}`, actorName, actor?.id || null, id, transferNumber]
          );
        }

        status = 'completed';
        sentAt = ts;
        receivedAt = ts;
        receiverUserId = actor?.id || null;
        receiverName = actorName;
        approvedByUserId = actor?.id || null;
        approvedByName = actorName;
        approvedAt = ts;
        trail = appendTrail(trail, actor, 'completed', `تأكيد تحويل مباشر ${amount} من ${sourceCb.name} إلى ${targetCb.name}`);
      }

      const repTrLink = await resolveOptionalRepTransferPg(
        client,
        input.linkedRepTransferId,
        input.linkedRepTransferNumber
      );
      const insRes = await client.query(
        `INSERT INTO treasury_transfers (
          id, transfer_number, client_uuid, idempotency_key, transfer_type,
          source_cashbox_id, source_cashbox_name, target_cashbox_id, target_cashbox_name,
          source_rep_id, source_rep_name, target_rep_id, target_rep_name,
          branch_from_id, branch_to_id, amount, fee_amount, in_transit_amount,
          transfer_date, status, executed_by_user_id, executed_by_name,
          receiver_user_id, receiver_name, approved_by_user_id, approved_by_name,
          sent_at, approved_at, received_at, affects_pnl, notes,
          attachment_name, attachment_data_ref, audit_trail, origin_device_id,
          linked_rep_transfer_id, linked_rep_transfer_number,
          related_doc_type, related_doc_id, related_doc_number
        ) VALUES (
          $1,$2,$3,$4,$5,
          $6,$7,$8,$9,
          $10,$11,$12,$13,
          $14,$15,$16,$17,$18,
          $19,$20,$21,$22,
          $23,$24,$25,$26,
          $27,$28,$29,FALSE,$30,
          $31,$32,$33::jsonb,$34,
          $35,$36,$37,$38,$39
        ) RETURNING *`,
        [
          id, transferNumber, clientUuid, rawIdem, transferType,
          sourceCb.id, sourceCb.name, targetCb.id, targetCb.name,
          sourceRepId, sourceRepName, targetRepId, targetRepName,
          cleanStr(input.branchFromId, 64) || null, cleanStr(input.branchToId, 64) || null,
          amount, feeAmount, inTransitAmount,
          transferDate, status, actor?.id || null, actorName,
          receiverUserId, receiverName, approvedByUserId, approvedByName,
          sentAt, approvedAt, receivedAt, notes,
          attachmentName, attachmentDataRef, JSON.stringify(trail), originDeviceId,
          repTrLink.id, repTrLink.requestNumber,
          relatedDocType, relatedDocId, relatedDocNumber,
        ]
      );
      const transfer = mapPgTransfer(insRes.rows[0]);

      if (status === 'completed') {
        await recordTransferCustodyEffectPg(client, transfer, sourceCb, targetCb, actor);
        const ftxId = generateServerId('FTX');
        const ftxNo = formatYearDocNo('FTX', await nextPgSeq(client, 'seq_fin_tx_no'));
        await client.query(
          `INSERT INTO financial_transactions (
            id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after,
            category, related_doc_type, related_doc_id, related_doc_number, description, created_by, created_by_user_id,
            linked_rep_transfer_id, linked_rep_transfer_number
          ) VALUES ($1,$2,$3,'transfer',$4,$5,$6,$7,$8,'treasury_transfer',$9,$10,$11,$12,$13,$14,$15)`,
          [
            ftxId, ftxNo, transferDate, amount, targetCb.id, targetCb.name, targetCb.currentBalance,
            TRANSFER_TYPE_LABELS[transferType] || 'تحويل مالي', id, transferNumber,
            `تحويل ${transferNumber}: ${sourceCb.name} → ${targetCb.name}`, actorName, actor?.id || null,
            repTrLink.id, repTrLink.requestNumber,
          ]
        );
      }

      await recordAuditLog({
        client,
        userId: actor?.id,
        userName: actorName,
        action: `treasury_transfer_${status}`,
        module: 'treasury',
        recordId: id,
        newValues: { transferNumber, transferType, sourceCashboxId: sourceCb.id, targetCashboxId: targetCb.id, amount, feeAmount, status },
        notes: `تحويل مالي ${transferNumber} (${TRANSFER_TYPE_LABELS[transferType]}) - الحالة: ${status}`,
      });

      if (scopedIdem) await savePgIdempotency(client, scopedIdem, actor, 'POST:/api/treasury/transfers', transfer);
      return transfer;
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    if (scopedIdem) {
      const dup = findJsonIdempotency(scopedIdem);
      if (dup) return dup;
    }
    if (clientUuid) {
      const dup = db.treasuryTransfers.find((t) => t.clientUuid === clientUuid);
      if (dup) {
        if (String(dup.executedByUserId || '') !== String(actor?.id || '')) {
          throw new AppError(409, 'معرّف التحويل مستخدم بالفعل بواسطة مستخدم آخر', 'CLIENT_UUID_CONFLICT');
        }
        return dup;
      }
    }

    const repProfileId = resolveRepIdForActor(actor, db.representatives);
    let sourceCashboxId = cleanStr(input.sourceCashboxId, 64);
    let targetCashboxId = cleanStr(input.targetCashboxId, 64);
    let sourceRepId = cleanStr(input.sourceRepId, 64) || null;
    let targetRepId = cleanStr(input.targetRepId, 64) || null;

    if (transferType === 'custody_handover' && targetRepId && !targetCashboxId) {
      targetCashboxId = ensureRepCustodyCashboxJson(db, targetRepId).id;
    }
    if (transferType === 'custody_return' && sourceRepId && !sourceCashboxId) {
      sourceCashboxId = ensureRepCustodyCashboxJson(db, sourceRepId).id;
    }
    if (transferType === 'rep_to_rep') {
      if (sourceRepId && !sourceCashboxId) sourceCashboxId = ensureRepCustodyCashboxJson(db, sourceRepId).id;
      if (targetRepId && !targetCashboxId) targetCashboxId = ensureRepCustodyCashboxJson(db, targetRepId).id;
    }

    if (!sourceCashboxId || !targetCashboxId) {
      throw new AppError(400, 'يجب تحديد الحساب المصدر والحساب المستهدف', 'VALIDATION_ERROR');
    }
    if (sourceCashboxId === targetCashboxId) {
      throw new AppError(400, 'لا يمكن التحويل من نفس الحساب إلى نفسه', 'SAME_ACCOUNT_TRANSFER');
    }

    const sourceCb = db.cashboxes.find((c) => c.id === sourceCashboxId);
    const targetCb = db.cashboxes.find((c) => c.id === targetCashboxId);
    if (!sourceCb || !targetCb) throw new AppError(404, 'الخزينة المصدر أو المستهدفة غير موجودة', 'NOT_FOUND');
    if (sourceCb.subtype === 'in_transit' || targetCb.subtype === 'in_transit') {
      throw new AppError(400, 'لا يمكن استخدام هذا الحساب الوسيط في التحويلات الجديدة', 'LEGACY_ACCOUNT_RETIRED');
    }
    if (sourceCb.isArchived || targetCb.isArchived) {
      throw new AppError(400, 'لا يمكن التحويل من أو إلى خزينة مؤرشفة', 'ACCOUNT_ARCHIVED');
    }
    if (sourceCb.status !== 'active' || targetCb.status !== 'active') {
      throw new AppError(400, 'أحد الحسابين موقوف حاليًا ولا يقبل تحويلات', 'ACCOUNT_SUSPENDED');
    }
    if (actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes')) {
      if (!repProfileId || sourceCb.representativeId !== repProfileId) {
        throw new AppError(403, 'لا يمكن للمندوب التحويل من خزينة لا تخصه', 'FORBIDDEN');
      }
    }

    sourceRepId = sourceRepId || sourceCb.representativeId || null;
    targetRepId = targetRepId || targetCb.representativeId || null;
    const sourceRepName = sourceRepId ? (db.representatives.find((r) => r.id === sourceRepId)?.name || '') : '';
    const targetRepName = targetRepId ? (db.representatives.find((r) => r.id === targetRepId)?.name || '') : '';

    const id = generateServerId('TRF');
    const transferNumber = formatYearDocNo('TRF', nextJsonSeq(db, 'treasuryTransferNo'));
    const actorName = actor?.fullName || actor?.username || 'النظام';
    const ts = nowIso();
    let status = requestedStatus === 'pending_send' ? 'pending_send' : 'draft';
    const inTransitAmount = 0; // Retired cb-in-transit: never route new transfers through in-transit cashbox
    let sentAt = null;
    let receivedAt = null;
    let receiverUserId = null;
    let receiverName = '';
    let approvedByUserId = null;
    let approvedByName = '';
    let approvedAt = null;
    let trail = appendTrail([], actor, 'created', notes || `إنشاء تحويل ${TRANSFER_TYPE_LABELS[transferType]}`);

    if (sendNow || confirmImmediately) {
      const totalRequired = round2(amount + feeAmount);
      if (round2(sourceCb.currentBalance) < totalRequired) {
        throw new AppError(
          400,
          `الرصيد غير كافٍ في "${sourceCb.name}". المتاح: ${round2(sourceCb.currentBalance)}، المطلوب: ${totalRequired}`,
          'INSUFFICIENT_FUNDS'
        );
      }
      if (sendNow && !confirmImmediately) {
        status = 'pending_receipt';
        sentAt = ts;
        trail = appendTrail(trail, actor, 'sent', `إرسال أمر تحويل ${amount} من ${sourceCb.name} إلى ${targetCb.name} بانتظار تأكيد الاستلام`);
      }
    }

    if (confirmImmediately) {
      const totalRequired = round2(amount + feeAmount);
      sourceCb.currentBalance = round2(Number(sourceCb.currentBalance) - totalRequired);
      targetCb.currentBalance = round2(Number(targetCb.currentBalance) + amount);
      pushJsonLedgerPair(db, {
        journalGroupId: generateServerId('JGRP'),
        debitCashbox: targetCb,
        creditCashbox: sourceCb,
        amount,
        entryType: 'transfer_receive',
        affectsPnl: false,
        relatedDocType: 'treasury_transfer',
        relatedDocId: id,
        relatedDocNumber: transferNumber,
        representativeId: targetRepId || sourceRepId,
        description: `تحويل مباشر ${transferNumber} من ${sourceCb.name} إلى ${targetCb.name}`,
        actor,
        entryDate: transferDate,
        sourceKeyBase: `trf_direct:${id}`,
      });
      if (feeAmount > 0) {
        const feeJournal = pushJsonSingleLedgerEntry(db, {
          journalGroupId: generateServerId('JGRP'),
          sourceKey: `trf_fee:${id}`,
          cashbox: sourceCb,
          debit: 0,
          credit: feeAmount,
          entryType: 'transfer_fee',
          affectsPnl: true,
          relatedDocType: 'treasury_transfer',
          relatedDocId: id,
          relatedDocNumber: transferNumber,
          representativeId: sourceRepId,
          description: `رسوم تحويل مالي ${transferNumber}`,
          actor,
          entryDate: transferDate,
        });
        if (!feeJournal) throw new AppError(409, 'قيد رسوم التحويل موجود مسبقاً دون اكتمال التحويل', 'TREASURY_JOURNAL_CONFLICT');
        db.expenseIncomes.push({
          id: generateServerId('EXP'),
          recordNumber: formatYearDocNo('EXP', nextJsonSeq(db, 'expenseNo')),
          type: 'expense',
          date: transferDate,
          category: 'رسوم تحويلات بنكية ومالية',
          amount: feeAmount,
          cashboxId: sourceCb.id,
          cashboxName: sourceCb.name,
          description: `رسوم تحويل مالي ${transferNumber}`,
          relatedDocType: 'treasury_transfer',
          relatedDocId: id,
          relatedDocNumber: transferNumber,
          createdBy: actorName,
          createdAt: ts,
        });
      }
      status = 'completed';
      sentAt = ts;
      receivedAt = ts;
      receiverUserId = actor?.id || null;
      receiverName = actorName;
      approvedByUserId = actor?.id || null;
      approvedByName = actorName;
      approvedAt = ts;
      trail = appendTrail(trail, actor, 'completed', `تأكيد تحويل مباشر ${amount} من ${sourceCb.name} إلى ${targetCb.name}`);
    }

    const transfer = {
      id,
      transferNumber,
      clientUuid,
      transferType,
      transferTypeLabel: TRANSFER_TYPE_LABELS[transferType] || transferType,
      sourceCashboxId: sourceCb.id,
      sourceCashboxName: sourceCb.name,
      targetCashboxId: targetCb.id,
      targetCashboxName: targetCb.name,
      sourceRepId,
      sourceRepName,
      targetRepId,
      targetRepName,
      branchFromId: cleanStr(input.branchFromId, 64) || null,
      branchToId: cleanStr(input.branchToId, 64) || null,
      amount,
      feeAmount,
      inTransitAmount,
      transferDate,
      status,
      executedByUserId: actor?.id || null,
      executedByName: actorName,
      receiverUserId,
      receiverName,
      approvedByUserId,
      approvedByName,
      sentAt,
      approvedAt,
      receivedAt,
      rejectedByUserId: null,
      rejectedByName: '',
      rejectedAt: null,
      rejectionReason: '',
      cancelledByUserId: null,
      cancelledByName: '',
      cancelledAt: null,
      cancelReason: '',
      reversalOfTransferId: null,
      isReversal: false,
      affectsPnl: false,
      notes,
      relatedDocType,
      relatedDocId,
      relatedDocNumber,
      attachmentName,
      attachmentDataRef,
      auditTrail: trail,
      originDeviceId,
      linkedRepTransferId: resolveOptionalRepTransferJson(db, input.linkedRepTransferId, input.linkedRepTransferNumber).id,
      linkedRepTransferNumber: resolveOptionalRepTransferJson(db, input.linkedRepTransferId, input.linkedRepTransferNumber).requestNumber,
      syncStatus: 'synced',
      version: 1,
      createdAt: ts,
      updatedAt: ts,
    };
    db.treasuryTransfers.push(transfer);

    if (status === 'completed') {
      recordTransferCustodyEffectJson(db, transfer, sourceCb, targetCb, actor);
      db.financialTransactions.push({
        id: generateServerId('FTX'),
        transactionNumber: transferNumber,
        date: transferDate,
        type: 'transfer',
        category: TRANSFER_TYPE_LABELS[transferType] || 'تحويل مالي',
        amount,
        cashboxId: targetCb.id,
        linkedRepTransferId: transfer.linkedRepTransferId || null,
        linkedRepTransferNumber: transfer.linkedRepTransferNumber || '',
        relatedDocType: transfer.relatedDocType || 'treasury_transfer',
        relatedDocId: transfer.relatedDocId || transfer.id,
        relatedDocNumber: transfer.relatedDocNumber || transfer.transferNumber,
        cashboxName: targetCb.name,
        paymentMethod: 'cash',
        referenceId: id,
        referenceType: 'treasury_transfer',
        description: `تحويل ${transferNumber}: ${sourceCb.name} → ${targetCb.name}`,
        createdBy: actorName,
        createdAt: ts,
      });
    }

    if (scopedIdem) saveJsonIdempotency(scopedIdem, transfer);
    return transfer;
  });
}

export async function sendTreasuryTransfer(transferId, actor, note = '') {
  if (!hasGranularPermission(actor, 'canCreateTreasuryTransfer') && !hasGranularPermission(actor, 'canDeliverCustody')) {
    throw new AppError(403, 'غير مصرح لك بإرسال التحويل المالي', 'FORBIDDEN');
  }
  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const tRes = await client.query(`SELECT * FROM treasury_transfers WHERE id = $1 FOR UPDATE`, [transferId]);
      if (!tRes.rows[0]) throw new AppError(404, 'التحويل غير موجود', 'NOT_FOUND');
      const trf = mapPgTransfer(tRes.rows[0]);
      if (trf.status !== 'draft' && trf.status !== 'pending_send') {
        throw new AppError(400, `لا يمكن إرسال تحويل في حالة (${trf.status})`, 'INVALID_STATE');
      }
      const r = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [trf.sourceCashboxId]);
      const sourceCb = r.rows[0] ? mapPgCashbox(r.rows[0]) : null;
      if (!sourceCb || sourceCb.status !== 'active') throw new AppError(400, 'الخزينة المصدر موقوفة', 'ACCOUNT_SUSPENDED');
      const repProfile = await resolveRepProfilePg(client, actor);
      assertAccountAccessible(sourceCb, actor, repProfile?.id || null);
      const totalRequired = round2(trf.amount + trf.feeAmount);
      if (sourceCb.currentBalance < totalRequired) {
        throw new AppError(400, `الرصيد غير كافٍ في "${sourceCb.name}". المتاح: ${sourceCb.currentBalance}، المطلوب: ${totalRequired}`, 'INSUFFICIENT_FUNDS');
      }
      const trail = appendTrail(trf.auditTrail, actor, 'sent', note || 'إرسال أمر التحويل بانتظار تأكيد الاستلام اليدوي');
      const upd = await client.query(
        `UPDATE treasury_transfers SET status = 'pending_receipt', in_transit_amount = 0, sent_at = NOW(), audit_trail = $1::jsonb, version = version + 1, updated_at = NOW() WHERE id = $2 RETURNING *`,
        [JSON.stringify(trail), trf.id]
      );
      return mapPgTransfer(upd.rows[0]);
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    const trf = db.treasuryTransfers.find((t) => t.id === transferId);
    if (!trf) throw new AppError(404, 'التحويل غير موجود', 'NOT_FOUND');
    if (trf.status !== 'draft' && trf.status !== 'pending_send') {
      throw new AppError(400, `لا يمكن إرسال تحويل في حالة (${trf.status})`, 'INVALID_STATE');
    }
    const sourceCb = db.cashboxes.find((c) => c.id === trf.sourceCashboxId);
    const repProfileId = resolveRepIdForActor(actor, db.representatives);
    if (sourceCb) assertAccountAccessible(sourceCb, actor, repProfileId);
    const totalRequired = round2(trf.amount + trf.feeAmount);
    if (!sourceCb || round2(sourceCb.currentBalance) < totalRequired) {
      throw new AppError(400, `الرصيد غير كافٍ في "${sourceCb?.name || ''}"`, 'INSUFFICIENT_FUNDS');
    }
    trf.status = 'pending_receipt';
    trf.inTransitAmount = 0;
    trf.sentAt = nowIso();
    trf.auditTrail = appendTrail(trf.auditTrail, actor, 'sent', note || 'إرسال أمر التحويل بانتظار تأكيد الاستلام اليدوي');
    trf.version = Number(trf.version || 1) + 1;
    trf.updatedAt = nowIso();
    return trf;
  });
}

export async function approveTreasuryTransfer(transferId, actor, note = '') {
  if (!hasGranularPermission(actor, 'canApproveTreasuryTransfer')) {
    throw new AppError(403, 'غير مصرح لك باعتماد التحويل المالي', 'FORBIDDEN');
  }
  const actorName = actor?.fullName || actor?.username || 'النظام';
  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const tRes = await client.query(`SELECT * FROM treasury_transfers WHERE id = $1 FOR UPDATE`, [transferId]);
      if (!tRes.rows[0]) throw new AppError(404, 'التحويل غير موجود', 'NOT_FOUND');
      const trf = mapPgTransfer(tRes.rows[0]);
      if (['completed', 'rejected', 'cancelled'].includes(trf.status)) {
        throw new AppError(400, 'لا يمكن اعتماد تحويل منتهي', 'INVALID_STATE');
      }
      const trail = appendTrail(trf.auditTrail, actor, 'approved', note || 'اعتماد التحويل المالي');
      const upd = await client.query(
        `UPDATE treasury_transfers SET approved_by_user_id = $1, approved_by_name = $2, approved_at = NOW(), audit_trail = $3::jsonb, version = version + 1, updated_at = NOW() WHERE id = $4 RETURNING *`,
        [actor?.id || null, actorName, JSON.stringify(trail), trf.id]
      );
      return mapPgTransfer(upd.rows[0]);
    });
  }
  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    const trf = db.treasuryTransfers.find((t) => t.id === transferId);
    if (!trf) throw new AppError(404, 'التحويل غير موجود', 'NOT_FOUND');
    if (['completed', 'rejected', 'cancelled'].includes(trf.status)) {
      throw new AppError(400, 'لا يمكن اعتماد تحويل منتهي', 'INVALID_STATE');
    }
    trf.approvedByUserId = actor?.id || null;
    trf.approvedByName = actorName;
    trf.approvedAt = nowIso();
    trf.auditTrail = appendTrail(trf.auditTrail, actor, 'approved', note || 'اعتماد التحويل المالي');
    trf.version = Number(trf.version || 1) + 1;
    trf.updatedAt = nowIso();
    return trf;
  });
}

export async function confirmTreasuryTransferReceipt(transferId, actor, note = '') {
  const canConfirm =
    hasGranularPermission(actor, 'canConfirmTreasuryReceipt') ||
    hasGranularPermission(actor, 'canReceiveCustody');
  if (!canConfirm) {
    throw new AppError(403, 'غير مصرح لك بتأكيد استلام التحويل المالي', 'FORBIDDEN');
  }
  const actorName = actor?.fullName || actor?.username || 'النظام';

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const tRes = await client.query(`SELECT * FROM treasury_transfers WHERE id = $1 FOR UPDATE`, [transferId]);
      if (!tRes.rows[0]) throw new AppError(404, 'التحويل غير موجود', 'NOT_FOUND');
      const trf = mapPgTransfer(tRes.rows[0]);
      const isLegacyInTransit = round2(trf.inTransitAmount || 0) > 0;
      const ids = (isLegacyInTransit ? [trf.sourceCashboxId, trf.targetCashboxId, IN_TRANSIT_ACCOUNT_ID] : [trf.sourceCashboxId, trf.targetCashboxId]).sort();
      const map = new Map();
      for (const lid of ids) {
        const r = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [lid]);
        if (r.rows[0]) map.set(lid, mapPgCashbox(r.rows[0]));
      }
      const sourceCb = map.get(trf.sourceCashboxId);
      const targetCb = map.get(trf.targetCashboxId);
      if (!targetCb || !sourceCb) throw new AppError(404, 'حساب مفقود', 'NOT_FOUND');
      const repProfile = await resolveRepProfilePg(client, actor);
      assertAccountAccessible(targetCb, actor, repProfile?.id || null);
      // Authorization must be checked before the idempotent completed return;
      // otherwise a representative could probe/confirm another rep's completed receipt.
      if (trf.status === 'completed') return trf;
      if (trf.status !== 'sent' && trf.status !== 'pending_receipt') {
        throw new AppError(400, 'لا يمكن تأكيد استلام تحويل لم يُرسل بعد', 'INVALID_STATE');
      }

      if (isLegacyInTransit) {
        // Settle pre-retirement historical transfer cleanly out of cb-in-transit
        const inTransitCb = map.get(IN_TRANSIT_ACCOUNT_ID);
        if (!inTransitCb) throw new AppError(404, 'حساب أموال بالطريق التاريخي مفقود', 'NOT_FOUND');
        inTransitCb.currentBalance = round2(inTransitCb.currentBalance - trf.inTransitAmount);
        targetCb.currentBalance = round2(targetCb.currentBalance + trf.amount);
        await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [inTransitCb.currentBalance, inTransitCb.id]);
        await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [targetCb.currentBalance, targetCb.id]);
        await insertPgLedgerPair(client, {
          journalGroupId: generateServerId('JGRP'),
          debitCashbox: targetCb,
          creditCashbox: inTransitCb,
          amount: trf.amount,
          entryType: 'transfer_receive',
          affectsPnl: false,
          relatedDocType: 'treasury_transfer',
          relatedDocId: trf.id,
          relatedDocNumber: trf.transferNumber,
          representativeId: trf.targetRepId || trf.sourceRepId,
          description: `تأكيد استلام وتسوية تحويل تاريخي ${trf.transferNumber} في ${targetCb.name}`,
          actor,
          entryDate: todayIso(),
          sourceKeyBase: `trf_recv:${trf.id}`,
        });
      } else {
        // Direct atomic double-entry on confirm receipt (no cb-in-transit posting)
        const totalRequired = round2(trf.amount + trf.feeAmount);
        if (sourceCb.currentBalance < totalRequired) {
          throw new AppError(
            400,
            `الرصيد غير كافٍ في "${sourceCb.name}". المتاح: ${sourceCb.currentBalance}، المطلوب: ${totalRequired}`,
            'INSUFFICIENT_FUNDS'
          );
        }
        sourceCb.currentBalance = round2(sourceCb.currentBalance - totalRequired);
        targetCb.currentBalance = round2(targetCb.currentBalance + trf.amount);
        await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [sourceCb.currentBalance, sourceCb.id]);
        await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [targetCb.currentBalance, targetCb.id]);

        await insertPgLedgerPair(client, {
          journalGroupId: generateServerId('JGRP'),
          debitCashbox: targetCb,
          creditCashbox: sourceCb,
          amount: trf.amount,
          entryType: 'transfer_receive',
          affectsPnl: false,
          relatedDocType: 'treasury_transfer',
          relatedDocId: trf.id,
          relatedDocNumber: trf.transferNumber,
          representativeId: trf.targetRepId || trf.sourceRepId,
          description: `تأكيد استلام تحويل ${trf.transferNumber} من ${sourceCb.name} إلى ${targetCb.name}`,
          actor,
          entryDate: todayIso(),
          sourceKeyBase: `trf_recv:${trf.id}`,
        });

        if (trf.feeAmount > 0) {
          const feeJournalId = await insertPgSingleLedgerEntry(client, {
            journalGroupId: generateServerId('JGRP'),
            sourceKey: `trf_fee:${trf.id}`,
            cashbox: sourceCb,
            debit: 0,
            credit: trf.feeAmount,
            entryType: 'transfer_fee',
            affectsPnl: true,
            relatedDocType: 'treasury_transfer',
            relatedDocId: trf.id,
            relatedDocNumber: trf.transferNumber,
            representativeId: trf.sourceRepId,
            description: `رسوم تحويل مالي ${trf.transferNumber}`,
            actor,
            entryDate: todayIso(),
          });
          if (!feeJournalId) throw new AppError(409, 'قيد رسوم التحويل موجود مسبقاً دون اكتمال التحويل', 'TREASURY_JOURNAL_CONFLICT');
          const expId = generateServerId('EXP');
          const expNo = formatYearDocNo('EXP', await nextPgSeq(client, 'seq_cash_op_no'));
          await client.query(
            `INSERT INTO expenses_incomes (id, voucher_number, type, category, amount, date, cashbox_id, cashbox_name, payment_method, notes, created_by, created_by_user_id, related_doc_type, related_doc_id, related_doc_number)
             VALUES ($1,$2,'expense','رسوم تحويلات بنكية ومالية',$3,$4,$5,$6,'cash',$7,$8,$9,'treasury_transfer',$10,$11)`,
            [expId, expNo, trf.feeAmount, todayIso(), sourceCb.id, sourceCb.name, `رسوم تحويل مالي ${trf.transferNumber}`, actorName, actor?.id || null, trf.id, trf.transferNumber]
          );
        }
      }

      const trail = appendTrail(trf.auditTrail, actor, 'completed', note || `تأكيد استلام ${trf.amount} في ${targetCb.name}`);
      const upd = await client.query(
        `UPDATE treasury_transfers SET
          status = 'completed', in_transit_amount = 0,
          receiver_user_id = $1, receiver_name = $2, received_at = NOW(),
          approved_by_user_id = COALESCE(approved_by_user_id, $1),
          approved_by_name = CASE WHEN approved_by_name = '' THEN $2 ELSE approved_by_name END,
          approved_at = COALESCE(approved_at, NOW()),
          audit_trail = $3::jsonb, version = version + 1, updated_at = NOW()
        WHERE id = $4 RETURNING *`,
        [actor?.id || null, actorName, JSON.stringify(trail), trf.id]
      );
      const completed = mapPgTransfer(upd.rows[0]);
      await recordTransferCustodyEffectPg(client, completed, sourceCb, targetCb, actor);

      const ftxId = generateServerId('FTX');
      const ftxNo = formatYearDocNo('FTX', await nextPgSeq(client, 'seq_fin_tx_no'));
      await client.query(
        `INSERT INTO financial_transactions (
          id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after,
          category, related_doc_type, related_doc_id, related_doc_number, description, created_by, created_by_user_id
        ) VALUES ($1,$2,$3,'transfer',$4,$5,$6,$7,$8,'treasury_transfer',$9,$10,$11,$12,$13)`,
        [
          ftxId, ftxNo, todayIso(), completed.amount, targetCb.id, targetCb.name, targetCb.currentBalance,
          TRANSFER_TYPE_LABELS[completed.transferType] || 'تحويل مالي', completed.id, completed.transferNumber,
          `تحويل ${completed.transferNumber}: ${sourceCb.name} → ${targetCb.name}`, actorName, actor?.id || null,
        ]
      );
      await recordAuditLog({
        client,
        userId: actor?.id,
        userName: actorName,
        action: 'treasury_transfer_completed',
        module: 'treasury',
        recordId: completed.id,
        newValues: { transferNumber: completed.transferNumber, amount: completed.amount, targetBalance: targetCb.currentBalance },
        notes: `تأكيد استلام تحويل ${completed.transferNumber}`,
      });
      return completed;
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    const trf = db.treasuryTransfers.find((t) => t.id === transferId);
    if (!trf) throw new AppError(404, 'التحويل غير موجود', 'NOT_FOUND');
    const sourceCb = db.cashboxes.find((c) => c.id === trf.sourceCashboxId);
    const targetCb = db.cashboxes.find((c) => c.id === trf.targetCashboxId);
    if (!sourceCb || !targetCb) throw new AppError(404, 'حساب مفقود', 'NOT_FOUND');
    const repProfileId = resolveRepIdForActor(actor, db.representatives);
    assertAccountAccessible(targetCb, actor, repProfileId);
    // Keep idempotent retries behind the same target-cashbox authorization gate.
    if (trf.status === 'completed') return trf;
    if (trf.status !== 'sent' && trf.status !== 'pending_receipt') {
      throw new AppError(400, 'لا يمكن تأكيد استلام تحويل لم يُرسل بعد', 'INVALID_STATE');
    }

    const isLegacyInTransit = round2(trf.inTransitAmount || 0) > 0;
    if (isLegacyInTransit) {
      const inTransitCb = db.cashboxes.find((c) => c.id === IN_TRANSIT_ACCOUNT_ID);
      if (!inTransitCb) throw new AppError(404, 'حساب أموال بالطريق التاريخي مفقود', 'NOT_FOUND');
      inTransitCb.currentBalance = round2(Number(inTransitCb.currentBalance) - trf.inTransitAmount);
      targetCb.currentBalance = round2(Number(targetCb.currentBalance) + trf.amount);
      pushJsonLedgerPair(db, {
        journalGroupId: generateServerId('JGRP'),
        debitCashbox: targetCb,
        creditCashbox: inTransitCb,
        amount: trf.amount,
        entryType: 'transfer_receive',
        affectsPnl: false,
        relatedDocType: 'treasury_transfer',
        relatedDocId: trf.id,
        relatedDocNumber: trf.transferNumber,
        representativeId: trf.targetRepId || trf.sourceRepId,
        description: `تأكيد استلام وتسوية تحويل تاريخي ${trf.transferNumber} في ${targetCb.name}`,
        actor,
        entryDate: todayIso(),
        sourceKeyBase: `trf_recv:${trf.id}`,
      });
    } else {
      const totalRequired = round2(trf.amount + (trf.feeAmount || 0));
      if (round2(sourceCb.currentBalance) < totalRequired) {
        throw new AppError(
          400,
          `الرصيد غير كافٍ في "${sourceCb.name}". المتاح: ${round2(sourceCb.currentBalance)}، المطلوب: ${totalRequired}`,
          'INSUFFICIENT_FUNDS'
        );
      }
      sourceCb.currentBalance = round2(Number(sourceCb.currentBalance) - totalRequired);
      targetCb.currentBalance = round2(Number(targetCb.currentBalance) + trf.amount);
      pushJsonLedgerPair(db, {
        journalGroupId: generateServerId('JGRP'),
        debitCashbox: targetCb,
        creditCashbox: sourceCb,
        amount: trf.amount,
        entryType: 'transfer_receive',
        affectsPnl: false,
        relatedDocType: 'treasury_transfer',
        relatedDocId: trf.id,
        relatedDocNumber: trf.transferNumber,
        representativeId: trf.targetRepId || trf.sourceRepId,
        description: `تأكيد استلام تحويل ${trf.transferNumber} من ${sourceCb.name} إلى ${targetCb.name}`,
        actor,
        entryDate: todayIso(),
        sourceKeyBase: `trf_recv:${trf.id}`,
      });
      if (Number(trf.feeAmount || 0) > 0) {
        const feeJournal = pushJsonSingleLedgerEntry(db, {
          journalGroupId: generateServerId('JGRP'),
          sourceKey: `trf_fee:${trf.id}`,
          cashbox: sourceCb,
          debit: 0,
          credit: trf.feeAmount,
          entryType: 'transfer_fee',
          affectsPnl: true,
          relatedDocType: 'treasury_transfer',
          relatedDocId: trf.id,
          relatedDocNumber: trf.transferNumber,
          representativeId: trf.sourceRepId,
          description: `رسوم تحويل مالي ${trf.transferNumber}`,
          actor,
          entryDate: todayIso(),
        });
        if (!feeJournal) throw new AppError(409, 'قيد رسوم التحويل موجود مسبقاً دون اكتمال التحويل', 'TREASURY_JOURNAL_CONFLICT');
        db.expenseIncomes.push({
          id: generateServerId('EXP'),
          recordNumber: formatYearDocNo('EXP', nextJsonSeq(db, 'expenseNo')),
          type: 'expense',
          date: todayIso(),
          category: 'رسوم تحويلات بنكية ومالية',
          amount: trf.feeAmount,
          cashboxId: sourceCb.id,
          cashboxName: sourceCb.name,
          description: `رسوم تحويل مالي ${trf.transferNumber}`,
          relatedDocType: 'treasury_transfer',
          relatedDocId: trf.id,
          relatedDocNumber: trf.transferNumber,
          createdBy: actorName,
          createdAt: nowIso(),
        });
      }
    }
    trf.status = 'completed';
    trf.inTransitAmount = 0;
    trf.receiverUserId = actor?.id || null;
    trf.receiverName = actorName;
    trf.receivedAt = nowIso();
    trf.approvedByUserId = trf.approvedByUserId || actor?.id || null;
    trf.approvedByName = trf.approvedByName || actorName;
    trf.approvedAt = trf.approvedAt || nowIso();
    trf.auditTrail = appendTrail(trf.auditTrail, actor, 'completed', note || `تأكيد استلام ${trf.amount} في ${targetCb.name}`);
    trf.version = Number(trf.version || 1) + 1;
    trf.updatedAt = nowIso();

    recordTransferCustodyEffectJson(db, trf, sourceCb, targetCb, actor);
    db.financialTransactions.push({
      id: generateServerId('FTX'),
      transactionNumber: formatYearDocNo('FTX', nextJsonSeq(db, 'finTxNo')),
      date: todayIso(),
      type: 'transfer',
      category: TRANSFER_TYPE_LABELS[trf.transferType] || 'تحويل مالي',
      amount: trf.amount,
      cashboxId: targetCb.id,
      cashboxName: targetCb.name,
      paymentMethod: 'cash',
      referenceId: trf.id,
      referenceType: 'treasury_transfer',
      relatedDocType: trf.relatedDocType || 'treasury_transfer',
      relatedDocId: trf.relatedDocId || trf.id,
      relatedDocNumber: trf.relatedDocNumber || trf.transferNumber,
      description: `تحويل ${trf.transferNumber}: ${sourceCb.name} → ${targetCb.name}`,
      createdBy: actorName,
      createdByUserId: actor?.id || null,
      actingRole: actor?.role || null,
      createdAt: nowIso(),
    });
    return trf;
  });
}

export async function rejectTreasuryTransfer(transferId, actor, reason = '') {
  const canReject =
    hasGranularPermission(actor, 'canConfirmTreasuryReceipt') ||
    hasGranularPermission(actor, 'canApproveTreasuryTransfer');
  if (!canReject) {
    throw new AppError(403, 'غير مصرح لك برفض التحويل المالي', 'FORBIDDEN');
  }
  const cleanReason = cleanStr(reason || 'مرفوض', 500);
  const actorName = actor?.fullName || actor?.username || 'النظام';

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const tRes = await client.query(`SELECT * FROM treasury_transfers WHERE id = $1 FOR UPDATE`, [transferId]);
      if (!tRes.rows[0]) throw new AppError(404, 'التحويل غير موجود', 'NOT_FOUND');
      const trf = mapPgTransfer(tRes.rows[0]);
      const targetRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [trf.targetCashboxId]);
      if (!targetRes.rows[0]) throw new AppError(404, 'الخزينة المستهدفة غير موجودة', 'NOT_FOUND');
      const repProfile = await resolveRepProfilePg(client, actor);
      assertAccountAccessible(mapPgCashbox(targetRes.rows[0]), actor, repProfile?.id || null);
      // Never let an unauthorized actor use terminal-state responses to probe another rep's transfer.
      if (trf.status === 'completed') {
        throw new AppError(400, 'لا يمكن رفض تحويل مكتمل؛ استخدم الإلغاء بقيد عكسي', 'INVALID_STATE');
      }
      if (trf.status === 'rejected' || trf.status === 'cancelled') return trf;

      if (trf.inTransitAmount > 0 && (trf.status === 'sent' || trf.status === 'pending_receipt')) {
        const ids = [trf.sourceCashboxId, IN_TRANSIT_ACCOUNT_ID].sort();
        const map = new Map();
        for (const lid of ids) {
          const r = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [lid]);
          if (r.rows[0]) map.set(lid, mapPgCashbox(r.rows[0]));
        }
        const sourceCb = map.get(trf.sourceCashboxId);
        const inTransitCb = map.get(IN_TRANSIT_ACCOUNT_ID);
        inTransitCb.currentBalance = round2(inTransitCb.currentBalance - trf.inTransitAmount);
        sourceCb.currentBalance = round2(sourceCb.currentBalance + trf.inTransitAmount);
        await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [inTransitCb.currentBalance, inTransitCb.id]);
        await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [sourceCb.currentBalance, sourceCb.id]);
        await insertPgLedgerPair(client, {
          journalGroupId: generateServerId('JGRP'),
          debitCashbox: sourceCb,
          creditCashbox: inTransitCb,
          amount: trf.inTransitAmount,
          entryType: 'transfer_reject_reversal',
          affectsPnl: false,
          relatedDocType: 'treasury_transfer',
          relatedDocId: trf.id,
          relatedDocNumber: trf.transferNumber,
          representativeId: trf.sourceRepId,
          isReversal: true,
          description: `رد مبلغ تحويل مرفوض ${trf.transferNumber}: ${cleanReason}`,
          actor,
          entryDate: todayIso(),
          sourceKeyBase: `trf_reject_rev:${trf.id}`,
        });
      }

      const trail = appendTrail(trf.auditTrail, actor, 'rejected', cleanReason);
      const upd = await client.query(
        `UPDATE treasury_transfers SET
          status = 'rejected', in_transit_amount = 0,
          rejected_by_user_id = $1, rejected_by_name = $2, rejected_at = NOW(), rejection_reason = $3,
          audit_trail = $4::jsonb, version = version + 1, updated_at = NOW()
        WHERE id = $5 RETURNING *`,
        [actor?.id || null, actorName, cleanReason, JSON.stringify(trail), trf.id]
      );
      return mapPgTransfer(upd.rows[0]);
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    const trf = db.treasuryTransfers.find((t) => t.id === transferId);
    if (!trf) throw new AppError(404, 'التحويل غير موجود', 'NOT_FOUND');
    const targetCb = db.cashboxes.find((c) => c.id === trf.targetCashboxId);
    if (!targetCb) throw new AppError(404, 'الخزينة المستهدفة غير موجودة', 'NOT_FOUND');
    const repProfileId = resolveRepIdForActor(actor, db.representatives);
    assertAccountAccessible(targetCb, actor, repProfileId);
    // Authorization precedes all terminal-state/idempotency responses.
    if (trf.status === 'completed') throw new AppError(400, 'لا يمكن رفض تحويل مكتمل؛ استخدم الإلغاء بقيد عكسي', 'INVALID_STATE');
    if (trf.status === 'rejected' || trf.status === 'cancelled') return trf;
    if (trf.inTransitAmount > 0 && (trf.status === 'sent' || trf.status === 'pending_receipt')) {
      const sourceCb = db.cashboxes.find((c) => c.id === trf.sourceCashboxId);
      const inTransitCb = db.cashboxes.find((c) => c.id === IN_TRANSIT_ACCOUNT_ID);
      inTransitCb.currentBalance = round2(Number(inTransitCb.currentBalance) - trf.inTransitAmount);
      sourceCb.currentBalance = round2(Number(sourceCb.currentBalance) + trf.inTransitAmount);
      pushJsonLedgerPair(db, {
        journalGroupId: generateServerId('JGRP'),
        debitCashbox: sourceCb,
        creditCashbox: inTransitCb,
        amount: trf.inTransitAmount,
        entryType: 'transfer_reject_reversal',
        affectsPnl: false,
        relatedDocType: 'treasury_transfer',
        relatedDocId: trf.id,
        relatedDocNumber: trf.transferNumber,
        representativeId: trf.sourceRepId,
        isReversal: true,
        description: `رد مبلغ تحويل مرفوض ${trf.transferNumber}: ${cleanReason}`,
        actor,
        entryDate: todayIso(),
        sourceKeyBase: `trf_reject_rev:${trf.id}`,
      });
    }
    trf.status = 'rejected';
    trf.inTransitAmount = 0;
    trf.rejectedByUserId = actor?.id || null;
    trf.rejectedByName = actorName;
    trf.rejectedAt = nowIso();
    trf.rejectionReason = cleanReason;
    trf.auditTrail = appendTrail(trf.auditTrail, actor, 'rejected', cleanReason);
    trf.version = Number(trf.version || 1) + 1;
    trf.updatedAt = nowIso();
    return trf;
  });
}

export async function cancelTreasuryTransfer(transferId, actor, reason = '') {
  // SPECIAL high-sensitivity permission: NO fallback! Admin or explicit true only.
  if (!hasGranularPermission(actor, 'canCancelFinancialTx')) {
    throw new AppError(403, 'إلغاء معاملة مالية مكتملة يتطلب صلاحية خاصة (canCancelFinancialTx)', 'FORBIDDEN');
  }
  const cleanReason = cleanStr(reason || 'إلغاء بقيد عكسي موثق', 500);
  const actorName = actor?.fullName || actor?.username || 'النظام';

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const tRes = await client.query(`SELECT * FROM treasury_transfers WHERE id = $1 FOR UPDATE`, [transferId]);
      if (!tRes.rows[0]) throw new AppError(404, 'التحويل غير موجود', 'NOT_FOUND');
      const trf = mapPgTransfer(tRes.rows[0]);
      if (trf.status === 'cancelled') return trf;

      if (round2(trf.inTransitAmount || 0) > 0 && (trf.status === 'sent' || trf.status === 'pending_receipt')) {
        const ids = [trf.sourceCashboxId, IN_TRANSIT_ACCOUNT_ID].sort();
        const map = new Map();
        for (const lid of ids) {
          const r = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [lid]);
          if (r.rows[0]) map.set(lid, mapPgCashbox(r.rows[0]));
        }
        const sourceCb = map.get(trf.sourceCashboxId);
        const inTransitCb = map.get(IN_TRANSIT_ACCOUNT_ID);
        if (sourceCb && inTransitCb) {
          inTransitCb.currentBalance = round2(inTransitCb.currentBalance - trf.inTransitAmount);
          sourceCb.currentBalance = round2(sourceCb.currentBalance + trf.inTransitAmount);
          await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [inTransitCb.currentBalance, inTransitCb.id]);
          await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [sourceCb.currentBalance, sourceCb.id]);
          await insertPgLedgerPair(client, {
            journalGroupId: generateServerId('JGRP'),
            debitCashbox: sourceCb,
            creditCashbox: inTransitCb,
            amount: trf.inTransitAmount,
            entryType: 'transfer_cancel_reversal',
            affectsPnl: false,
            relatedDocType: 'treasury_transfer',
            relatedDocId: trf.id,
            relatedDocNumber: trf.transferNumber,
            representativeId: trf.sourceRepId,
            isReversal: true,
            description: `قيد عكسي لإلغاء تحويل تاريخي قيد الاستلام ${trf.transferNumber}: ${cleanReason}`,
            actor,
            entryDate: todayIso(),
            sourceKeyBase: `trf_cancel_rev:${trf.id}`,
          });
        }
      } else if (trf.status === 'completed') {
        const ids = [trf.sourceCashboxId, trf.targetCashboxId].sort();
        const map = new Map();
        for (const lid of ids) {
          const r = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [lid]);
          if (r.rows[0]) map.set(lid, mapPgCashbox(r.rows[0]));
        }
        const sourceCb = map.get(trf.sourceCashboxId);
        const targetCb = map.get(trf.targetCashboxId);
        if (targetCb.currentBalance < trf.amount) {
          throw new AppError(
            400,
            `لا يمكن عكس التحويل لأن رصيد الحساب المستلم "${targetCb.name}" (${targetCb.currentBalance}) أقل من قيمة التحويل (${trf.amount})`,
            'INSUFFICIENT_FUNDS_FOR_REVERSAL'
          );
        }
        targetCb.currentBalance = round2(targetCb.currentBalance - trf.amount);
        sourceCb.currentBalance = round2(sourceCb.currentBalance + trf.amount);
        await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [targetCb.currentBalance, targetCb.id]);
        await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [sourceCb.currentBalance, sourceCb.id]);

        await insertPgLedgerPair(client, {
          journalGroupId: generateServerId('JGRP'),
          debitCashbox: sourceCb,
          creditCashbox: targetCb,
          amount: trf.amount,
          entryType: 'transfer_cancel_reversal',
          affectsPnl: false,
          relatedDocType: 'treasury_transfer',
          relatedDocId: trf.id,
          relatedDocNumber: trf.transferNumber,
          representativeId: trf.targetRepId || trf.sourceRepId,
          isReversal: true,
          description: `قيد عكسي لإلغاء تحويل مكتمل ${trf.transferNumber}: ${cleanReason}`,
          actor,
          entryDate: todayIso(),
          sourceKeyBase: `trf_cancel_rev:${trf.id}`,
        });

        // Reverse rep custody ledger effects via explicit reversal rows (never delete history!)
        if (trf.sourceRepId || sourceCb.representativeId) {
          const repId = trf.sourceRepId || sourceCb.representativeId;
          await insertPgCustodyLedger(client, {
            sourceKey: `custody_trf_rev_in:${trf.id}:${repId}`,
            representativeId: repId,
            representativeName: trf.sourceRepName || sourceCb.name,
            custodyCashboxId: sourceCb.id,
            entryType: 'reversal',
            direction: 'in',
            amount: trf.amount,
            balanceAfter: sourceCb.currentBalance,
            status: 'posted',
            affectsPnl: false,
            relatedTransferId: trf.id,
            relatedTransferNumber: trf.transferNumber,
            entryDate: todayIso(),
            notes: `قيد عكسي لإلغاء تحويل ${trf.transferNumber}: ${cleanReason}`,
            actor,
          });
        }
        if (trf.targetRepId || targetCb.representativeId) {
          const repId = trf.targetRepId || targetCb.representativeId;
          await insertPgCustodyLedger(client, {
            sourceKey: `custody_trf_rev_out:${trf.id}:${repId}`,
            representativeId: repId,
            representativeName: trf.targetRepName || targetCb.name,
            custodyCashboxId: targetCb.id,
            entryType: 'reversal',
            direction: 'out',
            amount: trf.amount,
            balanceAfter: targetCb.currentBalance,
            status: 'posted',
            affectsPnl: false,
            relatedTransferId: trf.id,
            relatedTransferNumber: trf.transferNumber,
            entryDate: todayIso(),
            notes: `قيد عكسي لإلغاء تحويل ${trf.transferNumber}: ${cleanReason}`,
            actor,
          });
        }
      }

      const trail = appendTrail(trf.auditTrail, actor, 'cancelled_reversed', cleanReason);
      const upd = await client.query(
        `UPDATE treasury_transfers SET
          status = 'cancelled', in_transit_amount = 0,
          cancelled_by_user_id = $1, cancelled_by_name = $2, cancelled_at = NOW(), cancel_reason = $3,
          audit_trail = $4::jsonb, version = version + 1, updated_at = NOW()
        WHERE id = $5 RETURNING *`,
        [actor?.id || null, actorName, cleanReason, JSON.stringify(trail), trf.id]
      );
      await recordAuditLog({
        client,
        userId: actor?.id,
        userName: actorName,
        action: 'treasury_transfer_cancelled_reversal',
        module: 'treasury',
        recordId: trf.id,
        oldValues: { status: trf.status, amount: trf.amount },
        newValues: { status: 'cancelled', reason: cleanReason },
        notes: `إلغاء تحويل ${trf.transferNumber} بقيد عكسي: ${cleanReason}`,
      });
      return mapPgTransfer(upd.rows[0]);
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    const trf = db.treasuryTransfers.find((t) => t.id === transferId);
    if (!trf) throw new AppError(404, 'التحويل غير موجود', 'NOT_FOUND');
    if (trf.status === 'cancelled') return trf;

    if (round2(trf.inTransitAmount || 0) > 0 && (trf.status === 'sent' || trf.status === 'pending_receipt')) {
      const sourceCb = db.cashboxes.find((c) => c.id === trf.sourceCashboxId);
      const inTransitCb = db.cashboxes.find((c) => c.id === IN_TRANSIT_ACCOUNT_ID);
      if (sourceCb && inTransitCb) {
        inTransitCb.currentBalance = round2(Number(inTransitCb.currentBalance) - trf.inTransitAmount);
        sourceCb.currentBalance = round2(Number(sourceCb.currentBalance) + trf.inTransitAmount);
        pushJsonLedgerPair(db, {
          journalGroupId: generateServerId('JGRP'),
          debitCashbox: sourceCb,
          creditCashbox: inTransitCb,
          amount: trf.inTransitAmount,
          entryType: 'transfer_cancel_reversal',
          affectsPnl: false,
          relatedDocType: 'treasury_transfer',
          relatedDocId: trf.id,
          relatedDocNumber: trf.transferNumber,
          representativeId: trf.sourceRepId,
          isReversal: true,
          description: `قيد عكسي لإلغاء تحويل تاريخي قيد الاستلام ${trf.transferNumber}: ${cleanReason}`,
          actor,
          entryDate: todayIso(),
          sourceKeyBase: `trf_cancel_rev:${trf.id}`,
        });
      }
    } else if (trf.status === 'completed') {
      const sourceCb = db.cashboxes.find((c) => c.id === trf.sourceCashboxId);
      const targetCb = db.cashboxes.find((c) => c.id === trf.targetCashboxId);
      if (round2(targetCb.currentBalance) < trf.amount) {
        throw new AppError(
          400,
          `لا يمكن عكس التحويل لأن رصيد الحساب المستلم "${targetCb.name}" (${round2(targetCb.currentBalance)}) أقل من قيمة التحويل (${trf.amount})`,
          'INSUFFICIENT_FUNDS_FOR_REVERSAL'
        );
      }
      targetCb.currentBalance = round2(Number(targetCb.currentBalance) - trf.amount);
      sourceCb.currentBalance = round2(Number(sourceCb.currentBalance) + trf.amount);
      pushJsonLedgerPair(db, {
        journalGroupId: generateServerId('JGRP'),
        debitCashbox: sourceCb,
        creditCashbox: targetCb,
        amount: trf.amount,
        entryType: 'transfer_cancel_reversal',
        affectsPnl: false,
        relatedDocType: 'treasury_transfer',
        relatedDocId: trf.id,
        relatedDocNumber: trf.transferNumber,
        representativeId: trf.targetRepId || trf.sourceRepId,
        isReversal: true,
        description: `قيد عكسي لإلغاء تحويل مكتمل ${trf.transferNumber}: ${cleanReason}`,
        actor,
        entryDate: todayIso(),
        sourceKeyBase: `trf_cancel_rev:${trf.id}`,
      });
      if (trf.sourceRepId || sourceCb.representativeId) {
        const repId = trf.sourceRepId || sourceCb.representativeId;
        pushJsonCustodyLedger(db, {
          sourceKey: `custody_trf_rev_in:${trf.id}:${repId}`,
          representativeId: repId,
          representativeName: trf.sourceRepName || sourceCb.name,
          custodyCashboxId: sourceCb.id,
          entryType: 'reversal',
          direction: 'in',
          amount: trf.amount,
          balanceAfter: sourceCb.currentBalance,
          status: 'posted',
          affectsPnl: false,
          relatedTransferId: trf.id,
          relatedTransferNumber: trf.transferNumber,
          entryDate: todayIso(),
          notes: `قيد عكسي لإلغاء تحويل ${trf.transferNumber}: ${cleanReason}`,
          actor,
        });
      }
      if (trf.targetRepId || targetCb.representativeId) {
        const repId = trf.targetRepId || targetCb.representativeId;
        pushJsonCustodyLedger(db, {
          sourceKey: `custody_trf_rev_out:${trf.id}:${repId}`,
          representativeId: repId,
          representativeName: trf.targetRepName || targetCb.name,
          custodyCashboxId: targetCb.id,
          entryType: 'reversal',
          direction: 'out',
          amount: trf.amount,
          balanceAfter: targetCb.currentBalance,
          status: 'posted',
          affectsPnl: false,
          relatedTransferId: trf.id,
          relatedTransferNumber: trf.transferNumber,
          entryDate: todayIso(),
          notes: `قيد عكسي لإلغاء تحويل ${trf.transferNumber}: ${cleanReason}`,
          actor,
        });
      }
    }

    trf.status = 'cancelled';
    trf.inTransitAmount = 0;
    trf.cancelledByUserId = actor?.id || null;
    trf.cancelledByName = actorName;
    trf.cancelledAt = nowIso();
    trf.cancelReason = cleanReason;
    trf.auditTrail = appendTrail(trf.auditTrail, actor, 'cancelled_reversed', cleanReason);
    trf.version = Number(trf.version || 1) + 1;
    trf.updatedAt = nowIso();
    return trf;
  });
}

// =========================================================================
// 3. Representative Financial Custody (Handover, Collection, Deposit, Expense, Settlement)
// =========================================================================

export async function recordCustodyHandover(input, actor, opts = {}) {
  if (!hasGranularPermission(actor, 'canDeliverCustody')) {
    throw new AppError(403, 'غير مصرح لك بتسليم عهدة مالية للمندوب', 'FORBIDDEN');
  }
  return createTreasuryTransfer(
    {
      ...input,
      transferType: 'custody_handover',
      sendNow: true,
      confirmImmediately: input.confirmImmediately !== false && hasGranularPermission(actor, 'canConfirmTreasuryReceipt'),
    },
    actor,
    opts
  );
}

export async function recordCustodyDeposit(input, actor, opts = {}) {
  const canDeposit =
    hasGranularPermission(actor, 'canReceiveCustody') ||
    actor?.role === 'representative';
  if (!canDeposit) {
    throw new AppError(403, 'غير مصرح لك بتسجيل توريد عهدة إلى الخزينة', 'FORBIDDEN');
  }
  return createTreasuryTransfer(
    {
      ...input,
      transferType: 'custody_return',
      sendNow: true,
      confirmImmediately: Boolean(input.confirmImmediately) && hasGranularPermission(actor, 'canConfirmTreasuryReceipt'),
    },
    actor,
    opts
  );
}

export async function recordCustodyCustomerCollection(input, actor, { idempotencyKey = null } = {}) {
  const allowed =
    hasGranularPermission(actor, 'canRecordCustomerCollection') ||
    hasGranularPermission(actor, 'canRecordRepCollection') ||
    hasGranularPermission(actor, 'canReceiveCustody') ||
    actor?.role === 'representative';
  if (!allowed) {
    throw new AppError(403, 'غير مصرح لك بتسجيل تحصيل عميل بعهدة المندوب', 'FORBIDDEN');
  }

  const amount = posAmount(input.amount, 'مبلغ التحصيل');
  const customerId = cleanStr(input.customerId, 64);
  if (!customerId) throw new AppError(400, 'يجب اختيار العميل', 'VALIDATION_ERROR');
  const invoiceId = null; // Standalone customer collections are never allocated to an invoice.
  const entryDate = cleanStr(input.collectionDate || input.entryDate || todayIso(), 16);
  const clientUuid = cleanStr(input.clientUuid, 128) || null;
  const rawIdem = cleanStr(idempotencyKey || input.idempotencyKey || clientUuid, 128) || null;
  const scopedIdem = buildScopedIdemKey('POST:/api/treasury/custody/collections', actor, rawIdem);
  const notes = cleanStr(input.notes, 1000);
  const paymentMethod = ['cash', 'bank', 'cheque'].includes(input.paymentMethod) ? input.paymentMethod : 'cash';
  const requestedRelatedDocType = cleanStr(input.relatedDocType, 64);
  const requestedRelatedDocId = cleanStr(input.relatedDocId, 64);
  const requestedRelatedDocNumber = cleanStr(input.relatedDocNumber, 64);
  const actorName = actor?.fullName || actor?.username || 'النظام';

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      if (scopedIdem) {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup) return dup;
      }
      const repProfile = await resolveRepProfilePg(client, actor);
      const representativeId = actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes')
        ? repProfile?.id
        : cleanStr(input.representativeId, 64) || repProfile?.id;
      if (!representativeId) throw new AppError(400, 'يجب تحديد المندوب', 'VALIDATION_ERROR');
      if (clientUuid) {
        const dup = await client.query(
          `SELECT * FROM rep_custody_ledger WHERE client_uuid = $1 LIMIT 1`,
          [clientUuid]
        );
        if (dup.rows[0]) {
          const duplicateEntry = mapPgCustodyEntry(dup.rows[0]);
          if (
            String(dup.rows[0].representative_id) !== String(representativeId) ||
            duplicateEntry.entryType !== 'collection_in' ||
            String(duplicateEntry.relatedCustomerId || '') !== customerId ||
            round2(Number(duplicateEntry.amount || 0)) !== amount
          ) {
            throw new AppError(409, 'معرّف العملية مستخدم بالفعل ببيانات تحصيل مختلفة', 'CLIENT_UUID_CONFLICT');
          }
          const [customerBalanceRes, custodyBalanceRes] = await Promise.all([
            client.query('SELECT current_balance FROM customers WHERE id = $1', [duplicateEntry.relatedCustomerId]),
            client.query('SELECT current_balance FROM cashboxes WHERE id = $1', [duplicateEntry.custodyCashboxId]),
          ]);
          return {
            duplicated: true,
            entry: duplicateEntry,
            customerBalanceAfter: Number(customerBalanceRes.rows[0]?.current_balance || 0),
            custodyBalanceAfter: Number(custodyBalanceRes.rows[0]?.current_balance || 0),
            affectsPnl: false,
          };
        }
      }

      const repCb = await ensureRepCustodyCashboxPg(client, representativeId);
      const cbRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [repCb.id]);
      const lockedCb = mapPgCashbox(cbRes.rows[0]);

      const custRes = await client.query(`SELECT id, name, current_balance FROM customers WHERE id = $1 FOR UPDATE`, [customerId]);
      const customer = custRes.rows[0];
      if (!customer) throw new AppError(404, 'العميل غير موجود', 'NOT_FOUND');

      // Standalone receipt: never read, validate, link, or mutate an invoice.
      const linkedRepTransfer = await resolveOptionalRepTransferPg(client, input.linkedRepTransferId, input.linkedRepTransferNumber);
      const linkedRepTransferId = linkedRepTransfer.id || null;
      const linkedRepTransferNumber = linkedRepTransfer.requestNumber || '';
      const sourceDocType = 'rep_custody_collection';
      const sourceDocId = null;
      const sourceDocNumber = '';

      // Reduce customer receivable debt (NOT new revenue!)
      const newCustBalance = round2(Number(customer.current_balance || 0) - amount);
      await client.query(`UPDATE customers SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [newCustBalance, customer.id]);

      // Increase rep custody cash balance
      lockedCb.currentBalance = round2(lockedCb.currentBalance + amount);
      await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [lockedCb.currentBalance, lockedCb.id]);

      const sourceKey = clientUuid ? `custody_col:${clientUuid}` : `custody_col:${generateServerId('SRC')}`;
      const repRes = await client.query(`SELECT name FROM representatives WHERE id = $1 LIMIT 1`, [representativeId]);
      const repName = repRes.rows[0]?.name || lockedCb.name;

      const entry = await insertPgCustodyLedger(client, {
        sourceKey,
        clientUuid,
        representativeId,
        representativeName: repName,
        custodyCashboxId: lockedCb.id,
        entryType: 'collection_in',
        direction: 'in',
        amount,
        paymentMethod,
        balanceAfter: lockedCb.currentBalance,
        status: 'posted',
        affectsPnl: false, // STRICT: collection is NOT new revenue!
        relatedInvoiceId: null,
        relatedInvoiceNumber: '',
        relatedDocType: sourceDocType,
        relatedDocId: sourceDocId,
        relatedDocNumber: sourceDocNumber,
        relatedCustomerId: customer.id,
        relatedCustomerName: customer.name,
        linkedRepTransferId,
        linkedRepTransferNumber,
        entryDate,
        notes: notes || `تحصيل نقدي من العميل ${customer.name}`,
        actor,
      });
      if (!entry) throw new AppError(409, 'تعذر تسجيل قيد العهدة بسبب تعارض مفتاح الحركة', 'CUSTODY_LEDGER_CONFLICT');
      const resolvedSourceDocId = sourceDocId || entry.id;
      const resolvedSourceDocNumber = sourceDocNumber || entry.entryNumber;
      entry.relatedDocType = sourceDocType;
      entry.relatedDocId = resolvedSourceDocId;
      entry.relatedDocNumber = resolvedSourceDocNumber;

      const journalEntryId = await insertPgSingleLedgerEntry(client, {
        journalGroupId: generateServerId('JGRP'),
        sourceKey: `${sourceKey}:jrn`,
        cashbox: lockedCb,
        debit: amount,
        credit: 0,
        entryType: 'customer_collection',
        affectsPnl: false,
        relatedDocType: sourceDocType,
        relatedDocId: resolvedSourceDocId,
        relatedDocNumber: resolvedSourceDocNumber,
        representativeId,
        description: `تحصيل عميل ${customer.name} بعهدة ${repName}`,
        actor,
        entryDate,
      });
      if (!journalEntryId) throw new AppError(409, 'قيد اليومية موجود مسبقاً دون اكتمال حركة التحصيل', 'CUSTODY_JOURNAL_CONFLICT');

      const ftxId = generateServerId('FTX');
      const ftxNo = entry.entryNumber;
      await client.query(
        `INSERT INTO financial_transactions (
          id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after,
          category, payment_method, related_entity_type, related_entity_id, related_entity_name,
          related_doc_type, related_doc_id, related_doc_number, description, created_by, created_by_user_id,
          linked_rep_transfer_id, linked_rep_transfer_number
        ) VALUES ($1,$2,$3,'receipt',$4,$5,$6,$7,'تحصيل عميل بعهدة مندوب',$8,'customer',$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
        [
          ftxId, ftxNo, entryDate, amount, lockedCb.id, lockedCb.name, lockedCb.currentBalance,
          paymentMethod, customer.id, customer.name, sourceDocType, resolvedSourceDocId, resolvedSourceDocNumber,
          `تحصيل ${entry.entryNumber} من ${customer.name} بعهدة ${repName}`, actorName, actor?.id || null,
          linkedRepTransferId, linkedRepTransferNumber,
        ]
      );

      await recordAuditLog({
        client,
        userId: actor?.id,
        userName: actorName,
        action: 'rep_custody_collection_recorded',
        module: 'treasury',
        recordId: entry.id,
        newValues: { representativeId, customerId: customer.id, amount, newCustBalance, custodyBalance: lockedCb.currentBalance, affectsPnl: false },
        notes: `تحصيل ${amount} من ${customer.name} لعهدة المندوب ${repName}`,
      });

      const result = { entry, customerBalanceAfter: newCustBalance, custodyBalanceAfter: lockedCb.currentBalance, affectsPnl: false };
      if (scopedIdem) await savePgIdempotency(client, scopedIdem, actor, 'POST:/api/treasury/custody/collections', result);
      return result;
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    if (scopedIdem) {
      const dup = findJsonIdempotency(scopedIdem);
      if (dup) return dup;
    }
    const repProfileId = resolveRepIdForActor(actor, db.representatives);
    const representativeId = actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes')
      ? repProfileId
      : cleanStr(input.representativeId, 64) || repProfileId;
    if (!representativeId) throw new AppError(400, 'يجب تحديد المندوب', 'VALIDATION_ERROR');
    if (clientUuid) {
      const dup = db.repCustodyLedger.find((e) => e.clientUuid === clientUuid);
      if (dup) {
        if (
          String(dup.representativeId) !== String(representativeId) ||
          dup.entryType !== 'collection_in' ||
          String(dup.relatedCustomerId || '') !== customerId ||
          round2(Number(dup.amount || 0)) !== amount
        ) {
          throw new AppError(409, 'معرّف العملية مستخدم بالفعل ببيانات تحصيل مختلفة', 'CLIENT_UUID_CONFLICT');
        }
        const duplicateCustomer = db.customers.find((item) => item.id === dup.relatedCustomerId);
        const duplicateCashbox = db.cashboxes.find((item) => item.id === dup.custodyCashboxId);
        return {
          duplicated: true,
          entry: dup,
          customerBalanceAfter: Number(duplicateCustomer?.currentBalance || 0),
          custodyBalanceAfter: Number(duplicateCashbox?.currentBalance || 0),
          affectsPnl: false,
        };
      }
    }
    const repCb = ensureRepCustodyCashboxJson(db, representativeId);
    const customer = db.customers.find((c) => c.id === customerId);
    if (!customer) throw new AppError(404, 'العميل غير موجود', 'NOT_FOUND');

    // Standalone receipt: never read, validate, link, or mutate an invoice.
    const linkedRepTransfer = resolveOptionalRepTransferJson(db, input.linkedRepTransferId, input.linkedRepTransferNumber);
    const linkedRepTransferId = linkedRepTransfer.id || null;
    const linkedRepTransferNumber = linkedRepTransfer.requestNumber || '';
    const sourceDocType = 'rep_custody_collection';
    const sourceDocId = null;
    const sourceDocNumber = '';

    customer.currentBalance = round2(Number(customer.currentBalance || 0) - amount);
    repCb.currentBalance = round2(Number(repCb.currentBalance || 0) + amount);
    const repName = db.representatives.find((r) => r.id === representativeId)?.name || repCb.name;
    const sourceKey = clientUuid ? `custody_col:${clientUuid}` : `custody_col:${generateServerId('SRC')}`;
    const entry = pushJsonCustodyLedger(db, {
      sourceKey,
      clientUuid,
      representativeId,
      representativeName: repName,
      custodyCashboxId: repCb.id,
      entryType: 'collection_in',
      direction: 'in',
      amount,
      paymentMethod,
      balanceAfter: repCb.currentBalance,
      status: 'posted',
      affectsPnl: false,
      relatedInvoiceId: null,
      relatedInvoiceNumber: '',
      relatedDocType: sourceDocType,
      relatedDocId: sourceDocId,
      relatedDocNumber: sourceDocNumber,
      relatedCustomerId: customer.id,
      relatedCustomerName: customer.name,
      linkedRepTransferId,
      linkedRepTransferNumber,
      entryDate,
      notes: notes || `تحصيل نقدي من العميل ${customer.name}`,
      actor,
    });
    if (!entry) throw new AppError(409, 'تعذر تسجيل قيد العهدة بسبب تعارض مفتاح الحركة', 'CUSTODY_LEDGER_CONFLICT');
    const resolvedSourceDocId = sourceDocId || entry.id;
    const resolvedSourceDocNumber = sourceDocNumber || entry.entryNumber;
    entry.relatedDocType = sourceDocType;
    entry.relatedDocId = resolvedSourceDocId;
    entry.relatedDocNumber = resolvedSourceDocNumber;

    const journalEntry = pushJsonSingleLedgerEntry(db, {
      journalGroupId: generateServerId('JGRP'),
      sourceKey: `${sourceKey}:jrn`,
      cashbox: repCb,
      debit: amount,
      credit: 0,
      entryType: 'customer_collection',
      affectsPnl: false,
      relatedDocType: sourceDocType,
      relatedDocId: resolvedSourceDocId,
      relatedDocNumber: resolvedSourceDocNumber,
      representativeId,
      description: `تحصيل عميل ${customer.name} بعهدة ${repName}`,
      actor,
      entryDate,
    });
    if (!journalEntry) throw new AppError(409, 'قيد اليومية موجود مسبقاً دون اكتمال حركة التحصيل', 'CUSTODY_JOURNAL_CONFLICT');
    db.financialTransactions.push({
      id: generateServerId('FTX'),
      transactionNumber: formatYearDocNo('FTX', nextJsonSeq(db, 'finTxNo')),
      date: entryDate,
      type: 'receipt',
      category: 'تحصيل عميل بعهدة مندوب',
      amount,
      cashboxId: repCb.id,
      cashboxName: repCb.name,
      customerId: customer.id,
      customerName: customer.name,
      relatedEntityType: 'customer',
      relatedEntityId: customer.id,
      relatedEntityName: customer.name,
      partyId: customer.id,
      partyName: customer.name,
      paymentMethod,
      referenceId: entry.id,
      referenceType: 'rep_custody_collection',
      relatedDocType: sourceDocType,
      relatedDocId: resolvedSourceDocId,
      relatedDocNumber: resolvedSourceDocNumber,
      linkedRepTransferId,
      linkedRepTransferNumber,
      description: `تحصيل ${entry.entryNumber} من ${customer.name} بعهدة ${repName}`,
      createdBy: actorName,
      createdAt: nowIso(),
    });
    const result = { entry, customerBalanceAfter: customer.currentBalance, custodyBalanceAfter: repCb.currentBalance, affectsPnl: false };
    if (scopedIdem) saveJsonIdempotency(scopedIdem, result);
    return result;
  });
}

// ---------- Custody Expenses (pending -> approved/rejected) ----------

export async function listCustodyExpenses(actor, { representativeId, status } = {}) {
  assertCanViewRepCustodyRecords(actor);
  if (await isPgMode()) {
    const pool = getPool();
    const repRes = actor?.id
      ? await pool.query(`SELECT id FROM representatives WHERE user_id = $1 LIMIT 1`, [actor.id])
      : { rows: [] };
    const repProfileId = repRes.rows[0]?.id || null;
    const params = [];
    const wheres = [];
    if (actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes')) {
      if (!repProfileId) return [];
      params.push(repProfileId);
      wheres.push(`representative_id = $${params.length}`);
    } else if (representativeId) {
      params.push(representativeId);
      wheres.push(`representative_id = $${params.length}`);
    }
    if (status) {
      params.push(status);
      wheres.push(`status = $${params.length}`);
    }
    const whereSql = wheres.length ? `WHERE ${wheres.join(' AND ')}` : '';
    const res = await pool.query(`SELECT * FROM rep_custody_expenses ${whereSql} ORDER BY created_at DESC LIMIT 300`, params);
    return res.rows.map(mapPgCustodyExpense);
  }
  const db = readJsonDatabase();
  ensureJsonTreasuryState(db);
  const repProfileId = resolveRepIdForActor(actor, db.representatives);
  let rows = [...db.repCustodyExpenses].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes')) {
    if (!repProfileId) return [];
    rows = rows.filter((e) => e.representativeId === repProfileId);
  } else if (representativeId) {
    rows = rows.filter((e) => e.representativeId === representativeId);
  }
  if (status) rows = rows.filter((e) => e.status === status);
  return rows;
}

export async function createCustodyExpense(input, actor, { idempotencyKey = null } = {}) {
  const allowed =
    actor?.role === 'representative' ||
    hasGranularPermission(actor, 'canAddExpense') ||
    hasGranularPermission(actor, 'canDeliverCustody') ||
    hasGranularPermission(actor, 'canApproveCustodyExpense');
  if (!allowed) throw new AppError(403, 'غير مصرح لك بتسجيل مصروف من العهدة', 'FORBIDDEN');

  const amount = posAmount(input.amount, 'مبلغ المصروف');
  const category = cleanStr(input.category || 'مصروف ميداني', 120);
  const description = cleanStr(input.description, 1000);
  const expenseDate = cleanStr(input.expenseDate || todayIso(), 16);
  const clientUuid = cleanStr(input.clientUuid, 128) || null;
  const rawIdem = cleanStr(idempotencyKey || input.idempotencyKey || clientUuid, 128) || null;
  const scopedIdem = buildScopedIdemKey('POST:/api/treasury/custody/expenses', actor, rawIdem);
  const attachmentName = cleanStr(input.attachmentName, 200);
  const attachmentDataRef = cleanStr(input.attachmentDataRef, 2000);
  const actorName = actor?.fullName || actor?.username || 'النظام';

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      if (scopedIdem) {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup) return dup;
      }
      const repProfile = await resolveRepProfilePg(client, actor);
      const representativeId = actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes')
        ? repProfile?.id
        : cleanStr(input.representativeId, 64) || repProfile?.id;
      if (!representativeId) throw new AppError(400, 'يجب تحديد المندوب', 'VALIDATION_ERROR');
      const repCb = await ensureRepCustodyCashboxPg(client, representativeId);
      const repRes = await client.query(`SELECT name FROM representatives WHERE id = $1 LIMIT 1`, [representativeId]);
      const repTrLink = await resolveOptionalRepTransferPg(client, input.linkedRepTransferId, input.linkedRepTransferNumber);
      const id = generateServerId('CEXP');
      const expNo = formatYearDocNo('CEX', await nextPgSeq(client, 'seq_custody_expense_no'));
      const ins = await client.query(
        `INSERT INTO rep_custody_expenses (
          id, expense_number, client_uuid, idempotency_key, representative_id, representative_name,
          custody_cashbox_id, category, amount, expense_date, description, attachment_name, attachment_data_ref,
          status, requested_by_user_id, requested_by_name, linked_rep_transfer_id, linked_rep_transfer_number,
          related_doc_type, related_doc_id, related_doc_number
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'pending',$14,$15,$16,$17,$18,$19,$20) RETURNING *`,
        [
          id, expNo, clientUuid, rawIdem, representativeId, repRes.rows[0]?.name || '',
          repCb.id, category, amount, expenseDate, description, attachmentName, attachmentDataRef,
          actor?.id || null, actorName, repTrLink.id, repTrLink.requestNumber,
          cleanStr(input.relatedDocType, 48), cleanStr(input.relatedDocId, 64), cleanStr(input.relatedDocNumber, 64),
        ]
      );
      const result = mapPgCustodyExpense(ins.rows[0]);
      if (scopedIdem) await savePgIdempotency(client, scopedIdem, actor, 'POST:/api/treasury/custody/expenses', result);
      return result;
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    if (scopedIdem) {
      const dup = findJsonIdempotency(scopedIdem);
      if (dup) return dup;
    }
    const repProfileId = resolveRepIdForActor(actor, db.representatives);
    const representativeId = actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes')
      ? repProfileId
      : cleanStr(input.representativeId, 64) || repProfileId;
    if (!representativeId) throw new AppError(400, 'يجب تحديد المندوب', 'VALIDATION_ERROR');
    const repCb = ensureRepCustodyCashboxJson(db, representativeId);
    const repName = db.representatives.find((r) => r.id === representativeId)?.name || '';
    const repTrLink = resolveOptionalRepTransferJson(db, input.linkedRepTransferId, input.linkedRepTransferNumber);
    const ts = nowIso();
    const record = {
      id: generateServerId('CEXP'),
      expenseNumber: formatYearDocNo('CEX', nextJsonSeq(db, 'custodyExpenseNo')),
      clientUuid,
      representativeId,
      representativeName: repName,
      custodyCashboxId: repCb.id,
      category,
      amount,
      expenseDate,
      description,
      attachmentName,
      attachmentDataRef,
      status: 'pending',
      linkedExpenseIncomeId: null,
      relatedDocType: cleanStr(input.relatedDocType, 48),
      relatedDocId: cleanStr(input.relatedDocId, 64),
      relatedDocNumber: cleanStr(input.relatedDocNumber, 64),
      linkedRepTransferId: repTrLink.id,
      linkedRepTransferNumber: repTrLink.requestNumber,
      requestedByUserId: actor?.id || null,
      requestedByName: actorName,
      reviewedByUserId: null,
      reviewedByName: '',
      reviewedAt: null,
      rejectionReason: '',
      createdAt: ts,
      updatedAt: ts,
    };
    db.repCustodyExpenses.push(record);
    if (scopedIdem) saveJsonIdempotency(scopedIdem, record);
    return record;
  });
}

export async function approveCustodyExpense(expenseId, actor) {
  if (!hasGranularPermission(actor, 'canApproveCustodyExpense')) {
    throw new AppError(403, 'غير مصرح لك باعتماد مصروفات العهدة', 'FORBIDDEN');
  }
  const actorName = actor?.fullName || actor?.username || 'النظام';

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const eRes = await client.query(`SELECT * FROM rep_custody_expenses WHERE id = $1 FOR UPDATE`, [expenseId]);
      if (!eRes.rows[0]) throw new AppError(404, 'المصروف غير موجود', 'NOT_FOUND');
      const exp = mapPgCustodyExpense(eRes.rows[0]);
      if (exp.status === 'approved') return exp;
      if (exp.status !== 'pending') throw new AppError(400, 'لا يمكن اعتماد مصروف غير معلق', 'INVALID_STATE');

      const cbRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [exp.custodyCashboxId]);
      const repCb = mapPgCashbox(cbRes.rows[0]);
      if (!repCb) throw new AppError(404, 'خزينة العهدة غير موجودة', 'NOT_FOUND');
      if (repCb.isArchived || (repCb.status || 'active') !== 'active' || repCb.subtype === 'in_transit') {
        throw new AppError(409, 'خزينة العهدة موقوفة أو مؤرشفة ولا يمكن الصرف منها', 'CUSTODY_CASHBOX_NOT_AVAILABLE');
      }
      if (repCb.currentBalance < exp.amount) {
        throw new AppError(400, `رصيد العهدة غير كافٍ. المتاح: ${repCb.currentBalance}، المصروف: ${exp.amount}`, 'INSUFFICIENT_FUNDS');
      }

      repCb.currentBalance = round2(repCb.currentBalance - exp.amount);
      await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [repCb.currentBalance, repCb.id]);

      // Write EXACTLY ONE row in expenses_incomes
      const expIncId = generateServerId('EXP');
      const expIncNo = formatYearDocNo('EXP', await nextPgSeq(client, 'seq_cash_op_no'));
      await client.query(
        `INSERT INTO expenses_incomes (id, voucher_number, type, category, amount, date, cashbox_id, cashbox_name, payment_method, notes, created_by, created_by_user_id, linked_rep_transfer_id, linked_rep_transfer_number, related_doc_type, related_doc_id, related_doc_number)
         VALUES ($1,$2,'expense',$3,$4,$5,$6,$7,'cash',$8,$9,$10,$11,$12,$13,$14,$15)`,
        [expIncId, expIncNo, exp.category, exp.amount, exp.expenseDate, repCb.id, repCb.name, `${exp.expenseNumber}: ${exp.description || exp.category}`, actorName, actor?.id || null, exp.linkedRepTransferId || null, exp.linkedRepTransferNumber || '', exp.relatedDocType || 'rep_custody_expense', exp.relatedDocId || exp.id, exp.relatedDocNumber || exp.expenseNumber]
      );

      const custodyEntry = await insertPgCustodyLedger(client, {
        sourceKey: `custody_exp:${exp.id}`,
        representativeId: exp.representativeId,
        representativeName: exp.representativeName,
        custodyCashboxId: repCb.id,
        entryType: 'expense_out',
        direction: 'out',
        amount: exp.amount,
        balanceAfter: repCb.currentBalance,
        status: 'posted',
        affectsPnl: true,
        relatedExpenseId: exp.id,
         relatedDocType: exp.relatedDocType || 'rep_custody_expense',
         relatedDocId: exp.relatedDocId || exp.id,
         relatedDocNumber: exp.relatedDocNumber || exp.expenseNumber,
        linkedRepTransferId: exp.linkedRepTransferId || null,
        linkedRepTransferNumber: exp.linkedRepTransferNumber || '',
        entryDate: exp.expenseDate,
        notes: `${exp.expenseNumber}: ${exp.description || exp.category}`,
        actor,
      });
      if (!custodyEntry) throw new AppError(409, 'قيد مصروف العهدة موجود مسبقاً دون اكتمال الاعتماد', 'CUSTODY_LEDGER_CONFLICT');

      const journalEntryId = await insertPgSingleLedgerEntry(client, {
        journalGroupId: generateServerId('JGRP'),
        sourceKey: `custody_exp_jrn:${exp.id}`,
        cashbox: repCb,
        debit: 0,
        credit: exp.amount,
        entryType: 'custody_expense',
        affectsPnl: true,
        relatedDocType: exp.relatedDocType || 'rep_custody_expense',
        relatedDocId: exp.relatedDocId || exp.id,
        relatedDocNumber: exp.relatedDocNumber || exp.expenseNumber,
        representativeId: exp.representativeId,
        description: `مصروف عهدة معتمد ${exp.expenseNumber} - ${exp.category}`,
        actor,
        entryDate: exp.expenseDate,
      });
      if (!journalEntryId) throw new AppError(409, 'قيد يومية المصروف موجود مسبقاً دون اكتمال الاعتماد', 'CUSTODY_JOURNAL_CONFLICT');

      const ftxId = generateServerId('FTX');
      const ftxNo = formatYearDocNo('FTX', await nextPgSeq(client, 'seq_fin_tx_no'));
      await client.query(
        `INSERT INTO financial_transactions (
          id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after,
          category, related_doc_type, related_doc_id, related_doc_number, description, created_by, created_by_user_id,
          linked_rep_transfer_id, linked_rep_transfer_number
        ) VALUES ($1,$2,$3,'expense',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [ftxId, ftxNo, exp.expenseDate, exp.amount, repCb.id, repCb.name, repCb.currentBalance, exp.category, exp.relatedDocType || 'rep_custody_expense', exp.relatedDocId || exp.id, exp.relatedDocNumber || exp.expenseNumber, `مصروف عهدة معتمد ${exp.expenseNumber}`, actorName, actor?.id || null, exp.linkedRepTransferId || null, exp.linkedRepTransferNumber || '']
      );

      const upd = await client.query(
        `UPDATE rep_custody_expenses SET status = 'approved', linked_expense_income_id = $1, reviewed_by_user_id = $2, reviewed_by_name = $3, reviewed_at = NOW(), updated_at = NOW() WHERE id = $4 RETURNING *`,
        [expIncId, actor?.id || null, actorName, exp.id]
      );
      await recordAuditLog({
        client,
        userId: actor?.id,
        userName: actorName,
        action: 'rep_custody_expense_approved',
        module: 'treasury',
        recordId: exp.id,
        newValues: { expenseNumber: exp.expenseNumber, amount: exp.amount, linkedExpenseIncomeId: expIncId },
        notes: `اعتماد مصروف عهدة ${exp.expenseNumber}`,
      });
      return mapPgCustodyExpense(upd.rows[0]);
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    const exp = db.repCustodyExpenses.find((e) => e.id === expenseId);
    if (!exp) throw new AppError(404, 'المصروف غير موجود', 'NOT_FOUND');
    if (exp.status === 'approved') return exp;
    if (exp.status !== 'pending') throw new AppError(400, 'لا يمكن اعتماد مصروف غير معلق', 'INVALID_STATE');
    const repCb = db.cashboxes.find((c) => c.id === exp.custodyCashboxId);
    if (!repCb) throw new AppError(404, 'خزينة العهدة غير موجودة', 'NOT_FOUND');
    if (repCb.isArchived || (repCb.status || 'active') !== 'active' || repCb.subtype === 'in_transit') {
      throw new AppError(409, 'خزينة العهدة موقوفة أو مؤرشفة ولا يمكن الصرف منها', 'CUSTODY_CASHBOX_NOT_AVAILABLE');
    }
    if (round2(repCb.currentBalance) < exp.amount) {
      throw new AppError(400, `رصيد العهدة غير كافٍ. المتاح: ${round2(repCb.currentBalance || 0)}، المصروف: ${exp.amount}`, 'INSUFFICIENT_FUNDS');
    }
    repCb.currentBalance = round2(Number(repCb.currentBalance) - exp.amount);
    const expIncId = generateServerId('EXP');
    db.expenseIncomes.push({
      id: expIncId,
      recordNumber: formatYearDocNo('EXP', nextJsonSeq(db, 'expenseNo')),
      type: 'expense',
      date: exp.expenseDate,
      category: exp.category,
      amount: exp.amount,
      cashboxId: repCb.id,
      cashboxName: repCb.name,
      description: `${exp.expenseNumber}: ${exp.description || exp.category}`,
      linkedRepTransferId: exp.linkedRepTransferId || null,
      linkedRepTransferNumber: exp.linkedRepTransferNumber || '',
      relatedDocType: exp.relatedDocType || 'rep_custody_expense',
      relatedDocId: exp.relatedDocId || exp.id,
      relatedDocNumber: exp.relatedDocNumber || exp.expenseNumber,
      createdBy: actorName,
      createdAt: nowIso(),
    });
    const custodyEntry = pushJsonCustodyLedger(db, {
      sourceKey: `custody_exp:${exp.id}`,
      representativeId: exp.representativeId,
      representativeName: exp.representativeName,
      custodyCashboxId: repCb.id,
      entryType: 'expense_out',
      direction: 'out',
      amount: exp.amount,
      balanceAfter: repCb.currentBalance,
      status: 'posted',
      affectsPnl: true,
      relatedExpenseId: exp.id,
         relatedDocType: exp.relatedDocType || 'rep_custody_expense',
         relatedDocId: exp.relatedDocId || exp.id,
         relatedDocNumber: exp.relatedDocNumber || exp.expenseNumber,
      linkedRepTransferId: exp.linkedRepTransferId || null,
      linkedRepTransferNumber: exp.linkedRepTransferNumber || '',
      entryDate: exp.expenseDate,
      notes: `${exp.expenseNumber}: ${exp.description || exp.category}`,
      actor,
    });
    if (!custodyEntry) throw new AppError(409, 'قيد مصروف العهدة موجود مسبقاً دون اكتمال الاعتماد', 'CUSTODY_LEDGER_CONFLICT');
    const journalEntry = pushJsonSingleLedgerEntry(db, {
      journalGroupId: generateServerId('JGRP'),
      sourceKey: `custody_exp_jrn:${exp.id}`,
      cashbox: repCb,
      debit: 0,
      credit: exp.amount,
      entryType: 'custody_expense',
      affectsPnl: true,
      relatedDocType: exp.relatedDocType || 'rep_custody_expense',
      relatedDocId: exp.relatedDocId || exp.id,
      relatedDocNumber: exp.relatedDocNumber || exp.expenseNumber,
      representativeId: exp.representativeId,
      description: `مصروف عهدة معتمد ${exp.expenseNumber} - ${exp.category}`,
      actor,
      entryDate: exp.expenseDate,
    });
    if (!journalEntry) throw new AppError(409, 'قيد يومية المصروف موجود مسبقاً دون اكتمال الاعتماد', 'CUSTODY_JOURNAL_CONFLICT');
    db.financialTransactions.push({
      id: generateServerId('FTX'),
      transactionNumber: formatYearDocNo('FTX', nextJsonSeq(db, 'finTxNo')),
      date: exp.expenseDate,
      type: 'expense',
      category: exp.category,
      amount: exp.amount,
      cashboxId: repCb.id,
      cashboxName: repCb.name,
      paymentMethod: 'cash',
      referenceId: exp.id,
      referenceType: 'rep_custody_expense',
      relatedDocType: exp.relatedDocType || 'rep_custody_expense',
      relatedDocId: exp.relatedDocId || exp.id,
      relatedDocNumber: exp.relatedDocNumber || exp.expenseNumber,
      description: `مصروف عهدة معتمد ${exp.expenseNumber}`,
      createdBy: actorName,
      createdAt: nowIso(),
    });
    exp.status = 'approved';
    exp.linkedExpenseIncomeId = expIncId;
    exp.reviewedByUserId = actor?.id || null;
    exp.reviewedByName = actorName;
    exp.reviewedAt = nowIso();
    exp.updatedAt = nowIso();
    return exp;
  });
}

export async function rejectCustodyExpense(expenseId, actor, reason = '') {
  if (!hasGranularPermission(actor, 'canApproveCustodyExpense')) {
    throw new AppError(403, 'غير مصرح لك برفض مصروفات العهدة', 'FORBIDDEN');
  }
  const cleanReason = cleanStr(reason || 'مرفوض', 500);
  const actorName = actor?.fullName || actor?.username || 'النظام';
  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const eRes = await client.query(`SELECT * FROM rep_custody_expenses WHERE id = $1 FOR UPDATE`, [expenseId]);
      if (!eRes.rows[0]) throw new AppError(404, 'المصروف غير موجود', 'NOT_FOUND');
      const exp = mapPgCustodyExpense(eRes.rows[0]);
      if (exp.status !== 'pending') throw new AppError(400, 'يمكن رفض المصروفات المعلقة فقط', 'INVALID_STATE');
      const upd = await client.query(
        `UPDATE rep_custody_expenses SET status = 'rejected', rejection_reason = $1, reviewed_by_user_id = $2, reviewed_by_name = $3, reviewed_at = NOW(), updated_at = NOW() WHERE id = $4 RETURNING *`,
        [cleanReason, actor?.id || null, actorName, exp.id]
      );
      return mapPgCustodyExpense(upd.rows[0]);
    });
  }
  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    const exp = db.repCustodyExpenses.find((e) => e.id === expenseId);
    if (!exp) throw new AppError(404, 'المصروف غير موجود', 'NOT_FOUND');
    if (exp.status !== 'pending') throw new AppError(400, 'يمكن رفض المصروفات المعلقة فقط', 'INVALID_STATE');
    exp.status = 'rejected';
    exp.rejectionReason = cleanReason;
    exp.reviewedByUserId = actor?.id || null;
    exp.reviewedByName = actorName;
    exp.reviewedAt = nowIso();
    exp.updatedAt = nowIso();
    return exp;
  });
}

// ---------- Custody Settlements & Returns ----------

export async function listCustodySettlements(actor, { representativeId, status } = {}) {
  assertCanViewRepCustodyRecords(actor);
  if (await isPgMode()) {
    const pool = getPool();
    const repRes = actor?.id
      ? await pool.query(`SELECT id FROM representatives WHERE user_id = $1 LIMIT 1`, [actor.id])
      : { rows: [] };
    const repProfileId = repRes.rows[0]?.id || null;
    const params = [];
    const wheres = [];
    if (actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes')) {
      if (!repProfileId) return [];
      params.push(repProfileId);
      wheres.push(`representative_id = $${params.length}`);
    } else if (representativeId) {
      params.push(representativeId);
      wheres.push(`representative_id = $${params.length}`);
    }
    if (status) {
      params.push(status);
      wheres.push(`status = $${params.length}`);
    }
    const whereSql = wheres.length ? `WHERE ${wheres.join(' AND ')}` : '';
    const res = await pool.query(`SELECT * FROM rep_custody_settlements ${whereSql} ORDER BY created_at DESC LIMIT 300`, params);
    return res.rows.map(mapPgCustodySettlement);
  }
  const db = readJsonDatabase();
  ensureJsonTreasuryState(db);
  const repProfileId = resolveRepIdForActor(actor, db.representatives);
  let rows = [...db.repCustodySettlements].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes')) {
    if (!repProfileId) return [];
    rows = rows.filter((s) => s.representativeId === repProfileId);
  } else if (representativeId) {
    rows = rows.filter((s) => s.representativeId === representativeId);
  }
  if (status) rows = rows.filter((s) => s.status === status);
  return rows;
}

export async function createCustodySettlement(input, actor, { idempotencyKey = null } = {}) {
  const allowed =
    actor?.role === 'representative' ||
    hasGranularPermission(actor, 'canDeliverCustody') ||
    hasGranularPermission(actor, 'canReceiveCustody') ||
    hasGranularPermission(actor, 'canApproveCustodySettlement');
  if (!allowed) throw new AppError(403, 'غير مصرح لك بإنشاء تسوية عهدة', 'FORBIDDEN');

  const settlementType = cleanStr(input.settlementType || 'return_to_cashbox', 24);
  if (!['return_to_cashbox', 'adjustment_in', 'adjustment_out', 'shortage_settlement'].includes(settlementType)) {
    throw new AppError(400, 'نوع التسوية غير صالح', 'INVALID_SETTLEMENT_TYPE');
  }
  const amount = posAmount(input.amount, 'مبلغ التسوية');
  const settlementDate = cleanStr(input.settlementDate || todayIso(), 16);
  const reason = cleanStr(input.reason, 500);
  const notes = cleanStr(input.notes, 1000);
  const relatedDocType = cleanStr(input.relatedDocType, 48);
  const relatedDocId = cleanStr(input.relatedDocId, 64);
  const relatedDocNumber = cleanStr(input.relatedDocNumber, 64);
  const counterpartyCashboxId = cleanStr(input.counterpartyCashboxId, 64) || null;
  if (settlementType === 'return_to_cashbox' && !counterpartyCashboxId) {
    throw new AppError(400, 'يجب تحديد الخزينة المستلمة عند رد عهدة المندوب', 'COUNTERPARTY_CASHBOX_REQUIRED');
  }
  const clientUuid = cleanStr(input.clientUuid, 128) || null;
  const rawIdem = cleanStr(idempotencyKey || input.idempotencyKey || clientUuid, 128) || null;
  const scopedIdem = buildScopedIdemKey('POST:/api/treasury/custody/settlements', actor, rawIdem);
  const actorName = actor?.fullName || actor?.username || 'النظام';

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      if (scopedIdem) {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup) return dup;
      }
      const repProfile = await resolveRepProfilePg(client, actor);
      const representativeId = actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes')
        ? repProfile?.id
        : cleanStr(input.representativeId, 64) || repProfile?.id;
      if (!representativeId) throw new AppError(400, 'يجب تحديد المندوب', 'VALIDATION_ERROR');
      const repCb = await ensureRepCustodyCashboxPg(client, representativeId);
      if (settlementType === 'return_to_cashbox') {
        if (counterpartyCashboxId === repCb.id) throw new AppError(400, 'لا يمكن رد العهدة إلى نفس خزينة المندوب', 'SAME_ACCOUNT_TRANSFER');
        const cpRes = await client.query(`SELECT id, is_archived, status, subtype FROM cashboxes WHERE id = $1 FOR UPDATE`, [counterpartyCashboxId]);
        const cp = cpRes.rows[0];
        if (!cp) throw new AppError(404, 'الخزينة المستلمة غير موجودة', 'COUNTERPARTY_CASHBOX_NOT_FOUND');
        if (cp.is_archived || (cp.status || 'active') !== 'active' || cp.subtype === 'in_transit') {
          throw new AppError(409, 'الخزينة المستلمة موقوفة أو مؤرشفة ولا تقبل توريد العهدة', 'COUNTERPARTY_CASHBOX_NOT_AVAILABLE');
        }
      }
      const repRes = await client.query(`SELECT name FROM representatives WHERE id = $1 LIMIT 1`, [representativeId]);
      const repTrLink = await resolveOptionalRepTransferPg(client, input.linkedRepTransferId, input.linkedRepTransferNumber);
      const id = generateServerId('CSTL');
      const stlNo = formatYearDocNo('STL', await nextPgSeq(client, 'seq_custody_settlement_no'));
      const ins = await client.query(
        `INSERT INTO rep_custody_settlements (
          id, settlement_number, client_uuid, idempotency_key, representative_id, representative_name,
          custody_cashbox_id, counterparty_cashbox_id, settlement_type, amount, settlement_date,
          related_doc_type, related_doc_id, related_doc_number, reason, notes,
          status, requested_by_user_id, requested_by_name, linked_rep_transfer_id, linked_rep_transfer_number
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'pending',$17,$18,$19,$20) RETURNING *`,
        [
          id, stlNo, clientUuid, rawIdem, representativeId, repRes.rows[0]?.name || '',
          repCb.id, counterpartyCashboxId, settlementType, amount, settlementDate,
          relatedDocType, relatedDocId, relatedDocNumber, reason, notes,
          actor?.id || null, actorName, repTrLink.id, repTrLink.requestNumber,
        ]
      );
      const result = mapPgCustodySettlement(ins.rows[0]);
      if (scopedIdem) await savePgIdempotency(client, scopedIdem, actor, 'POST:/api/treasury/custody/settlements', result);
      return result;
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    if (scopedIdem) {
      const dup = findJsonIdempotency(scopedIdem);
      if (dup) return dup;
    }
    const repProfileId = resolveRepIdForActor(actor, db.representatives);
    const representativeId = actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes')
      ? repProfileId
      : cleanStr(input.representativeId, 64) || repProfileId;
    if (!representativeId) throw new AppError(400, 'يجب تحديد المندوب', 'VALIDATION_ERROR');
    const repCb = ensureRepCustodyCashboxJson(db, representativeId);
    if (settlementType === 'return_to_cashbox') {
      if (counterpartyCashboxId === repCb.id) throw new AppError(400, 'لا يمكن رد العهدة إلى نفس خزينة المندوب', 'SAME_ACCOUNT_TRANSFER');
      const cp = db.cashboxes.find((c) => c.id === counterpartyCashboxId);
      if (!cp) throw new AppError(404, 'الخزينة المستلمة غير موجودة', 'COUNTERPARTY_CASHBOX_NOT_FOUND');
      if (cp.isArchived || (cp.status || 'active') !== 'active' || cp.subtype === 'in_transit') {
        throw new AppError(409, 'الخزينة المستلمة موقوفة أو مؤرشفة ولا تقبل توريد العهدة', 'COUNTERPARTY_CASHBOX_NOT_AVAILABLE');
      }
    }
    const repName = db.representatives.find((r) => r.id === representativeId)?.name || '';
    const repTrLink = resolveOptionalRepTransferJson(db, input.linkedRepTransferId, input.linkedRepTransferNumber);
    const ts = nowIso();
    const record = {
      id: generateServerId('CSTL'),
      settlementNumber: formatYearDocNo('STL', nextJsonSeq(db, 'custodySettlementNo')),
      clientUuid,
      representativeId,
      representativeName: repName,
      custodyCashboxId: repCb.id,
      counterpartyCashboxId,
      settlementType,
      amount,
      settlementDate,
      relatedDocType,
      relatedDocId,
      relatedDocNumber,
      linkedRepTransferId: repTrLink.id,
      linkedRepTransferNumber: repTrLink.requestNumber,
      reason,
      notes,
      status: 'pending',
      requestedByUserId: actor?.id || null,
      requestedByName: actorName,
      reviewedByUserId: null,
      reviewedByName: '',
      reviewedAt: null,
      rejectionReason: '',
      createdAt: ts,
      updatedAt: ts,
    };
    db.repCustodySettlements.push(record);
    if (scopedIdem) saveJsonIdempotency(scopedIdem, record);
    return record;
  });
}

export async function approveCustodySettlement(settlementId, actor) {
  if (!hasGranularPermission(actor, 'canApproveCustodySettlement')) {
    throw new AppError(403, 'غير مصرح لك باعتماد تسويات أو مرتجعات العهدة', 'FORBIDDEN');
  }
  const actorName = actor?.fullName || actor?.username || 'النظام';

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const sRes = await client.query(`SELECT * FROM rep_custody_settlements WHERE id = $1 FOR UPDATE`, [settlementId]);
      if (!sRes.rows[0]) throw new AppError(404, 'التسوية غير موجودة', 'NOT_FOUND');
      const stl = mapPgCustodySettlement(sRes.rows[0]);
      if (stl.status === 'approved') return stl;
      if (stl.status !== 'pending') throw new AppError(400, 'لا يمكن اعتماد تسوية غير معلقة', 'INVALID_STATE');

      const cbRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [stl.custodyCashboxId]);
      const repCb = mapPgCashbox(cbRes.rows[0]);
      if (!repCb) throw new AppError(404, 'خزينة العهدة غير موجودة', 'NOT_FOUND');
      if (repCb.isArchived || (repCb.status || 'active') !== 'active' || repCb.subtype === 'in_transit') {
        throw new AppError(409, 'خزينة العهدة موقوفة أو مؤرشفة ولا يمكن تنفيذ التسوية عليها', 'CUSTODY_CASHBOX_NOT_AVAILABLE');
      }

      if (stl.settlementType === 'adjustment_in') {
        repCb.currentBalance = round2(repCb.currentBalance + stl.amount);
        await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [repCb.currentBalance, repCb.id]);
        const custodyEntry = await insertPgCustodyLedger(client, {
          sourceKey: `custody_stl:${stl.id}`,
          representativeId: stl.representativeId,
          representativeName: stl.representativeName,
          custodyCashboxId: repCb.id,
          entryType: 'settlement_in',
          direction: 'in',
          amount: stl.amount,
          balanceAfter: repCb.currentBalance,
          status: 'posted',
          affectsPnl: false,
          relatedSettlementId: stl.id,
          relatedDocType: stl.relatedDocType || 'rep_custody_settlement',
          relatedDocId: stl.relatedDocId || stl.id,
          relatedDocNumber: stl.relatedDocNumber || stl.settlementNumber,
          linkedRepTransferId: stl.linkedRepTransferId || null,
          linkedRepTransferNumber: stl.linkedRepTransferNumber || '',
          entryDate: stl.settlementDate,
          notes: `${stl.settlementNumber}: ${stl.reason || stl.notes}`,
          actor,
        });
        if (!custodyEntry) throw new AppError(409, 'قيد تسوية العهدة موجود مسبقاً دون اكتمال الاعتماد', 'CUSTODY_LEDGER_CONFLICT');
      } else {
        if (repCb.currentBalance < stl.amount) {
          throw new AppError(400, 'رصيد العهدة غير كافٍ لتنفيذ التسوية', 'INSUFFICIENT_FUNDS');
        }
        repCb.currentBalance = round2(repCb.currentBalance - stl.amount);
        await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [repCb.currentBalance, repCb.id]);
        if (stl.settlementType === 'return_to_cashbox') {
          if (!stl.counterpartyCashboxId || stl.counterpartyCashboxId === repCb.id) {
            throw new AppError(409, 'بيانات الخزينة المستلمة غير صالحة لتسوية العهدة', 'COUNTERPARTY_CASHBOX_REQUIRED');
          }
          const cpRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [stl.counterpartyCashboxId]);
          const cpCb = mapPgCashbox(cpRes.rows[0]);
          if (!cpCb) throw new AppError(404, 'الخزينة المستلمة غير موجودة', 'COUNTERPARTY_CASHBOX_NOT_FOUND');
          if (cpCb.isArchived || cpCb.status !== 'active' || cpCb.subtype === 'in_transit') {
            throw new AppError(409, 'الخزينة المستلمة موقوفة أو مؤرشفة ولا تقبل توريد العهدة', 'COUNTERPARTY_CASHBOX_NOT_AVAILABLE');
          }
          {
            cpCb.currentBalance = round2(cpCb.currentBalance + stl.amount);
            await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [cpCb.currentBalance, cpCb.id]);
            const journalPair = await insertPgLedgerPair(client, {
              journalGroupId: generateServerId('JGRP'),
              debitCashbox: cpCb,
              creditCashbox: repCb,
              amount: stl.amount,
              entryType: 'custody_settlement_return',
              affectsPnl: false,
              relatedDocType: stl.relatedDocType || 'rep_custody_settlement',
              relatedDocId: stl.relatedDocId || stl.id,
              relatedDocNumber: stl.relatedDocNumber || stl.settlementNumber,
              representativeId: stl.representativeId,
              description: `رد/تسوية عهدة ${stl.settlementNumber} إلى ${cpCb.name}`,
              actor,
              entryDate: stl.settlementDate,
              sourceKeyBase: `custody_stl_jrn:${stl.id}`,
            });
            if (!journalPair) throw new AppError(409, 'قيد يومية رد العهدة موجود مسبقاً دون اكتمال التسوية', 'CUSTODY_JOURNAL_CONFLICT');
          }
        }
        const custodyEntry = await insertPgCustodyLedger(client, {
          sourceKey: `custody_stl:${stl.id}`,
          representativeId: stl.representativeId,
          representativeName: stl.representativeName,
          custodyCashboxId: repCb.id,
          entryType: stl.settlementType === 'return_to_cashbox' ? 'return_out' : 'settlement_out',
          direction: 'out',
          amount: stl.amount,
          balanceAfter: repCb.currentBalance,
          status: 'posted',
          affectsPnl: false,
          relatedSettlementId: stl.id,
          relatedDocType: stl.relatedDocType || 'rep_custody_settlement',
          relatedDocId: stl.relatedDocId || stl.id,
          relatedDocNumber: stl.relatedDocNumber || stl.settlementNumber,
          linkedRepTransferId: stl.linkedRepTransferId || null,
          linkedRepTransferNumber: stl.linkedRepTransferNumber || '',
          entryDate: stl.settlementDate,
          notes: `${stl.settlementNumber}: ${stl.reason || stl.notes}`,
          actor,
        });
        if (!custodyEntry) throw new AppError(409, 'قيد تسوية العهدة موجود مسبقاً دون اكتمال الاعتماد', 'CUSTODY_LEDGER_CONFLICT');
      }

      const upd = await client.query(
        `UPDATE rep_custody_settlements SET status = 'approved', reviewed_by_user_id = $1, reviewed_by_name = $2, reviewed_at = NOW(), updated_at = NOW() WHERE id = $3 RETURNING *`,
        [actor?.id || null, actorName, stl.id]
      );
      return mapPgCustodySettlement(upd.rows[0]);
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    const stl = db.repCustodySettlements.find((s) => s.id === settlementId);
    if (!stl) throw new AppError(404, 'التسوية غير موجودة', 'NOT_FOUND');
    if (stl.status === 'approved') return stl;
    if (stl.status !== 'pending') throw new AppError(400, 'لا يمكن اعتماد تسوية غير معلقة', 'INVALID_STATE');
    const repCb = db.cashboxes.find((c) => c.id === stl.custodyCashboxId);
    if (!repCb) throw new AppError(404, 'خزينة العهدة غير موجودة', 'NOT_FOUND');
    if (repCb.isArchived || (repCb.status || 'active') !== 'active' || repCb.subtype === 'in_transit') {
      throw new AppError(409, 'خزينة العهدة موقوفة أو مؤرشفة ولا يمكن تنفيذ التسوية عليها', 'CUSTODY_CASHBOX_NOT_AVAILABLE');
    }
    if (stl.settlementType === 'return_to_cashbox' && !stl.counterpartyCashboxId) {
      throw new AppError(409, 'بيانات الخزينة المستلمة غير مكتملة لتسوية العهدة', 'COUNTERPARTY_CASHBOX_REQUIRED');
    }

    if (stl.settlementType === 'adjustment_in') {
      repCb.currentBalance = round2(Number(repCb.currentBalance) + stl.amount);
      const custodyEntry = pushJsonCustodyLedger(db, {
        sourceKey: `custody_stl:${stl.id}`,
        representativeId: stl.representativeId,
        representativeName: stl.representativeName,
        custodyCashboxId: repCb.id,
        entryType: 'settlement_in',
        direction: 'in',
        amount: stl.amount,
        balanceAfter: repCb.currentBalance,
        status: 'posted',
        affectsPnl: false,
        relatedSettlementId: stl.id,
          relatedDocType: stl.relatedDocType || 'rep_custody_settlement',
          relatedDocId: stl.relatedDocId || stl.id,
          relatedDocNumber: stl.relatedDocNumber || stl.settlementNumber,
        linkedRepTransferId: stl.linkedRepTransferId || null,
        linkedRepTransferNumber: stl.linkedRepTransferNumber || '',
        entryDate: stl.settlementDate,
        notes: `${stl.settlementNumber}: ${stl.reason || stl.notes}`,
        actor,
      });
      if (!custodyEntry) throw new AppError(409, 'قيد تسوية العهدة موجود مسبقاً دون اكتمال الاعتماد', 'CUSTODY_LEDGER_CONFLICT');
    } else {
      if (round2(repCb.currentBalance) < stl.amount) {
        throw new AppError(400, 'رصيد العهدة غير كافٍ لتنفيذ التسوية', 'INSUFFICIENT_FUNDS');
      }
      repCb.currentBalance = round2(Number(repCb.currentBalance) - stl.amount);
      if (stl.settlementType === 'return_to_cashbox' && stl.counterpartyCashboxId) {
        if (!stl.counterpartyCashboxId || stl.counterpartyCashboxId === repCb.id) {
          throw new AppError(409, 'بيانات الخزينة المستلمة غير صالحة لتسوية العهدة', 'COUNTERPARTY_CASHBOX_REQUIRED');
        }
        const cpCb = db.cashboxes.find((c) => c.id === stl.counterpartyCashboxId);
        if (!cpCb) throw new AppError(404, 'الخزينة المستلمة غير موجودة', 'COUNTERPARTY_CASHBOX_NOT_FOUND');
        if (cpCb.isArchived || (cpCb.status || 'active') !== 'active' || cpCb.subtype === 'in_transit') {
          throw new AppError(409, 'الخزينة المستلمة موقوفة أو مؤرشفة ولا تقبل توريد العهدة', 'COUNTERPARTY_CASHBOX_NOT_AVAILABLE');
        }
        {
          cpCb.currentBalance = round2(Number(cpCb.currentBalance) + stl.amount);
          const journalPair = pushJsonLedgerPair(db, {
            journalGroupId: generateServerId('JGRP'),
            debitCashbox: cpCb,
            creditCashbox: repCb,
            amount: stl.amount,
            entryType: 'custody_settlement_return',
            affectsPnl: false,
            relatedDocType: stl.relatedDocType || 'rep_custody_settlement',
            relatedDocId: stl.relatedDocId || stl.id,
            relatedDocNumber: stl.relatedDocNumber || stl.settlementNumber,
            representativeId: stl.representativeId,
            description: `رد/تسوية عهدة ${stl.settlementNumber} إلى ${cpCb.name}`,
            actor,
            entryDate: stl.settlementDate,
            sourceKeyBase: `custody_stl_jrn:${stl.id}`,
          });
          if (!journalPair) throw new AppError(409, 'قيد يومية رد العهدة موجود مسبقاً دون اكتمال التسوية', 'CUSTODY_JOURNAL_CONFLICT');
        }
      }
      const custodyEntry = pushJsonCustodyLedger(db, {
        sourceKey: `custody_stl:${stl.id}`,
        representativeId: stl.representativeId,
        representativeName: stl.representativeName,
        custodyCashboxId: repCb.id,
        entryType: stl.settlementType === 'return_to_cashbox' ? 'return_out' : 'settlement_out',
        direction: 'out',
        amount: stl.amount,
        balanceAfter: repCb.currentBalance,
        status: 'posted',
        affectsPnl: false,
        relatedSettlementId: stl.id,
          relatedDocType: stl.relatedDocType || 'rep_custody_settlement',
          relatedDocId: stl.relatedDocId || stl.id,
          relatedDocNumber: stl.relatedDocNumber || stl.settlementNumber,
        linkedRepTransferId: stl.linkedRepTransferId || null,
        linkedRepTransferNumber: stl.linkedRepTransferNumber || '',
        entryDate: stl.settlementDate,
        notes: `${stl.settlementNumber}: ${stl.reason || stl.notes}`,
        actor,
      });
      if (!custodyEntry) throw new AppError(409, 'قيد تسوية العهدة موجود مسبقاً دون اكتمال الاعتماد', 'CUSTODY_LEDGER_CONFLICT');
    }
    stl.status = 'approved';
    stl.reviewedByUserId = actor?.id || null;
    stl.reviewedByName = actorName;
    stl.reviewedAt = nowIso();
    stl.updatedAt = nowIso();
    return stl;
  });
}

export async function rejectCustodySettlement(settlementId, actor, reason = '') {
  if (!hasGranularPermission(actor, 'canApproveCustodySettlement')) {
    throw new AppError(403, 'غير مصرح لك برفض تسويات العهدة', 'FORBIDDEN');
  }
  const cleanReason = cleanStr(reason || 'مرفوض', 500);
  const actorName = actor?.fullName || actor?.username || 'النظام';
  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const sRes = await client.query(`SELECT * FROM rep_custody_settlements WHERE id = $1 FOR UPDATE`, [settlementId]);
      if (!sRes.rows[0]) throw new AppError(404, 'التسوية غير موجودة', 'NOT_FOUND');
      const stl = mapPgCustodySettlement(sRes.rows[0]);
      if (stl.status !== 'pending') throw new AppError(400, 'يمكن رفض التسويات المعلقة فقط', 'INVALID_STATE');
      const upd = await client.query(
        `UPDATE rep_custody_settlements SET status = 'rejected', rejection_reason = $1, reviewed_by_user_id = $2, reviewed_by_name = $3, reviewed_at = NOW(), updated_at = NOW() WHERE id = $4 RETURNING *`,
        [cleanReason, actor?.id || null, actorName, stl.id]
      );
      return mapPgCustodySettlement(upd.rows[0]);
    });
  }
  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    const stl = db.repCustodySettlements.find((s) => s.id === settlementId);
    if (!stl) throw new AppError(404, 'التسوية غير موجودة', 'NOT_FOUND');
    if (stl.status !== 'pending') throw new AppError(400, 'يمكن رفض التسويات المعلقة فقط', 'INVALID_STATE');
    stl.status = 'rejected';
    stl.rejectionReason = cleanReason;
    stl.reviewedByUserId = actor?.id || null;
    stl.reviewedByName = actorName;
    stl.reviewedAt = nowIso();
    stl.updatedAt = nowIso();
    return stl;
  });
}

// =========================================================================
// 4. Rep Financial Custody Statement (Exact Formula, Zero Double-Counting)
// =========================================================================

function computeCustodyStatementTotals(openingBalance, entries) {
  let handoversIn = 0;
  let collectionsIn = 0;
  let transfersIn = 0;
  let settlementsIn = 0;
  let depositsOut = 0;
  let transfersOut = 0;
  let expensesOut = 0;
  let settlementsAndReturnsOut = 0;
  let reversalsNet = 0;

  let running = round2(openingBalance);
  const lines = entries.map((e) => {
    const amt = round2(e.amount);
    const signed = e.direction === 'in' ? amt : -amt;
    running = round2(running + signed);

    if (e.entryType === 'handover_in') handoversIn = round2(handoversIn + amt);
    else if (e.entryType === 'collection_in') collectionsIn = round2(collectionsIn + amt);
    else if (e.entryType === 'transfer_in') transfersIn = round2(transfersIn + amt);
    else if (e.entryType === 'settlement_in') settlementsIn = round2(settlementsIn + amt);
    else if (e.entryType === 'deposit_out') depositsOut = round2(depositsOut + amt);
    else if (e.entryType === 'transfer_out') transfersOut = round2(transfersOut + amt);
    else if (e.entryType === 'expense_out') expensesOut = round2(expensesOut + amt);
    else if (e.entryType === 'settlement_out' || e.entryType === 'return_out') {
      settlementsAndReturnsOut = round2(settlementsAndReturnsOut + amt);
    } else if (e.entryType === 'reversal') {
      reversalsNet = round2(reversalsNet + signed);
    }
    return { ...e, runningBalance: running };
  });

  const closingBalance = round2(
    openingBalance +
      handoversIn +
      collectionsIn +
      transfersIn +
      settlementsIn -
      depositsOut -
      transfersOut -
      expensesOut -
      settlementsAndReturnsOut +
      reversalsNet
  );

  return {
    lines,
    summary: {
      openingBalance: round2(openingBalance),
      handoversIn,
      collectionsIn,
      transfersIn,
      settlementsIn,
      depositsOut,
      transfersOut,
      expensesOut,
      settlementsAndReturnsOut,
      reversalsNet,
      closingBalance,
    },
  };
}

export async function getRepFinancialCustodyStatement(actor, filters = {}) {
  assertCanViewRepCustodyRecords(actor);
  const { dateFrom, dateTo, entryType, status, invoiceNumber, transferNumber } = filters;

  if (await isPgMode()) {
    const pool = getPool();
    const repProfileRes = actor?.id
      ? await pool.query(`SELECT id, name FROM representatives WHERE user_id = $1 LIMIT 1`, [actor.id])
      : { rows: [] };
    const actorRepId = repProfileRes.rows[0]?.id || null;
    const isRestrictedRep = actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes');
    const targetRepId = isRestrictedRep ? actorRepId : (cleanStr(filters.representativeId, 64) || actorRepId);

    if (!targetRepId) {
      throw new AppError(400, 'يرجى اختيار المندوب لعرض كشف حساب العهدة', 'VALIDATION_ERROR');
    }
    if (isRestrictedRep && filters.representativeId && filters.representativeId !== actorRepId) {
      throw new AppError(403, 'غير مصرح لك بعرض كشف عهدة مندوب آخر', 'FORBIDDEN');
    }

    const repRes = await pool.query(`SELECT id, name FROM representatives WHERE id = $1 LIMIT 1`, [targetRepId]);
    const rep = repRes.rows[0];
    if (!rep) throw new AppError(404, 'المندوب غير موجود', 'NOT_FOUND');

    const cbRes = await pool.query(
      `SELECT * FROM cashboxes WHERE representative_id = $1 AND subtype = 'rep_cashbox' LIMIT 1`,
      [targetRepId]
    );
    const custodyCb = cbRes.rows[0] ? mapPgCashbox(cbRes.rows[0]) : null;
    const initialOpening = custodyCb ? custodyCb.openingBalance : 0;

    const allRes = await pool.query(
      `SELECT * FROM rep_custody_ledger WHERE representative_id = $1 ORDER BY entry_date ASC, created_at ASC, id ASC`,
      [targetRepId]
    );
    const allEntries = allRes.rows.map(mapPgCustodyEntry);

    let openingForPeriod = initialOpening;
    let filtered = allEntries;
    if (dateFrom) {
      const prior = allEntries.filter((e) => e.entryDate < dateFrom);
      for (const p of prior) {
        openingForPeriod = round2(openingForPeriod + (p.direction === 'in' ? p.amount : -p.amount));
      }
      filtered = filtered.filter((e) => e.entryDate >= dateFrom);
    }
    if (dateTo) filtered = filtered.filter((e) => e.entryDate <= dateTo);
    if (entryType) filtered = filtered.filter((e) => e.entryType === entryType);
    if (status) filtered = filtered.filter((e) => e.status === status);
    if (invoiceNumber) {
      const q = String(invoiceNumber).trim().toLowerCase();
      filtered = filtered.filter((e) => String(e.relatedInvoiceNumber || '').toLowerCase().includes(q));
    }
    if (transferNumber) {
      const q = String(transferNumber).trim().toLowerCase();
      filtered = filtered.filter((e) => String(e.relatedTransferNumber || '').toLowerCase().includes(q));
    }

    const { lines, summary } = computeCustodyStatementTotals(openingForPeriod, filtered);
    return {
      representative: rep,
      custodyCashbox: custodyCb,
      currentCashboxBalance: custodyCb ? custodyCb.currentBalance : 0,
      filters: { dateFrom: dateFrom || '', dateTo: dateTo || '', entryType: entryType || '', status: status || '', invoiceNumber: invoiceNumber || '', transferNumber: transferNumber || '' },
      summary,
      entries: lines,
    };
  }

  const db = readJsonDatabase();
  ensureJsonTreasuryState(db);
  const actorRepId = resolveRepIdForActor(actor, db.representatives);
  const isRestrictedRep = actor?.role === 'representative' && !hasGranularPermission(actor, 'canViewAllCashboxes');
  const targetRepId = isRestrictedRep ? actorRepId : (cleanStr(filters.representativeId, 64) || actorRepId);
  if (!targetRepId) throw new AppError(400, 'يرجى اختيار المندوب لعرض كشف حساب العهدة', 'VALIDATION_ERROR');
  if (isRestrictedRep && filters.representativeId && filters.representativeId !== actorRepId) {
    throw new AppError(403, 'غير مصرح لك بعرض كشف عهدة مندوب آخر', 'FORBIDDEN');
  }
  const rep = db.representatives.find((r) => r.id === targetRepId);
  if (!rep) throw new AppError(404, 'المندوب غير موجود', 'NOT_FOUND');
  const custodyCb = db.cashboxes.find((c) => c.representativeId === targetRepId && c.subtype === 'rep_cashbox') || null;
  const initialOpening = custodyCb ? round2(custodyCb.openingBalance) : 0;
  const allEntries = db.repCustodyLedger
    .filter((e) => e.representativeId === targetRepId)
    .sort((a, b) => `${a.entryDate} ${a.createdAt}`.localeCompare(`${b.entryDate} ${b.createdAt}`));

  let openingForPeriod = initialOpening;
  let filtered = allEntries;
  if (dateFrom) {
    const prior = allEntries.filter((e) => e.entryDate < dateFrom);
    for (const p of prior) {
      openingForPeriod = round2(openingForPeriod + (p.direction === 'in' ? p.amount : -p.amount));
    }
    filtered = filtered.filter((e) => e.entryDate >= dateFrom);
  }
  if (dateTo) filtered = filtered.filter((e) => e.entryDate <= dateTo);
  if (entryType) filtered = filtered.filter((e) => e.entryType === entryType);
  if (status) filtered = filtered.filter((e) => e.status === status);
  if (invoiceNumber) {
    const q = String(invoiceNumber).trim().toLowerCase();
    filtered = filtered.filter((e) => String(e.relatedInvoiceNumber || '').toLowerCase().includes(q));
  }
  if (transferNumber) {
    const q = String(transferNumber).trim().toLowerCase();
    filtered = filtered.filter((e) => String(e.relatedTransferNumber || '').toLowerCase().includes(q));
  }
  const { lines, summary } = computeCustodyStatementTotals(openingForPeriod, filtered);
  return {
    representative: { id: rep.id, name: rep.name },
    custodyCashbox: custodyCb ? mapJsonCashbox(custodyCb) : null,
    currentCashboxBalance: custodyCb ? round2(custodyCb.currentBalance) : 0,
    filters: { dateFrom: dateFrom || '', dateTo: dateTo || '', entryType: entryType || '', status: status || '', invoiceNumber: invoiceNumber || '', transferNumber: transferNumber || '' },
    summary,
    entries: lines,
  };
}

// =========================================================================
// 5. Central Money Movement Screen & 10 Reports & Reconciliations
// =========================================================================

export async function listMoneyMovements(actor, filters = {}) {
  const { dateFrom, dateTo, cashboxId, representativeId, entryType, search } = filters;
  const visibleAccounts = await listTreasuryAccounts(actor, { includeSystem: true, includeSuspended: true });
  const visibleIds = new Set(visibleAccounts.map((a) => a.id));

  if (await isPgMode()) {
    const pool = getPool();
    const params = [];
    const wheres = [];
    if (dateFrom) {
      params.push(dateFrom);
      wheres.push(`entry_date >= $${params.length}`);
    }
    if (dateTo) {
      params.push(dateTo);
      wheres.push(`entry_date <= $${params.length}`);
    }
    if (cashboxId) {
      params.push(cashboxId);
      wheres.push(`cashbox_id = $${params.length}`);
    }
    if (representativeId) {
      params.push(representativeId);
      wheres.push(`representative_id = $${params.length}`);
    }
    if (entryType) {
      params.push(entryType);
      wheres.push(`entry_type = $${params.length}`);
    }
    const whereSql = wheres.length ? `WHERE ${wheres.join(' AND ')}` : '';
    const res = await pool.query(
      `SELECT * FROM treasury_ledger_entries ${whereSql} ORDER BY created_at DESC LIMIT 500`,
      params
    );
    let rows = res.rows.map(mapPgLedgerEntry).filter((r) => visibleIds.has(r.cashboxId));
    if (search) {
      const q = String(search).trim().toLowerCase();
      rows = rows.filter((r) => `${r.entryNumber} ${r.relatedDocNumber} ${r.cashboxName} ${r.description} ${r.createdByName}`.toLowerCase().includes(q));
    }
    return rows;
  }

  const db = readJsonDatabase();
  ensureJsonTreasuryState(db);
  let rows = [...db.treasuryLedgerEntries]
    .filter((r) => visibleIds.has(r.cashboxId))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (dateFrom) rows = rows.filter((r) => r.entryDate >= dateFrom);
  if (dateTo) rows = rows.filter((r) => r.entryDate <= dateTo);
  if (cashboxId) rows = rows.filter((r) => r.cashboxId === cashboxId);
  if (representativeId) rows = rows.filter((r) => r.representativeId === representativeId);
  if (entryType) rows = rows.filter((r) => r.entryType === entryType);
  if (search) {
    const q = String(search).trim().toLowerCase();
    rows = rows.filter((r) => `${r.entryNumber} ${r.relatedDocNumber} ${r.cashboxName} ${r.description} ${r.createdByName}`.toLowerCase().includes(q));
  }
  return rows;
}

export async function listReconciliations(actor, { cashboxId } = {}) {
  if (!hasGranularPermission(actor, 'canViewTreasuryReports') && !hasGranularPermission(actor, 'canViewCashboxes')) {
    throw new AppError(403, 'غير مصرح لك بعرض تقارير المطابقة', 'FORBIDDEN');
  }
  if (await isPgMode()) {
    const pool = getPool();
    const params = [];
    const whereSql = cashboxId ? (params.push(cashboxId), `WHERE cashbox_id = $1`) : '';
    const res = await pool.query(`SELECT * FROM treasury_reconciliations ${whereSql} ORDER BY created_at DESC LIMIT 200`, params);
    return res.rows.map(mapPgReconciliation);
  }
  const db = readJsonDatabase();
  ensureJsonTreasuryState(db);
  let rows = [...db.treasuryReconciliations].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (cashboxId) rows = rows.filter((r) => r.cashboxId === cashboxId);
  return rows;
}

export async function createReconciliation(input, actor) {
  if (!hasGranularPermission(actor, 'canViewTreasuryReports') && !hasGranularPermission(actor, 'canCreateCashbox')) {
    throw new AppError(403, 'غير مصرح لك بتسجيل جرد ومطابقة للخزينة', 'FORBIDDEN');
  }
  const cashboxId = cleanStr(input.cashboxId, 64);
  if (!cashboxId) throw new AppError(400, 'يجب اختيار الخزينة', 'VALIDATION_ERROR');
  const physicalBalance = nonNegAmount(input.physicalBalance, 'الرصيد الفعلي');
  const reconciliationDate = cleanStr(input.reconciliationDate || todayIso(), 16);
  const notes = cleanStr(input.notes, 1000);
  const actorName = actor?.fullName || actor?.username || 'النظام';

  // STRICT RULE: Recording reconciliation NEVER modifies cashboxes.current_balance!
  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const cbRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 LIMIT 1`, [cashboxId]);
      if (!cbRes.rows[0]) throw new AppError(404, 'الخزينة غير موجودة', 'NOT_FOUND');
      const cb = mapPgCashbox(cbRes.rows[0]);
      const bookBalance = round2(cb.currentBalance);
      const varianceAmount = round2(physicalBalance - bookBalance);
      const varianceType = varianceAmount === 0 ? 'matched' : varianceAmount > 0 ? 'surplus' : 'shortage';
      const id = generateServerId('REC');
      const recNo = formatYearDocNo('REC', await nextPgSeq(client, 'seq_treasury_reconciliation_no'));
      const ins = await client.query(
        `INSERT INTO treasury_reconciliations (
          id, reconciliation_number, cashbox_id, cashbox_name, book_balance, physical_balance,
          variance_amount, variance_type, reconciliation_date, status, notes,
          counted_by_user_id, counted_by_name
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'recorded',$10,$11,$12) RETURNING *`,
        [id, recNo, cb.id, cb.name, bookBalance, physicalBalance, varianceAmount, varianceType, reconciliationDate, notes, actor?.id || null, actorName]
      );
      await recordAuditLog({
        client,
        userId: actor?.id,
        userName: actorName,
        action: 'treasury_reconciliation_recorded',
        module: 'treasury',
        recordId: id,
        newValues: { cashboxId: cb.id, bookBalance, physicalBalance, varianceAmount, varianceType },
        notes: `مطابقة خزينة ${cb.name}: دفتري ${bookBalance} / فعلي ${physicalBalance} / فرق ${varianceAmount}`,
      });
      return mapPgReconciliation(ins.rows[0]);
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    const cb = db.cashboxes.find((c) => c.id === cashboxId);
    if (!cb) throw new AppError(404, 'الخزينة غير موجودة', 'NOT_FOUND');
    const bookBalance = round2(cb.currentBalance);
    const varianceAmount = round2(physicalBalance - bookBalance);
    const varianceType = varianceAmount === 0 ? 'matched' : varianceAmount > 0 ? 'surplus' : 'shortage';
    const ts = nowIso();
    const rec = {
      id: generateServerId('REC'),
      reconciliationNumber: formatYearDocNo('REC', nextJsonSeq(db, 'treasuryReconciliationNo')),
      cashboxId: cb.id,
      cashboxName: cb.name,
      bookBalance,
      physicalBalance,
      varianceAmount,
      varianceType,
      reconciliationDate,
      status: 'recorded',
      notes,
      countedByUserId: actor?.id || null,
      countedByName: actorName,
      reviewedByUserId: null,
      reviewedByName: '',
      reviewedAt: null,
      createdAt: ts,
      updatedAt: ts,
    };
    db.treasuryReconciliations.push(rec);
    return rec;
  });
}

export async function reviewReconciliation(reconciliationId, actor, status = 'reviewed') {
  if (!hasGranularPermission(actor, 'canApproveTreasuryTransfer') && !hasGranularPermission(actor, 'canCreateCashbox')) {
    throw new AppError(403, 'غير مصرح لك بمراجعة المطابقة', 'FORBIDDEN');
  }
  const nextStatus = status === 'resolved' ? 'resolved' : 'reviewed';
  const actorName = actor?.fullName || actor?.username || 'النظام';
  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const upd = await client.query(
        `UPDATE treasury_reconciliations SET status = $1, reviewed_by_user_id = $2, reviewed_by_name = $3, reviewed_at = NOW(), updated_at = NOW() WHERE id = $4 RETURNING *`,
        [nextStatus, actor?.id || null, actorName, reconciliationId]
      );
      if (!upd.rows[0]) throw new AppError(404, 'سجل المطابقة غير موجود', 'NOT_FOUND');
      return mapPgReconciliation(upd.rows[0]);
    });
  }
  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    const rec = db.treasuryReconciliations.find((r) => r.id === reconciliationId);
    if (!rec) throw new AppError(404, 'سجل المطابقة غير موجود', 'NOT_FOUND');
    rec.status = nextStatus;
    rec.reviewedByUserId = actor?.id || null;
    rec.reviewedByName = actorName;
    rec.reviewedAt = nowIso();
    rec.updatedAt = nowIso();
    return rec;
  });
}

export async function getLegacyInTransitReview(actor) {
  if (!actor || (actor.role !== 'admin' && !hasGranularPermission(actor, 'canViewTreasuryReports'))) {
    throw new AppError(403, 'غير مصرح لك بمراجعة السجل التاريخي لحساب أموال بالطريق', 'FORBIDDEN');
  }
  if (await isPgMode()) {
    const pool = getPool();
    const accRes = await pool.query(`SELECT * FROM cashboxes WHERE id = $1 LIMIT 1`, [IN_TRANSIT_ACCOUNT_ID]);
    const account = accRes.rows[0] ? mapPgCashbox(accRes.rows[0]) : null;
    const entriesRes = await pool.query(
      `SELECT * FROM treasury_ledger_entries WHERE cashbox_id = $1 ORDER BY created_at DESC LIMIT 200`,
      [IN_TRANSIT_ACCOUNT_ID]
    );
    const pendingRes = await pool.query(
      `SELECT * FROM treasury_transfers WHERE in_transit_amount > 0 AND status IN ('sent', 'pending_receipt') ORDER BY created_at DESC`
    );
    return {
      exists: Boolean(account),
      retired: true,
      currentBalance: round2(account?.currentBalance || 0),
      hasHistoricalEntries: entriesRes.rows.length > 0,
      pendingLegacyTransfers: pendingRes.rows.map(mapPgTransfer),
      historicalEntries: entriesRes.rows.map((r) => ({
        id: r.id,
        entryNumber: r.entry_number,
        debit: round2(Number(r.debit || 0)),
        credit: round2(Number(r.credit || 0)),
        balanceAfter: round2(Number(r.balance_after || 0)),
        entryType: r.entry_type,
        relatedDocNumber: r.related_doc_number || '',
        description: r.description || '',
        entryDate: isoDateOnly(r.entry_date),
        createdAt: isoTimestamp(r.created_at),
      })),
    };
  }
  const db = readJsonDatabase();
  ensureJsonTreasuryState(db);
  const account = db.cashboxes.find((c) => c.id === IN_TRANSIT_ACCOUNT_ID) || null;
  const historicalEntries = (db.treasuryLedgerEntries || [])
    .filter((e) => e.cashboxId === IN_TRANSIT_ACCOUNT_ID)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 200);
  const pendingLegacyTransfers = (db.treasuryTransfers || []).filter(
    (t) => round2(t.inTransitAmount || 0) > 0 && (t.status === 'sent' || t.status === 'pending_receipt')
  );
  return {
    exists: Boolean(account),
    retired: true,
    currentBalance: round2(account?.currentBalance || 0),
    hasHistoricalEntries: historicalEntries.length > 0,
    pendingLegacyTransfers,
    historicalEntries,
  };
}

export async function settleLegacyInTransitBalance(input = {}, actor, { idempotencyKey = null } = {}) {
  if (!actor || actor.role !== 'admin') {
    throw new AppError(403, 'تسوية الرصيد التاريخي لحساب أموال بالطريق مخصصة لمدير النظام فقط', 'FORBIDDEN');
  }
  const targetCashboxId = cleanStr(input.targetCashboxId, 64);
  if (!targetCashboxId || targetCashboxId === IN_TRANSIT_ACCOUNT_ID) {
    throw new AppError(400, 'يرجى تحديد خزينة فعّالة لتسوية الرصيد التاريخي إليها', 'VALIDATION_ERROR');
  }
  const amount = posAmount(input.amount, 'مبلغ التسوية');
  const reason = cleanStr(input.reason || 'تسوية رصيد تاريخي من حساب أموال بالطريق الملغى', 500);
  const scopedIdem = idempotencyKey ? buildScopedIdemKey('legacy_in_transit_settle', idempotencyKey) : null;
  const actorName = actor?.fullName || actor?.username || 'النظام';

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      if (scopedIdem) {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup) return dup;
      }
      const lockIds = [IN_TRANSIT_ACCOUNT_ID, targetCashboxId].sort();
      const map = new Map();
      for (const lid of lockIds) {
        const r = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [lid]);
        if (r.rows[0]) map.set(lid, mapPgCashbox(r.rows[0]));
      }
      const legacyCb = map.get(IN_TRANSIT_ACCOUNT_ID);
      const targetCb = map.get(targetCashboxId);
      if (!legacyCb) throw new AppError(404, 'لا يوجد سجل تاريخي لحساب أموال بالطريق', 'NOT_FOUND');
      if (!targetCb || targetCb.status !== 'active' || targetCb.isArchived || targetCb.id === IN_TRANSIT_ACCOUNT_ID || targetCb.subtype === 'in_transit') {
        throw new AppError(400, 'الخزينة المستهدفة غير نشطة أو غير صالحة', 'INVALID_TARGET');
      }
      if (amount > round2(legacyCb.currentBalance)) {
        throw new AppError(400, `المبلغ أكبر من الرصيد التاريخي المتاح (${round2(legacyCb.currentBalance)})`, 'AMOUNT_EXCEEDS_BALANCE');
      }
      legacyCb.currentBalance = round2(legacyCb.currentBalance - amount);
      targetCb.currentBalance = round2(targetCb.currentBalance + amount);
      await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [legacyCb.currentBalance, legacyCb.id]);
      await client.query(`UPDATE cashboxes SET current_balance = $1, updated_at = NOW() WHERE id = $2`, [targetCb.currentBalance, targetCb.id]);

      const docNo = formatYearDocNo('LGS', await nextPgSeq(client, 'seq_treasury_transfer_no'));
      await insertPgLedgerPair(client, {
        journalGroupId: generateServerId('JGRP'),
        debitCashbox: targetCb,
        creditCashbox: legacyCb,
        amount,
        entryType: 'legacy_in_transit_settlement',
        affectsPnl: false,
        relatedDocType: 'legacy_in_transit_settlement',
        relatedDocId: generateServerId('LGS'),
        relatedDocNumber: docNo,
        description: `تسوية يدوية معتمدة لرصيد تاريخي (${docNo}): ${reason}`,
        actor,
        entryDate: todayIso(),
        sourceKeyBase: `legacy_settle:${scopedIdem || docNo}`,
      });
      await recordAuditLog({
        client,
        userId: actor.id,
        userName: actorName,
        action: 'legacy_in_transit_settled',
        module: 'treasury',
        recordId: docNo,
        newValues: { amount, targetCashboxId, targetCashboxName: targetCb.name, remainingLegacyBalance: legacyCb.currentBalance, reason },
        notes: reason,
      });
      const result = {
        settledAmount: amount,
        remainingLegacyBalance: legacyCb.currentBalance,
        targetCashboxId: targetCb.id,
        targetCashboxBalance: targetCb.currentBalance,
        referenceNumber: docNo,
      };
      if (scopedIdem) await savePgIdempotency(client, scopedIdem, result);
      return result;
    });
  }

  return withJsonTransaction((db) => {
    ensureJsonTreasuryState(db);
    if (scopedIdem) {
      const dup = findJsonIdempotency(db, scopedIdem);
      if (dup) return dup;
    }
    const legacyCb = db.cashboxes.find((c) => c.id === IN_TRANSIT_ACCOUNT_ID);
    const targetCb = db.cashboxes.find((c) => c.id === targetCashboxId);
    if (!legacyCb) throw new AppError(404, 'لا يوجد سجل تاريخي لحساب أموال بالطريق', 'NOT_FOUND');
    if (!targetCb || targetCb.status !== 'active' || targetCb.isArchived || targetCb.id === IN_TRANSIT_ACCOUNT_ID || targetCb.subtype === 'in_transit') {
      throw new AppError(400, 'الخزينة المستهدفة غير نشطة أو غير صالحة', 'INVALID_TARGET');
    }
    if (amount > round2(legacyCb.currentBalance)) {
      throw new AppError(400, `المبلغ أكبر من الرصيد التاريخي المتاح (${round2(legacyCb.currentBalance)})`, 'AMOUNT_EXCEEDS_BALANCE');
    }
    legacyCb.currentBalance = round2(Number(legacyCb.currentBalance) - amount);
    targetCb.currentBalance = round2(Number(targetCb.currentBalance) + amount);
    const docNo = formatYearDocNo('LGS', nextJsonSeq(db, 'treasuryTransferNo'));
    pushJsonLedgerPair(db, {
      journalGroupId: generateServerId('JGRP'),
      debitCashbox: targetCb,
      creditCashbox: legacyCb,
      amount,
      entryType: 'legacy_in_transit_settlement',
      affectsPnl: false,
      relatedDocType: 'legacy_in_transit_settlement',
      relatedDocId: generateServerId('LGS'),
      relatedDocNumber: docNo,
      description: `تسوية يدوية معتمدة لرصيد تاريخي (${docNo}): ${reason}`,
      actor,
      entryDate: todayIso(),
      sourceKeyBase: `legacy_settle:${scopedIdem || docNo}`,
    });
    const result = {
      settledAmount: amount,
      remainingLegacyBalance: legacyCb.currentBalance,
      targetCashboxId: targetCb.id,
      targetCashboxBalance: targetCb.currentBalance,
      referenceNumber: docNo,
    };
    if (scopedIdem) saveJsonIdempotency(db, scopedIdem, result);
    return result;
  });
}

export async function getTreasuryReports(actor, { dateFrom, dateTo } = {}) {
  if (!hasGranularPermission(actor, 'canViewTreasuryReports') && actor?.role !== 'admin') {
    throw new AppError(403, 'غير مصرح لك بمشاهدة تقارير الخزائن والعهد', 'FORBIDDEN');
  }

  // Operational accounts explicitly EXCLUDE retired cb-in-transit
  const accounts = await listTreasuryAccounts(actor, { includeSystem: false, includeSuspended: true, includeLegacyInTransit: false });
  const transfers = await listTreasuryTransfers(actor, { dateFrom, dateTo });
  const reconciliations = await listReconciliations(actor);
  const legacyInTransitReview = await getLegacyInTransitReview(actor).catch(() => ({
    exists: false,
    retired: true,
    currentBalance: 0,
    hasHistoricalEntries: false,
    pendingLegacyTransfers: [],
    historicalEntries: [],
  }));

  const companyCashAccounts = accounts.filter((a) => !a.isSystem && ['main_cashbox', 'sub_cashbox', 'branch_cashbox'].includes(a.subtype));
  const bankAndWalletAccounts = accounts.filter((a) => !a.isSystem && ['bank', 'ewallet'].includes(a.subtype));
  const repCustodyAccounts = accounts.filter((a) => !a.isSystem && a.subtype === 'rep_cashbox');
  const employeeCashboxAccounts = accounts.filter((a) => !a.isSystem && a.subtype === 'employee_cashbox');

  const companyCashBalance = round2(companyCashAccounts.reduce((s, a) => s + a.currentBalance, 0));
  const bankAndWalletBalance = round2(bankAndWalletAccounts.reduce((s, a) => s + a.currentBalance, 0));
  const repCustodyBalance = round2(repCustodyAccounts.reduce((s, a) => s + a.currentBalance, 0));
  const employeeCashboxBalance = round2(employeeCashboxAccounts.reduce((s, a) => s + a.currentBalance, 0));
  const legacyInTransitBalance = round2(legacyInTransitReview.currentBalance || 0);
  const totalCompanyFunds = round2(companyCashBalance + bankAndWalletBalance + repCustodyBalance + employeeCashboxBalance);

  // Daily deposits & bank ops & pending transfers awaiting manual receipt
  const dailyDeposits = transfers.filter((t) => t.transferType === 'custody_return' && t.status === 'completed');
  const bankOperations = transfers.filter((t) => t.transferType === 'cashbox_to_bank' || t.transferType === 'bank_to_cashbox');
  const pendingTransfers = transfers.filter((t) => t.status === 'sent' || t.status === 'pending_receipt' || t.status === 'pending_send' || t.status === 'draft');

  let repCustodyMovement = [];
  let auditLogs = [];
  if (await isPgMode()) {
    const pool = getPool();
    const clParams = [];
    const clWheres = [];
    if (dateFrom) {
      clParams.push(dateFrom);
      clWheres.push(`entry_date >= $${clParams.length}`);
    }
    if (dateTo) {
      clParams.push(dateTo);
      clWheres.push(`entry_date <= $${clParams.length}`);
    }
    const clRes = await pool.query(
      `SELECT * FROM rep_custody_ledger ${clWheres.length ? `WHERE ${clWheres.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT 300`,
      clParams
    );
    repCustodyMovement = clRes.rows.map(mapPgCustodyEntry);
    try {
      const aRes = await pool.query(
        `SELECT id, user_id, user_name, action, module, record_id, details, timestamp FROM audit_logs WHERE module = 'treasury' ORDER BY timestamp DESC LIMIT 150`
      );
      auditLogs = aRes.rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        userName: r.user_name,
        action: r.action,
        module: r.module,
        recordId: r.record_id,
        details: r.details,
        timestamp: isoTimestamp(r.timestamp),
      }));
    } catch {
      auditLogs = [];
    }
  } else {
    const db = readJsonDatabase();
    ensureJsonTreasuryState(db);
    repCustodyMovement = db.repCustodyLedger
      .filter((e) => (!dateFrom || e.entryDate >= dateFrom) && (!dateTo || e.entryDate <= dateTo))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  const primaryAccount = accounts.find((a) => a.isPrimary && !a.isArchived) || accounts.find((a) => a.isDefault && !a.isArchived) || null;
  return {
    generatedAt: nowIso(),
    filters: { dateFrom: dateFrom || '', dateTo: dateTo || '' },
    primaryCashboxId: primaryAccount?.id || null,
    primaryCashboxName: primaryAccount?.name || '',
    allCashboxesBalances: accounts,
    totalFundsBreakdown: {
      companyCashBalance,
      bankAndWalletBalance,
      repCustodyBalance,
      employeeCashboxBalance,
      inTransitBalance: legacyInTransitBalance,
      totalCompanyFunds,
    },
    cashboxTransfers: transfers,
    openRepCustody: repCustodyAccounts.map((a) => ({
      representativeId: a.representativeId,
      name: a.name,
      accountCode: a.accountCode,
      currentBalance: a.currentBalance,
      status: a.status,
    })),
    employeeCashboxes: employeeCashboxAccounts.map((a) => ({
      employeeId: a.employeeId,
      name: a.name,
      accountCode: a.accountCode,
      currentBalance: a.currentBalance,
      status: a.status,
    })),
    repCustodyMovement,
    dailyDeposits,
    bankOperations,
    pendingInTransit: pendingTransfers,
    legacyInTransitReview,
    reconciliationVariances: reconciliations,
    auditLogs,
  };
}

// Offline/Sync Ordered Idempotent Batch Helper (Windows & Android)
export async function syncTreasuryBatchOperations(operations = [], actor) {
  if (!Array.isArray(operations)) {
    throw new AppError(400, 'قائمة عمليات المزامنة غير صالحة', 'VALIDATION_ERROR');
  }
  const results = [];
  // Sort by client timestamp so debits/credits execute chronologically without phantom negatives
  const sorted = [...operations].sort((a, b) =>
    String(a?.clientTimestamp || a?.createdAt || '').localeCompare(String(b?.clientTimestamp || b?.createdAt || ''))
  );
  for (const op of sorted) {
    const clientUuid = cleanStr(op?.clientUuid || op?.idempotencyKey, 128);
    if (!clientUuid) {
      results.push({ ok: false, error: 'clientUuid مطلوب لمنع التكرار أثناء المزامنة', op });
      continue;
    }
    try {
      let data = null;
      if (op.type === 'transfer') {
        data = await createTreasuryTransfer({ ...op.payload, clientUuid }, actor, { idempotencyKey: clientUuid });
      } else if (op.type === 'custody_handover') {
        data = await recordCustodyHandover({ ...op.payload, clientUuid }, actor, { idempotencyKey: clientUuid });
      } else if (op.type === 'custody_collection') {
        data = await recordCustodyCustomerCollection({ ...op.payload, clientUuid }, actor, { idempotencyKey: clientUuid });
      } else if (op.type === 'custody_deposit') {
        data = await recordCustodyDeposit({ ...op.payload, clientUuid }, actor, { idempotencyKey: clientUuid });
      } else if (op.type === 'custody_expense') {
        data = await createCustodyExpense({ ...op.payload, clientUuid }, actor, { idempotencyKey: clientUuid });
      } else if (op.type === 'custody_settlement') {
        data = await createCustodySettlement({ ...op.payload, clientUuid }, actor, { idempotencyKey: clientUuid });
      } else {
        throw new AppError(400, `نوع عملية مزامنة غير مدعوم: ${op.type}`, 'UNSUPPORTED_SYNC_OP');
      }
      results.push({ ok: true, clientUuid, type: op.type, data });
    } catch (err) {
      results.push({ ok: false, clientUuid, type: op.type, code: err?.code || 'ERROR', error: err?.message || String(err) });
    }
  }
  return { processed: results.length, succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
}
