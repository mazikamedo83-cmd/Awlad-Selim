import { getPool, withTransaction } from '../postgres.js';
import { readJsonDatabase, withJsonTransaction } from '../jsonLedger.js';
import { generateServerId } from '../../utils/crypto.js';
import { AppError, nowIso, round2, round3, canViewCashboxBalances } from '../../utils/errors.js';
import { isPgMode, isoDateOnly, isoTimestamp } from './mode.js';
import { recordAuditLog } from './authStore.js';
import { getRepresentativeByUserId } from './catalogStore.js';
import { getRepCustodyStatement } from './inventoryAdminStore.js';
import { getRepFinancialCustodyStatement } from './treasuryStore.js';

function cleanStr(v, max = 128) {
  return String(v ?? '').trim().slice(0, max);
}

/**
 * Resolve & validate an explicit reference to a canonical transfer order (`rep_item_transfers`).
 * Never speculatively links or guesses when neither id nor number is supplied.
 */
export async function resolveTransferOrderLinkPg(client, rawTransferId, rawTransferNumber = '') {
  const tid = cleanStr(rawTransferId, 64);
  const tnum = cleanStr(rawTransferNumber, 64);
  if (!tid && !tnum) {
    return { id: null, requestNumber: '' };
  }
  const res = tid
    ? await client.query(
        `SELECT id, request_number, representative_id, representative_name, sender_representative_id, invoice_id, invoice_number, linked_customer_order_id, linked_customer_order_number, status
         FROM rep_item_transfers WHERE id = $1 LIMIT 1`,
        [tid]
      )
    : await client.query(
        `SELECT id, request_number, representative_id, representative_name, sender_representative_id, invoice_id, invoice_number, linked_customer_order_id, linked_customer_order_number, status
         FROM rep_item_transfers WHERE request_number = $1 LIMIT 1`,
        [tnum]
      );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(
      404,
      `أمر التحويل المحدد (${tid || tnum}) غير موجود`,
      'TRANSFER_ORDER_NOT_FOUND'
    );
  }
  return {
    id: row.id,
    requestNumber: row.request_number || tnum || '',
    representativeId: row.representative_id || null,
    representativeName: row.representative_name || '',
    senderRepresentativeId: row.sender_representative_id || null,
    invoiceId: row.invoice_id || null,
    invoiceNumber: row.invoice_number || '',
    linkedCustomerOrderId: row.linked_customer_order_id || null,
    linkedCustomerOrderNumber: row.linked_customer_order_number || '',
    status: row.status || '',
  };
}

/**
 * JSON-ledger equivalent of resolveTransferOrderLinkPg.
 * Never speculatively links or guesses.
 */
export function resolveTransferOrderLinkJson(db, rawTransferId, rawTransferNumber = '') {
  const tid = cleanStr(rawTransferId, 64);
  const tnum = cleanStr(rawTransferNumber, 64);
  if (!tid && !tnum) {
    return { id: null, requestNumber: '' };
  }
  const list = Array.isArray(db.repItemTransfers) ? db.repItemTransfers : [];
  const row = tid
    ? list.find((r) => r.id === tid)
    : list.find((r) => r.requestNumber === tnum);
  if (!row) {
    throw new AppError(
      404,
      `أمر التحويل المحدد (${tid || tnum}) غير موجود`,
      'TRANSFER_ORDER_NOT_FOUND'
    );
  }
  return {
    id: row.id,
    requestNumber: row.requestNumber || tnum || '',
    representativeId: row.representativeId || null,
    representativeName: row.representativeName || '',
    senderRepresentativeId: row.senderRepresentativeId || null,
    invoiceId: row.invoiceId || null,
    invoiceNumber: row.invoiceNumber || '',
    linkedCustomerOrderId: row.linkedCustomerOrderId || null,
    linkedCustomerOrderNumber: row.linkedCustomerOrderNumber || '',
    status: row.status || '',
  };
}

function redactCashboxIfNeeded(obj, hideCashbox) {
  if (!hideCashbox || !obj || typeof obj !== 'object') return obj;
  const copy = { ...obj };
  delete copy.cashboxId;
  delete copy.cashboxName;
  delete copy.sourceCashboxId;
  delete copy.sourceCashboxName;
  delete copy.targetCashboxId;
  delete copy.targetCashboxName;
  delete copy.custodyCashboxId;
  delete copy.counterpartyCashboxId;
  return copy;
}

function redactProductCostsIfNeeded(item, hideCosts) {
  if (!hideCosts || !item || typeof item !== 'object') return item;
  const copy = { ...item };
  delete copy.purchasePrice;
  delete copy.costPrice;
  delete copy.unitCost;
  delete copy.custodyValueAtCost;
  delete copy.profit;
  delete copy.profitAmount;
  delete copy.profitMargin;
  return copy;
}

/**
 * Complete Bidirectional Transfer Order Ledger (`GET /api/inventory/rep-item-transfers/:id/ledger`).
 * Aggregates every document & movement linked to the canonical `rep_item_transfers.id` without
 * creating any extra financial movement.
 */
