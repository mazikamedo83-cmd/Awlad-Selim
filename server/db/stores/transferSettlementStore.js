import { getPool, withTransaction, isUsingInjectedPool } from '../postgres.js';
import { readJsonDatabase, withJsonTransaction, nextJsonSequence } from '../jsonLedger.js';
import { isPgMode, isoTimestamp, isoDateOnly, hasGranularPerm } from './mode.js';
import { generateServerId } from '../../utils/crypto.js';
import { AppError, nowIso, todayIso, round2, round3 } from '../../utils/errors.js';
import {
  buildScopedIdemKey,
  findPgIdempotency,
  savePgIdempotency,
  findJsonIdempotency,
  saveJsonIdempotency,
} from '../../utils/idempotency.js';
import { recordAuditLog } from './authStore.js';
import { getRepresentativeByUserId } from './catalogStore.js';
import {
  IN_TRANSIT_ACCOUNT_ID,
  ensureRepCustodyCashboxPg,
  ensureRepCustodyCashboxJson,
} from './treasuryStore.js';

function safeActorName(actor) {
  return String(actor?.fullName || actor?.username || 'النظام').trim().slice(0, 120);
}

function cleanStr(v, maxLen = 128) {
  if (v === undefined || v === null) return '';
  return String(v).trim().slice(0, maxLen);
}

export function deriveTransferLifecycleStatus(rawStatus, rawLifecycle = '') {
  const lc = String(rawLifecycle || '').trim().toLowerCase();
  if (lc === 'settled') return 'settled';
  const st = String(rawStatus || '').trim().toLowerCase();
  if (st === 'settled') return 'settled';
  if (st === 'received') return 'received';
  if (st === 'executed' || st === 'sent') return 'sent';
  if (st === 'rejected') return 'rejected';
  if (st === 'cancelled') return 'cancelled';
  if (lc === 'received' || lc === 'sent' || lc === 'rejected' || lc === 'cancelled') return lc;
  return 'draft';
}

export function isDisallowedMainCashbox(cb) {
  if (!cb) return true;
  const id = String(cb.id || '');
  const sub = String(cb.subtype || '').toLowerCase();
  const status = String(cb.status || 'active').toLowerCase();
  const archived = Boolean(cb.is_archived ?? cb.isArchived);
  return (
    id === IN_TRANSIT_ACCOUNT_ID ||
    sub === 'in_transit' ||
    sub === 'rep_cashbox' ||
    sub === 'employee_cashbox' ||
    archived ||
    status !== 'active'
  );
}

export async function resolveMainDrawerCashboxPg(client, preferredCashboxId = '') {
  const cleanId = cleanStr(preferredCashboxId, 64);
  if (cleanId) {
    const res = await client.query(`SELECT * FROM cashboxes WHERE id = $1 LIMIT 1`, [cleanId]);
    const cb = res.rows[0];
    if (!cb) throw new AppError(404, 'الخزينة الرئيسية المحددة غير موجودة', 'CASHBOX_NOT_FOUND');
    if (isDisallowedMainCashbox(cb)) {
      throw new AppError(
        400,
        'يجب اختيار خزينة تشغيلية فعّالة وليس خزنة عهدة أو حسابًا موقوفًا',
        'INVALID_MAIN_CASHBOX'
      );
    }
    return cb;
  }
  const res = await client.query(
    `SELECT * FROM cashboxes
     WHERE id <> $1
       AND COALESCE(is_archived, FALSE) = FALSE
       AND COALESCE(status, 'active') = 'active'
       AND COALESCE(subtype, 'main_cashbox') NOT IN ('in_transit', 'rep_cashbox', 'employee_cashbox')
     ORDER BY
       COALESCE(is_primary, FALSE) DESC,
       COALESCE(is_default, FALSE) DESC,
       created_at ASC,
       id ASC
     LIMIT 1`,
    [IN_TRANSIT_ACCOUNT_ID]
  );
  const cb = res.rows[0];
  if (!cb) {
    throw new AppError(404, 'لا توجد خزينة رئيسية مفعّلة في النظام — يرجى إنشاء خزينة وتعيينها كرئيسية', 'MAIN_CASHBOX_NOT_FOUND');
  }
  return cb;
}

export function resolveMainDrawerCashboxJson(db, preferredCashboxId = '') {
  const list = Array.isArray(db.cashboxes) ? db.cashboxes : [];
  const cleanId = cleanStr(preferredCashboxId, 64);
  if (cleanId) {
    const cb = list.find((c) => c.id === cleanId);
    if (!cb) throw new AppError(404, 'الخزينة الرئيسية المحددة غير موجودة', 'CASHBOX_NOT_FOUND');
    if (isDisallowedMainCashbox(cb)) {
      throw new AppError(
        400,
        'يجب اختيار خزينة تشغيلية فعّالة وليس خزنة عهدة أو حسابًا موقوفًا',
        'INVALID_MAIN_CASHBOX'
      );
    }
    return cb;
  }
  const eligible = list.filter((c) => !isDisallowedMainCashbox(c) && !c.isArchived && c.status !== 'suspended');
  const drawer =
    eligible.find((c) => Boolean(c.isPrimary)) ||
    eligible.find((c) => Boolean(c.isDefault)) ||
    eligible[0];
  if (!drawer) {
    throw new AppError(404, 'لا توجد خزينة رئيسية مفعّلة في النظام — يرجى إنشاء خزينة وتعيينها كرئيسية', 'MAIN_CASHBOX_NOT_FOUND');
  }
  return drawer;
}

function formatYearDoc(prefix, seq, width = 5) {
  return `${prefix}-${new Date().getFullYear()}-${String(seq).padStart(width, '0')}`;
}

export async function nextSettlementBatchNumberPg(client) {
  try {
    const r = await client.query(`SELECT nextval('seq_rep_settlement_batch_no') AS n`);
    return formatYearDoc('SET', Number(r.rows[0]?.n || 1), 5);
  } catch {
    const r = await client.query(`SELECT COUNT(*)::int AS cnt FROM rep_settlement_batches`);
    return formatYearDoc('SET', Number(r.rows[0]?.cnt || 0) + 1, 5);
  }
}

export async function nextTransferDocNumberPg(client, seqName, prefix) {
  try {
    const r = await client.query(`SELECT nextval('${seqName}') AS n`);
    return formatYearDoc(prefix, Number(r.rows[0]?.n || 1), 5);
  } catch {
    const col = prefix === 'TINV' ? 'goods_transfer_invoice_number' : 'financial_voucher_number';
    const r = await client.query(`SELECT COUNT(*)::int AS cnt FROM rep_item_transfers WHERE ${col} IS NOT NULL`);
    return formatYearDoc(prefix, Number(r.rows[0]?.cnt || 0) + 1, 5);
  }
}

function parseJsonArray(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseJsonObj(val) {
  if (val && typeof val === 'object' && !Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

function normalizeJsonSettlementBatch(batch) {
  if (!batch) return null;
  const ops = Array.isArray(batch.operationsSnapshot) ? batch.operationsSnapshot : [];
  const keys = Array.isArray(batch.operationKeys) ? batch.operationKeys : [];
  const remGoods = Array.isArray(batch.remainingGoodsSnapshot) ? batch.remainingGoodsSnapshot : [];
  const summary = batch.summary && typeof batch.summary === 'object' ? batch.summary : {};
  const totals = summary.totals && typeof summary.totals === 'object' ? summary.totals : {};
  return {
    ...batch,
    operationsCount: Number.isFinite(Number(batch.operationsCount))
      ? Number(batch.operationsCount)
      : (keys.length || ops.length),
    remainingGoodsQty: round3(
      batch.remainingGoodsQty ??
        totals.remainingGoodsQty ??
        remGoods.reduce((s, g) => s + Number(g?.remainingQty || 0), 0)
    ),
    remainingGoodsValue: round2(
      batch.remainingGoodsValue ??
        totals.remainingGoodsValue ??
        remGoods.reduce((s, g) => s + Number(g?.estimatedValue || 0), 0)
    ),
    targetCashboxId: batch.targetCashboxId || batch.mainCashboxId || undefined,
    targetCashboxName: batch.targetCashboxName || batch.mainCashboxName || '',
    sentBy: batch.sentBy || batch.senderName || '',
    sentByUserId: batch.sentByUserId || batch.senderUserId || undefined,
    receivedBy: batch.receivedBy || batch.receivedByName || '',
    settledBy: batch.settledBy || batch.settledByName || '',
  };
}

function mapPgSettlementBatch(row) {
  if (!row) return null;
  const ops = parseJsonArray(row.operations_snapshot);
  const keys = parseJsonArray(row.operation_keys);
  const remGoods = parseJsonArray(row.remaining_goods_snapshot);
  const summary = parseJsonObj(row.summary_json);
  const totals = summary.totals && typeof summary.totals === 'object' ? summary.totals : {};
  return {
    id: row.id,
    batchNumber: row.batch_number,
    idempotencyKey: row.idempotency_key,
    representativeId: row.representative_id,
    representativeName: row.representative_name || '',
    transferOrderId: row.transfer_order_id || undefined,
    transferOrderNumber: row.transfer_order_number || undefined,
    senderUserId: row.sender_user_id,
    senderName: row.sender_name || '',
    sentBy: row.sender_name || '',
    sentByUserId: row.sender_user_id,
    lifecycleStatus: row.lifecycle_status || 'sent',
    totalSalesAmount: round2(row.total_sales_amount || 0),
    totalPurchasesAmount: round2(row.total_purchases_amount || 0),
    totalCollectionsAmount: round2(row.total_collections_amount || 0),
    totalReturnsAmount: round2(row.total_returns_amount || 0),
    totalExpensesAmount: round2(row.total_expenses_amount || 0),
    totalTransfersAmount: round2(row.total_transfers_amount || 0),
    goodsValueAmount: round2(row.goods_value_amount || 0),
    attachedCashAmount: round2(row.attached_cash_amount || 0),
    remainingGoodsQty: round3(
      totals.remainingGoodsQty ?? remGoods.reduce((s, g) => s + Number(g?.remainingQty || 0), 0)
    ),
    remainingGoodsValue: round2(
      totals.remainingGoodsValue ?? remGoods.reduce((s, g) => s + Number(g?.estimatedValue || 0), 0)
    ),
    cashOwedAmount: round2(row.cash_owed_amount || 0),
    netSettlementAmount: round2(row.net_settlement_amount || 0),
    cashSettledAmount: round2(row.cash_settled_amount || 0),
    mainCashboxId: row.main_cashbox_id || undefined,
    mainCashboxName: row.main_cashbox_name || '',
    targetCashboxId: row.main_cashbox_id || undefined,
    targetCashboxName: row.main_cashbox_name || '',
    operationsCount: keys.length || ops.length,
    operationsSnapshot: ops,
    operationKeys: keys,
    remainingGoodsSnapshot: remGoods,
    summary,
    repCopyRetained: Boolean(row.rep_copy_retained),
    notes: row.notes || '',
    settlementNotes: row.settlement_notes || '',
    sentAt: row.sent_at ? isoTimestamp(row.sent_at) : undefined,
    receivedByUserId: row.received_by_user_id || undefined,
    receivedByName: row.received_by_name || '',
    receivedBy: row.received_by_name || '',
    receivedAt: row.received_at ? isoTimestamp(row.received_at) : undefined,
    settledByUserId: row.settled_by_user_id || undefined,
    settledByName: row.settled_by_name || '',
    settledBy: row.settled_by_name || '',
    settledAt: row.settled_at ? isoTimestamp(row.settled_at) : undefined,
    createdAt: isoTimestamp(row.created_at),
    updatedAt: isoTimestamp(row.updated_at),
  };
}

function canViewRepSettlementBatches(user) {
  if (!user || user.role === 'customer') return false;
  if (user.role === 'admin' || user.role === 'manager' || user.role === 'representative') return true;
  return [
    'canManageReps',
    'canApproveRepCustody',
    'canManageCashboxes',
    'canManageTransfers',
  ].some((permission) => hasGranularPerm(user, permission));
}

function canViewRepPendingOperations(user) {
  if (!user || user.role === 'customer') return false;
  if (user.role === 'admin' || user.role === 'manager' || user.role === 'representative') return true;
  return hasGranularPerm(user, 'canViewRepCustody') ||
    hasGranularPerm(user, 'canViewRepStatement');
}

function canAdminSettle(user) {
  if (!user || user.role === 'customer' || user.role === 'representative') return false;
  if (user.role === 'admin' || user.role === 'manager') return true;
  const p = user.permissions || {};
  return Boolean(
    p.canApprove ||
    p.canReceive ||
    p.canManageTransfers ||
    p.canManageReps ||
    p.canManageCashboxes ||
    p.canManageAccounts
  );
}

/**
 * Helper to insert a single idempotent rep_custody_ledger row inside a PG tx
 * (safe against pg-mem and live PostgreSQL).
 */
export async function appendRepCustodyLedgerPgTx(client, {
  sourceKey,
  representativeId,
  representativeName,
  custodyCashboxId,
  entryType,
  direction,
  amount,
  balanceAfter,
  relatedTransferId = null,
  relatedTransferNumber = '',
  linkedRepTransferId = null,
  linkedRepTransferNumber = '',
  entryDate = todayIso(),
  notes = '',
  actor,
}) {
  const existing = await client.query(
    `SELECT id FROM rep_custody_ledger WHERE source_key = $1 LIMIT 1`,
    [sourceKey]
  );
  if (existing.rows[0]) return null;
  let seqNo = 1;
  try {
    const seqRes = await client.query(`SELECT nextval('seq_custody_entry_no') AS n`);
    seqNo = Number(seqRes.rows[0]?.n || 1);
  } catch {
    const cRes = await client.query(`SELECT COUNT(*)::int AS cnt FROM rep_custody_ledger`);
    seqNo = Number(cRes.rows[0]?.cnt || 0) + 1;
  }
  const id = generateServerId('CLD');
  const entryNo = formatYearDoc('CL', seqNo, 5);
  await client.query(
    `INSERT INTO rep_custody_ledger (
      id, entry_number, source_key, representative_id, representative_name,
      custody_cashbox_id, entry_type, direction, amount, balance_after, status, affects_pnl,
      related_transfer_id, related_transfer_number,
      linked_rep_transfer_id, linked_rep_transfer_number,
      entry_date, notes, created_by_user_id, created_by_name
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'posted',FALSE,$11,$12,$13,$14,$15,$16,$17,$18
    )`,
    [
      id,
      entryNo,
      sourceKey,
      representativeId,
      representativeName || '',
      custodyCashboxId,
      entryType,
      direction,
      round2(amount),
      round2(balanceAfter),
      relatedTransferId,
      relatedTransferNumber || '',
      linkedRepTransferId,
      linkedRepTransferNumber || '',
      entryDate,
      notes || '',
      actor?.id || null,
      safeActorName(actor),
    ]
  );
  return { id, entryNumber: entryNo };
}

export function appendRepCustodyLedgerJsonTx(db, {
  sourceKey,
  representativeId,
  representativeName,
  custodyCashboxId,
  entryType,
  direction,
  amount,
  balanceAfter,
  relatedTransferId = null,
  relatedTransferNumber = '',
  linkedRepTransferId = null,
  linkedRepTransferNumber = '',
  entryDate = todayIso(),
  notes = '',
  actor,
}) {
  if (!Array.isArray(db.repCustodyLedger)) db.repCustodyLedger = [];
  if (db.repCustodyLedger.some((e) => e.sourceKey === sourceKey)) return null;
  const seqNo = nextJsonSequence(db, 'custodyEntryNo', db.repCustodyLedger, 'entryNumber', /(\d+)$/);
  const entry = {
    id: generateServerId('CLD'),
    entryNumber: formatYearDoc('CL', seqNo, 5),
    sourceKey,
    representativeId,
    representativeName: representativeName || '',
    custodyCashboxId,
    entryType,
    direction,
    amount: round2(amount),
    balanceAfter: round2(balanceAfter),
    status: 'posted',
    affectsPnl: false,
    relatedTransferId: relatedTransferId || undefined,
    relatedTransferNumber: relatedTransferNumber || '',
    linkedRepTransferId: linkedRepTransferId || undefined,
    linkedRepTransferNumber: linkedRepTransferNumber || '',
    entryDate,
    notes: notes || '',
    createdByUserId: actor?.id || undefined,
    createdByName: safeActorName(actor),
    createdAt: nowIso(),
  };
  db.repCustodyLedger.unshift(entry);
  return entry;
}

/**
 * Post attached cash handover from main cashbox ("الدرج") to rep's personal custody cashbox
 * atomically when the representative confirms receipt of a transfer order.
 * Strictly idempotent — never runs twice for the same transfer order or cash transfer.
 */
export async function settleAttachedCashOnTransferReceivePgTx(client, transferRow, actor, now, dateStr) {
  const attachedCashTxId = transferRow.attached_cash_transfer_id;
  const attachedAmount = round2(transferRow.attached_cash_amount || 0);
  if (!attachedCashTxId || attachedAmount <= 0) return null;

  const trRes = await client.query(`SELECT * FROM rep_transfers WHERE id = $1 FOR UPDATE`, [attachedCashTxId]);
  const rt = trRes.rows[0];
  if (!rt) return null;
  if (rt.status === 'received') {
    return { alreadyReceived: true, transferId: rt.id, transferNumber: rt.transfer_number, amount: attachedAmount };
  }
  if (rt.status === 'rejected' || rt.status === 'cancelled') return null;

  const amount = round2(rt.amount || attachedAmount);
  const mainCb = await resolveMainDrawerCashboxPg(client, rt.cashbox_id || transferRow.cashbox_id);
  const mainCbLocked = (await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [mainCb.id])).rows[0];
  const nextMainBal = round2(Number(mainCbLocked.current_balance || 0) - amount);
  await client.query(`UPDATE cashboxes SET current_balance = $1 WHERE id = $2`, [nextMainBal, mainCbLocked.id]);

  // Ensure rep's 1:1 personal custody cashbox and credit it
  const repCb = await ensureRepCustodyCashboxPg(client, transferRow.representative_id, transferRow.representative_name);
  const repCbLocked = (await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [repCb.id])).rows[0];
  const nextRepCbBal = round2(Number(repCbLocked.current_balance || 0) + amount);
  await client.query(`UPDATE cashboxes SET current_balance = $1 WHERE id = $2`, [nextRepCbBal, repCbLocked.id]);

  // Update representative.current_balance
  const repRes = await client.query(`SELECT id, current_balance FROM representatives WHERE id = $1 FOR UPDATE`, [transferRow.representative_id]);
  if (repRes.rows[0]) {
    const nextRepBal = round2(Number(repRes.rows[0].current_balance || 0) + amount);
    await client.query(`UPDATE representatives SET current_balance = $1 WHERE id = $2`, [nextRepBal, transferRow.representative_id]);
  }

  // Record financial transaction on main cashbox ("الدرج")
  const txId = generateServerId('FT');
  let ftSeq = 1;
  try {
    const r = await client.query(`SELECT nextval('seq_fin_tx_no') AS n`);
    ftSeq = Number(r.rows[0]?.n || 1);
  } catch {
    const r = await client.query(`SELECT COUNT(*)::int AS cnt FROM financial_transactions`);
    ftSeq = Number(r.rows[0]?.cnt || 0) + 1;
  }
  const txNum = `TRX-${String(ftSeq).padStart(6, '0')}`;
  await client.query(
    `INSERT INTO financial_transactions (
      id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after,
      category, related_entity_id, related_entity_name, related_doc_type, related_doc_id, related_doc_number,
      linked_rep_transfer_id, linked_rep_transfer_number,
      description, notes, created_by_user_id, created_by, created_at
    ) VALUES ($1,$2,$3,'rep_transfer',$4,$5,$6,$7,$8,$9,$10,'rep_transfer',$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
    [
      txId,
      txNum,
      dateStr,
      amount,
      mainCbLocked.id,
      mainCbLocked.name,
      nextMainBal,
      'صرف عهدة ونقدية لمندوب',
      transferRow.representative_id,
      transferRow.representative_name || '',
      rt.id,
      rt.transfer_number,
      transferRow.id,
      transferRow.request_number,
      `صرف عهدة مالية مرفقة بأمر التحويل ${transferRow.request_number} (سند ${transferRow.financial_voucher_number || rt.transfer_number})`,
      rt.notes || '',
      actor.id,
      safeActorName(actor),
      now,
    ]
  );

  // Record in rep_custody_ledger with unique source_key
  await appendRepCustodyLedgerPgTx(client, {
    sourceKey: `transfer_order_cash:${transferRow.id}:${rt.id}`,
    representativeId: transferRow.representative_id,
    representativeName: transferRow.representative_name || '',
    custodyCashboxId: repCbLocked.id,
    entryType: 'handover_in',
    direction: 'in',
    amount,
    balanceAfter: nextRepCbBal,
    relatedTransferId: rt.id,
    relatedTransferNumber: rt.transfer_number,
    linkedRepTransferId: transferRow.id,
    linkedRepTransferNumber: transferRow.request_number,
    entryDate: dateStr,
    notes: `استلام عهدة مالية مرفقة بأمر التحويل ${transferRow.request_number} (${transferRow.financial_voucher_number || rt.transfer_number})`,
    actor,
  });

  // Mark linked rep_transfers as received
  const prevTrail = parseJsonArray(rt.audit_trail);
  const nextTrail = [
    ...prevTrail,
    {
      timestamp: now,
      action: `تأكيد استلام النقدية المرفقة تلقائياً عند استلام أمر التحويل ${transferRow.request_number}`,
      user: safeActorName(actor),
      note: '',
    },
  ];
  await client.query(
    `UPDATE rep_transfers SET status = 'received', confirmed_at = $1, confirmed_by = $2, audit_trail = $3 WHERE id = $4`,
    [now, safeActorName(actor), JSON.stringify(nextTrail), rt.id]
  );

  return {
    alreadyReceived: false,
    transferId: rt.id,
    transferNumber: rt.transfer_number,
    amount,
    mainCashboxId: mainCbLocked.id,
    mainCashboxBalanceAfter: nextMainBal,
    repCashboxId: repCbLocked.id,
    repCashboxBalanceAfter: nextRepCbBal,
  };
}

export function settleAttachedCashOnTransferReceiveJsonTx(db, transferReq, actor, now, dateStr) {
  const attachedCashTxId = transferReq.attachedCashTransferId;
  const attachedAmount = round2(transferReq.attachedCashAmount || 0);
  if (!attachedCashTxId || attachedAmount <= 0) return null;

  const rt = (db.repTransfers || []).find((t) => t.id === attachedCashTxId);
  if (!rt) return null;
  if (rt.status === 'received') {
    return { alreadyReceived: true, transferId: rt.id, transferNumber: rt.transferNumber, amount: attachedAmount };
  }
  if (rt.status === 'rejected' || rt.status === 'cancelled') return null;

  const amount = round2(rt.amount || attachedAmount);
  const mainCb = resolveMainDrawerCashboxJson(db, rt.cashboxId || transferReq.cashboxId);
  mainCb.currentBalance = round2(Number(mainCb.currentBalance || 0) - amount);

  const repCb = ensureRepCustodyCashboxJson(db, transferReq.representativeId);
  repCb.currentBalance = round2(Number(repCb.currentBalance || 0) + amount);

  const rep = (db.representatives || []).find((r) => r.id === transferReq.representativeId);
  if (rep) {
    rep.currentBalance = round2(Number(rep.currentBalance || 0) + amount);
  }

  if (!Array.isArray(db.financialTransactions)) db.financialTransactions = [];
  const ftSeq = nextJsonSequence(db, 'finTxNo', db.financialTransactions, 'transactionNumber', /^TRX-(\d+)$/i);
  db.financialTransactions.unshift({
    id: generateServerId('FT'),
    transactionNumber: `TRX-${String(ftSeq).padStart(6, '0')}`,
    date: dateStr,
    type: 'rep_transfer',
    cashboxId: mainCb.id,
    cashboxName: mainCb.name,
    balanceAfter: mainCb.currentBalance,
    amount,
    category: 'صرف عهدة ونقدية لمندوب',
    relatedDocType: 'rep_transfer',
    relatedDocId: rt.id,
    relatedDocNumber: rt.transferNumber,
    relatedEntityId: transferReq.representativeId,
    partyId: transferReq.representativeId,
    partyName: transferReq.representativeName || '',
    linkedRepTransferId: transferReq.id,
    linkedRepTransferNumber: transferReq.requestNumber,
    description: `صرف عهدة مالية مرفقة بأمر التحويل ${transferReq.requestNumber} (سند ${transferReq.financialVoucherNumber || rt.transferNumber})`,
    notes: rt.notes || '',
    createdByUserId: actor.id,
    createdBy: safeActorName(actor),
    createdAt: now,
  });

  appendRepCustodyLedgerJsonTx(db, {
    sourceKey: `transfer_order_cash:${transferReq.id}:${rt.id}`,
    representativeId: transferReq.representativeId,
    representativeName: transferReq.representativeName || '',
    custodyCashboxId: repCb.id,
    entryType: 'handover_in',
    direction: 'in',
    amount,
    balanceAfter: repCb.currentBalance,
    relatedTransferId: rt.id,
    relatedTransferNumber: rt.transferNumber,
    linkedRepTransferId: transferReq.id,
    linkedRepTransferNumber: transferReq.requestNumber,
    entryDate: dateStr,
    notes: `استلام عهدة مالية مرفقة بأمر التحويل ${transferReq.requestNumber} (${transferReq.financialVoucherNumber || rt.transferNumber})`,
    actor,
  });

  rt.status = 'received';
  rt.confirmedAt = now;
  rt.confirmedBy = safeActorName(actor);
  rt.auditTrail = [
    ...(Array.isArray(rt.auditTrail) ? rt.auditTrail : []),
    {
      timestamp: now,
      action: `تأكيد استلام النقدية المرفقة تلقائياً عند استلام أمر التحويل ${transferReq.requestNumber}`,
      user: safeActorName(actor),
      note: '',
    },
  ];

  return {
    alreadyReceived: false,
    transferId: rt.id,
    transferNumber: rt.transferNumber,
    amount,
    mainCashboxId: mainCb.id,
    mainCashboxBalanceAfter: mainCb.currentBalance,
    repCashboxId: repCb.id,
    repCashboxBalanceAfter: repCb.currentBalance,
  };
}

/**
 * Aggregate ALL pending (unsent / unsettled) operations for a representative.
 * Excludes any operation whose key (`kind:id`) is already included in an active
 * (`sent` | `received` | `settled`) settlement batch.
 */
export async function getPendingRepOperationsSummary({ representativeId, transferOrderId } = {}, actor) {
  if (!canViewRepPendingOperations(actor)) {
    throw new AppError(403, 'ليس لديك صلاحية عرض ملخص عمليات المندوب', 'FORBIDDEN_REP_OPERATIONS_VIEW');
  }
  const isRep = actor.role === 'representative';
  const hideCosts = isRep && !actor.permissions?.canViewReports && !actor.permissions?.canManagePurchases;
  let targetRepId = cleanStr(representativeId, 64);

  if (isRep) {
    const repProfile = await getRepresentativeByUserId(actor.id);
    if (!repProfile) {
      throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
    }
    if (targetRepId && targetRepId !== repProfile.id) {
      throw new AppError(403, 'غير مصرح للمندوب بعرض عمليات مندوب آخر', 'FORBIDDEN');
    }
    targetRepId = repProfile.id;
  }
  if (!targetRepId) {
    throw new AppError(400, 'يجب تحديد المندوب', 'REP_REQUIRED');
  }

  const cleanTransferId = cleanStr(transferOrderId, 64);
  const operations = [];
  const remainingGoods = [];
  let representative = null;
  let transferOrder = null;
  let repCashboxBalance = 0;
  let repCashboxId = '';
  let repCashboxName = '';
  let alreadySentKeys = new Set();

  if (await isPgMode()) {
    const pool = getPool();
    const repRes = await pool.query(`SELECT * FROM representatives WHERE id = $1 LIMIT 1`, [targetRepId]);
    const rRow = repRes.rows[0];
    if (!rRow) throw new AppError(404, 'المندوب غير موجود', 'REP_NOT_FOUND');
    representative = {
      id: rRow.id,
      name: rRow.name,
      userId: rRow.user_id || undefined,
      warehouseId: rRow.warehouse_id || undefined,
      currentBalance: round2(rRow.current_balance || 0),
    };

    if (cleanTransferId) {
      const trRes = await pool.query(
        `SELECT * FROM rep_item_transfers WHERE id = $1 OR request_number = $1 LIMIT 1`,
        [cleanTransferId]
      );
      if (trRes.rows[0]) {
        const t = trRes.rows[0];
        if (t.representative_id !== targetRepId && t.sender_representative_id !== targetRepId) {
          throw new AppError(403, 'أمر التحويل لا يخص هذا المندوب', 'FORBIDDEN_TRANSFER_ACCESS');
        }
        transferOrder = {
          id: t.id,
          requestNumber: t.request_number,
          date: isoDateOnly(t.date),
          status: t.status,
          lifecycleStatus: deriveTransferLifecycleStatus(t.status, t.lifecycle_status),
          goodsTotalValue: round2(t.goods_total_value || 0),
          attachedCashAmount: round2(t.attached_cash_amount || 0),
          goodsTransferInvoiceNumber: t.goods_transfer_invoice_number || undefined,
          financialVoucherNumber: t.financial_voucher_number || undefined,
        };
      }
    }

    // Load keys already sent in active settlement batches
    const batchRes = await pool.query(
      `SELECT operation_keys FROM rep_settlement_batches
       WHERE representative_id = $1 AND lifecycle_status IN ('sent', 'received', 'settled')`,
      [targetRepId]
    );
    for (const b of batchRes.rows) {
      for (const k of parseJsonArray(b.operation_keys)) alreadySentKeys.add(String(k));
    }

    // Rep personal custody cashbox
    const cbRes = await pool.query(
      `SELECT id, name, current_balance FROM cashboxes WHERE representative_id = $1 AND subtype = 'rep_cashbox' LIMIT 1`,
      [targetRepId]
    );
    if (cbRes.rows[0]) {
      repCashboxId = cbRes.rows[0].id;
      repCashboxName = cbRes.rows[0].name;
      repCashboxBalance = round2(cbRes.rows[0].current_balance || 0);
    } else {
      repCashboxBalance = representative.currentBalance;
    }

    // 1. Invoices (sales & purchases)
    const invRes = await pool.query(
      `SELECT id, invoice_number, type, date, customer_name, supplier_name, grand_total, paid_amount, remaining_amount, status,
              created_by, created_at, linked_rep_transfer_id, linked_rep_transfer_number
       FROM invoices
       WHERE status <> 'cancelled'
         AND (
           representative_id = $1
           OR ($2 <> '' AND linked_rep_transfer_id = $2)
         )
       ORDER BY created_at ASC`,
      [targetRepId, transferOrder?.id || '']
    );
    const repInvIds = new Set();
    for (const inv of invRes.rows) {
      if (transferOrder && inv.linked_rep_transfer_id && inv.linked_rep_transfer_id !== transferOrder.id) continue;
      repInvIds.add(inv.id);
      const isPurchase = inv.type === 'purchase';
      if (hideCosts && isPurchase) continue;
      const key = `${isPurchase ? 'purchase_invoice' : 'sales_invoice'}:${inv.id}`;
      if (alreadySentKeys.has(key)) continue;
      operations.push({
        key,
        kind: isPurchase ? 'purchase_invoice' : 'sales_invoice',
        kindLabel: isPurchase ? 'فاتورة مشتريات' : 'فاتورة مبيعات',
        id: inv.id,
        docNumber: inv.invoice_number,
        date: isoDateOnly(inv.date),
        createdAt: isoTimestamp(inv.created_at),
        createdBy: inv.created_by || '',
        partyName: isPurchase ? (inv.supplier_name || '') : (inv.customer_name || ''),
        amount: round2(inv.grand_total || 0),
        paidAmount: round2(inv.paid_amount || 0),
        remainingAmount: round2(inv.remaining_amount || 0),
        status: inv.status,
        reference: inv.linked_rep_transfer_number || transferOrder?.requestNumber || '',
        linkedRepTransferId: inv.linked_rep_transfer_id || undefined,
      });
    }

    // 2. Invoice payments (collections)
    const payRes = await pool.query(
      `SELECT p.id, p.invoice_id, p.invoice_number, p.amount, p.date, p.payment_method, p.notes, p.created_by, p.created_at,
              p.linked_rep_transfer_id, p.linked_rep_transfer_number, i.representative_id, i.customer_name
       FROM invoice_payments p
       LEFT JOIN invoices i ON i.id = p.invoice_id
       WHERE i.representative_id = $1 OR ($2 <> '' AND p.linked_rep_transfer_id = $2)
       ORDER BY p.created_at ASC`,
      [targetRepId, transferOrder?.id || '']
    );
    for (const p of payRes.rows) {
      if (transferOrder && p.linked_rep_transfer_id && p.linked_rep_transfer_id !== transferOrder.id) continue;
      const key = `invoice_payment:${p.id}`;
      if (alreadySentKeys.has(key)) continue;
      operations.push({
        key,
        kind: 'collection',
        kindLabel: 'تحصيل عميل',
        id: p.id,
        docNumber: p.invoice_number || p.id,
        date: isoDateOnly(p.date),
        createdAt: isoTimestamp(p.created_at),
        createdBy: p.created_by || '',
        partyName: p.customer_name || '',
        amount: round2(p.amount || 0),
        paidAmount: round2(p.amount || 0),
        status: 'posted',
        reference: p.linked_rep_transfer_number || p.invoice_number || '',
        linkedRepTransferId: p.linked_rep_transfer_id || undefined,
      });
    }

    // 3. Custody ledger collections (non-invoice collections)
    const clRes = await pool.query(
      `SELECT * FROM rep_custody_ledger
       WHERE representative_id = $1 AND entry_type = 'collection_in'
       ORDER BY created_at ASC`,
      [targetRepId]
    );
    for (const cl of clRes.rows) {
      if (transferOrder && cl.linked_rep_transfer_id && cl.linked_rep_transfer_id !== transferOrder.id) continue;
      const key = `custody_collection:${cl.id}`;
      if (alreadySentKeys.has(key)) continue;
      operations.push({
        key,
        kind: 'collection',
        kindLabel: 'تحصيل عهدة مالية',
        id: cl.id,
        docNumber: cl.entry_number,
        date: isoDateOnly(cl.entry_date),
        createdAt: isoTimestamp(cl.created_at),
        createdBy: cl.created_by_name || '',
        partyName: cl.related_customer_name || '',
        amount: round2(cl.amount || 0),
        paidAmount: round2(cl.amount || 0),
        status: cl.status || 'posted',
        reference: cl.linked_rep_transfer_number || cl.related_invoice_number || '',
        linkedRepTransferId: cl.linked_rep_transfer_id || undefined,
      });
    }

    // 4. Returns
    const retRes = await pool.query(
      `SELECT r.id, r.return_number, r.type, r.date, r.original_invoice_id, r.original_invoice_number,
              r.grand_total, r.refund_type, r.reason, r.created_by, r.created_at,
              r.linked_rep_transfer_id, r.linked_rep_transfer_number, i.representative_id, i.customer_name, i.supplier_name
       FROM invoice_returns r
       LEFT JOIN invoices i ON i.id = r.original_invoice_id
       WHERE i.representative_id = $1 OR ($2 <> '' AND r.linked_rep_transfer_id = $2)
       ORDER BY r.created_at ASC`,
      [targetRepId, transferOrder?.id || '']
    );
    for (const r of retRes.rows) {
      if (transferOrder && r.linked_rep_transfer_id && r.linked_rep_transfer_id !== transferOrder.id) continue;
      if (hideCosts && r.type === 'purchase_return') continue;
      const key = `invoice_return:${r.id}`;
      if (alreadySentKeys.has(key)) continue;
      operations.push({
        key,
        kind: 'return',
        kindLabel: r.type === 'purchase_return' ? 'مرتجع مشتريات' : 'مرتجع مبيعات',
        id: r.id,
        docNumber: r.return_number,
        date: isoDateOnly(r.date),
        createdAt: isoTimestamp(r.created_at),
        createdBy: r.created_by || '',
        partyName: r.type === 'purchase_return' ? (r.supplier_name || '') : (r.customer_name || ''),
        amount: round2(r.grand_total || 0),
        status: r.refund_type || 'posted',
        reference: r.linked_rep_transfer_number || r.original_invoice_number || '',
        linkedRepTransferId: r.linked_rep_transfer_id || undefined,
      });
    }

    // 5. Expenses (custody expenses & standalone/linked expenses_incomes without double-counting)
    const linkedExpenseIncomeIds = new Set();
    const ceRes = await pool.query(
      `SELECT * FROM rep_custody_expenses WHERE representative_id = $1 AND status <> 'rejected' AND status <> 'cancelled' ORDER BY created_at ASC`,
      [targetRepId]
    );
    for (const ce of ceRes.rows) {
      if (ce.linked_expense_income_id) linkedExpenseIncomeIds.add(String(ce.linked_expense_income_id));
      if (transferOrder && ce.linked_rep_transfer_id && ce.linked_rep_transfer_id !== transferOrder.id) continue;
      const key = `custody_expense:${ce.id}`;
      if (alreadySentKeys.has(key)) continue;
      operations.push({
        key,
        kind: 'expense',
        kindLabel: `مصروف (${ce.category || 'ميداني'})`,
        id: ce.id,
        docNumber: ce.expense_number,
        date: isoDateOnly(ce.expense_date),
        createdAt: isoTimestamp(ce.created_at),
        createdBy: ce.requested_by_name || '',
        partyName: ce.category || '',
        amount: round2(ce.amount || 0),
        status: ce.status,
        reference: ce.linked_rep_transfer_number || '',
        linkedRepTransferId: ce.linked_rep_transfer_id || undefined,
      });
    }

    const eiRes = await pool.query(
      `SELECT * FROM expenses_incomes
       WHERE type = 'expense'
         AND (
           ($1 <> '' AND linked_rep_transfer_id = $1)
           OR ($2 <> '' AND created_by_user_id = $2)
         )
       ORDER BY created_at ASC`,
      [transferOrder?.id || '', representative.userId || '']
    );
    for (const ei of eiRes.rows) {
      if (linkedExpenseIncomeIds.has(String(ei.id))) continue;
      if (transferOrder && ei.linked_rep_transfer_id && ei.linked_rep_transfer_id !== transferOrder.id) continue;
      const key = `expense_income:${ei.id}`;
      if (alreadySentKeys.has(key)) continue;
      operations.push({
        key,
        kind: 'expense',
        kindLabel: `مصروف (${ei.category || 'عام'})`,
        id: ei.id,
        docNumber: ei.voucher_number || ei.record_number || ei.id,
        date: isoDateOnly(ei.date),
        createdAt: isoTimestamp(ei.created_at),
        createdBy: ei.created_by || '',
        partyName: ei.category || '',
        amount: round2(ei.amount || 0),
        status: 'posted',
        reference: ei.linked_rep_transfer_number || transferOrder?.requestNumber || '',
        linkedRepTransferId: ei.linked_rep_transfer_id || undefined,
      });
    }

    // 6. Financial transfers involving rep
    const rtRes = await pool.query(
      `SELECT * FROM rep_transfers
       WHERE (representative_id = $1 OR sender_id = $1 OR receiver_id = $1)
         AND status NOT IN ('rejected', 'cancelled')
       ORDER BY created_at ASC`,
      [targetRepId]
    );
    for (const rt of rtRes.rows) {
      if (transferOrder && rt.linked_rep_transfer_id && rt.linked_rep_transfer_id !== transferOrder.id) continue;
      const key = `rep_transfer:${rt.id}`;
      if (alreadySentKeys.has(key)) continue;
      operations.push({
        key,
        kind: 'transfer',
        kindLabel: rt.direction === 'rep_to_owner' ? 'توريد نقدي للإدارة' : rt.direction === 'owner_to_rep' ? 'صرف عهدة مالية' : 'تحويل بين مناديب',
        id: rt.id,
        docNumber: rt.transfer_number,
        date: isoDateOnly(rt.date),
        createdAt: isoTimestamp(rt.created_at),
        createdBy: rt.created_by || '',
        partyName: `${rt.sender_name || ''} ← ${rt.receiver_name || ''}`,
        amount: round2(rt.amount || 0),
        status: rt.status,
        reference: rt.linked_rep_transfer_number || '',
        linkedRepTransferId: rt.linked_rep_transfer_id || undefined,
      });
    }

    // 7. Remaining goods balances in rep's van warehouse with movement reconciliation
    if (representative.warehouseId) {
      const [pRes, smRes] = await Promise.all([
        pool.query(`SELECT id, name, base_unit, selling_price, purchase_price, stock_per_warehouse FROM products ORDER BY name ASC`),
        pool.query(
          `SELECT product_id, movement_type, quantity
           FROM stock_movements
           WHERE warehouse_id = $1`,
          [representative.warehouseId]
        ),
      ]);
      const mvStats = new Map();
      for (const sm of smRes.rows) {
        const pid = sm.product_id;
        const st = mvStats.get(pid) || {
          openingQty: 0,
          receivedQty: 0,
          purchasedQty: 0,
          soldQty: 0,
          inboundReturnQty: 0,
          outboundReturnQty: 0,
          transferOutQty: 0,
          adjustedQty: 0,
        };
        const q = round3(Math.abs(Number(sm.quantity || 0)));
        const signed = Number(sm.quantity || 0);
        const mt = String(sm.movement_type || '');
        if (mt === 'opening') st.openingQty = round3(st.openingQty + q);
        else if (mt === 'transfer_in') st.receivedQty = round3(st.receivedQty + q);
        else if (mt === 'transfer_out') st.transferOutQty = round3(st.transferOutQty + q);
        else if (mt === 'purchase') st.purchasedQty = round3(st.purchasedQty + q);
        else if (mt === 'sale') st.soldQty = round3(st.soldQty + q);
        else if (mt === 'sale_return' || mt === 'sales_return') st.inboundReturnQty = round3(st.inboundReturnQty + q);
        else if (mt === 'purchase_return') st.outboundReturnQty = round3(st.outboundReturnQty + q);
        else if (mt === 'adjustment' || mt === 'adjustment_in' || mt === 'adjustment_out' || mt === 'damage' || mt === 'damaged') {
          st.adjustedQty = round3(st.adjustedQty + (mt === 'adjustment_out' || mt === 'damage' || mt === 'damaged' ? -q : signed));
        }
        mvStats.set(pid, st);
      }
      for (const p of pRes.rows) {
        const sMap = parseJsonObj(p.stock_per_warehouse);
        const qty = round3(Number(sMap[representative.warehouseId] || 0));
        const st = mvStats.get(p.id);
        if (qty > 0.0001 || (st && (st.openingQty > 0 || st.receivedQty > 0 || st.purchasedQty > 0 || st.soldQty > 0 || st.inboundReturnQty > 0 || st.outboundReturnQty > 0 || st.transferOutQty > 0 || Math.abs(st.adjustedQty) > 0))) {
          const refPrice = round2(Number(p.selling_price || p.purchase_price || 0));
          const stats = st || {
            openingQty: 0,
            receivedQty: 0,
            purchasedQty: 0,
            soldQty: 0,
            inboundReturnQty: 0,
            outboundReturnQty: 0,
            transferOutQty: 0,
            adjustedQty: 0,
          };
          const reconciledRemainingQty = round3(
            stats.openingQty +
              stats.receivedQty +
              stats.purchasedQty +
              stats.inboundReturnQty -
              stats.soldQty -
              stats.outboundReturnQty -
              stats.transferOutQty +
              stats.adjustedQty
          );
          remainingGoods.push({
            productId: p.id,
            productName: p.name,
            unit: p.base_unit || 'قطعة',
            openingQty: stats.openingQty,
            receivedQty: stats.receivedQty,
            purchasedQty: stats.purchasedQty,
            soldQty: stats.soldQty,
            returnedQty: round3(stats.inboundReturnQty - stats.outboundReturnQty),
            inboundReturnQty: stats.inboundReturnQty,
            outboundReturnQty: stats.outboundReturnQty,
            adjustedQty: round3(stats.adjustedQty - stats.transferOutQty),
            remainingQty: qty,
            reconciledRemainingQty,
            referencePrice: refPrice,
            estimatedValue: round2(qty * refPrice),
          });
        }
      }
    }
  } else {
    const db = readJsonDatabase();
    const rRow = (db.representatives || []).find((r) => r.id === targetRepId);
    if (!rRow) throw new AppError(404, 'المندوب غير موجود', 'REP_NOT_FOUND');
    representative = {
      id: rRow.id,
      name: rRow.name,
      userId: rRow.userId || undefined,
      warehouseId: rRow.warehouseId || undefined,
      currentBalance: round2(rRow.currentBalance || 0),
    };

    if (cleanTransferId) {
      const t = (db.repItemTransfers || []).find((x) => x.id === cleanTransferId || x.requestNumber === cleanTransferId);
      if (t) {
        if (t.representativeId !== targetRepId && t.senderRepresentativeId !== targetRepId) {
          throw new AppError(403, 'أمر التحويل لا يخص هذا المندوب', 'FORBIDDEN_TRANSFER_ACCESS');
        }
        transferOrder = {
          id: t.id,
          requestNumber: t.requestNumber,
          date: isoDateOnly(t.date),
          status: t.status,
          lifecycleStatus: deriveTransferLifecycleStatus(t.status, t.lifecycleStatus),
          goodsTotalValue: round2(t.goodsTotalValue || 0),
          attachedCashAmount: round2(t.attachedCashAmount || 0),
          goodsTransferInvoiceNumber: t.goodsTransferInvoiceNumber || undefined,
          financialVoucherNumber: t.financialVoucherNumber || undefined,
        };
      }
    }

    for (const b of db.repSettlementBatches || []) {
      if (b.representativeId === targetRepId && ['sent', 'received', 'settled'].includes(b.lifecycleStatus)) {
        for (const k of b.operationKeys || []) alreadySentKeys.add(String(k));
      }
    }

    const repCb = (db.cashboxes || []).find((c) => c.representativeId === targetRepId && c.subtype === 'rep_cashbox');
    if (repCb) {
      repCashboxId = repCb.id;
      repCashboxName = repCb.name;
      repCashboxBalance = round2(repCb.currentBalance || 0);
    } else {
      repCashboxBalance = representative.currentBalance;
    }

    const invMap = new Map();
    for (const inv of db.invoices || []) {
      invMap.set(inv.id, inv);
      if (inv.status === 'cancelled') continue;
      const matchesRep = inv.representativeId === targetRepId || (transferOrder && inv.linkedRepTransferId === transferOrder.id);
      if (!matchesRep) continue;
      if (transferOrder && inv.linkedRepTransferId && inv.linkedRepTransferId !== transferOrder.id) continue;
      const isPurchase = inv.type === 'purchase';
      if (hideCosts && isPurchase) continue;
      const key = `${isPurchase ? 'purchase_invoice' : 'sales_invoice'}:${inv.id}`;
      if (alreadySentKeys.has(key)) continue;
      operations.push({
        key,
        kind: isPurchase ? 'purchase_invoice' : 'sales_invoice',
        kindLabel: isPurchase ? 'فاتورة مشتريات' : 'فاتورة مبيعات',
        id: inv.id,
        docNumber: inv.invoiceNumber,
        date: isoDateOnly(inv.date),
        createdAt: inv.createdAt || inv.date,
        createdBy: inv.createdBy || '',
        partyName: isPurchase ? (inv.supplierName || '') : (inv.customerName || ''),
        amount: round2(inv.grandTotal || 0),
        paidAmount: round2(inv.paidAmount || 0),
        remainingAmount: round2(inv.remainingAmount || 0),
        status: inv.status,
        reference: inv.linkedRepTransferNumber || transferOrder?.requestNumber || '',
        linkedRepTransferId: inv.linkedRepTransferId || undefined,
      });
    }

    for (const p of db.invoicePayments || []) {
      const parent = invMap.get(p.invoiceId);
      const matchesRep = (parent && parent.representativeId === targetRepId) || (transferOrder && p.linkedRepTransferId === transferOrder.id);
      if (!matchesRep) continue;
      if (transferOrder && p.linkedRepTransferId && p.linkedRepTransferId !== transferOrder.id) continue;
      const key = `invoice_payment:${p.id}`;
      if (alreadySentKeys.has(key)) continue;
      operations.push({
        key,
        kind: 'collection',
        kindLabel: 'تحصيل عميل',
        id: p.id,
        docNumber: p.invoiceNumber || p.id,
        date: isoDateOnly(p.date),
        createdAt: p.createdAt || p.date,
        createdBy: p.createdBy || '',
        partyName: parent?.customerName || '',
        amount: round2(p.amount || 0),
        paidAmount: round2(p.amount || 0),
        status: 'posted',
        reference: p.linkedRepTransferNumber || p.invoiceNumber || '',
        linkedRepTransferId: p.linkedRepTransferId || undefined,
      });
    }

    for (const cl of db.repCustodyLedger || []) {
      if (cl.representativeId !== targetRepId || cl.entryType !== 'collection_in') continue;
      if (transferOrder && cl.linkedRepTransferId && cl.linkedRepTransferId !== transferOrder.id) continue;
      const key = `custody_collection:${cl.id}`;
      if (alreadySentKeys.has(key)) continue;
      operations.push({
        key,
        kind: 'collection',
        kindLabel: 'تحصيل عهدة مالية',
        id: cl.id,
        docNumber: cl.entryNumber,
        date: isoDateOnly(cl.entryDate),
        createdAt: cl.createdAt || cl.entryDate,
        createdBy: cl.createdByName || '',
        partyName: cl.relatedCustomerName || '',
        amount: round2(cl.amount || 0),
        paidAmount: round2(cl.amount || 0),
        status: cl.status || 'posted',
        reference: cl.linkedRepTransferNumber || cl.relatedInvoiceNumber || '',
        linkedRepTransferId: cl.linkedRepTransferId || undefined,
      });
    }

    for (const r of db.invoiceReturns || []) {
      const parent = invMap.get(r.originalInvoiceId);
      const matchesRep = (parent && parent.representativeId === targetRepId) || (transferOrder && r.linkedRepTransferId === transferOrder.id);
      if (!matchesRep) continue;
      if (transferOrder && r.linkedRepTransferId && r.linkedRepTransferId !== transferOrder.id) continue;
      if (hideCosts && r.type === 'purchase_return') continue;
      const key = `invoice_return:${r.id}`;
      if (alreadySentKeys.has(key)) continue;
      operations.push({
        key,
        kind: 'return',
        kindLabel: r.type === 'purchase_return' ? 'مرتجع مشتريات' : 'مرتجع مبيعات',
        id: r.id,
        docNumber: r.returnNumber,
        date: isoDateOnly(r.date),
        createdAt: r.createdAt || r.date,
        createdBy: r.createdBy || '',
        partyName: r.type === 'purchase_return' ? (parent?.supplierName || '') : (parent?.customerName || ''),
        amount: round2(r.grandTotal || 0),
        status: r.refundType || 'posted',
        reference: r.linkedRepTransferNumber || r.originalInvoiceNumber || '',
        linkedRepTransferId: r.linkedRepTransferId || undefined,
      });
    }

    const linkedExpenseIncomeIdsJson = new Set();
    for (const ce of db.repCustodyExpenses || []) {
      if (ce.representativeId !== targetRepId || ce.status === 'rejected' || ce.status === 'cancelled') continue;
      if (ce.linkedExpenseIncomeId) linkedExpenseIncomeIdsJson.add(String(ce.linkedExpenseIncomeId));
      if (transferOrder && ce.linkedRepTransferId && ce.linkedRepTransferId !== transferOrder.id) continue;
      const key = `custody_expense:${ce.id}`;
      if (alreadySentKeys.has(key)) continue;
      operations.push({
        key,
        kind: 'expense',
        kindLabel: `مصروف (${ce.category || 'ميداني'})`,
        id: ce.id,
        docNumber: ce.expenseNumber,
        date: isoDateOnly(ce.expenseDate),
        createdAt: ce.createdAt || ce.expenseDate,
        createdBy: ce.requestedByName || '',
        partyName: ce.category || '',
        amount: round2(ce.amount || 0),
        status: ce.status,
        reference: ce.linkedRepTransferNumber || '',
        linkedRepTransferId: ce.linkedRepTransferId || undefined,
      });
    }

    for (const ei of db.expenseIncomes || []) {
      if (ei.type !== 'expense') continue;
      if (linkedExpenseIncomeIdsJson.has(String(ei.id))) continue;
      const matchesTransfer = Boolean(transferOrder && ei.linkedRepTransferId === transferOrder.id);
      const matchesRepUser = Boolean(representative.userId && ei.createdByUserId === representative.userId);
      if (!matchesTransfer && !matchesRepUser) continue;
      if (transferOrder && ei.linkedRepTransferId && ei.linkedRepTransferId !== transferOrder.id) continue;
      const key = `expense_income:${ei.id}`;
      if (alreadySentKeys.has(key)) continue;
      operations.push({
        key,
        kind: 'expense',
        kindLabel: `مصروف (${ei.category || 'عام'})`,
        id: ei.id,
        docNumber: ei.voucherNumber || ei.recordNumber || ei.id,
        date: isoDateOnly(ei.date),
        createdAt: ei.createdAt || ei.date,
        createdBy: ei.createdBy || '',
        partyName: ei.category || '',
        amount: round2(ei.amount || 0),
        status: 'posted',
        reference: ei.linkedRepTransferNumber || transferOrder?.requestNumber || '',
        linkedRepTransferId: ei.linkedRepTransferId || undefined,
      });
    }

    for (const rt of db.repTransfers || []) {
      if (rt.status === 'rejected' || rt.status === 'cancelled') continue;
      const matches = rt.representativeId === targetRepId || rt.senderId === targetRepId || rt.receiverId === targetRepId;
      if (!matches) continue;
      if (transferOrder && rt.linkedRepTransferId && rt.linkedRepTransferId !== transferOrder.id) continue;
      const key = `rep_transfer:${rt.id}`;
      if (alreadySentKeys.has(key)) continue;
      operations.push({
        key,
        kind: 'transfer',
        kindLabel: rt.direction === 'rep_to_owner' ? 'توريد نقدي للإدارة' : rt.direction === 'owner_to_rep' ? 'صرف عهدة مالية' : 'تحويل بين مناديب',
        id: rt.id,
        docNumber: rt.transferNumber,
        date: isoDateOnly(rt.date),
        createdAt: rt.timestamp || rt.date,
        createdBy: rt.createdBy || '',
        partyName: `${rt.senderName || ''} ← ${rt.receiverName || ''}`,
        amount: round2(rt.amount || 0),
        status: rt.status,
        reference: rt.linkedRepTransferNumber || '',
        linkedRepTransferId: rt.linkedRepTransferId || undefined,
      });
    }

    if (representative.warehouseId) {
      const mvStatsJson = new Map();
      for (const sm of db.stockMovements || []) {
        if (sm.warehouseId !== representative.warehouseId) continue;
        const pid = sm.productId;
        const st = mvStatsJson.get(pid) || {
          openingQty: 0,
          receivedQty: 0,
          purchasedQty: 0,
          soldQty: 0,
          inboundReturnQty: 0,
          outboundReturnQty: 0,
          transferOutQty: 0,
          adjustedQty: 0,
        };
        const q = round3(Math.abs(Number(sm.quantity || 0)));
        const signed = Number(sm.quantity || 0);
        const mt = String(sm.type || sm.movementType || '');
        if (mt === 'opening') st.openingQty = round3(st.openingQty + q);
        else if (mt === 'transfer_in') st.receivedQty = round3(st.receivedQty + q);
        else if (mt === 'transfer_out') st.transferOutQty = round3(st.transferOutQty + q);
        else if (mt === 'purchase') st.purchasedQty = round3(st.purchasedQty + q);
        else if (mt === 'sale') st.soldQty = round3(st.soldQty + q);
        else if (mt === 'sale_return' || mt === 'sales_return') st.inboundReturnQty = round3(st.inboundReturnQty + q);
        else if (mt === 'purchase_return') st.outboundReturnQty = round3(st.outboundReturnQty + q);
        else if (mt === 'adjustment' || mt === 'adjustment_in' || mt === 'adjustment_out' || mt === 'damage' || mt === 'damaged') {
          st.adjustedQty = round3(st.adjustedQty + (mt === 'adjustment_out' || mt === 'damage' || mt === 'damaged' ? -q : signed));
        }
        mvStatsJson.set(pid, st);
      }

      for (const p of db.products || []) {
        const qty = round3(Number(p.stockPerWarehouse?.[representative.warehouseId] || 0));
        const st = mvStatsJson.get(p.id);
        if (qty > 0.0001 || (st && (st.openingQty > 0 || st.receivedQty > 0 || st.purchasedQty > 0 || st.soldQty > 0 || st.inboundReturnQty > 0 || st.outboundReturnQty > 0 || st.transferOutQty > 0 || Math.abs(st.adjustedQty) > 0))) {
          const refPrice = round2(Number(p.sellingPrice || p.purchasePrice || 0));
          const stats = st || {
            openingQty: 0,
            receivedQty: 0,
            purchasedQty: 0,
            soldQty: 0,
            inboundReturnQty: 0,
            outboundReturnQty: 0,
            transferOutQty: 0,
            adjustedQty: 0,
          };
          const reconciledRemainingQty = round3(
            stats.openingQty +
              stats.receivedQty +
              stats.purchasedQty +
              stats.inboundReturnQty -
              stats.soldQty -
              stats.outboundReturnQty -
              stats.transferOutQty +
              stats.adjustedQty
          );
          remainingGoods.push({
            productId: p.id,
            productName: p.name,
            unit: p.baseUnit || 'قطعة',
            openingQty: stats.openingQty,
            receivedQty: stats.receivedQty,
            purchasedQty: stats.purchasedQty,
            soldQty: stats.soldQty,
            returnedQty: round3(stats.inboundReturnQty - stats.outboundReturnQty),
            inboundReturnQty: stats.inboundReturnQty,
            outboundReturnQty: stats.outboundReturnQty,
            adjustedQty: round3(stats.adjustedQty - stats.transferOutQty),
            remainingQty: qty,
            reconciledRemainingQty,
            referencePrice: refPrice,
            estimatedValue: round2(qty * refPrice),
          });
        }
      }
    }
  }

  operations.sort((a, b) => String(a.createdAt || a.date || '').localeCompare(String(b.createdAt || b.date || '')));

  const totalSalesAmount = round2(operations.filter((o) => o.kind === 'sales_invoice').reduce((s, o) => s + o.amount, 0));
  const totalPurchasesAmount = round2(operations.filter((o) => o.kind === 'purchase_invoice').reduce((s, o) => s + o.amount, 0));
  const totalCollectionsAmount = round2(operations.filter((o) => o.kind === 'collection').reduce((s, o) => s + o.amount, 0));
  const totalReturnsAmount = round2(operations.filter((o) => o.kind === 'return').reduce((s, o) => s + o.amount, 0));
  const cashSalesReturnsAmount = round2(
    operations
      .filter((o) => o.kind === 'return' && o.kindLabel === 'مرتجع مبيعات' && o.status === 'cash')
      .reduce((s, o) => s + o.amount, 0)
  );
  const totalExpensesAmount = round2(operations.filter((o) => o.kind === 'expense').reduce((s, o) => s + o.amount, 0));
  const totalTransfersAmount = round2(operations.filter((o) => o.kind === 'transfer').reduce((s, o) => s + o.amount, 0));
  const remainingGoodsQty = round3(remainingGoods.reduce((s, g) => s + g.remainingQty, 0));
  const remainingGoodsValue = round2(remainingGoods.reduce((s, g) => s + g.estimatedValue, 0));
  const goodsValueAmount = round2(transferOrder?.goodsTotalValue || 0);
  const attachedCashAmount = round2(transferOrder?.attachedCashAmount || 0);
  const cashOwedAmount = round2(Math.max(0, repCashboxBalance));
  const netSettlementAmount = round2(totalCollectionsAmount + attachedCashAmount - totalExpensesAmount - cashSalesReturnsAmount);

  return {
    representative,
    transferOrder,
    custodyCashbox: {
      id: repCashboxId || undefined,
      name: repCashboxName || `خزنة المندوب - ${representative.name}`,
      currentBalance: repCashboxBalance,
    },
    counts: {
      totalOperations: operations.length,
      salesInvoices: operations.filter((o) => o.kind === 'sales_invoice').length,
      purchaseInvoices: operations.filter((o) => o.kind === 'purchase_invoice').length,
      collections: operations.filter((o) => o.kind === 'collection').length,
      returns: operations.filter((o) => o.kind === 'return').length,
      expenses: operations.filter((o) => o.kind === 'expense').length,
      transfers: operations.filter((o) => o.kind === 'transfer').length,
    },
    totals: {
      totalSalesAmount,
      totalPurchasesAmount,
      totalCollectionsAmount,
      totalReturnsAmount,
      cashSalesReturnsAmount,
      creditReturnsAmount: round2(Math.max(0, totalReturnsAmount - cashSalesReturnsAmount)),
      totalExpensesAmount,
      totalTransfersAmount,
      goodsValueAmount,
      attachedCashAmount,
      remainingGoodsQty,
      remainingGoodsValue,
      cashOwedAmount,
      netSettlementAmount,
    },
    operations,
    remainingGoods,
  };
}

/**
 * «إرسال جميع العمليات للإدارة»
 * Bundles ALL pending unsent operations for the rep into ONE atomic settlement batch.
 * Never resends already-sent or settled operations. Retains a copy on the rep side
 * (`repCopyRetained = true`) until final admin receipt & settlement.
 */
export async function sendAllPendingRepOperations(payload = {}, actor, idempotencyKey = '') {
  if (!actor || actor.role !== 'representative' || !hasGranularPerm(actor, 'canSend')) {
    throw new AppError(403, 'إرسال العمليات المعلقة متاح للمندوب المخول فقط', 'FORBIDDEN_REP_OPERATIONS_SEND');
  }
  const cleanIdem = cleanStr(idempotencyKey || payload?.idempotencyKey, 128) || generateServerId('SNDALL');
  const endpoint = 'POST /api/inventory/rep-settlements/send-all';
  const scopedIdem = buildScopedIdemKey(endpoint, actor, cleanIdem);

  // Check idempotency BEFORE querying pending operations (so retry/double-click never throws NO_PENDING_OPERATIONS!)
  if (await isPgMode()) {
    const pool = getPool();
    const existingByIdem = await pool.query(
      `SELECT * FROM rep_settlement_batches WHERE idempotency_key IN ($1, $2) AND sender_user_id = $3 LIMIT 1`,
      [scopedIdem, cleanIdem, actor.id]
    );
    if (existingByIdem.rows[0]) {
      return { deduplicated: true, batch: mapPgSettlementBatch(existingByIdem.rows[0]) };
    }
  } else {
    const db = readJsonDatabase();
    const existing = (db.repSettlementBatches || []).find((b) => (b.idempotencyKey === scopedIdem || b.idempotencyKey === cleanIdem) && (b.senderUserId || b.sentByUserId) === actor.id);
    if (existing) {
      return { deduplicated: true, batch: existing };
    }
  }

  // Serialize sends per representative across server processes. Keep the session lock
  // while reading the pending snapshot and committing the batch so different
  // idempotency keys cannot claim the same operations concurrently.
  let pgSendLockClient = null;
  if (await isPgMode() && !isUsingInjectedPool()) {
    pgSendLockClient = await getPool().connect();
    try {
      await pgSendLockClient.query(
        'SELECT pg_advisory_lock(hashtext($1), hashtext($2))',
        ['tejarty-rep-send-all', String(actor.id)]
      );
    } catch (error) {
      pgSendLockClient.release();
      pgSendLockClient = null;
      throw error;
    }
  }

  try {
    // A same-key retry may have waited behind the lock while the first request
    // committed. Recheck idempotency before building a new pending snapshot.
    if (pgSendLockClient) {
      const duplicateAfterLock = await pgSendLockClient.query(
        `SELECT * FROM rep_settlement_batches
         WHERE idempotency_key IN ($1, $2) AND sender_user_id = $3
         LIMIT 1`,
        [scopedIdem, cleanIdem, actor.id]
      );
      if (duplicateAfterLock.rows[0]) {
        return { deduplicated: true, batch: mapPgSettlementBatch(duplicateAfterLock.rows[0]) };
      }
    }

  const summaryData = await getPendingRepOperationsSummary(
    {
      representativeId: payload?.representativeId,
      transferOrderId: payload?.transferOrderId,
    },
    actor
  );

  if (summaryData.operations.length === 0 && summaryData.remainingGoods.length === 0 && !summaryData.transferOrder) {
    throw new AppError(400, 'لا توجد عمليات معلقة جديدة للإرسال إلى الإدارة', 'NO_PENDING_OPERATIONS');
  }
  if (summaryData.operations.length === 0 && !payload?.allowEmptyOperations) {
    throw new AppError(400, 'لا توجد عمليات جديدة غير مرسلة لإدراجها في كشف التسوية', 'NO_PENDING_OPERATIONS');
  }

  const now = nowIso();
  const batchId = generateServerId('RSB');
  const operationKeys = summaryData.operations.map((o) => o.key);
  const notes = cleanStr(payload?.notes, 1000);
  const statementSummary = {
    counts: summaryData.counts,
    totals: summaryData.totals,
    custodyCashbox: summaryData.custodyCashbox,
    generatedAt: now,
  };

  if (await isPgMode()) {
    const out = await withTransaction(async (client) => {
      const dup = await findPgIdempotency(client, scopedIdem);
      if (dup) return { deduplicated: true, batch: dup.batch || dup };

      const existingRace = await client.query(
        `SELECT * FROM rep_settlement_batches WHERE idempotency_key IN ($1, $2) AND sender_user_id = $3 LIMIT 1`,
        [scopedIdem, cleanIdem, actor.id]
      );
      if (existingRace.rows[0]) {
        return { deduplicated: true, batch: mapPgSettlementBatch(existingRace.rows[0]) };
      }

      const batchNumber = await nextSettlementBatchNumberPg(client);
      const t = summaryData.totals;
      await client.query(
        `INSERT INTO rep_settlement_batches (
          id, batch_number, idempotency_key,
          representative_id, representative_name,
          transfer_order_id, transfer_order_number,
          sender_user_id, sender_name, lifecycle_status,
          total_sales_amount, total_purchases_amount, total_collections_amount,
          total_returns_amount, total_expenses_amount, total_transfers_amount,
          goods_value_amount, attached_cash_amount, cash_owed_amount, net_settlement_amount,
          cash_settled_amount, operations_snapshot, operation_keys, remaining_goods_snapshot,
          summary_json, rep_copy_retained, notes, sent_at, created_at, updated_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,'sent',
          $10,$11,$12,$13,$14,$15,$16,$17,$18,$19,
          0,$20::jsonb,$21::jsonb,$22::jsonb,$23::jsonb,TRUE,$24,$25,$25,$25
        )`,
        [
          batchId,
          batchNumber,
          scopedIdem,
          summaryData.representative.id,
          summaryData.representative.name,
          summaryData.transferOrder?.id || null,
          summaryData.transferOrder?.requestNumber || null,
          actor.id,
          safeActorName(actor),
          t.totalSalesAmount,
          t.totalPurchasesAmount,
          t.totalCollectionsAmount,
          t.totalReturnsAmount,
          t.totalExpensesAmount,
          t.totalTransfersAmount,
          t.goodsValueAmount,
          t.attachedCashAmount,
          t.cashOwedAmount,
          t.netSettlementAmount,
          JSON.stringify(summaryData.operations),
          JSON.stringify(operationKeys),
          JSON.stringify(summaryData.remainingGoods),
          JSON.stringify(statementSummary),
          notes,
          now,
        ]
      );

      if (summaryData.transferOrder?.id) {
        await client.query(
          `UPDATE rep_item_transfers
           SET settlement_batch_id = $1,
               settlement_batch_number = $2
           WHERE id = $3`,
          [batchId, batchNumber, summaryData.transferOrder.id]
        );
      }

      const row = (await client.query(`SELECT * FROM rep_settlement_batches WHERE id = $1`, [batchId])).rows[0];
      const batch = mapPgSettlementBatch(row);
      await savePgIdempotency(client, scopedIdem, actor, endpoint, { batch });
      return { deduplicated: false, batch };
    });

    if (!out.deduplicated) {
      await recordAuditLog({
        userId: actor.id,
        userName: safeActorName(actor),
        action: `إرسال جميع العمليات للإدارة (${out.batch.batchNumber}) — المندوب ${out.batch.representativeName} (${operationKeys.length} عملية)`,
        module: 'أوامر التحويل والتسويات',
        recordId: out.batch.id,
      });
    }
    return out;
  }

  const out = await withJsonTransaction((db) => {
    const dup = findJsonIdempotency(scopedIdem);
    if (dup) return { deduplicated: true, batch: dup.batch || dup };
    if (!Array.isArray(db.repSettlementBatches)) db.repSettlementBatches = [];
    const existingRace = db.repSettlementBatches.find((b) => (b.idempotencyKey === scopedIdem || b.idempotencyKey === cleanIdem) && (b.senderUserId || b.sentByUserId) === actor.id);
    if (existingRace) return { deduplicated: true, batch: existingRace };

    const seq = nextJsonSequence(db, 'repSettlementBatchNo', db.repSettlementBatches, 'batchNumber', /(\d+)$/);
    const batchNumber = formatYearDoc('SET', seq, 5);
    const t = summaryData.totals;
    const batch = {
      id: batchId,
      batchNumber,
      idempotencyKey: scopedIdem,
      representativeId: summaryData.representative.id,
      representativeName: summaryData.representative.name,
      transferOrderId: summaryData.transferOrder?.id || undefined,
      transferOrderNumber: summaryData.transferOrder?.requestNumber || undefined,
      senderUserId: actor.id,
      senderName: safeActorName(actor),
      sentBy: safeActorName(actor),
      sentByUserId: actor.id,
      lifecycleStatus: 'sent',
      totalSalesAmount: t.totalSalesAmount,
      totalPurchasesAmount: t.totalPurchasesAmount,
      totalCollectionsAmount: t.totalCollectionsAmount,
      totalReturnsAmount: t.totalReturnsAmount,
      totalExpensesAmount: t.totalExpensesAmount,
      totalTransfersAmount: t.totalTransfersAmount,
      goodsValueAmount: t.goodsValueAmount,
      attachedCashAmount: t.attachedCashAmount,
      remainingGoodsQty: t.remainingGoodsQty,
      remainingGoodsValue: t.remainingGoodsValue,
      cashOwedAmount: t.cashOwedAmount,
      netSettlementAmount: t.netSettlementAmount,
      cashSettledAmount: 0,
      operationsCount: operationKeys.length,
      operationsSnapshot: summaryData.operations,
      operationKeys,
      remainingGoodsSnapshot: summaryData.remainingGoods,
      summary: statementSummary,
      repCopyRetained: true,
      notes,
      settlementNotes: '',
      sentAt: now,
      createdAt: now,
      updatedAt: now,
    };
    db.repSettlementBatches.unshift(batch);

    if (summaryData.transferOrder?.id) {
      const tr = (db.repItemTransfers || []).find((r) => r.id === summaryData.transferOrder.id);
      if (tr) {
        tr.settlementBatchId = batchId;
        tr.settlementBatchNumber = batchNumber;
      }
    }

    saveJsonIdempotency(scopedIdem, { batch });
    return { deduplicated: false, batch };
  });

  if (!out.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: safeActorName(actor),
      action: `إرسال جميع العمليات للإدارة (${out.batch.batchNumber}) — المندوب ${out.batch.representativeName} (${operationKeys.length} عملية)`,
      module: 'أوامر التحويل والتسويات',
      recordId: out.batch.id,
    });
  }
  return out;
  } finally {
    if (pgSendLockClient) {
      try {
        await pgSendLockClient.query(
          'SELECT pg_advisory_unlock(hashtext($1), hashtext($2))',
          ['tejarty-rep-send-all', String(actor.id)]
        );
      } finally {
        let releaseError = null;
        try {
          // This connection is dedicated to the send lock; clear any session lock
          // left behind if the targeted unlock itself failed.
          await pgSendLockClient.query('SELECT pg_advisory_unlock_all()');
        } catch (cleanupError) {
          // Never return a possibly locked session to the shared pool.
          releaseError = cleanupError;
        } finally {
          pgSendLockClient.release(releaseError || undefined);
        }
      }
    }
  }
}
export async function listRepSettlementBatches(filters = {}, actor) {
  if (!canViewRepSettlementBatches(actor)) {
    throw new AppError(403, 'ليس لديك صلاحية عرض كشوف تسوية المناديب', 'FORBIDDEN_SETTLEMENT_VIEW');
  }
  const isRep = actor.role === 'representative';
  const repProfile = isRep ? await getRepresentativeByUserId(actor.id) : null;
  if (isRep && !repProfile) return [];

  const repFilter = cleanStr(filters.representativeId, 64);
  const statusFilter = cleanStr(filters.status || filters.lifecycleStatus, 32);
  const dateFrom = cleanStr(filters.dateFrom, 16);
  const dateTo = cleanStr(filters.dateTo, 16);
  const search = cleanStr(filters.search, 128).toLowerCase();

  let batches = [];
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(`SELECT * FROM rep_settlement_batches ORDER BY created_at DESC LIMIT 400`);
    batches = res.rows.map(mapPgSettlementBatch);
  } else {
    const db = readJsonDatabase();
    batches = [...(db.repSettlementBatches || [])]
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .map(normalizeJsonSettlementBatch);
  }

  return batches.filter((b) => {
    if (isRep && b.representativeId !== repProfile.id) return false;
    if (repFilter && repFilter !== 'all' && b.representativeId !== repFilter) return false;
    if (statusFilter && statusFilter !== 'all' && b.lifecycleStatus !== statusFilter) return false;
    const d = String(b.sentAt || b.createdAt || '').split('T')[0];
    if (dateFrom && d && d < dateFrom) return false;
    if (dateTo && d && d > dateTo) return false;
    if (search) {
      const hay = `${b.batchNumber} ${b.representativeName} ${b.transferOrderNumber || ''} ${b.senderName} ${b.notes}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
}

export async function getRepSettlementBatchDetails(batchId, actor) {
  if (!canViewRepSettlementBatches(actor)) {
    throw new AppError(403, 'ليس لديك صلاحية عرض تفاصيل التسوية', 'FORBIDDEN_SETTLEMENT_VIEW');
  }
  const cleanId = cleanStr(batchId, 64);
  let batch = null;
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(
      `SELECT * FROM rep_settlement_batches WHERE id = $1 OR batch_number = $1 LIMIT 1`,
      [cleanId]
    );
    batch = res.rows[0] ? mapPgSettlementBatch(res.rows[0]) : null;
  } else {
    const db = readJsonDatabase();
    const found = (db.repSettlementBatches || []).find((b) => b.id === cleanId || b.batchNumber === cleanId) || null;
    batch = found ? normalizeJsonSettlementBatch(found) : null;
  }
  if (!batch) throw new AppError(404, 'كشف التسوية غير موجود', 'SETTLEMENT_BATCH_NOT_FOUND');
  if (actor.role === 'representative') {
    const repProfile = await getRepresentativeByUserId(actor.id);
    if (!repProfile || batch.representativeId !== repProfile.id) {
      throw new AppError(403, 'غير مصرح بعرض كشف تسوية مندوب آخر', 'FORBIDDEN');
    }
  }
  return batch;
}

/**
 * «استلام ومراجعة مبدئية»
 * Marks a sent settlement batch as 'received' (under admin review) without double-posting stock or cash.
 */
export async function markSettlementBatchReviewed(batchId, payload = {}, actor) {
  if (!canAdminSettle(actor)) {
    throw new AppError(403, 'إجراء مراجعة كشف التسوية متاح للإدارة والمخولين فقط', 'FORBIDDEN_SETTLEMENT_REVIEW');
  }
  const cleanId = cleanStr(batchId, 64);
  const notes = cleanStr(payload?.notes, 1000);
  const actorName = safeActorName(actor);
  const now = nowIso();

  if (await isPgMode()) {
    const out = await withTransaction(async (client) => {
      const bRes = await client.query(
        `SELECT * FROM rep_settlement_batches WHERE id = $1 OR batch_number = $1 FOR UPDATE`,
        [cleanId]
      );
      const bRow = bRes.rows[0];
      if (!bRow) throw new AppError(404, 'كشف التسوية غير موجود', 'SETTLEMENT_BATCH_NOT_FOUND');
      if (bRow.lifecycle_status === 'settled') {
        return { deduplicated: true, batch: mapPgSettlementBatch(bRow) };
      }
      if (bRow.lifecycle_status === 'received') {
        return { deduplicated: true, batch: mapPgSettlementBatch(bRow) };
      }
      if (bRow.lifecycle_status === 'rejected') {
        throw new AppError(409, 'لا يمكن مراجعة كشف مرفوض', 'SETTLEMENT_BATCH_REJECTED');
      }
      await client.query(
        `UPDATE rep_settlement_batches
         SET lifecycle_status = 'received',
             received_by_user_id = $1,
             received_by_name = $2,
             received_at = $3::timestamptz,
             settlement_notes = CASE WHEN $4 <> '' THEN $4 ELSE settlement_notes END,
             updated_at = $3::timestamptz
         WHERE id = $5`,
        [actor.id, actorName, now, notes, bRow.id]
      );
      const refreshed = (await client.query(`SELECT * FROM rep_settlement_batches WHERE id = $1`, [bRow.id])).rows[0];
      return { deduplicated: false, batch: mapPgSettlementBatch(refreshed) };
    });
    if (!out.deduplicated) {
      await recordAuditLog({
        userId: actor.id,
        userName: actorName,
        action: `بدء مراجعة واستلام مبدئي لكشف تسوية المندوب (${out.batch.batchNumber})`,
        module: 'أوامر التحويل والتسويات',
        recordId: out.batch.id,
        notes,
      });
    }
    return out;
  }

  const out = await withJsonTransaction((db) => {
    if (!Array.isArray(db.repSettlementBatches)) db.repSettlementBatches = [];
    const batch = db.repSettlementBatches.find((b) => b.id === cleanId || b.batchNumber === cleanId);
    if (!batch) throw new AppError(404, 'كشف التسوية غير موجود', 'SETTLEMENT_BATCH_NOT_FOUND');
    if (batch.lifecycleStatus === 'settled' || batch.lifecycleStatus === 'received') {
      return { deduplicated: true, batch: normalizeJsonSettlementBatch(batch) };
    }
    if (batch.lifecycleStatus === 'rejected') {
      throw new AppError(409, 'لا يمكن مراجعة كشف مرفوض', 'SETTLEMENT_BATCH_REJECTED');
    }
    batch.lifecycleStatus = 'received';
    batch.receivedByUserId = actor.id;
    batch.receivedByName = actorName;
    batch.receivedBy = actorName;
    batch.receivedAt = now;
    if (notes) batch.settlementNotes = notes;
    batch.updatedAt = now;
    return { deduplicated: false, batch: normalizeJsonSettlementBatch(batch) };
  });
  if (!out.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actorName,
      action: `بدء مراجعة واستلام مبدئي لكشف تسوية المندوب (${out.batch.batchNumber})`,
      module: 'أوامر التحويل والتسويات',
      recordId: out.batch.id,
      notes,
    });
  }
  return out;
}