export async function getTransferOrderLedger(transferId, actor) {
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بعرض دفتر أمر التحويل', 'FORBIDDEN');
  }
  const cleanId = cleanStr(transferId, 64);
  if (!cleanId) {
    throw new AppError(400, 'معرّف أمر التحويل مطلوب', 'TRANSFER_ID_REQUIRED');
  }

  const isRep = actor.role === 'representative';
  const hideCashbox = isRep || !canViewCashboxBalances(actor);
  const hideCosts = isRep && !actor.permissions?.canViewReports && !actor.permissions?.canManagePurchases;
  const repActor = isRep ? await getRepresentativeByUserId(actor.id) : null;
  if (isRep && !repActor) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }

  const assertRepOwnership = (tr) => {
    if (!isRep) return;
    const ownsAsTarget = tr.representativeId === repActor.id;
    const ownsAsSender = tr.senderRepresentativeId && tr.senderRepresentativeId === repActor.id;
    if (!ownsAsTarget && !ownsAsSender) {
      throw new AppError(403, 'غير مصرح للمندوب بعرض دفتر أمر تحويل لا يخصه', 'FORBIDDEN_REP_TRANSFER_ACCESS');
    }
  };

  let transfer = null;
  let customerOrder = null;
  let invoices = [];
  let invoicePayments = [];
  let orderAdvancePayments = [];
  let repTransfers = [];
  let treasuryTransfers = [];
  let custodyLedger = [];
  let expenses = [];
  let custodyExpenses = [];
  let returns = [];
  let salesReturnRequests = [];
  let purchaseReturnRequests = [];
  let custodyReturnRequests = [];
  let custodyOperations = [];
  let custodySettlements = [];
  let financialTransactions = [];

  if (await isPgMode()) {
    const pool = getPool();
    const trRes = await pool.query(
      `SELECT * FROM rep_item_transfers WHERE id = $1 OR request_number = $1 LIMIT 1`,
      [cleanId]
    );
    const trRow = trRes.rows[0];
    if (!trRow) {
      throw new AppError(404, 'أمر التحويل غير موجود', 'TRANSFER_ORDER_NOT_FOUND');
    }
    const itemsRes = await pool.query(
      `SELECT * FROM rep_item_transfer_items WHERE transfer_id = $1 ORDER BY id ASC`,
      [trRow.id]
    );
    transfer = {
      id: trRow.id,
      requestNumber: trRow.request_number,
      date: isoDateOnly(trRow.date),
      representativeId: trRow.representative_id,
      representativeName: trRow.representative_name || '',
      senderRepresentativeId: trRow.sender_representative_id || undefined,
      senderRepresentativeName: trRow.sender_representative_name || '',
      invoiceId: trRow.invoice_id || undefined,
      invoiceNumber: trRow.invoice_number || undefined,
      linkedCustomerOrderId: trRow.linked_customer_order_id || undefined,
      linkedCustomerOrderNumber: trRow.linked_customer_order_number || undefined,
      sourceWarehouseId: trRow.source_warehouse_id,
      sourceWarehouseName: trRow.source_warehouse_name || '',
      targetWarehouseId: trRow.target_warehouse_id,
      targetWarehouseName: trRow.target_warehouse_name || '',
      transferMode: trRow.transfer_mode || 'transfer',
      status: trRow.status,
      lifecycleStatus:
        trRow.lifecycle_status === 'settled'
          ? 'settled'
          : trRow.status === 'received'
          ? 'received'
          : trRow.status === 'executed' || trRow.status === 'sent'
          ? 'sent'
          : trRow.status === 'rejected'
          ? 'rejected'
          : trRow.status === 'cancelled'
          ? 'cancelled'
          : 'draft',
      goodsTransferInvoiceNumber: trRow.goods_transfer_invoice_number || undefined,
      financialVoucherNumber: trRow.financial_voucher_number || undefined,
      goodsTotalValue: round2(trRow.goods_total_value || 0),
      attachedCashAmount: round2(trRow.attached_cash_amount || 0),
      attachedCashTransferId: trRow.attached_cash_transfer_id || undefined,
      attachedCashTransferNumber: trRow.attached_cash_transfer_number || undefined,
      cashboxId: trRow.cashbox_id || undefined,
      cashboxName: trRow.cashbox_name || '',
      settlementBatchId: trRow.settlement_batch_id || undefined,
      settlementBatchNumber: trRow.settlement_batch_number || undefined,
      settledBy: trRow.settled_by || undefined,
      settledAt: trRow.settled_at ? isoTimestamp(trRow.settled_at) : undefined,
      settlementSummary: trRow.settlement_summary && typeof trRow.settlement_summary === 'object' ? trRow.settlement_summary : undefined,
      notes: trRow.notes || '',
      rejectionReason: trRow.rejection_reason || undefined,
      createdBy: trRow.created_by || '',
      createdAt: isoTimestamp(trRow.created_at),
      sentBy: trRow.sent_by || undefined,
      sentAt: trRow.sent_at ? isoTimestamp(trRow.sent_at) : undefined,
      dispatchedBy: trRow.dispatched_by || undefined,
      dispatchedAt: trRow.dispatched_at ? isoTimestamp(trRow.dispatched_at) : undefined,
      executedAt: trRow.executed_at ? isoTimestamp(trRow.executed_at) : undefined,
      receivedBy: trRow.received_by || undefined,
      receivedAt: trRow.received_at ? isoTimestamp(trRow.received_at) : undefined,
      items: itemsRes.rows.map((it) => ({
        id: it.id,
        productId: it.product_id,
        productName: it.product_name,
        barcode: it.barcode || '',
        unit: it.unit,
        requestedQty: Number(it.requested_qty || 0),
        availableInVanQty: Number(it.available_in_van_qty || 0),
        shortageQty: Number(it.shortage_qty || 0),
        approvedQty: it.approved_qty !== null && it.approved_qty !== undefined ? Number(it.approved_qty) : null,
        executedQty: it.executed_qty !== null && it.executed_qty !== undefined ? Number(it.executed_qty) : null,
        receivedQty: it.received_qty !== null && it.received_qty !== undefined ? Number(it.received_qty) : null,
        discrepancyQty: it.discrepancy_qty !== null && it.discrepancy_qty !== undefined ? Number(it.discrepancy_qty) : null,
        referencePrice: round2(it.reference_price || 0),
        lineTotal: round2(it.line_total || 0),
      })),
    };
    assertRepOwnership(transfer);

    const tid = transfer.id;
    const tnum = transfer.requestNumber;

    const [
      ordRes,
      invRes,
      payRes,
      advRes,
      rtRes,
      ttRes,
      clRes,
      expRes,
      cexpRes,
      retRes,
      srrRes,
      prrRes,
      crrRes,
      copRes,
      cstRes,
      ftxRes,
    ] = await Promise.all([
      pool.query(
        `SELECT id, request_number, customer_id, customer_name, delivery_rep_id, delivery_rep_name, status, total_amount, advance_paid_amount, remaining_amount, invoice_id, invoice_number, linked_rep_transfer_id, linked_rep_transfer_number, created_at, updated_at
         FROM customer_item_orders
         WHERE linked_rep_transfer_id = $1 OR ($2 <> '' AND id = $2)
         LIMIT 1`,
        [tid, transfer.linkedCustomerOrderId || '']
      ),
      pool.query(
        `SELECT id, invoice_number, type, date, customer_id, customer_name, supplier_id, supplier_name, representative_id, representative_name, warehouse_id, warehouse_name, grand_total, paid_amount, remaining_amount, status, linked_rep_transfer_id, linked_rep_transfer_number, linked_customer_order_id, created_at
         FROM invoices
         WHERE linked_rep_transfer_id = $1 OR ($2 <> '' AND id = $2)
         ORDER BY date ASC, created_at ASC`,
        [tid, transfer.invoiceId || '']
      ),
      pool.query(
        `SELECT id, invoice_id, invoice_number, amount, date, payment_method, cashbox_id, cashbox_name, notes, collection_location, created_by, created_at, linked_rep_transfer_id, linked_rep_transfer_number
         FROM invoice_payments
         WHERE linked_rep_transfer_id = $1
         ORDER BY date ASC, created_at ASC`,
        [tid]
      ),
      pool.query(
        `SELECT id, payment_number, order_id, customer_id, cashbox_id, cashbox_name, payment_method, amount, date, status, notes, created_by, created_at, linked_rep_transfer_id, linked_rep_transfer_number
         FROM order_advance_payments
         WHERE linked_rep_transfer_id = $1
         ORDER BY date ASC, created_at ASC`,
        [tid]
      ),
      pool.query(
        `SELECT id, transfer_number, representative_id, representative_name, direction, sender_id, sender_name, receiver_id, receiver_name, amount, cashbox_id, cashbox_name, date, status, notes, created_by, created_at, linked_rep_transfer_id, linked_rep_transfer_number
         FROM rep_transfers
         WHERE linked_rep_transfer_id = $1
         ORDER BY date ASC, created_at ASC`,
        [tid]
      ),
      pool.query(
        `SELECT id, transfer_number, transfer_type, source_cashbox_id, source_cashbox_name, target_cashbox_id, target_cashbox_name, source_rep_id, target_rep_id, amount, transfer_date, status, executed_by_name, receiver_name, notes, related_doc_type, related_doc_id, related_doc_number, created_at, linked_rep_transfer_id, linked_rep_transfer_number
         FROM treasury_transfers
         WHERE linked_rep_transfer_id = $1
         ORDER BY transfer_date ASC, created_at ASC`,
        [tid]
      ),
      pool.query(
        `SELECT id, entry_number, representative_id, representative_name, custody_cashbox_id, entry_type, direction, amount, balance_after, status, related_transfer_id, related_transfer_number, related_invoice_id, related_invoice_number, related_doc_type, related_doc_id, related_doc_number, related_customer_id, related_customer_name, related_expense_id, related_settlement_id, entry_date, notes, created_by_name, created_at, linked_rep_transfer_id, linked_rep_transfer_number
         FROM rep_custody_ledger
         WHERE linked_rep_transfer_id = $1
         ORDER BY entry_date ASC, created_at ASC`,
        [tid]
      ),
      pool.query(
        `SELECT id, voucher_number, type, category, amount, date, cashbox_id, cashbox_name, payment_method, recipient_or_payer, notes, related_doc_type, related_doc_id, related_doc_number, created_by, created_at, linked_rep_transfer_id, linked_rep_transfer_number
         FROM expenses_incomes
         WHERE linked_rep_transfer_id = $1
         ORDER BY date ASC, created_at ASC`,
        [tid]
      ),
      pool.query(
        `SELECT id, expense_number, representative_id, representative_name, custody_cashbox_id, category, amount, expense_date, description, status, linked_expense_income_id, related_doc_type, related_doc_id, related_doc_number, requested_by_name, reviewed_by_name, created_at, linked_rep_transfer_id, linked_rep_transfer_number
         FROM rep_custody_expenses
         WHERE linked_rep_transfer_id = $1
         ORDER BY expense_date ASC, created_at ASC`,
        [tid]
      ),
      pool.query(
        `SELECT id, return_number, type, original_invoice_id, original_invoice_number, date, party_id, party_name, warehouse_id, warehouse_name, grand_total, refund_type, cashbox_id, reason, notes, created_by, created_at, linked_rep_transfer_id, linked_rep_transfer_number
         FROM invoice_returns
         WHERE linked_rep_transfer_id = $1
         ORDER BY date ASC, created_at ASC`,
        [tid]
      ),
      pool.query(
        `SELECT id, request_number, date, original_invoice_id, original_invoice_number, customer_id, customer_name, grand_total, refund_type, status, approved_return_number, reason, notes, requested_by_name, created_at, linked_rep_transfer_id, linked_rep_transfer_number
         FROM sales_return_requests
         WHERE linked_rep_transfer_id = $1
         ORDER BY date ASC, created_at ASC`,
        [tid]
      ),
      pool.query(
        `SELECT id, request_number, date, original_invoice_id, original_invoice_number, supplier_id, supplier_name, grand_total, refund_type, status, approved_return_number, reason, notes, requested_by_name, created_at, linked_rep_transfer_id, linked_rep_transfer_number
         FROM purchase_return_requests
         WHERE linked_rep_transfer_id = $1
         ORDER BY date ASC, created_at ASC`,
        [tid]
      ),
      pool.query(
        `SELECT id, request_number, date, representative_id, representative_name, van_warehouse_id, target_warehouse_id, status, notes, rejection_reason, created_at, linked_rep_transfer_id, linked_rep_transfer_number
         FROM rep_custody_return_requests
         WHERE linked_rep_transfer_id = $1
         ORDER BY date ASC, created_at ASC`,
        [tid]
      ),
      pool.query(
        `SELECT id, operation_number, date, representative_id, representative_name, operation_type, product_id, product_name, unit, quantity, base_quantity, warehouse_id, warehouse_name, customer_id, customer_name, invoice_id, invoice_number, status, notes, created_by, created_at, linked_rep_transfer_id, linked_rep_transfer_number
         FROM rep_custody_operations
         WHERE linked_rep_transfer_id = $1
         ORDER BY date ASC, created_at ASC`,
        [tid]
      ),
      pool.query(
        `SELECT id, settlement_number, representative_id, representative_name, custody_cashbox_id, counterparty_cashbox_id, settlement_type, amount, settlement_date, related_doc_type, related_doc_id, related_doc_number, reason, notes, status, requested_by_name, reviewed_by_name, created_at, linked_rep_transfer_id, linked_rep_transfer_number
         FROM rep_custody_settlements
         WHERE linked_rep_transfer_id = $1
         ORDER BY settlement_date ASC, created_at ASC`,
        [tid]
      ),
      pool.query(
        `SELECT id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, category, related_doc_type, related_doc_id, related_doc_number, description, created_by, created_at, linked_rep_transfer_id, linked_rep_transfer_number
         FROM financial_transactions
         WHERE linked_rep_transfer_id = $1
         ORDER BY date ASC, created_at ASC`,
        [tid]
      ),
    ]);

    if (ordRes.rows[0]) {
      const o = ordRes.rows[0];
      customerOrder = {
        id: o.id,
        requestNumber: o.request_number,
        customerId: o.customer_id,
        customerName: o.customer_name,
        deliveryRepId: o.delivery_rep_id || undefined,
        deliveryRepName: o.delivery_rep_name || undefined,
        status: o.status,
        totalAmount: round2(Number(o.total_amount || 0)),
        advancePaidAmount: round2(Number(o.advance_paid_amount || 0)),
        remainingAmount: round2(Number(o.remaining_amount || 0)),
        invoiceId: o.invoice_id || undefined,
        invoiceNumber: o.invoice_number || undefined,
        linkedRepTransferId: o.linked_rep_transfer_id || tid,
        linkedRepTransferNumber: o.linked_rep_transfer_number || tnum,
        createdAt: isoTimestamp(o.created_at),
      };
    }

    invoices = invRes.rows
      .filter((r) => !(hideCosts && r.type === 'purchase'))
      .map((r) => ({
        id: r.id,
        invoiceNumber: r.invoice_number,
        type: r.type,
        date: isoDateOnly(r.date),
        partyName: r.type === 'purchase' ? r.supplier_name || '' : r.customer_name || '',
        representativeId: r.representative_id || undefined,
        representativeName: r.representative_name || '',
        warehouseName: r.warehouse_name || '',
        grandTotal: round2(Number(r.grand_total || 0)),
        paidAmount: round2(Number(r.paid_amount || 0)),
        remainingAmount: round2(Number(r.remaining_amount || 0)),
        status: r.status,
        linkedRepTransferId: r.linked_rep_transfer_id || tid,
        linkedRepTransferNumber: r.linked_rep_transfer_number || tnum,
        linkedCustomerOrderId: r.linked_customer_order_id || undefined,
        createdAt: isoTimestamp(r.created_at),
      }));

    invoicePayments = payRes.rows.map((r) =>
      redactCashboxIfNeeded(
        {
          id: r.id,
          invoiceId: r.invoice_id,
          invoiceNumber: r.invoice_number,
          amount: round2(Number(r.amount || 0)),
          date: isoDateOnly(r.date),
          paymentMethod: r.payment_method || 'cash',
          cashboxId: r.cashbox_id || undefined,
          cashboxName: r.cashbox_name || '',
          collectionLocation: r.collection_location || '',
          notes: r.notes || '',
          createdBy: r.created_by || '',
          linkedRepTransferId: r.linked_rep_transfer_id || tid,
          linkedRepTransferNumber: r.linked_rep_transfer_number || tnum,
          createdAt: isoTimestamp(r.created_at),
        },
        hideCashbox
      )
    );

    orderAdvancePayments = advRes.rows.map((r) =>
      redactCashboxIfNeeded(
        {
          id: r.id,
          paymentNumber: r.payment_number,
          orderId: r.order_id,
          customerId: r.customer_id,
          amount: round2(Number(r.amount || 0)),
          date: isoDateOnly(r.date),
          paymentMethod: r.payment_method || 'cash',
          cashboxId: r.cashbox_id || undefined,
          cashboxName: r.cashbox_name || '',
          status: r.status,
          notes: r.notes || '',
          createdBy: r.created_by || '',
          linkedRepTransferId: r.linked_rep_transfer_id || tid,
          linkedRepTransferNumber: r.linked_rep_transfer_number || tnum,
          createdAt: isoTimestamp(r.created_at),
        },
        hideCashbox
      )
    );

    repTransfers = rtRes.rows.map((r) =>
      redactCashboxIfNeeded(
        {
          id: r.id,
          transferNumber: r.transfer_number,
          direction: r.direction,
          senderName: r.sender_name || '',
          receiverName: r.receiver_name || '',
          amount: round2(Number(r.amount || 0)),
          cashboxId: r.cashbox_id || undefined,
          cashboxName: r.cashbox_name || '',
          date: isoDateOnly(r.date),
          status: r.status,
          notes: r.notes || '',
          createdBy: r.created_by || '',
          linkedRepTransferId: r.linked_rep_transfer_id || tid,
          linkedRepTransferNumber: r.linked_rep_transfer_number || tnum,
          createdAt: isoTimestamp(r.created_at),
        },
        hideCashbox
      )
    );

    treasuryTransfers = ttRes.rows.map((r) =>
      redactCashboxIfNeeded(
        {
          id: r.id,
          transferNumber: r.transfer_number,
          transferType: r.transfer_type,
          sourceCashboxId: r.source_cashbox_id,
          sourceCashboxName: r.source_cashbox_name || '',
          targetCashboxId: r.target_cashbox_id,
          targetCashboxName: r.target_cashbox_name || '',
          amount: round2(Number(r.amount || 0)),
          transferDate: isoDateOnly(r.transfer_date),
          status: r.status,
          executedByName: r.executed_by_name || '',
          receiverName: r.receiver_name || '',
          notes: r.notes || '',
          relatedDocType: r.related_doc_type || '',
          relatedDocId: r.related_doc_id || '',
          relatedDocNumber: r.related_doc_number || '',
          linkedRepTransferId: r.linked_rep_transfer_id || tid,
          linkedRepTransferNumber: r.linked_rep_transfer_number || tnum,
          createdAt: isoTimestamp(r.created_at),
        },
        hideCashbox
      )
    );

    custodyLedger = clRes.rows.map((r) =>
      redactCashboxIfNeeded(
        {
          id: r.id,
          entryNumber: r.entry_number,
          representativeId: r.representative_id,
          representativeName: r.representative_name || '',
          custodyCashboxId: r.custody_cashbox_id,
          entryType: r.entry_type,
          direction: r.direction,
          amount: round2(Number(r.amount || 0)),
          balanceAfter: round2(Number(r.balance_after || 0)),
          status: r.status,
          relatedTransferNumber: r.related_transfer_number || '',
          relatedInvoiceNumber: r.related_invoice_number || '',
          relatedDocType: r.related_doc_type || '',
          relatedDocId: r.related_doc_id || '',
          relatedDocNumber: r.related_doc_number || '',
          relatedCustomerName: r.related_customer_name || '',
          entryDate: isoDateOnly(r.entry_date),
          notes: r.notes || '',
          createdByName: r.created_by_name || '',
          linkedRepTransferId: r.linked_rep_transfer_id || tid,
          linkedRepTransferNumber: r.linked_rep_transfer_number || tnum,
          createdAt: isoTimestamp(r.created_at),
        },
        hideCashbox
      )
    );

    expenses = expRes.rows.map((r) =>
      redactCashboxIfNeeded(
        {
          id: r.id,
          voucherNumber: r.voucher_number,
          type: r.type,
          category: r.category,
          amount: round2(Number(r.amount || 0)),
          date: isoDateOnly(r.date),
          cashboxId: r.cashbox_id || undefined,
          cashboxName: r.cashbox_name || '',
          recipientOrPayer: r.recipient_or_payer || '',
          notes: r.notes || '',
          relatedDocType: r.related_doc_type || '',
          relatedDocId: r.related_doc_id || '',
          relatedDocNumber: r.related_doc_number || '',
          createdBy: r.created_by || '',
          linkedRepTransferId: r.linked_rep_transfer_id || tid,
          linkedRepTransferNumber: r.linked_rep_transfer_number || tnum,
          createdAt: isoTimestamp(r.created_at),
        },
        hideCashbox
      )
    );

    custodyExpenses = cexpRes.rows.map((r) =>
      redactCashboxIfNeeded(
        {
          id: r.id,
          expenseNumber: r.expense_number,
          representativeId: r.representative_id,
          representativeName: r.representative_name || '',
          custodyCashboxId: r.custody_cashbox_id,
          category: r.category,
          amount: round2(Number(r.amount || 0)),
          expenseDate: isoDateOnly(r.expense_date),
          description: r.description || '',
          status: r.status,
          linkedExpenseIncomeId: r.linked_expense_income_id || undefined,
          relatedDocType: r.related_doc_type || '',
          relatedDocId: r.related_doc_id || '',
          relatedDocNumber: r.related_doc_number || '',
          requestedByName: r.requested_by_name || '',
          reviewedByName: r.reviewed_by_name || '',
          linkedRepTransferId: r.linked_rep_transfer_id || tid,
          linkedRepTransferNumber: r.linked_rep_transfer_number || tnum,
          createdAt: isoTimestamp(r.created_at),
        },
        hideCashbox
      )
    );

    returns = retRes.rows
      .filter((r) => !(hideCosts && r.type === 'purchase_return'))
      .map((r) =>
        redactCashboxIfNeeded(
          {
            id: r.id,
            returnNumber: r.return_number,
            type: r.type,
            originalInvoiceId: r.original_invoice_id,
            originalInvoiceNumber: r.original_invoice_number,
            date: isoDateOnly(r.date),
            partyName: r.party_name || '',
            warehouseName: r.warehouse_name || '',
            grandTotal: round2(Number(r.grand_total || 0)),
            refundType: r.refund_type,
            cashboxId: r.cashbox_id || undefined,
            reason: r.reason || '',
            notes: r.notes || '',
            createdBy: r.created_by || '',
            linkedRepTransferId: r.linked_rep_transfer_id || tid,
            linkedRepTransferNumber: r.linked_rep_transfer_number || tnum,
            createdAt: isoTimestamp(r.created_at),
          },
          hideCashbox
        )
      );

    salesReturnRequests = srrRes.rows.map((r) => ({
      id: r.id,
      requestNumber: r.request_number,
      date: isoDateOnly(r.date),
      originalInvoiceNumber: r.original_invoice_number,
      customerName: r.customer_name || '',
      grandTotal: round2(Number(r.grand_total || 0)),
      refundType: r.refund_type,
      status: r.status,
      approvedReturnNumber: r.approved_return_number || undefined,
      reason: r.reason || '',
      linkedRepTransferId: r.linked_rep_transfer_id || tid,
      linkedRepTransferNumber: r.linked_rep_transfer_number || tnum,
      createdAt: isoTimestamp(r.created_at),
    }));

    purchaseReturnRequests = hideCosts
      ? []
      : prrRes.rows.map((r) => ({
          id: r.id,
          requestNumber: r.request_number,
          date: isoDateOnly(r.date),
          originalInvoiceNumber: r.original_invoice_number,
          supplierName: r.supplier_name || '',
          grandTotal: round2(Number(r.grand_total || 0)),
          refundType: r.refund_type,
          status: r.status,
          approvedReturnNumber: r.approved_return_number || undefined,
          reason: r.reason || '',
          linkedRepTransferId: r.linked_rep_transfer_id || tid,
          linkedRepTransferNumber: r.linked_rep_transfer_number || tnum,
          createdAt: isoTimestamp(r.created_at),
        }));

    custodyReturnRequests = crrRes.rows.map((r) => ({
      id: r.id,
      requestNumber: r.request_number,
      date: isoDateOnly(r.date),
      representativeName: r.representative_name || '',
      vanWarehouseId: r.van_warehouse_id,
      targetWarehouseId: r.target_warehouse_id,
      status: r.status,
      reason: r.notes || r.rejection_reason || '',
      notes: r.notes || '',
      linkedRepTransferId: r.linked_rep_transfer_id || tid,
      linkedRepTransferNumber: r.linked_rep_transfer_number || tnum,
      createdAt: isoTimestamp(r.created_at),
    }));

    custodyOperations = copRes.rows.map((r) => ({
      id: r.id,
      operationNumber: r.operation_number,
      date: isoDateOnly(r.date),
      representativeName: r.representative_name || '',
      operationType: r.operation_type,
      productId: r.product_id,
      productName: r.product_name,
      unit: r.unit,
      quantity: Number(r.quantity || 0),
      baseQuantity: Number(r.base_quantity || r.quantity || 0),
      warehouseName: r.warehouse_name || '',
      customerName: r.customer_name || undefined,
      invoiceNumber: r.invoice_number || undefined,
      status: r.status,
      notes: r.notes || '',
      createdBy: r.created_by || '',
      linkedRepTransferId: r.linked_rep_transfer_id || tid,
      linkedRepTransferNumber: r.linked_rep_transfer_number || tnum,
      createdAt: isoTimestamp(r.created_at),
    }));

    custodySettlements = cstRes.rows.map((r) =>
      redactCashboxIfNeeded(
        {
          id: r.id,
          settlementNumber: r.settlement_number,
          representativeName: r.representative_name || '',
          custodyCashboxId: r.custody_cashbox_id,
          counterpartyCashboxId: r.counterparty_cashbox_id || undefined,
          settlementType: r.settlement_type,
          amount: round2(Number(r.amount || 0)),
          settlementDate: isoDateOnly(r.settlement_date),
          relatedDocType: r.related_doc_type || '',
          relatedDocId: r.related_doc_id || '',
          relatedDocNumber: r.related_doc_number || '',
          reason: r.reason || '',
          notes: r.notes || '',
          status: r.status,
          requestedByName: r.requested_by_name || '',
          reviewedByName: r.reviewed_by_name || '',
          linkedRepTransferId: r.linked_rep_transfer_id || tid,
          linkedRepTransferNumber: r.linked_rep_transfer_number || tnum,
          createdAt: isoTimestamp(r.created_at),
        },
        hideCashbox
      )
    );

    financialTransactions = hideCashbox
      ? []
      : ftxRes.rows.map((r) => ({
          id: r.id,
          transactionNumber: r.transaction_number,
          date: isoDateOnly(r.date),
          type: r.type,
          amount: round2(Number(r.amount || 0)),
          cashboxId: r.cashbox_id,
          cashboxName: r.cashbox_name || '',
          balanceAfter: round2(Number(r.balance_after || 0)),
          category: r.category || '',
          relatedDocType: r.related_doc_type || '',
          relatedDocId: r.related_doc_id || '',
          relatedDocNumber: r.related_doc_number || '',
          description: r.description || '',
          createdBy: r.created_by || '',
          linkedRepTransferId: r.linked_rep_transfer_id || tid,
          linkedRepTransferNumber: r.linked_rep_transfer_number || tnum,
          createdAt: isoTimestamp(r.created_at),
        }));
  } else {
    const db = readJsonDatabase();
    const trRow = (db.repItemTransfers || []).find(
      (r) => r.id === cleanId || r.requestNumber === cleanId
    );
    if (!trRow) {
      throw new AppError(404, 'أمر التحويل غير موجود', 'TRANSFER_ORDER_NOT_FOUND');
    }
    const rawStatus = String(trRow.status || 'pending');
    const lifecycleStatus =
      trRow.lifecycleStatus ||
      (rawStatus === 'executed'
        ? 'sent'
        : rawStatus === 'received'
        ? 'received'
        : rawStatus === 'rejected'
        ? 'rejected'
        : rawStatus === 'cancelled'
        ? 'cancelled'
        : 'draft');
    transfer = {
      ...trRow,
      lifecycleStatus,
      goodsTotalValue: round2(Number(trRow.goodsTotalValue || 0)),
      attachedCashAmount: round2(Number(trRow.attachedCashAmount || 0)),
    };
    assertRepOwnership(transfer);

    const tid = transfer.id;
    const tnum = transfer.requestNumber;

    customerOrder = (db.customerItemOrders || []).find(
      (o) => o.linkedRepTransferId === tid || (transfer.linkedCustomerOrderId && o.id === transfer.linkedCustomerOrderId)
    ) || null;
    if (customerOrder) {
      customerOrder = {
        id: customerOrder.id,
        requestNumber: customerOrder.requestNumber,
        customerId: customerOrder.customerId,
        customerName: customerOrder.customerName,
        deliveryRepId: customerOrder.deliveryRepId,
        deliveryRepName: customerOrder.deliveryRepName,
        status: customerOrder.status,
        totalAmount: round2(Number(customerOrder.totalAmount || 0)),
        advancePaidAmount: round2(Number(customerOrder.advancePaidAmount || 0)),
        remainingAmount: round2(Number(customerOrder.remainingAmount || 0)),
        invoiceId: customerOrder.invoiceId,
        invoiceNumber: customerOrder.invoiceNumber,
        linkedRepTransferId: customerOrder.linkedRepTransferId || tid,
        linkedRepTransferNumber: customerOrder.linkedRepTransferNumber || tnum,
        createdAt: customerOrder.createdAt,
      };
    }

    const matchedInvoices = (db.invoices || []).filter(
      (i) => i.linkedRepTransferId === tid || (transfer.invoiceId && i.id === transfer.invoiceId)
    );
    invoices = matchedInvoices
      .filter((r) => !(hideCosts && r.type === 'purchase'))
      .map((r) => ({
        id: r.id,
        invoiceNumber: r.invoiceNumber,
        type: r.type,
        date: r.date,
        partyName: r.type === 'purchase' ? r.supplierName || '' : r.customerName || '',
        representativeId: r.representativeId,
        representativeName: r.representativeName || '',
        warehouseName: r.warehouseName || '',
        grandTotal: round2(Number(r.grandTotal || 0)),
        paidAmount: round2(Number(r.paidAmount || 0)),
        remainingAmount: round2(Number(r.remainingAmount || 0)),
        status: r.status,
        linkedRepTransferId: r.linkedRepTransferId || tid,
        linkedRepTransferNumber: r.linkedRepTransferNumber || tnum,
        linkedCustomerOrderId: r.linkedCustomerOrderId,
        createdAt: r.createdAt,
      }));

    for (const inv of db.invoices || []) {
      for (const p of inv.payments || []) {
        if (p.linkedRepTransferId === tid) {
          invoicePayments.push(
            redactCashboxIfNeeded(
              {
                ...p,
                invoiceId: p.invoiceId || inv.id,
                invoiceNumber: p.invoiceNumber || inv.invoiceNumber,
                linkedRepTransferId: tid,
                linkedRepTransferNumber: tnum,
              },
              hideCashbox
            )
          );
        }
      }
    }

    orderAdvancePayments = (db.orderAdvancePayments || [])
      .filter((a) => a.linkedRepTransferId === tid)
      .map((a) => redactCashboxIfNeeded({ ...a, linkedRepTransferId: tid, linkedRepTransferNumber: tnum }, hideCashbox));

    repTransfers = (db.repTransfers || [])
      .filter((t) => t.linkedRepTransferId === tid)
      .map((t) => redactCashboxIfNeeded({ ...t, linkedRepTransferId: tid, linkedRepTransferNumber: tnum }, hideCashbox));

    treasuryTransfers = (db.treasuryTransfers || [])
      .filter((t) => t.linkedRepTransferId === tid)
      .map((t) => redactCashboxIfNeeded({ ...t, linkedRepTransferId: tid, linkedRepTransferNumber: tnum }, hideCashbox));

    custodyLedger = (db.repCustodyLedger || [])
      .filter((e) => e.linkedRepTransferId === tid)
      .map((e) => redactCashboxIfNeeded({ ...e, linkedRepTransferId: tid, linkedRepTransferNumber: tnum }, hideCashbox));

    expenses = (db.expenseIncomes || [])
      .filter((e) => e.linkedRepTransferId === tid)
      .map((e) =>
        redactCashboxIfNeeded(
          {
            ...e,
            voucherNumber: e.voucherNumber || e.recordNumber || e.id,
            linkedRepTransferId: tid,
            linkedRepTransferNumber: tnum,
          },
          hideCashbox
        )
      );

    custodyExpenses = (db.repCustodyExpenses || [])
      .filter((e) => e.linkedRepTransferId === tid)
      .map((e) => redactCashboxIfNeeded({ ...e, linkedRepTransferId: tid, linkedRepTransferNumber: tnum }, hideCashbox));

    returns = (db.invoiceReturns || [])
      .filter((r) => r.linkedRepTransferId === tid)
      .filter((r) => !(hideCosts && r.type === 'purchase_return'))
      .map((r) => redactCashboxIfNeeded({ ...r, linkedRepTransferId: tid, linkedRepTransferNumber: tnum }, hideCashbox));

    salesReturnRequests = (db.salesReturnRequests || [])
      .filter((r) => r.linkedRepTransferId === tid)
      .map((r) => ({ ...r, linkedRepTransferId: tid, linkedRepTransferNumber: tnum }));

    purchaseReturnRequests = hideCosts
      ? []
      : (db.purchaseReturnRequests || [])
          .filter((r) => r.linkedRepTransferId === tid)
          .map((r) => ({ ...r, linkedRepTransferId: tid, linkedRepTransferNumber: tnum }));

    custodyReturnRequests = (db.repCustodyReturnRequests || [])
      .filter((r) => r.linkedRepTransferId === tid)
      .map((r) => ({ ...r, linkedRepTransferId: tid, linkedRepTransferNumber: tnum }));

    custodyOperations = (db.repCustodyOperations || [])
      .filter((op) => op.linkedRepTransferId === tid)
      .map((op) => ({ ...op, linkedRepTransferId: tid, linkedRepTransferNumber: tnum }));

    custodySettlements = (db.repCustodySettlements || [])
      .filter((s) => s.linkedRepTransferId === tid)
      .map((s) => redactCashboxIfNeeded({ ...s, linkedRepTransferId: tid, linkedRepTransferNumber: tnum }, hideCashbox));

    financialTransactions = hideCashbox
      ? []
      : (db.financialTransactions || [])
          .filter((tx) => tx.linkedRepTransferId === tid)
          .map((tx) => ({ ...tx, linkedRepTransferId: tid, linkedRepTransferNumber: tnum }));
  }

  // Build unified chronological timeline
  const timeline = [];
  if (customerOrder) {
    timeline.push({
      kind: 'customer_order',
      id: customerOrder.id,
      docNumber: customerOrder.requestNumber,
      date: isoDateOnly(customerOrder.createdAt),
      createdAt: customerOrder.createdAt,
      amount: customerOrder.totalAmount,
      status: customerOrder.status,
      label: `طلب عميل: ${customerOrder.customerName}`,
    });
  }
  timeline.push({
    kind: 'transfer_order',
    id: transfer.id,
    docNumber: transfer.requestNumber,
    date: transfer.date,
    createdAt: transfer.createdAt,
    amount: round2(Number(transfer.goodsTotalValue || 0) + Number(transfer.attachedCashAmount || 0)),
    status: transfer.lifecycleStatus || transfer.status,
    label: `أمر تحويل (${transfer.sourceWarehouseName} ← ${transfer.targetWarehouseName})${transfer.goodsTransferInvoiceNumber ? ` · فاتورة ${transfer.goodsTransferInvoiceNumber}` : ''}${Number(transfer.attachedCashAmount || 0) > 0 ? ` · نقدية مرفقة ${round2(transfer.attachedCashAmount)}` : ''}`,
  });
  for (const inv of invoices) {
    timeline.push({
      kind: inv.type === 'purchase' ? 'purchase_invoice' : 'sales_invoice',
      id: inv.id,
      docNumber: inv.invoiceNumber,
      date: inv.date,
      createdAt: inv.createdAt,
      amount: inv.grandTotal,
      status: inv.status,
      label: `${inv.type === 'purchase' ? 'فاتورة شراء' : 'فاتورة بيع'}: ${inv.partyName}`,
    });
  }
  for (const p of invoicePayments) {
    timeline.push({
      kind: 'invoice_payment',
      id: p.id,
      docNumber: p.invoiceNumber,
      date: p.date,
      createdAt: p.createdAt,
      amount: p.amount,
      status: 'posted',
      label: `تحصيل فاتورة ${p.invoiceNumber}`,
    });
  }
  for (const a of orderAdvancePayments) {
    timeline.push({
      kind: 'order_advance_payment',
      id: a.id,
      docNumber: a.paymentNumber,
      date: a.date,
      createdAt: a.createdAt,
      amount: a.amount,
      status: a.status,
      label: `دفعة مقدمة على طلب عميل`,
    });
  }
  for (const rt of repTransfers) {
    timeline.push({
      kind: 'rep_transfer',
      id: rt.id,
      docNumber: rt.transferNumber,
      date: rt.date,
      createdAt: rt.createdAt,
      amount: rt.amount,
      status: rt.status,
      label: `تحويل/توريد نقدي (${rt.senderName} ← ${rt.receiverName})`,
    });
  }
  for (const tt of treasuryTransfers) {
    timeline.push({
      kind: 'treasury_transfer',
      id: tt.id,
      docNumber: tt.transferNumber,
      date: tt.transferDate,
      createdAt: tt.createdAt,
      amount: tt.amount,
      status: tt.status,
      label: `تحويل خزينة/عهدة (${tt.transferType})`,
    });
  }
  for (const cl of custodyLedger) {
    timeline.push({
      kind: 'custody_ledger',
      id: cl.id,
      docNumber: cl.entryNumber,
      date: cl.entryDate,
      createdAt: cl.createdAt,
      amount: cl.amount,
      status: cl.status,
      label: `حركة عهدة مالية (${cl.entryType})`,
    });
  }
  for (const ex of expenses) {
    timeline.push({
      kind: 'expense_income',
      id: ex.id,
      docNumber: ex.voucherNumber,
      date: ex.date,
      createdAt: ex.createdAt,
      amount: ex.amount,
      status: 'posted',
      label: `${ex.type === 'expense' ? 'مصروف' : 'إيراد'}: ${ex.category}`,
    });
  }
  for (const ce of custodyExpenses) {
    timeline.push({
      kind: 'custody_expense',
      id: ce.id,
      docNumber: ce.expenseNumber,
      date: ce.expenseDate,
      createdAt: ce.createdAt,
      amount: ce.amount,
      status: ce.status,
      label: `مصروف عهدة: ${ce.category}`,
    });
  }
  for (const r of returns) {
    timeline.push({
      kind: r.type,
      id: r.id,
      docNumber: r.returnNumber,
      date: r.date,
      createdAt: r.createdAt,
      amount: r.grandTotal,
      status: r.refundType,
      label: `${r.type === 'sales_return' ? 'مرتجع مبيعات' : 'مرتجع مشتريات'} (${r.refundType === 'cash' ? 'نقدي' : 'على الرصيد'})`,
    });
  }
  for (const op of custodyOperations) {
    timeline.push({
      kind: 'custody_operation',
      id: op.id,
      docNumber: op.operationNumber,
      date: op.date,
      createdAt: op.createdAt,
      amount: op.baseQuantity,
      status: op.status,
      label: `عملية عهدة بضاعة (${op.operationType}): ${op.productName}`,
    });
  }
  for (const st of custodySettlements) {
    timeline.push({
      kind: 'custody_settlement',
      id: st.id,
      docNumber: st.settlementNumber,
      date: st.settlementDate,
      createdAt: st.createdAt,
      amount: st.amount,
      status: st.status,
      label: `تسوية عهدة مالية (${st.settlementType})`,
    });
  }
  timeline.sort((a, b) => String(a.createdAt || a.date || '').localeCompare(String(b.createdAt || b.date || '')));

  const totalSalesInvoices = round2(
    invoices.filter((i) => (i.type === 'sales' || i.type === 'sale') && i.status !== 'cancelled').reduce((s, i) => s + i.grandTotal, 0)
  );
  const totalPurchaseInvoices = hideCosts
    ? undefined
    : round2(invoices.filter((i) => i.type === 'purchase' && i.status !== 'cancelled').reduce((s, i) => s + i.grandTotal, 0));
  const totalInvoicePayments = round2(invoicePayments.reduce((s, p) => s + p.amount, 0));
  const totalCustodyCollections = round2(
    custodyLedger.filter((e) => e.entryType === 'collection_in').reduce((s, e) => s + e.amount, 0)
  );
  const totalDeposits = round2(
    repTransfers.filter((t) => t.status === 'received').reduce((s, t) => s + t.amount, 0) +
      treasuryTransfers.filter((t) => t.status === 'completed' && t.transferType === 'custody_return').reduce((s, t) => s + t.amount, 0)
  );
  const linkedExpenseIncomeIds = new Set(
    custodyExpenses
      .map((e) => (e.linkedExpenseIncomeId ? String(e.linkedExpenseIncomeId) : ''))
      .filter(Boolean)
  );
  const totalExpenses = round2(
    expenses
      .filter((e) => e.type === 'expense' && !linkedExpenseIncomeIds.has(String(e.id)))
      .reduce((s, e) => s + e.amount, 0) +
      custodyExpenses
        .filter((e) => e.status !== 'rejected' && e.status !== 'cancelled')
        .reduce((s, e) => s + e.amount, 0)
  );
  const totalSalesReturns = round2(
    returns.filter((r) => r.type === 'sales_return').reduce((s, r) => s + r.grandTotal, 0)
  );
  const totalPurchaseReturns = hideCosts
    ? undefined
    : round2(returns.filter((r) => r.type === 'purchase_return').reduce((s, r) => s + r.grandTotal, 0));
  const totalSettlementsApproved = round2(
    custodySettlements.filter((s) => s.status === 'approved').reduce((sum, s) => sum + s.amount, 0)
  );

  return {
    transfer,
    customerOrder,
    summary: {
      linkedDocumentsCount: timeline.length - 1,
      totalSalesInvoices,
      ...(hideCosts ? {} : { totalPurchaseInvoices, totalPurchaseReturns }),
      totalInvoicePayments,
      totalCustodyCollections,
      totalDeposits,
      totalExpenses,
      totalSalesReturns,
      totalSettlementsApproved,
      totalRequestedQty: round3((transfer.items || []).reduce((s, i) => s + Number(i.requestedQty || 0), 0)),
      totalReceivedQty: round3((transfer.items || []).reduce((s, i) => s + Number(i.receivedQty ?? i.executedQty ?? 0), 0)),
    },
    invoices,
    invoicePayments,
    orderAdvancePayments,
    repTransfers,
    treasuryTransfers,
    custodyLedger,
    expenses,
    custodyExpenses,
    returns,
    salesReturnRequests,
    purchaseReturnRequests,
    custodyReturnRequests,
    custodyOperations,
    custodySettlements,
    financialTransactions,
    timeline,
  };
}

/**
 * Bidirectional link between an existing customer order and an existing transfer order.
 * Prevents duplicate linking, enforces rep consistency, and records order stage history.
 */
export async function linkCustomerOrderToTransferOrder(orderId, transferId, actor, { notes = '' } = {}) {
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح بربط طلب العميل بأمر التحويل', 'FORBIDDEN');
  }
  const cleanOrderId = cleanStr(orderId, 64);
  const cleanTransferId = cleanStr(transferId, 64);
  if (!cleanOrderId || !cleanTransferId) {
    throw new AppError(400, 'معرّف الطلب ومعرّف أمر التحويل مطلوبان', 'VALIDATION_ERROR');
  }
  const now = nowIso();
  const actorName = actor.fullName || actor.username || 'النظام';

  if (await isPgMode()) {
    const out = await withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [cleanOrderId]);
      const ord = ordRes.rows[0];
      if (!ord) throw new AppError(404, 'طلب العميل غير موجود', 'ORDER_NOT_FOUND');
      if (['rejected', 'cancelled'].includes(ord.status)) {
        throw new AppError(409, 'لا يمكن ربط طلب ملغى أو مرفوض بأمر تحويل', 'ORDER_CLOSED');
      }

      const trRes = await client.query(`SELECT * FROM rep_item_transfers WHERE id = $1 OR request_number = $1 FOR UPDATE`, [cleanTransferId]);
      const tr = trRes.rows[0];
      if (!tr) throw new AppError(404, 'أمر التحويل غير موجود', 'TRANSFER_ORDER_NOT_FOUND');
      if (tr.status === 'rejected' || tr.status === 'cancelled') {
        throw new AppError(409, 'لا يمكن ربط الطلب بأمر تحويل مرفوض أو ملغى', 'TRANSFER_CLOSED');
      }

      // Idempotent if already linked to the exact same pair
      if (ord.linked_rep_transfer_id === tr.id && tr.linked_customer_order_id === ord.id) {
        return {
          deduplicated: true,
          orderId: ord.id,
          orderNumber: ord.request_number,
          transferId: tr.id,
          transferNumber: tr.request_number,
          representativeId: tr.representative_id,
          representativeName: tr.representative_name,
        };
      }

      if (ord.linked_rep_transfer_id && ord.linked_rep_transfer_id !== tr.id) {
        throw new AppError(
          409,
          `الطلب مربوط بالفعل بأمر تحويل آخر (${ord.linked_rep_transfer_number || ord.linked_rep_transfer_id})`,
          'ORDER_ALREADY_LINKED_TO_TRANSFER'
        );
      }
      if (tr.linked_customer_order_id && tr.linked_customer_order_id !== ord.id) {
        throw new AppError(
          409,
          `أمر التحويل مربوط بالفعل بطلب عميل آخر (${tr.linked_customer_order_number || tr.linked_customer_order_id})`,
          'TRANSFER_ALREADY_LINKED_TO_ORDER'
        );
      }

      await client.query(
        `UPDATE customer_item_orders
         SET linked_rep_transfer_id = $1,
             linked_rep_transfer_number = $2,
             delivery_rep_id = COALESCE(delivery_rep_id, $3),
             delivery_rep_name = CASE WHEN COALESCE(delivery_rep_name, '') = '' THEN $4 ELSE delivery_rep_name END,
             version = COALESCE(version, 1) + 1,
             updated_at = $5
         WHERE id = $6`,
        [tr.id, tr.request_number, tr.representative_id, tr.representative_name || '', now, ord.id]
      );
      await client.query(
        `UPDATE rep_item_transfers
         SET linked_customer_order_id = $1,
             linked_customer_order_number = $2
         WHERE id = $3`,
        [ord.id, ord.request_number, tr.id]
      );
      if (ord.invoice_id) {
        await client.query(
          `UPDATE invoices
           SET linked_rep_transfer_id = COALESCE(linked_rep_transfer_id, $1),
               linked_rep_transfer_number = CASE WHEN COALESCE(linked_rep_transfer_number, '') = '' THEN $2 ELSE linked_rep_transfer_number END,
               updated_at = $3
           WHERE id = $4`,
          [tr.id, tr.request_number, now, ord.invoice_id]
        );
        if (!tr.invoice_id) {
          await client.query(
            `UPDATE rep_item_transfers SET invoice_id = $1, invoice_number = $2 WHERE id = $3`,
            [ord.invoice_id, ord.invoice_number || '', tr.id]
          );
        }
      }

      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          generateServerId('OSH'),
          ord.id,
          ord.status,
          ord.status,
          actor.id || null,
          actorName,
          notes || `ربط الطلب بأمر التحويل (${tr.request_number}) والمندوب (${tr.representative_name || tr.representative_id})`,
          now,
        ]
      );

      return {
        deduplicated: false,
        orderId: ord.id,
        orderNumber: ord.request_number,
        transferId: tr.id,
        transferNumber: tr.request_number,
        representativeId: tr.representative_id,
        representativeName: tr.representative_name,
        invoiceId: ord.invoice_id || tr.invoice_id || undefined,
        invoiceNumber: ord.invoice_number || tr.invoice_number || undefined,
      };
    });

    if (!out.deduplicated) {
      await recordAuditLog({
        userId: actor.id,
        userName: actorName,
        action: `ربط الطلب (${out.orderNumber}) بأمر التحويل (${out.transferNumber})`,
        module: 'طلبات العملاء والمندوبين',
        recordId: out.orderId,
      });
    }
    return out;
  }

  return withJsonTransaction((db) => {
    const ord = (db.customerItemOrders || []).find((o) => o.id === cleanOrderId);
    if (!ord) throw new AppError(404, 'طلب العميل غير موجود', 'ORDER_NOT_FOUND');
    if (['rejected', 'cancelled'].includes(ord.status)) {
      throw new AppError(409, 'لا يمكن ربط طلب ملغى أو مرفوض بأمر تحويل', 'ORDER_CLOSED');
    }
    const tr = (db.repItemTransfers || []).find((r) => r.id === cleanTransferId || r.requestNumber === cleanTransferId);
    if (!tr) throw new AppError(404, 'أمر التحويل غير موجود', 'TRANSFER_ORDER_NOT_FOUND');
    if (tr.status === 'rejected' || tr.status === 'cancelled') {
      throw new AppError(409, 'لا يمكن ربط الطلب بأمر تحويل مرفوض أو ملغى', 'TRANSFER_CLOSED');
    }
    if (ord.linkedRepTransferId === tr.id && tr.linkedCustomerOrderId === ord.id) {
      return {
        deduplicated: true,
        orderId: ord.id,
        orderNumber: ord.requestNumber,
        transferId: tr.id,
        transferNumber: tr.requestNumber,
        representativeId: tr.representativeId,
        representativeName: tr.representativeName,
      };
    }
    if (ord.linkedRepTransferId && ord.linkedRepTransferId !== tr.id) {
      throw new AppError(
        409,
        `الطلب مربوط بالفعل بأمر تحويل آخر (${ord.linkedRepTransferNumber || ord.linkedRepTransferId})`,
        'ORDER_ALREADY_LINKED_TO_TRANSFER'
      );
    }
    if (tr.linkedCustomerOrderId && tr.linkedCustomerOrderId !== ord.id) {
      throw new AppError(
        409,
        `أمر التحويل مربوط بالفعل بطلب عميل آخر (${tr.linkedCustomerOrderNumber || tr.linkedCustomerOrderId})`,
        'TRANSFER_ALREADY_LINKED_TO_ORDER'
      );
    }

    ord.linkedRepTransferId = tr.id;
    ord.linkedRepTransferNumber = tr.requestNumber;
    if (!ord.deliveryRepId) ord.deliveryRepId = tr.representativeId;
    if (!ord.deliveryRepName) ord.deliveryRepName = tr.representativeName;
    ord.version = Number(ord.version || 1) + 1;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: ord.status,
      toStatus: ord.status,
      changedByName: actorName,
      reason: notes || `ربط الطلب بأمر التحويل (${tr.requestNumber}) والمندوب (${tr.representativeName || tr.representativeId})`,
      changedAt: now,
    });

    tr.linkedCustomerOrderId = ord.id;
    tr.linkedCustomerOrderNumber = ord.requestNumber;

    if (ord.invoiceId) {
      const inv = (db.invoices || []).find((i) => i.id === ord.invoiceId);
      if (inv) {
        if (!inv.linkedRepTransferId) inv.linkedRepTransferId = tr.id;
        if (!inv.linkedRepTransferNumber) inv.linkedRepTransferNumber = tr.requestNumber;
      }
      if (!tr.invoiceId) {
        tr.invoiceId = ord.invoiceId;
        tr.invoiceNumber = ord.invoiceNumber;
      }
    }

    return {
      deduplicated: false,
      orderId: ord.id,
      orderNumber: ord.requestNumber,
      transferId: tr.id,
      transferNumber: tr.requestNumber,
      representativeId: tr.representativeId,
      representativeName: tr.representativeName,
      invoiceId: ord.invoiceId || tr.invoiceId || undefined,
      invoiceNumber: ord.invoiceNumber || tr.invoiceNumber || undefined,
    };
  });
}