/**
 * «استلام وتسوية»
 * Admin/authorized staff reviews and confirms final receipt & settlement of a batch.
 * - Strictly idempotent (retry or double-click returns deduplicated: true with zero duplication).
 * - Links every included document to the original transferOrderId.
 * - Settles cash from rep's personal custody cashbox directly to main cashbox ("الدرج") — NO in-transit account!
 * - Marks linked transfer order lifecycleStatus = 'settled' and releases repCopyRetained = false.
 */
export async function receiveAndSettleBatch(batchId, payload = {}, actor, idempotencyKey = '') {
  if (!canAdminSettle(actor)) {
    throw new AppError(403, 'إجراء «استلام وتسوية» متاح للإدارة والمخولين فقط', 'FORBIDDEN_SETTLEMENT_CONFIRM');
  }
  const cleanId = cleanStr(batchId, 64);
  const cleanIdem = cleanStr(idempotencyKey || payload?.idempotencyKey, 128);
  const endpoint = `POST /api/inventory/rep-settlements/${cleanId}/settle`;
  const scopedIdem = buildScopedIdemKey(endpoint, actor, cleanIdem);

  const settleCashToMain = payload?.settleCashToMain !== false;
  const rawInputCash =
    payload?.cashAmountToSettle !== undefined && payload?.cashAmountToSettle !== null && payload?.cashAmountToSettle !== ''
      ? payload.cashAmountToSettle
      : payload?.cashSettledAmount !== undefined && payload?.cashSettledAmount !== null && payload?.cashSettledAmount !== ''
      ? payload.cashSettledAmount
      : null;
  const rawCashAmount = rawInputCash !== null ? Number(rawInputCash) : null;
  if (rawCashAmount !== null && (!Number.isFinite(rawCashAmount) || rawCashAmount < 0)) {
    throw new AppError(400, 'مبلغ النقدية المسوّى غير صالح', 'INVALID_SETTLEMENT_AMOUNT');
  }
  const preferredCashboxId = cleanStr(payload?.cashboxId || payload?.targetCashboxId, 64);
  const settlementNotes = cleanStr(payload?.notes || payload?.settlementNotes, 1000);
  const allowOverdraft = Boolean(payload?.allowOverdraft);
  const actorName = safeActorName(actor);
  const now = nowIso();
  const dateStr = todayIso();

  if (await isPgMode()) {
    const out = await withTransaction(async (client) => {
      if (scopedIdem) {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup) return { deduplicated: true, ...dup };
      }

      const bRes = await client.query(
        `SELECT * FROM rep_settlement_batches WHERE id = $1 OR batch_number = $1 FOR UPDATE`,
        [cleanId]
      );
      const bRow = bRes.rows[0];
      if (!bRow) throw new AppError(404, 'كشف التسوية غير موجود', 'SETTLEMENT_BATCH_NOT_FOUND');

      if (bRow.lifecycle_status === 'settled') {
        const already = mapPgSettlementBatch(bRow);
        return {
          deduplicated: true,
          batch: already,
          cashSettledAmount: already.cashSettledAmount,
        };
      }
      if (bRow.lifecycle_status === 'rejected') {
        throw new AppError(409, 'لا يمكن تسوية كشف مرفوض', 'SETTLEMENT_BATCH_REJECTED');
      }

      const batch = mapPgSettlementBatch(bRow);
      const transferId = batch.transferOrderId || cleanStr(payload?.transferOrderId, 64) || null;
      let transferRow = null;
      if (transferId) {
        const trRes = await client.query(`SELECT * FROM rep_item_transfers WHERE id = $1 FOR UPDATE`, [transferId]);
        transferRow = trRes.rows[0] || null;
      }

      // Link every included document to original transfer order (only if not yet linked)
      let linkedDocsCount = 0;
      if (transferRow) {
        for (const op of batch.operationsSnapshot || []) {
          const docId = cleanStr(op?.id, 64);
          if (!docId) continue;
          let tbl = null;
          if (op.kind === 'sales_invoice' || op.kind === 'purchase_invoice') tbl = 'invoices';
          else if (op.kind === 'collection' && String(op.key || '').startsWith('invoice_payment:')) tbl = 'invoice_payments';
          else if (op.kind === 'collection' && String(op.key || '').startsWith('custody_collection:')) tbl = 'rep_custody_ledger';
          else if (op.kind === 'return') tbl = 'invoice_returns';
          else if (op.kind === 'expense' && String(op.key || '').startsWith('custody_expense:')) tbl = 'rep_custody_expenses';
          else if (op.kind === 'expense' && String(op.key || '').startsWith('expense_income:')) tbl = 'expenses_incomes';
          else if (op.kind === 'transfer') tbl = 'rep_transfers';
          if (tbl) {
            const upd = await client.query(
              `UPDATE ${tbl}
               SET linked_rep_transfer_id = $1, linked_rep_transfer_number = $2
               WHERE id = $3 AND (linked_rep_transfer_id IS NULL OR linked_rep_transfer_id = '')`,
              [transferRow.id, transferRow.request_number, docId]
            );
            if (upd.rowCount > 0) linkedDocsCount++;
          }

          // Financial ledger rows are separate from their source documents. Link them
          // in the same transaction so invoice cash, invoice payments, returns and
          // standalone expenses remain traceable from the transfer order.
          let financialSourceDocId = docId;
          if (op.kind === 'collection' && String(op.key || '').startsWith('invoice_payment:')) {
            const paymentSource = await client.query(
              `SELECT invoice_id FROM invoice_payments WHERE id = $1 LIMIT 1`,
              [docId]
            );
            financialSourceDocId = paymentSource.rows[0]?.invoice_id || '';
          } else if (op.kind === 'collection' && String(op.key || '').startsWith('custody_collection:')) {
            const custodySource = await client.query(
              `SELECT related_invoice_id FROM rep_custody_ledger WHERE id = $1 LIMIT 1`,
              [docId]
            );
            financialSourceDocId = custodySource.rows[0]?.related_invoice_id || '';
          }
          const financialSourceDocIds = [...new Set([docId, financialSourceDocId].filter(Boolean).map(String))];
          if (financialSourceDocIds.length > 0) {
            // Keep the predicate compatible with both PostgreSQL and pg-mem.
            // pg-mem can silently miss rows for ANY($n::varchar[]) array predicates.
            const relatedDocPredicate = financialSourceDocIds
              .map((_, index) => `CAST(related_doc_id AS TEXT) = $ ${index + 3}::text`.replace('$ ', '
            await client.query(
              `UPDATE financial_transactions
               SET linked_rep_transfer_id = $1, linked_rep_transfer_number = $2
               WHERE (${relatedDocPredicate})
                 AND (linked_rep_transfer_id IS NULL OR linked_rep_transfer_id = '')`,
              [transferRow.id, transferRow.request_number, ...financialSourceDocIds]
            );
          }
        }
      }

      // Backstop the financial ledger linkage from the authoritative invoice link.
      // Some invoice cash rows are created before the send-all snapshot is assembled.
      if (transferRow) {
        await client.query(
          `UPDATE financial_transactions
           SET linked_rep_transfer_id = $1, linked_rep_transfer_number = $2
           WHERE related_doc_id IN (
             SELECT id FROM invoices WHERE linked_rep_transfer_id = $1
           )
             AND (linked_rep_transfer_id IS NULL OR linked_rep_transfer_id = '')`,
          [transferRow.id, transferRow.request_number]
        );
      }

      // Settle cash from rep's personal custody cashbox directly to main cashbox ("الدرج")
      let mainCbId = null;
      let mainCbName = '';
      let cashSettledAmount = 0;

      if (settleCashToMain) {
        const repCb = await ensureRepCustodyCashboxPg(client, batch.representativeId, batch.representativeName);
        const repCbLocked = (await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [repCb.id])).rows[0];
        const repBal = round2(Number(repCbLocked.current_balance || 0));
        const targetAmount = rawCashAmount !== null ? round2(rawCashAmount) : round2(Math.max(0, repBal));

        if (targetAmount > 0) {
          if (!allowOverdraft && targetAmount > Math.max(0, repBal) + 0.01) {
            throw new AppError(
              409,
              `المبلغ المطلوب تسويته (${targetAmount}) يتجاوز رصيد خزنة عهدة المندوب الحالي (${repBal})`,
              'INSUFFICIENT_REP_CUSTODY_CASH'
            );
          }
          const mainCb = await resolveMainDrawerCashboxPg(client, preferredCashboxId);
          const mainCbLocked = (await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [mainCb.id])).rows[0];
          mainCbId = mainCbLocked.id;
          mainCbName = mainCbLocked.name;

          const nextRepCbBal = round2(repBal - targetAmount);
          const nextMainBal = round2(Number(mainCbLocked.current_balance || 0) + targetAmount);
          await client.query(`UPDATE cashboxes SET current_balance = $1 WHERE id = $2`, [nextRepCbBal, repCbLocked.id]);
          await client.query(`UPDATE cashboxes SET current_balance = $1 WHERE id = $2`, [nextMainBal, mainCbLocked.id]);

          const repRes = await client.query(`SELECT id, current_balance FROM representatives WHERE id = $1 FOR UPDATE`, [batch.representativeId]);
          if (repRes.rows[0]) {
            const nextRepBal = round2(Number(repRes.rows[0].current_balance || 0) - targetAmount);
            await client.query(`UPDATE representatives SET current_balance = $1 WHERE id = $2`, [nextRepBal, batch.representativeId]);
          }

          await appendRepCustodyLedgerPgTx(client, {
            sourceKey: `settlement_batch:${batch.id}:deposit_out`,
            representativeId: batch.representativeId,
            representativeName: batch.representativeName,
            custodyCashboxId: repCbLocked.id,
            entryType: 'deposit_out',
            direction: 'out',
            amount: targetAmount,
            balanceAfter: nextRepCbBal,
            relatedTransferId: batch.id,
            relatedTransferNumber: batch.batchNumber,
            linkedRepTransferId: transferRow?.id || null,
            linkedRepTransferNumber: transferRow?.request_number || '',
            entryDate: dateStr,
            notes: settlementNotes || `تسوية واستلام نقدية العهدة لكشف ${batch.batchNumber}`,
            actor,
          });

          const txId = generateServerId('FT');
          let ftSeq = 1;
          try {
            const r = await client.query(`SELECT nextval('seq_fin_tx_no') AS n`);
            ftSeq = Number(r.rows[0]?.n || 1);
          } catch {
            const r = await client.query(`SELECT COUNT(*)::int AS cnt FROM financial_transactions`);
            ftSeq = Number(r.rows[0]?.cnt || 0) + 1;
          }
          await client.query(
            `INSERT INTO financial_transactions (
              id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after,
              category, related_entity_id, related_entity_name, related_doc_type, related_doc_id, related_doc_number,
              linked_rep_transfer_id, linked_rep_transfer_number,
              description, notes, created_by_user_id, created_by, created_at
            ) VALUES ($1,$2,$3,'rep_transfer',$4,$5,$6,$7,$8,$9,$10,'rep_settlement_batch',$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
            [
              txId,
              `TRX-${String(ftSeq).padStart(6, '0')}`,
              dateStr,
              targetAmount,
              mainCbLocked.id,
              mainCbLocked.name,
              nextMainBal,
              'توريد تسوية عهدة مندوب',
              batch.representativeId,
              batch.representativeName,
              batch.id,
              batch.batchNumber,
              transferRow?.id || null,
              transferRow?.request_number || null,
              `استلام وتسوية كشف المندوب ${batch.batchNumber}${transferRow ? ` (تحويل ${transferRow.request_number})` : ''}`,
              settlementNotes || '',
              actor.id,
              actorName,
              now,
            ]
          );

          cashSettledAmount = targetAmount;
        }
      }

      const finalSummary = {
        ...batch.summary,
        linkedDocsCount,
        cashSettledAmount,
        settledByName: actorName,
        settledAt: now,
      };

      await client.query(
        `UPDATE rep_settlement_batches
         SET lifecycle_status = 'settled',
             cash_settled_amount = $1,
             main_cashbox_id = COALESCE($2, main_cashbox_id),
             main_cashbox_name = CASE WHEN $3 <> '' THEN $3 ELSE main_cashbox_name END,
             summary_json = $4::jsonb,
             rep_copy_retained = FALSE,
             settlement_notes = CASE WHEN $5 <> '' THEN $5 ELSE settlement_notes END,
             received_by_user_id = COALESCE(received_by_user_id, $6),
             received_by_name = CASE WHEN COALESCE(received_by_name, '') = '' THEN $7 ELSE received_by_name END,
             received_at = COALESCE(received_at, $8::timestamptz),
             settled_by_user_id = $6,
             settled_by_name = $7,
             settled_at = $8::timestamptz,
             updated_at = $8::timestamptz
         WHERE id = $9`,
        [
          cashSettledAmount,
          mainCbId,
          mainCbName,
          JSON.stringify(finalSummary),
          settlementNotes,
          actor.id,
          actorName,
          now,
          batch.id,
        ]
      );

      if (transferRow) {
        await client.query(
          `UPDATE rep_item_transfers
           SET lifecycle_status = 'settled',
               settlement_batch_id = $1,
               settlement_batch_number = $2,
               settled_by = $3,
               settled_by_user_id = $4,
               settled_at = $5::timestamptz,
               settlement_summary = $6::jsonb
           WHERE id = $7`,
          [batch.id, batch.batchNumber, actorName, actor.id, now, JSON.stringify(finalSummary), transferRow.id]
        );
      }

      const refreshed = (await client.query(`SELECT * FROM rep_settlement_batches WHERE id = $1`, [batch.id])).rows[0];
      const resPayload = {
        batch: mapPgSettlementBatch(refreshed),
        cashSettledAmount,
        linkedDocsCount,
      };
      if (scopedIdem) await savePgIdempotency(client, scopedIdem, actor, endpoint, resPayload);
      return { deduplicated: false, ...resPayload };
    });

    if (!out.deduplicated) {
      await recordAuditLog({
        userId: actor.id,
        userName: actorName,
        action: `استلام وتسوية كشف المندوب (${out.batch.batchNumber}) — نقدية مسوّاة: ${out.cashSettledAmount}`,
        module: 'أوامر التحويل والتسويات',
        recordId: out.batch.id,
        notes: settlementNotes,
      });
    }
    return out;
  }

  const out = await withJsonTransaction((db) => {
    if (scopedIdem) {
      const dup = findJsonIdempotency(scopedIdem);
      if (dup) return { deduplicated: true, ...dup };
    }
    if (!Array.isArray(db.repSettlementBatches)) db.repSettlementBatches = [];
    const batch = db.repSettlementBatches.find((b) => b.id === cleanId || b.batchNumber === cleanId);
    if (!batch) throw new AppError(404, 'كشف التسوية غير موجود', 'SETTLEMENT_BATCH_NOT_FOUND');

    if (batch.lifecycleStatus === 'settled') {
      return { deduplicated: true, batch, cashSettledAmount: batch.cashSettledAmount || 0 };
    }
    if (batch.lifecycleStatus === 'rejected') {
      throw new AppError(409, 'لا يمكن تسوية كشف مرفوض', 'SETTLEMENT_BATCH_REJECTED');
    }

    const transferId = batch.transferOrderId || cleanStr(payload?.transferOrderId, 64) || null;
    const transferObj = transferId
      ? (db.repItemTransfers || []).find((r) => r.id === transferId) || null
      : null;

    let linkedDocsCount = 0;
    if (transferObj) {
      for (const op of batch.operationsSnapshot || []) {
        const docId = cleanStr(op?.id, 64);
        if (!docId) continue;
        let arr = null;
        if (op.kind === 'sales_invoice' || op.kind === 'purchase_invoice') arr = db.invoices;
        else if (op.kind === 'collection' && String(op.key || '').startsWith('invoice_payment:')) arr = db.invoicePayments;
        else if (op.kind === 'collection' && String(op.key || '').startsWith('custody_collection:')) arr = db.repCustodyLedger;
        else if (op.kind === 'return') arr = db.invoiceReturns;
        else if (op.kind === 'expense' && String(op.key || '').startsWith('custody_expense:')) arr = db.repCustodyExpenses;
        else if (op.kind === 'expense' && String(op.key || '').startsWith('expense_income:')) arr = db.expenseIncomes;
        else if (op.kind === 'transfer') arr = db.repTransfers;
        const rec = Array.isArray(arr) ? arr.find((x) => x.id === docId) : null;
        if (rec && !rec.linkedRepTransferId) {
          rec.linkedRepTransferId = transferObj.id;
          rec.linkedRepTransferNumber = transferObj.requestNumber;
          linkedDocsCount++;
        }

        // Keep financial transaction rows linked to the same source document.
        // Invoice payment rows point back to their invoice; custody collections
        // may carry an explicit relatedInvoiceId.
        let financialSourceDocId = docId;
        if (op.kind === 'collection' && String(op.key || '').startsWith('invoice_payment:')) {
          const paymentSource = (db.invoicePayments || []).find((x) => x.id === docId);
          financialSourceDocId = paymentSource?.invoiceId || '';
        } else if (op.kind === 'collection' && String(op.key || '').startsWith('custody_collection:')) {
          const custodySource = (db.repCustodyLedger || []).find((x) => x.id === docId);
          financialSourceDocId = custodySource?.relatedInvoiceId || '';
        }
        const financialSourceDocIds = new Set([docId, financialSourceDocId].filter(Boolean).map(String));
        if (financialSourceDocIds.size > 0) {
          for (const transaction of db.financialTransactions || []) {
            if (
              financialSourceDocIds.has(String(transaction.relatedDocId || '')) &&
              !transaction.linkedRepTransferId
            ) {
              transaction.linkedRepTransferId = transferObj.id;
              transaction.linkedRepTransferNumber = transferObj.requestNumber;
            }
          }
        }
      }
    }

    // Mirror the invoice's authoritative transfer link onto its native cash rows.
    // This also covers invoice-cash transactions created before the batch snapshot.
    if (transferObj) {
      const linkedInvoiceIds = new Map(
        (db.invoices || [])
          .filter((invoice) => invoice.linkedRepTransferId === transferObj.id)
          .map((invoice) => [String(invoice.id), invoice.invoiceNumber || ''])
      );
      for (const transaction of db.financialTransactions || []) {
        const invoiceId = String(transaction.relatedDocId || '');
        if (linkedInvoiceIds.has(invoiceId) && !transaction.linkedRepTransferId) {
          transaction.linkedRepTransferId = transferObj.id;
          transaction.linkedRepTransferNumber = transferObj.requestNumber;
        }
      }
    }

    let cashSettledAmount = 0;
    let mainCbId = undefined;
    let mainCbName = '';
    if (settleCashToMain) {
      const repCb = ensureRepCustodyCashboxJson(db, batch.representativeId);
      const repBal = round2(Number(repCb.currentBalance || 0));
      const targetAmount = rawCashAmount !== null ? round2(rawCashAmount) : round2(Math.max(0, repBal));
      if (targetAmount > 0) {
        if (!allowOverdraft && targetAmount > Math.max(0, repBal) + 0.01) {
          throw new AppError(
            409,
            `المبلغ المطلوب تسويته (${targetAmount}) يتجاوز رصيد خزنة عهدة المندوب الحالي (${repBal})`,
            'INSUFFICIENT_REP_CUSTODY_CASH'
          );
        }
        const mainCb = resolveMainDrawerCashboxJson(db, preferredCashboxId);
        mainCbId = mainCb.id;
        mainCbName = mainCb.name;
        repCb.currentBalance = round2(repBal - targetAmount);
        mainCb.currentBalance = round2(Number(mainCb.currentBalance || 0) + targetAmount);

        const rep = (db.representatives || []).find((r) => r.id === batch.representativeId);
        if (rep) rep.currentBalance = round2(Number(rep.currentBalance || 0) - targetAmount);

        appendRepCustodyLedgerJsonTx(db, {
          sourceKey: `settlement_batch:${batch.id}:deposit_out`,
          representativeId: batch.representativeId,
          representativeName: batch.representativeName,
          custodyCashboxId: repCb.id,
          entryType: 'deposit_out',
          direction: 'out',
          amount: targetAmount,
          balanceAfter: repCb.currentBalance,
          relatedTransferId: batch.id,
          relatedTransferNumber: batch.batchNumber,
          linkedRepTransferId: transferObj?.id || null,
          linkedRepTransferNumber: transferObj?.requestNumber || '',
          entryDate: dateStr,
          notes: settlementNotes || `تسوية واستلام نقدية العهدة لكشف ${batch.batchNumber}`,
          actor,
        });

        if (!Array.isArray(db.financialTransactions)) db.financialTransactions = [];
        const ftSeq = nextJsonSequence(db, 'finTxNo', db.financialTransactions, 'transactionNumber', /^TRX-(\d+)$/i);
        db.financialTransactions.unshift({
          id: generateServerId('FT'),
          transactionNumber: `TRX-${String(ftSeq).padStart(6, '0')}`,
          date: dateStr,
          type: 'rep_transfer',
          cashboxId: mainCb.id,
          cashboxName: mainCb.name,
          balanceAfter: mainCb.currentBalance,
          amount: targetAmount,
          category: 'توريد تسوية عهدة مندوب',
          relatedDocType: 'rep_settlement_batch',
          relatedDocId: batch.id,
          relatedDocNumber: batch.batchNumber,
          relatedEntityId: batch.representativeId,
          partyId: batch.representativeId,
          partyName: batch.representativeName,
          linkedRepTransferId: transferObj?.id || undefined,
          linkedRepTransferNumber: transferObj?.requestNumber || undefined,
          description: `استلام وتسوية كشف المندوب ${batch.batchNumber}${transferObj ? ` (تحويل ${transferObj.requestNumber})` : ''}`,
          notes: settlementNotes || '',
          createdByUserId: actor.id,
          createdBy: actorName,
          createdAt: now,
        });

        cashSettledAmount = targetAmount;
      }
    }

    const finalSummary = {
      ...(batch.summary || {}),
      linkedDocsCount,
      cashSettledAmount,
      settledByName: actorName,
      settledAt: now,
    };

    batch.lifecycleStatus = 'settled';
    batch.cashSettledAmount = cashSettledAmount;
    if (mainCbId) {
      batch.mainCashboxId = mainCbId;
      batch.targetCashboxId = mainCbId;
    }
    if (mainCbName) {
      batch.mainCashboxName = mainCbName;
      batch.targetCashboxName = mainCbName;
    }
    batch.summary = finalSummary;
    batch.repCopyRetained = false;
    if (settlementNotes) batch.settlementNotes = settlementNotes;
    if (!batch.receivedByUserId) batch.receivedByUserId = actor.id;
    if (!batch.receivedByName) batch.receivedByName = actorName;
    if (!batch.receivedAt) batch.receivedAt = now;
    batch.settledByUserId = actor.id;
    batch.settledByName = actorName;
    batch.settledAt = now;
    batch.updatedAt = now;

    if (transferObj) {
      transferObj.lifecycleStatus = 'settled';
      transferObj.settlementBatchId = batch.id;
      transferObj.settlementBatchNumber = batch.batchNumber;
      transferObj.settledBy = actorName;
      transferObj.settledByUserId = actor.id;
      transferObj.settledAt = now;
      transferObj.settlementSummary = finalSummary;
    }

    const normalizedBatch = normalizeJsonSettlementBatch(batch);
    const resPayload = { batch: normalizedBatch, cashSettledAmount, linkedDocsCount };
    if (scopedIdem) saveJsonIdempotency(scopedIdem, resPayload);
    return { deduplicated: false, ...resPayload };
  });

  if (!out.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actorName,
      action: `استلام وتسوية كشف المندوب (${out.batch.batchNumber}) — نقدية مسوّاة: ${out.cashSettledAmount}`,
      module: 'أوامر التحويل والتسويات',
      recordId: out.batch.id,
      notes: settlementNotes,
    });
  }
  return out;
}

/**
 * Integrated Transfer Log & Report (`GET /api/inventory/rep-item-transfers/report`)
 * Returns all 12 required columns + search/filter by rep, date range, and status/lifecycleStatus.
 */
export async function getTransferOrdersIntegratedReport(filters = {}, actor) {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بعرض تقرير أوامر التحويل', 'FORBIDDEN');
  }
  const isRep = actor.role === 'representative';
  const repProfile = isRep ? await getRepresentativeByUserId(actor.id) : null;
  if (isRep && !repProfile) return { rows: [], totals: {} };

  const repFilter = cleanStr(filters.representativeId, 64);
  const statusFilter = cleanStr(filters.status || filters.lifecycleStatus, 32);
  const dateFrom = cleanStr(filters.dateFrom, 16);
  const dateTo = cleanStr(filters.dateTo, 16);
  const search = cleanStr(filters.search, 128).toLowerCase();

  let transfers = [];
  let itemsByTransfer = new Map();
  let collectionsByTransfer = new Map();
  let expensesByTransfer = new Map();
  let returnsByTransfer = new Map();

  let cashReturnsByTransfer = new Map();

  if (await isPgMode()) {
    const pool = getPool();
    const [trRes, itRes, payRes, clRes, expRes, ceRes, retRes] = await Promise.all([
      pool.query(`SELECT * FROM rep_item_transfers ORDER BY created_at DESC`),
      pool.query(`SELECT * FROM rep_item_transfer_items`),
      pool.query(`SELECT linked_rep_transfer_id, amount FROM invoice_payments WHERE linked_rep_transfer_id IS NOT NULL`),
      pool.query(`SELECT linked_rep_transfer_id, amount FROM rep_custody_ledger WHERE linked_rep_transfer_id IS NOT NULL AND entry_type = 'collection_in'`),
      pool.query(`SELECT id, linked_rep_transfer_id, amount FROM expenses_incomes WHERE linked_rep_transfer_id IS NOT NULL AND type = 'expense'`),
      pool.query(`SELECT linked_rep_transfer_id, linked_expense_income_id, amount FROM rep_custody_expenses WHERE status NOT IN ('rejected', 'cancelled')`),
      pool.query(`SELECT linked_rep_transfer_id, grand_total, refund_type FROM invoice_returns WHERE linked_rep_transfer_id IS NOT NULL AND type = 'sales_return'`),
    ]);

    const linkedExpIdsPg = new Set();
    for (const r of ceRes.rows) {
      if (r.linked_expense_income_id) linkedExpIdsPg.add(String(r.linked_expense_income_id));
    }

    for (const it of itRes.rows) {
      const list = itemsByTransfer.get(it.transfer_id) || [];
      list.push({
        productId: it.product_id,
        productName: it.product_name,
        unit: it.unit,
        requestedQty: Number(it.requested_qty || 0),
        executedQty: it.executed_qty != null ? Number(it.executed_qty) : null,
        receivedQty: it.received_qty != null ? Number(it.received_qty) : null,
        referencePrice: round2(it.reference_price || 0),
        lineTotal: round2(it.line_total || 0),
      });
      itemsByTransfer.set(it.transfer_id, list);
    }
    const addSum = (map, id, val) => {
      if (!id) return;
      map.set(id, round2((map.get(id) || 0) + Number(val || 0)));
    };
    for (const r of payRes.rows) addSum(collectionsByTransfer, r.linked_rep_transfer_id, r.amount);
    for (const r of clRes.rows) addSum(collectionsByTransfer, r.linked_rep_transfer_id, r.amount);
    for (const r of expRes.rows) {
      if (linkedExpIdsPg.has(String(r.id))) continue;
      addSum(expensesByTransfer, r.linked_rep_transfer_id, r.amount);
    }
    for (const r of ceRes.rows) {
      if (r.linked_rep_transfer_id) addSum(expensesByTransfer, r.linked_rep_transfer_id, r.amount);
    }
    for (const r of retRes.rows) {
      addSum(returnsByTransfer, r.linked_rep_transfer_id, r.grand_total);
      if (String(r.refund_type || '') === 'cash') addSum(cashReturnsByTransfer, r.linked_rep_transfer_id, r.grand_total);
    }

    transfers = trRes.rows.map((r) => ({
      id: r.id,
      requestNumber: r.request_number,
      date: isoDateOnly(r.date),
      representativeId: r.representative_id,
      representativeName: r.representative_name || '',
      senderRepresentativeId: r.sender_representative_id || undefined,
      sourceWarehouseName: r.source_warehouse_name || '',
      targetWarehouseName: r.target_warehouse_name || '',
      status: r.status,
      lifecycleStatus: deriveTransferLifecycleStatus(r.status, r.lifecycle_status),
      goodsTransferInvoiceNumber: r.goods_transfer_invoice_number || undefined,
      financialVoucherNumber: r.financial_voucher_number || undefined,
      goodsTotalValue: round2(r.goods_total_value || 0),
      attachedCashAmount: round2(r.attached_cash_amount || 0),
      settlementBatchNumber: r.settlement_batch_number || undefined,
      createdBy: r.created_by || '',
      sentBy: r.sent_by || r.dispatched_by || '',
      receivedBy: r.received_by || '',
      settledBy: r.settled_by || '',
      createdAt: isoTimestamp(r.created_at),
      sentAt: r.sent_at ? isoTimestamp(r.sent_at) : (r.dispatched_at ? isoTimestamp(r.dispatched_at) : undefined),
      receivedAt: r.received_at ? isoTimestamp(r.received_at) : undefined,
      settledAt: r.settled_at ? isoTimestamp(r.settled_at) : undefined,
      items: itemsByTransfer.get(r.id) || [],
    }));
  } else {
    const db = readJsonDatabase();
    const addSum = (map, id, val) => {
      if (!id) return;
      map.set(id, round2((map.get(id) || 0) + Number(val || 0)));
    };
    const linkedExpIdsJson = new Set();
    for (const ce of db.repCustodyExpenses || []) {
      if (ce.status !== 'rejected' && ce.status !== 'cancelled' && ce.linkedExpenseIncomeId) {
        linkedExpIdsJson.add(String(ce.linkedExpenseIncomeId));
      }
    }
    for (const p of db.invoicePayments || []) addSum(collectionsByTransfer, p.linkedRepTransferId, p.amount);
    for (const cl of db.repCustodyLedger || []) {
      if (cl.entryType === 'collection_in') addSum(collectionsByTransfer, cl.linkedRepTransferId, cl.amount);
    }
    for (const e of db.expenseIncomes || []) {
      if (e.type === 'expense' && !linkedExpIdsJson.has(String(e.id))) addSum(expensesByTransfer, e.linkedRepTransferId, e.amount);
    }
    for (const ce of db.repCustodyExpenses || []) {
      if (ce.status !== 'rejected' && ce.status !== 'cancelled') addSum(expensesByTransfer, ce.linkedRepTransferId, ce.amount);
    }
    for (const ret of db.invoiceReturns || []) {
      if (ret.type === 'sales_return') {
        addSum(returnsByTransfer, ret.linkedRepTransferId, ret.grandTotal);
        if (String(ret.refundType || '') === 'cash') addSum(cashReturnsByTransfer, ret.linkedRepTransferId, ret.grandTotal);
      }
    }

    transfers = [...(db.repItemTransfers || [])]
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .map((r) => ({
        id: r.id,
        requestNumber: r.requestNumber,
        date: isoDateOnly(r.date),
        representativeId: r.representativeId,
        representativeName: r.representativeName || '',
        senderRepresentativeId: r.senderRepresentativeId || undefined,
        sourceWarehouseName: r.sourceWarehouseName || '',
        targetWarehouseName: r.targetWarehouseName || '',
        status: r.status,
        lifecycleStatus: deriveTransferLifecycleStatus(r.status, r.lifecycleStatus),
        goodsTransferInvoiceNumber: r.goodsTransferInvoiceNumber || undefined,
        financialVoucherNumber: r.financialVoucherNumber || undefined,
        goodsTotalValue: round2(r.goodsTotalValue || 0),
        attachedCashAmount: round2(r.attachedCashAmount || 0),
        settlementBatchNumber: r.settlementBatchNumber || undefined,
        createdBy: r.createdBy || '',
        sentBy: r.sentBy || r.dispatchedBy || '',
        receivedBy: r.receivedBy || '',
        settledBy: r.settledBy || '',
        createdAt: r.createdAt,
        sentAt: r.sentAt || r.dispatchedAt || undefined,
        receivedAt: r.receivedAt || undefined,
        settledAt: r.settledAt || undefined,
        items: (r.items || []).map((it) => ({
          productId: it.productId,
          productName: it.productName,
          unit: it.unit,
          requestedQty: Number(it.requestedQty || 0),
          executedQty: it.executedQty != null ? Number(it.executedQty) : null,
          receivedQty: it.receivedQty != null ? Number(it.receivedQty) : null,
          referencePrice: round2(it.referencePrice || 0),
          lineTotal: round2(it.lineTotal || 0),
        })),
      }));
  }

  const rows = transfers
    .filter((t) => {
      if (isRep && t.representativeId !== repProfile.id && t.senderRepresentativeId !== repProfile.id) return false;
      if (repFilter && repFilter !== 'all' && t.representativeId !== repFilter) return false;
      if (statusFilter && statusFilter !== 'all' && t.lifecycleStatus !== statusFilter && t.status !== statusFilter) return false;
      const d = t.date || String(t.createdAt || '').split('T')[0];
      if (dateFrom && d && d < dateFrom) return false;
      if (dateTo && d && d > dateTo) return false;
      if (search) {
        const itemsStr = t.items.map((i) => i.productName).join(' ');
        const hay = `${t.requestNumber} ${t.representativeName} ${t.goodsTransferInvoiceNumber || ''} ${t.financialVoucherNumber || ''} ${t.settlementBatchNumber || ''} ${itemsStr}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    })
    .map((t) => {
      const collectionsTotal = round2(collectionsByTransfer.get(t.id) || 0);
      const expensesTotal = round2(expensesByTransfer.get(t.id) || 0);
      const returnsTotal = round2(returnsByTransfer.get(t.id) || 0);
      const cashReturnsTotal = round2(cashReturnsByTransfer.get(t.id) || 0);
      const totalRequestedQty = round3(t.items.reduce((s, i) => s + Number(i.requestedQty || 0), 0));
      const totalReceivedQty = round3(t.items.reduce((s, i) => s + Number(i.receivedQty ?? 0), 0));
      const computedGoodsValue =
        t.goodsTotalValue > 0
          ? t.goodsTotalValue
          : round2(t.items.reduce((s, i) => s + Number(i.lineTotal || 0), 0));
      const netSettlementAmount = round2(t.attachedCashAmount + collectionsTotal - expensesTotal - cashReturnsTotal);
      return {
        ...t,
        goodsTotalValue: computedGoodsValue,
        totalRequestedQty,
        totalReceivedQty,
        collectionsTotal,
        expensesTotal,
        returnsTotal,
        cashReturnsTotal,
        netSettlementAmount,
      };
    });

  const totals = {
    count: rows.length,
    totalGoodsValue: round2(rows.reduce((s, r) => s + r.goodsTotalValue, 0)),
    totalAttachedCash: round2(rows.reduce((s, r) => s + r.attachedCashAmount, 0)),
    totalCollections: round2(rows.reduce((s, r) => s + r.collectionsTotal, 0)),
    totalExpenses: round2(rows.reduce((s, r) => s + r.expensesTotal, 0)),
    totalReturns: round2(rows.reduce((s, r) => s + r.returnsTotal, 0)),
    totalNetSettlement: round2(rows.reduce((s, r) => s + r.netSettlementAmount, 0)),
  };

  return { rows, totals };
}
))
              .join(' OR ');
            await client.query(
              `UPDATE financial_transactions
               SET linked_rep_transfer_id = $1, linked_rep_transfer_number = $2
               WHERE (${relatedDocPredicate})
                 AND (linked_rep_transfer_id IS NULL OR linked_rep_transfer_id = '')`,
              [transferRow.id, transferRow.request_number, ...financialSourceDocIds]
            );
          }
        }
      }

      // Backstop the financial ledger linkage from the authoritative invoice link.
      // Some invoice cash rows are created before the send-all snapshot is assembled.
      if (transferRow) {
        await client.query(
          `UPDATE financial_transactions
           SET linked_rep_transfer_id = $1, linked_rep_transfer_number = $2
           WHERE related_doc_id IN (
             SELECT id FROM invoices WHERE linked_rep_transfer_id = $1
           )
             AND (linked_rep_transfer_id IS NULL OR linked_rep_transfer_id = '')`,
          [transferRow.id, transferRow.request_number]
        );
      }

      // Settle cash from rep's personal custody cashbox directly to main cashbox ("الدرج")
      let mainCbId = null;
      let mainCbName = '';
      let cashSettledAmount = 0;

      if (settleCashToMain) {
        const repCb = await ensureRepCustodyCashboxPg(client, batch.representativeId, batch.representativeName);
        const repCbLocked = (await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [repCb.id])).rows[0];
        const repBal = round2(Number(repCbLocked.current_balance || 0));
        const targetAmount = rawCashAmount !== null ? round2(rawCashAmount) : round2(Math.max(0, repBal));

        if (targetAmount > 0) {
          if (!allowOverdraft && targetAmount > Math.max(0, repBal) + 0.01) {
            throw new AppError(
              409,
              `المبلغ المطلوب تسويته (${targetAmount}) يتجاوز رصيد خزنة عهدة المندوب الحالي (${repBal})`,
              'INSUFFICIENT_REP_CUSTODY_CASH'
            );
          }
          const mainCb = await resolveMainDrawerCashboxPg(client, preferredCashboxId);
          const mainCbLocked = (await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [mainCb.id])).rows[0];
          mainCbId = mainCbLocked.id;
          mainCbName = mainCbLocked.name;

          const nextRepCbBal = round2(repBal - targetAmount);
          const nextMainBal = round2(Number(mainCbLocked.current_balance || 0) + targetAmount);
          await client.query(`UPDATE cashboxes SET current_balance = $1 WHERE id = $2`, [nextRepCbBal, repCbLocked.id]);
          await client.query(`UPDATE cashboxes SET current_balance = $1 WHERE id = $2`, [nextMainBal, mainCbLocked.id]);

          const repRes = await client.query(`SELECT id, current_balance FROM representatives WHERE id = $1 FOR UPDATE`, [batch.representativeId]);
          if (repRes.rows[0]) {
            const nextRepBal = round2(Number(repRes.rows[0].current_balance || 0) - targetAmount);
            await client.query(`UPDATE representatives SET current_balance = $1 WHERE id = $2`, [nextRepBal, batch.representativeId]);
          }

          await appendRepCustodyLedgerPgTx(client, {
            sourceKey: `settlement_batch:${batch.id}:deposit_out`,
            representativeId: batch.representativeId,
            representativeName: batch.representativeName,
            custodyCashboxId: repCbLocked.id,
            entryType: 'deposit_out',
            direction: 'out',
            amount: targetAmount,
            balanceAfter: nextRepCbBal,
            relatedTransferId: batch.id,
            relatedTransferNumber: batch.batchNumber,
            linkedRepTransferId: transferRow?.id || null,
            linkedRepTransferNumber: transferRow?.request_number || '',
            entryDate: dateStr,
            notes: settlementNotes || `تسوية واستلام نقدية العهدة لكشف ${batch.batchNumber}`,
            actor,
          });

          const txId = generateServerId('FT');
          let ftSeq = 1;
          try {
            const r = await client.query(`SELECT nextval('seq_fin_tx_no') AS n`);
            ftSeq = Number(r.rows[0]?.n || 1);
          } catch {
            const r = await client.query(`SELECT COUNT(*)::int AS cnt FROM financial_transactions`);
            ftSeq = Number(r.rows[0]?.cnt || 0) + 1;
          }
          await client.query(
            `INSERT INTO financial_transactions (
              id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after,
              category, related_entity_id, related_entity_name, related_doc_type, related_doc_id, related_doc_number,
              linked_rep_transfer_id, linked_rep_transfer_number,
              description, notes, created_by_user_id, created_by, created_at
            ) VALUES ($1,$2,$3,'rep_transfer',$4,$5,$6,$7,$8,$9,$10,'rep_settlement_batch',$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
            [
              txId,
              `TRX-${String(ftSeq).padStart(6, '0')}`,
              dateStr,
              targetAmount,
              mainCbLocked.id,
              mainCbLocked.name,
              nextMainBal,
              'توريد تسوية عهدة مندوب',
              batch.representativeId,
              batch.representativeName,
              batch.id,
              batch.batchNumber,
              transferRow?.id || null,
              transferRow?.request_number || null,
              `استلام وتسوية كشف المندوب ${batch.batchNumber}${transferRow ? ` (تحويل ${transferRow.request_number})` : ''}`,
              settlementNotes || '',
              actor.id,
              actorName,
              now,
            ]
          );

          cashSettledAmount = targetAmount;
        }
      }

      const finalSummary = {
        ...batch.summary,
        linkedDocsCount,
        cashSettledAmount,
        settledByName: actorName,
        settledAt: now,
      };

      await client.query(
        `UPDATE rep_settlement_batches
         SET lifecycle_status = 'settled',
             cash_settled_amount = $1,
             main_cashbox_id = COALESCE($2, main_cashbox_id),
             main_cashbox_name = CASE WHEN $3 <> '' THEN $3 ELSE main_cashbox_name END,
             summary_json = $4::jsonb,
             rep_copy_retained = FALSE,
             settlement_notes = CASE WHEN $5 <> '' THEN $5 ELSE settlement_notes END,
             received_by_user_id = COALESCE(received_by_user_id, $6),
             received_by_name = CASE WHEN COALESCE(received_by_name, '') = '' THEN $7 ELSE received_by_name END,
             received_at = COALESCE(received_at, $8::timestamptz),
             settled_by_user_id = $6,
             settled_by_name = $7,
             settled_at = $8::timestamptz,
             updated_at = $8::timestamptz
         WHERE id = $9`,
        [
          cashSettledAmount,
          mainCbId,
          mainCbName,
          JSON.stringify(finalSummary),
          settlementNotes,
          actor.id,
          actorName,
          now,
          batch.id,
        ]
      );

      if (transferRow) {
        await client.query(
          `UPDATE rep_item_transfers
           SET lifecycle_status = 'settled',
               settlement_batch_id = $1,
               settlement_batch_number = $2,
               settled_by = $3,
               settled_by_user_id = $4,
               settled_at = $5::timestamptz,
               settlement_summary = $6::jsonb
           WHERE id = $7`,
          [batch.id, batch.batchNumber, actorName, actor.id, now, JSON.stringify(finalSummary), transferRow.id]
        );
      }

      const refreshed = (await client.query(`SELECT * FROM rep_settlement_batches WHERE id = $1`, [batch.id])).rows[0];
      const resPayload = {
        batch: mapPgSettlementBatch(refreshed),
        cashSettledAmount,
        linkedDocsCount,
      };
      if (scopedIdem) await savePgIdempotency(client, scopedIdem, actor, endpoint, resPayload);
      return { deduplicated: false, ...resPayload };
    });

    if (!out.deduplicated) {
      await recordAuditLog({
        userId: actor.id,
        userName: actorName,
        action: `استلام وتسوية كشف المندوب (${out.batch.batchNumber}) — نقدية مسوّاة: ${out.cashSettledAmount}`,
        module: 'أوامر التحويل والتسويات',
        recordId: out.batch.id,
        notes: settlementNotes,
      });
    }
    return out;
  }

  const out = await withJsonTransaction((db) => {
    if (scopedIdem) {
      const dup = findJsonIdempotency(scopedIdem);
      if (dup) return { deduplicated: true, ...dup };
    }
    if (!Array.isArray(db.repSettlementBatches)) db.repSettlementBatches = [];
    const batch = db.repSettlementBatches.find((b) => b.id === cleanId || b.batchNumber === cleanId);
    if (!batch) throw new AppError(404, 'كشف التسوية غير موجود', 'SETTLEMENT_BATCH_NOT_FOUND');

    if (batch.lifecycleStatus === 'settled') {
      return { deduplicated: true, batch, cashSettledAmount: batch.cashSettledAmount || 0 };
    }
    if (batch.lifecycleStatus === 'rejected') {
      throw new AppError(409, 'لا يمكن تسوية كشف مرفوض', 'SETTLEMENT_BATCH_REJECTED');
    }

    const transferId = batch.transferOrderId || cleanStr(payload?.transferOrderId, 64) || null;
    const transferObj = transferId
      ? (db.repItemTransfers || []).find((r) => r.id === transferId) || null
      : null;

    let linkedDocsCount = 0;
    if (transferObj) {
      for (const op of batch.operationsSnapshot || []) {
        const docId = cleanStr(op?.id, 64);
        if (!docId) continue;
        let arr = null;
        if (op.kind === 'sales_invoice' || op.kind === 'purchase_invoice') arr = db.invoices;
        else if (op.kind === 'collection' && String(op.key || '').startsWith('invoice_payment:')) arr = db.invoicePayments;
        else if (op.kind === 'collection' && String(op.key || '').startsWith('custody_collection:')) arr = db.repCustodyLedger;
        else if (op.kind === 'return') arr = db.invoiceReturns;
        else if (op.kind === 'expense' && String(op.key || '').startsWith('custody_expense:')) arr = db.repCustodyExpenses;
        else if (op.kind === 'expense' && String(op.key || '').startsWith('expense_income:')) arr = db.expenseIncomes;
        else if (op.kind === 'transfer') arr = db.repTransfers;
        const rec = Array.isArray(arr) ? arr.find((x) => x.id === docId) : null;
        if (rec && !rec.linkedRepTransferId) {
          rec.linkedRepTransferId = transferObj.id;
          rec.linkedRepTransferNumber = transferObj.requestNumber;
          linkedDocsCount++;
        }

        // Keep financial transaction rows linked to the same source document.
        // Invoice payment rows point back to their invoice; custody collections
        // may carry an explicit relatedInvoiceId.
        let financialSourceDocId = docId;
        if (op.kind === 'collection' && String(op.key || '').startsWith('invoice_payment:')) {
          const paymentSource = (db.invoicePayments || []).find((x) => x.id === docId);
          financialSourceDocId = paymentSource?.invoiceId || '';
        } else if (op.kind === 'collection' && String(op.key || '').startsWith('custody_collection:')) {
          const custodySource = (db.repCustodyLedger || []).find((x) => x.id === docId);
          financialSourceDocId = custodySource?.relatedInvoiceId || '';
        }
        const financialSourceDocIds = new Set([docId, financialSourceDocId].filter(Boolean).map(String));
        if (financialSourceDocIds.size > 0) {
          for (const transaction of db.financialTransactions || []) {
            if (
              financialSourceDocIds.has(String(transaction.relatedDocId || '')) &&
              !transaction.linkedRepTransferId
            ) {
              transaction.linkedRepTransferId = transferObj.id;
              transaction.linkedRepTransferNumber = transferObj.requestNumber;
            }
          }
        }
      }
    }

    // Mirror the invoice's authoritative transfer link onto its native cash rows.
    // This also covers invoice-cash transactions created before the batch snapshot.
    if (transferObj) {
      const linkedInvoiceIds = new Map(
        (db.invoices || [])
          .filter((invoice) => invoice.linkedRepTransferId === transferObj.id)
          .map((invoice) => [String(invoice.id), invoice.invoiceNumber || ''])
      );
      for (const transaction of db.financialTransactions || []) {
        const invoiceId = String(transaction.relatedDocId || '');
        if (linkedInvoiceIds.has(invoiceId) && !transaction.linkedRepTransferId) {
          transaction.linkedRepTransferId = transferObj.id;
          transaction.linkedRepTransferNumber = transferObj.requestNumber;
        }
      }
    }

    let cashSettledAmount = 0;
    let mainCbId = undefined;
    let mainCbName = '';
    if (settleCashToMain) {
      const repCb = ensureRepCustodyCashboxJson(db, batch.representativeId);
      const repBal = round2(Number(repCb.currentBalance || 0));
      const targetAmount = rawCashAmount !== null ? round2(rawCashAmount) : round2(Math.max(0, repBal));
      if (targetAmount > 0) {
        if (!allowOverdraft && targetAmount > Math.max(0, repBal) + 0.01) {
          throw new AppError(
            409,
            `المبلغ المطلوب تسويته (${targetAmount}) يتجاوز رصيد خزنة عهدة المندوب الحالي (${repBal})`,
            'INSUFFICIENT_REP_CUSTODY_CASH'
          );
        }
        const mainCb = resolveMainDrawerCashboxJson(db, preferredCashboxId);
        mainCbId = mainCb.id;
        mainCbName = mainCb.name;
        repCb.currentBalance = round2(repBal - targetAmount);
        mainCb.currentBalance = round2(Number(mainCb.currentBalance || 0) + targetAmount);

        const rep = (db.representatives || []).find((r) => r.id === batch.representativeId);
        if (rep) rep.currentBalance = round2(Number(rep.currentBalance || 0) - targetAmount);

        appendRepCustodyLedgerJsonTx(db, {
          sourceKey: `settlement_batch:${batch.id}:deposit_out`,
          representativeId: batch.representativeId,
          representativeName: batch.representativeName,
          custodyCashboxId: repCb.id,
          entryType: 'deposit_out',
          direction: 'out',
          amount: targetAmount,
          balanceAfter: repCb.currentBalance,
          relatedTransferId: batch.id,
          relatedTransferNumber: batch.batchNumber,
          linkedRepTransferId: transferObj?.id || null,
          linkedRepTransferNumber: transferObj?.requestNumber || '',
          entryDate: dateStr,
          notes: settlementNotes || `تسوية واستلام نقدية العهدة لكشف ${batch.batchNumber}`,
          actor,
        });

        if (!Array.isArray(db.financialTransactions)) db.financialTransactions = [];
        const ftSeq = nextJsonSequence(db, 'finTxNo', db.financialTransactions, 'transactionNumber', /^TRX-(\d+)$/i);
        db.financialTransactions.unshift({
          id: generateServerId('FT'),
          transactionNumber: `TRX-${String(ftSeq).padStart(6, '0')}`,
          date: dateStr,
          type: 'rep_transfer',
          cashboxId: mainCb.id,
          cashboxName: mainCb.name,
          balanceAfter: mainCb.currentBalance,
          amount: targetAmount,
          category: 'توريد تسوية عهدة مندوب',
          relatedDocType: 'rep_settlement_batch',
          relatedDocId: batch.id,
          relatedDocNumber: batch.batchNumber,
          relatedEntityId: batch.representativeId,
          partyId: batch.representativeId,
          partyName: batch.representativeName,
          linkedRepTransferId: transferObj?.id || undefined,
          linkedRepTransferNumber: transferObj?.requestNumber || undefined,
          description: `استلام وتسوية كشف المندوب ${batch.batchNumber}${transferObj ? ` (تحويل ${transferObj.requestNumber})` : ''}`,
          notes: settlementNotes || '',
          createdByUserId: actor.id,
          createdBy: actorName,
          createdAt: now,
        });

        cashSettledAmount = targetAmount;
      }
    }

    const finalSummary = {
      ...(batch.summary || {}),
      linkedDocsCount,
      cashSettledAmount,
      settledByName: actorName,
      settledAt: now,
    };

    batch.lifecycleStatus = 'settled';
    batch.cashSettledAmount = cashSettledAmount;
    if (mainCbId) {
      batch.mainCashboxId = mainCbId;
      batch.targetCashboxId = mainCbId;
    }
    if (mainCbName) {
      batch.mainCashboxName = mainCbName;
      batch.targetCashboxName = mainCbName;
    }
    batch.summary = finalSummary;
    batch.repCopyRetained = false;
    if (settlementNotes) batch.settlementNotes = settlementNotes;
    if (!batch.receivedByUserId) batch.receivedByUserId = actor.id;
    if (!batch.receivedByName) batch.receivedByName = actorName;
    if (!batch.receivedAt) batch.receivedAt = now;
    batch.settledByUserId = actor.id;
    batch.settledByName = actorName;
    batch.settledAt = now;
    batch.updatedAt = now;

    if (transferObj) {
      transferObj.lifecycleStatus = 'settled';
      transferObj.settlementBatchId = batch.id;
      transferObj.settlementBatchNumber = batch.batchNumber;
      transferObj.settledBy = actorName;
      transferObj.settledByUserId = actor.id;
      transferObj.settledAt = now;
      transferObj.settlementSummary = finalSummary;
    }

    const normalizedBatch = normalizeJsonSettlementBatch(batch);
    const resPayload = { batch: normalizedBatch, cashSettledAmount, linkedDocsCount };
    if (scopedIdem) saveJsonIdempotency(scopedIdem, resPayload);
    return { deduplicated: false, ...resPayload };
  });

  if (!out.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actorName,
      action: `استلام وتسوية كشف المندوب (${out.batch.batchNumber}) — نقدية مسوّاة: ${out.cashSettledAmount}`,
      module: 'أوامر التحويل والتسويات',
      recordId: out.batch.id,
      notes: settlementNotes,
    });
  }
  return out;
}

/**
 * Integrated Transfer Log & Report (`GET /api/inventory/rep-item-transfers/report`)
 * Returns all 12 required columns + search/filter by rep, date range, and status/lifecycleStatus.
 */
export async function getTransferOrdersIntegratedReport(filters = {}, actor) {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بعرض تقرير أوامر التحويل', 'FORBIDDEN');
  }
  const isRep = actor.role === 'representative';
  const repProfile = isRep ? await getRepresentativeByUserId(actor.id) : null;
  if (isRep && !repProfile) return { rows: [], totals: {} };

  const repFilter = cleanStr(filters.representativeId, 64);
  const statusFilter = cleanStr(filters.status || filters.lifecycleStatus, 32);
  const dateFrom = cleanStr(filters.dateFrom, 16);
  const dateTo = cleanStr(filters.dateTo, 16);
  const search = cleanStr(filters.search, 128).toLowerCase();

  let transfers = [];
  let itemsByTransfer = new Map();
  let collectionsByTransfer = new Map();
  let expensesByTransfer = new Map();
  let returnsByTransfer = new Map();

  let cashReturnsByTransfer = new Map();

  if (await isPgMode()) {
    const pool = getPool();
    const [trRes, itRes, payRes, clRes, expRes, ceRes, retRes] = await Promise.all([
      pool.query(`SELECT * FROM rep_item_transfers ORDER BY created_at DESC`),
      pool.query(`SELECT * FROM rep_item_transfer_items`),
      pool.query(`SELECT linked_rep_transfer_id, amount FROM invoice_payments WHERE linked_rep_transfer_id IS NOT NULL`),
      pool.query(`SELECT linked_rep_transfer_id, amount FROM rep_custody_ledger WHERE linked_rep_transfer_id IS NOT NULL AND entry_type = 'collection_in'`),
      pool.query(`SELECT id, linked_rep_transfer_id, amount FROM expenses_incomes WHERE linked_rep_transfer_id IS NOT NULL AND type = 'expense'`),
      pool.query(`SELECT linked_rep_transfer_id, linked_expense_income_id, amount FROM rep_custody_expenses WHERE status NOT IN ('rejected', 'cancelled')`),
      pool.query(`SELECT linked_rep_transfer_id, grand_total, refund_type FROM invoice_returns WHERE linked_rep_transfer_id IS NOT NULL AND type = 'sales_return'`),
    ]);

    const linkedExpIdsPg = new Set();
    for (const r of ceRes.rows) {
      if (r.linked_expense_income_id) linkedExpIdsPg.add(String(r.linked_expense_income_id));
    }

    for (const it of itRes.rows) {
      const list = itemsByTransfer.get(it.transfer_id) || [];
      list.push({
        productId: it.product_id,
        productName: it.product_name,
        unit: it.unit,
        requestedQty: Number(it.requested_qty || 0),
        executedQty: it.executed_qty != null ? Number(it.executed_qty) : null,
        receivedQty: it.received_qty != null ? Number(it.received_qty) : null,
        referencePrice: round2(it.reference_price || 0),
        lineTotal: round2(it.line_total || 0),
      });
      itemsByTransfer.set(it.transfer_id, list);
    }
    const addSum = (map, id, val) => {
      if (!id) return;
      map.set(id, round2((map.get(id) || 0) + Number(val || 0)));
    };
    for (const r of payRes.rows) addSum(collectionsByTransfer, r.linked_rep_transfer_id, r.amount);
    for (const r of clRes.rows) addSum(collectionsByTransfer, r.linked_rep_transfer_id, r.amount);
    for (const r of expRes.rows) {
      if (linkedExpIdsPg.has(String(r.id))) continue;
      addSum(expensesByTransfer, r.linked_rep_transfer_id, r.amount);
    }
    for (const r of ceRes.rows) {
      if (r.linked_rep_transfer_id) addSum(expensesByTransfer, r.linked_rep_transfer_id, r.amount);
    }
    for (const r of retRes.rows) {
      addSum(returnsByTransfer, r.linked_rep_transfer_id, r.grand_total);
      if (String(r.refund_type || '') === 'cash') addSum(cashReturnsByTransfer, r.linked_rep_transfer_id, r.grand_total);
    }

    transfers = trRes.rows.map((r) => ({
      id: r.id,
      requestNumber: r.request_number,
      date: isoDateOnly(r.date),
      representativeId: r.representative_id,
      representativeName: r.representative_name || '',
      senderRepresentativeId: r.sender_representative_id || undefined,
      sourceWarehouseName: r.source_warehouse_name || '',
      targetWarehouseName: r.target_warehouse_name || '',
      status: r.status,
      lifecycleStatus: deriveTransferLifecycleStatus(r.status, r.lifecycle_status),
      goodsTransferInvoiceNumber: r.goods_transfer_invoice_number || undefined,
      financialVoucherNumber: r.financial_voucher_number || undefined,
      goodsTotalValue: round2(r.goods_total_value || 0),
      attachedCashAmount: round2(r.attached_cash_amount || 0),
      settlementBatchNumber: r.settlement_batch_number || undefined,
      createdBy: r.created_by || '',
      sentBy: r.sent_by || r.dispatched_by || '',
      receivedBy: r.received_by || '',
      settledBy: r.settled_by || '',
      createdAt: isoTimestamp(r.created_at),
      sentAt: r.sent_at ? isoTimestamp(r.sent_at) : (r.dispatched_at ? isoTimestamp(r.dispatched_at) : undefined),
      receivedAt: r.received_at ? isoTimestamp(r.received_at) : undefined,
      settledAt: r.settled_at ? isoTimestamp(r.settled_at) : undefined,
      items: itemsByTransfer.get(r.id) || [],
    }));
  } else {
    const db = readJsonDatabase();
    const addSum = (map, id, val) => {
      if (!id) return;
      map.set(id, round2((map.get(id) || 0) + Number(val || 0)));
    };
    const linkedExpIdsJson = new Set();
    for (const ce of db.repCustodyExpenses || []) {
      if (ce.status !== 'rejected' && ce.status !== 'cancelled' && ce.linkedExpenseIncomeId) {
        linkedExpIdsJson.add(String(ce.linkedExpenseIncomeId));
      }
    }
    for (const p of db.invoicePayments || []) addSum(collectionsByTransfer, p.linkedRepTransferId, p.amount);
    for (const cl of db.repCustodyLedger || []) {
      if (cl.entryType === 'collection_in') addSum(collectionsByTransfer, cl.linkedRepTransferId, cl.amount);
    }
    for (const e of db.expenseIncomes || []) {
      if (e.type === 'expense' && !linkedExpIdsJson.has(String(e.id))) addSum(expensesByTransfer, e.linkedRepTransferId, e.amount);
    }
    for (const ce of db.repCustodyExpenses || []) {
      if (ce.status !== 'rejected' && ce.status !== 'cancelled') addSum(expensesByTransfer, ce.linkedRepTransferId, ce.amount);
    }
    for (const ret of db.invoiceReturns || []) {
      if (ret.type === 'sales_return') {
        addSum(returnsByTransfer, ret.linkedRepTransferId, ret.grandTotal);
        if (String(ret.refundType || '') === 'cash') addSum(cashReturnsByTransfer, ret.linkedRepTransferId, ret.grandTotal);
      }
    }

    transfers = [...(db.repItemTransfers || [])]
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .map((r) => ({
        id: r.id,
        requestNumber: r.requestNumber,
        date: isoDateOnly(r.date),
        representativeId: r.representativeId,
        representativeName: r.representativeName || '',
        senderRepresentativeId: r.senderRepresentativeId || undefined,
        sourceWarehouseName: r.sourceWarehouseName || '',
        targetWarehouseName: r.targetWarehouseName || '',
        status: r.status,
        lifecycleStatus: deriveTransferLifecycleStatus(r.status, r.lifecycleStatus),
        goodsTransferInvoiceNumber: r.goodsTransferInvoiceNumber || undefined,
        financialVoucherNumber: r.financialVoucherNumber || undefined,
        goodsTotalValue: round2(r.goodsTotalValue || 0),
        attachedCashAmount: round2(r.attachedCashAmount || 0),
        settlementBatchNumber: r.settlementBatchNumber || undefined,
        createdBy: r.createdBy || '',
        sentBy: r.sentBy || r.dispatchedBy || '',
        receivedBy: r.receivedBy || '',
        settledBy: r.settledBy || '',
        createdAt: r.createdAt,
        sentAt: r.sentAt || r.dispatchedAt || undefined,
        receivedAt: r.receivedAt || undefined,
        settledAt: r.settledAt || undefined,
        items: (r.items || []).map((it) => ({
          productId: it.productId,
          productName: it.productName,
          unit: it.unit,
          requestedQty: Number(it.requestedQty || 0),
          executedQty: it.executedQty != null ? Number(it.executedQty) : null,
          receivedQty: it.receivedQty != null ? Number(it.receivedQty) : null,
          referencePrice: round2(it.referencePrice || 0),
          lineTotal: round2(it.lineTotal || 0),
        })),
      }));
  }

  const rows = transfers
    .filter((t) => {
      if (isRep && t.representativeId !== repProfile.id && t.senderRepresentativeId !== repProfile.id) return false;
      if (repFilter && repFilter !== 'all' && t.representativeId !== repFilter) return false;
      if (statusFilter && statusFilter !== 'all' && t.lifecycleStatus !== statusFilter && t.status !== statusFilter) return false;
      const d = t.date || String(t.createdAt || '').split('T')[0];
      if (dateFrom && d && d < dateFrom) return false;
      if (dateTo && d && d > dateTo) return false;
      if (search) {
        const itemsStr = t.items.map((i) => i.productName).join(' ');
        const hay = `${t.requestNumber} ${t.representativeName} ${t.goodsTransferInvoiceNumber || ''} ${t.financialVoucherNumber || ''} ${t.settlementBatchNumber || ''} ${itemsStr}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    })
    .map((t) => {
      const collectionsTotal = round2(collectionsByTransfer.get(t.id) || 0);
      const expensesTotal = round2(expensesByTransfer.get(t.id) || 0);
      const returnsTotal = round2(returnsByTransfer.get(t.id) || 0);
      const cashReturnsTotal = round2(cashReturnsByTransfer.get(t.id) || 0);
      const totalRequestedQty = round3(t.items.reduce((s, i) => s + Number(i.requestedQty || 0), 0));
      const totalReceivedQty = round3(t.items.reduce((s, i) => s + Number(i.receivedQty ?? 0), 0));
      const computedGoodsValue =
        t.goodsTotalValue > 0
          ? t.goodsTotalValue
          : round2(t.items.reduce((s, i) => s + Number(i.lineTotal || 0), 0));
      const netSettlementAmount = round2(t.attachedCashAmount + collectionsTotal - expensesTotal - cashReturnsTotal);
      return {
        ...t,
        goodsTotalValue: computedGoodsValue,
        totalRequestedQty,
        totalReceivedQty,
        collectionsTotal,
        expensesTotal,
        returnsTotal,
        cashReturnsTotal,
        netSettlementAmount,
      };
    });

  const totals = {
    count: rows.length,
    totalGoodsValue: round2(rows.reduce((s, r) => s + r.goodsTotalValue, 0)),
    totalAttachedCash: round2(rows.reduce((s, r) => s + r.attachedCashAmount, 0)),
    totalCollections: round2(rows.reduce((s, r) => s + r.collectionsTotal, 0)),
    totalExpenses: round2(rows.reduce((s, r) => s + r.expensesTotal, 0)),
    totalReturns: round2(rows.reduce((s, r) => s + r.returnsTotal, 0)),
    totalNetSettlement: round2(rows.reduce((s, r) => s + r.netSettlementAmount, 0)),
  };

  return { rows, totals };
}