/**
 * Unified Representative Account Statement (Goods Custody + Financial Custody + Reconciliation).
 * Enforces strict RBAC redacting costs, profits, and internal cashbox metadata for representatives.
 */
export async function getUnifiedRepAccountStatement(repIdParam, filters = {}, actor) {
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بعرض كشف حساب المندوب الموحد', 'FORBIDDEN');
  }
  const isRep = actor.role === 'representative';
  const hideCosts = isRep && !actor.permissions?.canViewReports && !actor.permissions?.canManagePurchases;
  const hideCashbox = isRep || !canViewCashboxBalances(actor);

  const dateFrom = cleanStr(filters.dateFrom, 16) || undefined;
  const dateTo = cleanStr(filters.dateTo, 16) || undefined;
  const search = cleanStr(filters.search, 128).toLowerCase();
  const transferNumber = cleanStr(filters.transferNumber, 64);

  let targetRepId = cleanStr(repIdParam, 64) || undefined;
  if (isRep) {
    const repProfile = await getRepresentativeByUserId(actor.id);
    if (!repProfile) {
      throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
    }
    if (targetRepId && targetRepId !== repProfile.id) {
      throw new AppError(403, 'غير مصرح للمندوب بعرض كشف حساب مندوب آخر', 'FORBIDDEN');
    }
    targetRepId = repProfile.id;
  }

  const [goodsRaw, financialRaw] = await Promise.all([
    getRepCustodyStatement(targetRepId, { dateFrom, dateTo }, actor),
    getRepFinancialCustodyStatement(actor, {
      representativeId: targetRepId,
      dateFrom,
      dateTo,
      transferNumber,
    }),
  ]);

  const resolvedRepId = goodsRaw?.representative?.id || financialRaw?.representative?.id;

  // Fetch transfer-order cross-references for goods ledger & financial ledger
  const docTransferMap = new Map();
  if (await isPgMode()) {
    const pool = getPool();
    const [invRows, retRows, copRows, ritRows] = await Promise.all([
      pool.query(
        `SELECT id, invoice_number, linked_rep_transfer_id, linked_rep_transfer_number FROM invoices WHERE representative_id = $1 AND linked_rep_transfer_id IS NOT NULL`,
        [resolvedRepId]
      ),
      pool.query(
        `SELECT r.id, r.return_number, r.linked_rep_transfer_id, r.linked_rep_transfer_number FROM invoice_returns r WHERE r.linked_rep_transfer_id IS NOT NULL`
      ),
      pool.query(
        `SELECT id, operation_number, linked_rep_transfer_id, linked_rep_transfer_number FROM rep_custody_operations WHERE representative_id = $1 AND linked_rep_transfer_id IS NOT NULL`,
        [resolvedRepId]
      ),
      pool.query(
        `SELECT id, request_number FROM rep_item_transfers WHERE representative_id = $1`,
        [resolvedRepId]
      ),
    ]);
    for (const r of invRows.rows) docTransferMap.set(r.invoice_number, { id: r.linked_rep_transfer_id, number: r.linked_rep_transfer_number || '' });
    for (const r of retRows.rows) docTransferMap.set(r.return_number, { id: r.linked_rep_transfer_id, number: r.linked_rep_transfer_number || '' });
    for (const r of copRows.rows) docTransferMap.set(r.operation_number, { id: r.linked_rep_transfer_id, number: r.linked_rep_transfer_number || '' });
    for (const r of ritRows.rows) docTransferMap.set(r.request_number, { id: r.id, number: r.request_number });
  } else {
    const db = readJsonDatabase();
    for (const i of db.invoices || []) {
      if (i.representativeId === resolvedRepId && i.linkedRepTransferId) {
        docTransferMap.set(i.invoiceNumber, { id: i.linkedRepTransferId, number: i.linkedRepTransferNumber || '' });
      }
    }
    for (const r of db.invoiceReturns || []) {
      if (r.linkedRepTransferId) {
        docTransferMap.set(r.returnNumber, { id: r.linkedRepTransferId, number: r.linkedRepTransferNumber || '' });
      }
    }
    for (const op of db.repCustodyOperations || []) {
      if (op.representativeId === resolvedRepId && op.linkedRepTransferId) {
        docTransferMap.set(op.operationNumber, { id: op.linkedRepTransferId, number: op.linkedRepTransferNumber || '' });
      }
    }
    for (const rit of db.repItemTransfers || []) {
      if (rit.representativeId === resolvedRepId) {
        docTransferMap.set(rit.requestNumber, { id: rit.id, number: rit.requestNumber });
      }
    }
  }

  // Enrich & optionally filter goods custody ledger
  let goodsLedger = (goodsRaw.ledger || []).map((line) => {
    const link = docTransferMap.get(line.docNumber);
    return {
      ...line,
      ...(link ? { linkedRepTransferId: link.id, linkedRepTransferNumber: link.number } : {}),
    };
  });
  if (transferNumber) {
    const q = transferNumber.toLowerCase();
    goodsLedger = goodsLedger.filter((l) =>
      `${l.docNumber || ''} ${l.linkedRepTransferNumber || ''}`.toLowerCase().includes(q)
    );
  }
  if (search) {
    goodsLedger = goodsLedger.filter((l) =>
      `${l.docNumber || ''} ${l.productName || ''} ${l.customerName || ''} ${l.notes || ''} ${l.linkedRepTransferNumber || ''}`
        .toLowerCase()
        .includes(search)
    );
  }

  // Separate customer returns explicitly in goods custody summary
  const customerReturnsQty = round3(
    (goodsRaw.ledger || [])
      .filter((l) => l.docType === 'sales_return')
      .reduce((s, l) => s + Number(l.quantityIn || 0), 0)
  );
  const itemsSummary = (goodsRaw.itemsSummary || []).map((it) =>
    redactProductCostsIfNeeded(it, hideCosts)
  );
  const goodsTotals = {
    totalReceivedQty: round3(Number(goodsRaw.totals?.totalReceivedQty || 0) - customerReturnsQty),
    totalPendingReceiveQty: round3(goodsRaw.totals?.totalPendingReceiveQty || 0),
    totalSoldQty: round3(goodsRaw.totals?.totalDeliveredQty || 0),
    totalCustomerReturnsQty: customerReturnsQty,
    totalReturnedToWarehouseQty: round3(goodsRaw.totals?.totalReturnedQty || 0),
    totalReductionsQty: round3(goodsRaw.totals?.totalReductionsQty || 0),
    totalRemainingCustodyQty: round3(goodsRaw.totals?.totalRemainingCustodyQty || 0),
    totalVanPhysicalQty: round3(goodsRaw.totals?.totalVanPhysicalQty || 0),
    ...(hideCosts ? {} : { totalCustodyCostValue: round2(goodsRaw.totals?.totalCustodyCostValue || 0) }),
  };

  // Enrich & filter financial custody entries
  let financialEntries = (financialRaw.entries || []).map((e) => redactCashboxIfNeeded(e, hideCashbox));
  if (search) {
    financialEntries = financialEntries.filter((e) =>
      `${e.entryNumber || ''} ${e.relatedTransferNumber || ''} ${e.relatedInvoiceNumber || ''} ${e.relatedCustomerName || ''} ${e.linkedRepTransferNumber || ''} ${e.notes || ''}`
        .toLowerCase()
        .includes(search)
    );
  }
  const fSum = financialRaw.summary || {};
  const financialTotals = {
    openingBalance: round2(fSum.openingBalance || 0),
    receivedCustody: round2((fSum.handoversIn || 0) + (fSum.transfersIn || 0)),
    collections: round2(fSum.collectionsIn || 0),
    approvedExpenses: round2(fSum.expensesOut || 0),
    deposits: round2((fSum.depositsOut || 0) + (fSum.transfersOut || 0)),
    settlementsIn: round2(fSum.settlementsIn || 0),
    settlementsOut: round2(fSum.settlementsAndReturnsOut || 0),
    reversalsNet: round2(fSum.reversalsNet || 0),
    closingBalance: round2(fSum.closingBalance || 0),
    currentCashboxBalance: round2(financialRaw.currentCashboxBalance || 0),
  };

  // Reconciliation: compare computed statement balance vs custody cashbox & van physical stock
  const isUnfilteredPeriod = !dateFrom && !dateTo && !search && !transferNumber;
  const financialDiff = round2(financialTotals.currentCashboxBalance - financialTotals.closingBalance);
  const goodsDiff = round3(goodsTotals.totalVanPhysicalQty - goodsTotals.totalRemainingCustodyQty);

  const repInfo = { ...(goodsRaw.representative || financialRaw.representative || {}) };
  if (isRep) {
    delete repInfo.commissionRate;
    delete repInfo.notes;
  }

  return {
    representative: repInfo,
    filters: {
      dateFrom: dateFrom || '',
      dateTo: dateTo || '',
      search: search || '',
      transferNumber: transferNumber || '',
    },
    redactedForRole: isRep,
    goodsCustody: {
      vanWarehouseId: goodsRaw.vanWarehouseId,
      totals: goodsTotals,
      itemsSummary,
      ledger: goodsLedger,
    },
    financialCustody: {
      ...(hideCashbox ? {} : { custodyCashbox: financialRaw.custodyCashbox }),
      summary: financialTotals,
      entries: financialEntries,
    },
    reconciliation: {
      isUnfilteredPeriod,
      financialCashboxBalance: financialTotals.currentCashboxBalance,
      financialStatementClosing: financialTotals.closingBalance,
      financialDifference: financialDiff,
      financialMatched: isUnfilteredPeriod ? Math.abs(financialDiff) <= 0.01 : true,
      goodsVanPhysicalQty: goodsTotals.totalVanPhysicalQty,
      goodsCalculatedRemainingQty: goodsTotals.totalRemainingCustodyQty,
      goodsDifference: goodsDiff,
      goodsMatched: isUnfilteredPeriod ? Math.abs(goodsDiff) <= 0.001 : true,
    },
  };
}
