import { getPool, withTransaction } from '../postgres.js';
import { withJsonTransaction, readJsonDatabase } from '../jsonLedger.js';
import { ensureRepCustodyCashboxPg, ensureRepCustodyCashboxJson } from './treasuryStore.js';
import { generateServerId } from '../../utils/crypto.js';
import { AppError, nowIso, todayIso, round2 } from '../../utils/errors.js';
import { isPgMode } from './mode.js';
import { resolveActorIdentityPgTx, resolveActorIdentityJsonTx } from '../identityManager.js';

export const ALLOWED_INTERVAL_TYPES = new Set([
  'daily',
  'every_2_days',
  'every_4_days',
  'weekly',
  'custom_days',
]);

export function resolveIntervalDays(intervalType, customDays) {
  const type = ALLOWED_INTERVAL_TYPES.has(String(intervalType || '').trim())
    ? String(intervalType).trim()
    : 'weekly';
  switch (type) {
    case 'daily':
      return { intervalType: 'daily', intervalDays: 1 };
    case 'every_2_days':
      return { intervalType: 'every_2_days', intervalDays: 2 };
    case 'every_4_days':
      return { intervalType: 'every_4_days', intervalDays: 4 };
    case 'weekly':
      return { intervalType: 'weekly', intervalDays: 7 };
    case 'custom_days': {
      const days = Math.floor(Number(customDays || 0));
      if (!Number.isFinite(days) || days < 1 || days > 365) {
        throw new AppError(400, 'عدد الأيام المخصص يجب أن يكون بين 1 و365 يومًا.', 'INVALID_INTERVAL_DAYS');
      }
      return { intervalType: 'custom_days', intervalDays: days };
    }
    default:
      return { intervalType: 'weekly', intervalDays: 7 };
  }
}

export function addDaysIso(isoDate, days) {
  const base = String(isoDate || todayIso()).slice(0, 10);
  const parts = base.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    throw new AppError(400, 'تاريخ البداية غير صالح.', 'INVALID_START_DATE');
  }
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  d.setUTCDate(d.getUTCDate() + Number(days || 0));
  return d.toISOString().slice(0, 10);
}

/**
 * Exact equal split with piaster precision so sum(amounts) === totalAmount always.
 */
export function splitInstallmentAmounts(totalAmount, count) {
  const n = Math.floor(Number(count || 0));
  const totalCents = Math.round(round2(Number(totalAmount || 0)) * 100);
  if (totalCents <= 0) {
    throw new AppError(400, 'إجمالي المديونية يجب أن يكون أكبر من صفر.', 'INVALID_TOTAL_AMOUNT');
  }
  if (!Number.isFinite(n) || n < 1 || n > 120) {
    throw new AppError(400, 'عدد الدفعات يجب أن يكون بين 1 و120 دفعة.', 'INVALID_INSTALLMENT_COUNT');
  }
  const baseCents = Math.floor(totalCents / n);
  const remainderCents = totalCents - baseCents * n;
  const amounts = [];
  for (let i = 0; i < n; i++) {
    amounts.push((baseCents + (i < remainderCents ? 1 : 0)) / 100);
  }
  return amounts;
}

export function computeInstallmentDueDates(startDate, count, intervalType, customDays) {
  const { intervalDays } = resolveIntervalDays(intervalType, customDays);
  const start = String(startDate || todayIso()).slice(0, 10);
  const dates = [];
  for (let i = 0; i < count; i++) {
    dates.push(addDaysIso(start, i * intervalDays));
  }
  return dates;
}

function enrichItemStatus(item, refDate = todayIso()) {
  const amount = round2(Number(item.amount || 0));
  const paidAmount = round2(Math.max(0, Number(item.paidAmount || 0)));
  const remaining = round2(Math.max(0, amount - paidAmount));
  let status = 'pending';
  if (paidAmount >= amount - 0.005 && amount > 0) {
    status = 'paid';
  } else if (paidAmount > 0.005) {
    status = 'partial';
  } else if (item.dueDate && String(item.dueDate).slice(0, 10) < refDate) {
    status = 'overdue';
  }
  return {
    ...item,
    amount,
    paidAmount,
    remainingAmount: remaining,
    status,
    payments: Array.isArray(item.payments) ? item.payments : [],
  };
}

function mapScheduleRow(r, isPg = true) {
  if (!r) return null;
  const rawItems = isPg ? (r.installments_data || []) : (r.items || []);
  const items = (Array.isArray(rawItems) ? rawItems : []).map((it) => enrichItemStatus(it));
  const totalAmount = round2(Number(isPg ? r.total_amount : r.totalAmount || 0));
  const paidAmount = round2(items.reduce((acc, it) => acc + Number(it.paidAmount || 0), 0));
  const remainingAmount = round2(Math.max(0, totalAmount - paidAmount));
  const allPaid = items.length > 0 && remainingAmount <= 0.005;
  return {
    id: r.id,
    scheduleNumber: isPg ? r.schedule_number : r.scheduleNumber,
    customerId: isPg ? r.customer_id : r.customerId,
    customerName: isPg ? r.customer_name : r.customerName,
    invoiceId: (isPg ? r.invoice_id : r.invoiceId) || undefined,
    invoiceNumber: (isPg ? r.invoice_number : r.invoiceNumber) || '',
    totalAmount,
    paidAmount,
    remainingAmount,
    numberOfInstallments: Number((isPg ? r.number_of_installments : r.numberOfInstallments) || items.length || 1),
    intervalType: (isPg ? r.interval_type : r.intervalType) || 'weekly',
    intervalDays: Number((isPg ? r.interval_days : r.intervalDays) || 7),
    startDate: (isPg ? r.start_date : r.startDate) ? String(isPg ? r.start_date : r.startDate).slice(0, 10) : items[0]?.dueDate || '',
    status: allPaid ? 'completed' : ((isPg ? r.status : r.status) || 'active'),
    items,
    auditLog: Array.isArray(isPg ? r.audit_log : r.auditLog) ? (isPg ? r.audit_log : r.auditLog) : [],
    notes: r.notes || '',
    createdBy: (isPg ? r.created_by : r.createdBy) || '',
    createdAt: isPg ? (r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at || '')) : r.createdAt,
    updatedAt: isPg
      ? (r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at || r.created_at || ''))
      : (r.updatedAt || r.createdAt),
  };
}

function assertAdmin(actor, message = 'هذه العملية متاحة للإدارة فقط.') {
  if (!actor || actor.role !== 'admin') {
    throw new AppError(403, message, 'ADMIN_ONLY');
  }
}

export async function setCustomerScheduledCollectionEnabled({ customerId, enabled }, actor) {
  assertAdmin(actor, 'تفعيل أو إيقاف التحصيل المجدول متاح للإدارة فقط.');
  const cid = String(customerId || '').trim();
  if (!cid) throw new AppError(400, 'معرّف العميل مطلوب.', 'CUSTOMER_REQUIRED');
  const flag = Boolean(enabled);
  const now = nowIso();

  if (await isPgMode()) {
    const res = await getPool().query(
      `UPDATE customers SET scheduled_collection_enabled = $1, updated_at = $2 WHERE id = $3 RETURNING id, name, scheduled_collection_enabled`,
      [flag, now, cid]
    );
    if (!res.rows[0]) throw new AppError(404, 'العميل غير موجود.', 'CUSTOMER_NOT_FOUND');
    return {
      customerId: res.rows[0].id,
      customerName: res.rows[0].name,
      scheduledCollectionEnabled: Boolean(res.rows[0].scheduled_collection_enabled),
    };
  }

  let updated = null;
  await withJsonTransaction((db) => {
    const cust = (db.customers || []).find((c) => c.id === cid);
    if (!cust) throw new AppError(404, 'العميل غير موجود.', 'CUSTOMER_NOT_FOUND');
    cust.scheduledCollectionEnabled = flag;
    cust.updatedAt = now;
    updated = { customerId: cust.id, customerName: cust.name, scheduledCollectionEnabled: flag };
  });
  return updated;
}

export async function listPaymentPlans({ customerId, status } = {}, actor) {
  if (!actor) throw new AppError(401, 'يجب تسجيل الدخول أولاً.', 'UNAUTHORIZED');
  const filterCustId = customerId ? String(customerId).trim() : '';

  if (actor.role === 'customer') {
    const ownCustomerId = actor.customerId || actor.customerProfileId || '';
    if (!ownCustomerId) {
      throw new AppError(403, 'حساب العميل غير مرتبط بملف عميل.', 'CUSTOMER_PROFILE_REQUIRED');
    }
    if (filterCustId && filterCustId !== ownCustomerId) {
      throw new AppError(403, 'لا يمكنك الاطلاع على جدول سداد عميل آخر.', 'FORBIDDEN_CROSS_CUSTOMER');
    }
    return listPaymentPlansInternal({ customerId: ownCustomerId, status });
  }

  return listPaymentPlansInternal({ customerId: filterCustId || undefined, status });
}

async function listPaymentPlansInternal({ customerId, status } = {}) {
  if (await isPgMode()) {
    const clauses = [];
    const params = [];
    if (customerId) {
      params.push(customerId);
      clauses.push(`customer_id = $${params.length}`);
    }
    if (status && ['active', 'completed'].includes(String(status))) {
      params.push(String(status));
      clauses.push(`status = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await getPool().query(
      `SELECT * FROM installments ${where} ORDER BY created_at DESC`,
      params
    );
    return res.rows.map((r) => mapScheduleRow(r, true));
  }

  const db = await readJsonDatabase();
  return (db.installments || [])
    .filter((s) => (!customerId || s.customerId === customerId) && (!status || (s.status || 'active') === status))
    .map((s) => mapScheduleRow(s, false));
}

export async function getMyPaymentPlans(actor, ownCustomerId) {
  if (!actor || actor.role !== 'customer') {
    throw new AppError(403, 'هذه النقطة مخصصة لحسابات العملاء فقط.', 'CUSTOMER_ONLY');
  }
  const cid = String(ownCustomerId || '').trim();
  if (!cid) throw new AppError(404, 'حسابك غير مربوط بملف عميل.', 'CUSTOMER_PROFILE_REQUIRED');

  let scheduledCollectionEnabled = false;
  let customerBalance = 0;
  let customerName = '';
  let customerCode = '';

  if (await isPgMode()) {
    const cRes = await getPool().query(
      `SELECT id, code, name, current_balance, scheduled_collection_enabled FROM customers WHERE id = $1 LIMIT 1`,
      [cid]
    );
    if (!cRes.rows[0]) throw new AppError(404, 'ملف العميل غير موجود.', 'CUSTOMER_NOT_FOUND');
    scheduledCollectionEnabled = Boolean(cRes.rows[0].scheduled_collection_enabled);
    customerBalance = round2(Number(cRes.rows[0].current_balance || 0));
    customerName = cRes.rows[0].name || '';
    customerCode = cRes.rows[0].code || '';
  } else {
    const db = await readJsonDatabase();
    const cust = (db.customers || []).find((c) => c.id === cid);
    if (!cust) throw new AppError(404, 'ملف العميل غير موجود.', 'CUSTOMER_NOT_FOUND');
    scheduledCollectionEnabled = Boolean(cust.scheduledCollectionEnabled);
    customerBalance = round2(Number(cust.currentBalance || 0));
    customerName = cust.name || '';
    customerCode = cust.code || '';
  }

  const plans = await listPaymentPlansInternal({ customerId: cid });
  return {
    customerId: cid,
    customerCode,
    customerName,
    customerBalance,
    scheduledCollectionEnabled,
    plans,
  };
}

export async function createPaymentPlan(payload, actor) {
  assertAdmin(actor, 'إنشاء جدول السداد المجدول متاح للإدارة فقط.');
  const customerId = String(payload?.customerId || '').trim();
  if (!customerId) throw new AppError(400, 'يرجى اختيار العميل.', 'CUSTOMER_REQUIRED');

  const { intervalType, intervalDays } = resolveIntervalDays(payload?.intervalType, payload?.customDays);
  const startDate = String(payload?.startDate || todayIso()).slice(0, 10);
  const totalAmount = round2(Number(payload?.totalAmount || 0));
  if (totalAmount <= 0) throw new AppError(400, 'إجمالي المديونية يجب أن يكون أكبر من صفر.', 'INVALID_TOTAL_AMOUNT');

  const rawCustomItems = Array.isArray(payload?.items) && payload.items.length > 0 ? payload.items : null;
  const count = rawCustomItems ? rawCustomItems.length : Math.floor(Number(payload?.numberOfInstallments || 1));
  if (count < 1 || count > 120) {
    throw new AppError(400, 'عدد الدفعات يجب أن يكون بين 1 و120 دفعة.', 'INVALID_INSTALLMENT_COUNT');
  }

  let items;
  if (rawCustomItems) {
    let sum = 0;
    items = rawCustomItems.map((it, idx) => {
      const amt = round2(Number(it?.amount || 0));
      if (amt <= 0) throw new AppError(400, `مبلغ الدفعة رقم ${idx + 1} يجب أن يكون أكبر من صفر.`, 'INVALID_ITEM_AMOUNT');
      const dueDate = String(it?.dueDate || addDaysIso(startDate, idx * intervalDays)).slice(0, 10);
      sum = round2(sum + amt);
      return {
        id: it?.id ? String(it.id) : generateServerId('INSTI'),
        installmentNumber: idx + 1,
        dueDate,
        amount: amt,
        paidAmount: 0,
        status: dueDate < todayIso() ? 'overdue' : 'pending',
        payments: [],
        notes: String(it?.notes || '').trim(),
      };
    });
    if (Math.abs(sum - totalAmount) > 0.05) {
      throw new AppError(
        400,
        `مجموع الدفعات (${sum.toFixed(2)}) لا يطابق إجمالي الجدول (${totalAmount.toFixed(2)}).`,
        'INSTALLMENT_SUM_MISMATCH'
      );
    }
  } else {
    const amounts = splitInstallmentAmounts(totalAmount, count);
    const dates = computeInstallmentDueDates(startDate, count, intervalType, intervalDays);
    items = amounts.map((amt, idx) => ({
      id: generateServerId('INSTI'),
      installmentNumber: idx + 1,
      dueDate: dates[idx],
      amount: amt,
      paidAmount: 0,
      status: dates[idx] < todayIso() ? 'overdue' : 'pending',
      payments: [],
      notes: '',
    }));
  }

  const id = generateServerId('INST');
  const scheduleNumber = `PLN-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;
  const now = nowIso();
  const auditLog = [
    {
      id: generateServerId('AUD'),
      action: 'created',
      at: now,
      byUserId: actor.id,
      byName: actor.fullName || actor.username || 'الإدارة',
      details: `إنشاء جدول سداد بقيمة ${totalAmount.toFixed(2)} على ${items.length} دفعة (${intervalDays} يوم).`,
    },
  ];

  // Note: creating a payment plan NEVER adds debt to customers.current_balance!
  if (await isPgMode()) {
    const created = await withTransaction(async (client) => {
      const cRes = await client.query(
        `SELECT id, name, scheduled_collection_enabled FROM customers WHERE id = $1 FOR UPDATE`,
        [customerId]
      );
      const cust = cRes.rows[0];
      if (!cust) throw new AppError(404, 'العميل غير موجود.', 'CUSTOMER_NOT_FOUND');
      if (!cust.scheduled_collection_enabled) {
        if (payload?.enableForCustomer === true) {
          await client.query(
            `UPDATE customers SET scheduled_collection_enabled = TRUE, updated_at = $1 WHERE id = $2`,
            [now, customerId]
          );
        } else {
          throw new AppError(
            400,
            'التحصيل المجدول غير مفعّل لهذا العميل. يجب تفعيله أولاً من الإدارة.',
            'SCHEDULED_COLLECTION_DISABLED'
          );
        }
      }

      const insRes = await client.query(
        `INSERT INTO installments (
          id, schedule_number, customer_id, customer_name, invoice_id, invoice_number,
          total_amount, paid_amount, remaining_amount, number_of_installments,
          interval_type, interval_days, start_date, installments_data, status,
          audit_log, notes, created_by, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,0,$7,$8,$9,$10,$11,$12,'active',$13,$14,$15,$16,$16)
        RETURNING *`,
        [
          id,
          scheduleNumber,
          cust.id,
          cust.name,
          payload?.invoiceId || null,
          String(payload?.invoiceNumber || ''),
          totalAmount,
          items.length,
          intervalType,
          intervalDays,
          startDate,
          JSON.stringify(items),
          JSON.stringify(auditLog),
          String(payload?.notes || ''),
          actor.fullName || actor.username || 'الإدارة',
          now,
        ]
      );
      return mapScheduleRow(insRes.rows[0], true);
    });
    return created;
  }

  let created = null;
  await withJsonTransaction((db) => {
    const cust = (db.customers || []).find((c) => c.id === customerId);
    if (!cust) throw new AppError(404, 'العميل غير موجود.', 'CUSTOMER_NOT_FOUND');
    if (!cust.scheduledCollectionEnabled) {
      if (payload?.enableForCustomer === true) {
        cust.scheduledCollectionEnabled = true;
      } else {
        throw new AppError(
          400,
          'التحصيل المجدول غير مفعّل لهذا العميل. يجب تفعيله أولاً من الإدارة.',
          'SCHEDULED_COLLECTION_DISABLED'
        );
      }
    }
    const row = {
      id,
      scheduleNumber,
      customerId: cust.id,
      customerName: cust.name,
      invoiceId: payload?.invoiceId || undefined,
      invoiceNumber: String(payload?.invoiceNumber || ''),
      totalAmount,
      paidAmount: 0,
      remainingAmount: totalAmount,
      numberOfInstallments: items.length,
      intervalType,
      intervalDays,
      startDate,
      status: 'active',
      items,
      auditLog,
      notes: String(payload?.notes || ''),
      createdBy: actor.fullName || actor.username || 'الإدارة',
      createdAt: now,
      updatedAt: now,
    };
    if (!Array.isArray(db.installments)) db.installments = [];
    db.installments.unshift(row);
    created = mapScheduleRow(row, false);
  });
  return created;
}

export async function updatePaymentPlanItem({ scheduleId, itemId, amount, dueDate, reason = '' }, actor) {
  assertAdmin(actor, 'تعديل مبلغ أو موعد أي دفعة متاح للإدارة فقط.');
  const now = nowIso();
  const nextAmount = amount !== undefined ? round2(Number(amount)) : undefined;
  const nextDueDate = dueDate !== undefined ? String(dueDate).slice(0, 10) : undefined;
  if (nextAmount !== undefined && (!Number.isFinite(nextAmount) || nextAmount <= 0)) {
    throw new AppError(400, 'مبلغ الدفعة يجب أن يكون أكبر من صفر.', 'INVALID_ITEM_AMOUNT');
  }

  const applyUpdate = (items, currentAuditLog) => {
    const idx = items.findIndex((it) => it.id === itemId);
    if (idx === -1) throw new AppError(404, 'الدفعة المطلوبة غير موجودة.', 'INSTALLMENT_ITEM_NOT_FOUND');
    const target = items[idx];
    const paid = round2(Number(target.paidAmount || 0));
    if (nextAmount !== undefined && nextAmount < paid - 0.005) {
      throw new AppError(
        400,
        `لا يمكن تخفيض مبلغ الدفعة عن المبلغ المسدد فعليًا (${paid.toFixed(2)}).`,
        'AMOUNT_BELOW_PAID'
      );
    }
    const oldAmount = round2(Number(target.amount || 0));
    const oldDueDate = String(target.dueDate || '').slice(0, 10);
    const updatedItem = enrichItemStatus({
      ...target,
      amount: nextAmount !== undefined ? nextAmount : oldAmount,
      dueDate: nextDueDate !== undefined ? nextDueDate : oldDueDate,
    });
    const nextItems = [...items];
    nextItems[idx] = updatedItem;
    const totalAmount = round2(nextItems.reduce((sum, it) => sum + Number(it.amount || 0), 0));
    const paidAmount = round2(nextItems.reduce((sum, it) => sum + Number(it.paidAmount || 0), 0));
    const remainingAmount = round2(Math.max(0, totalAmount - paidAmount));
    const status = remainingAmount <= 0.005 ? 'completed' : 'active';
    const auditEntry = {
      id: generateServerId('AUD'),
      action: 'item_edited',
      at: now,
      byUserId: actor.id,
      byName: actor.fullName || actor.username || 'الإدارة',
      itemId,
      installmentNumber: updatedItem.installmentNumber,
      oldAmount,
      newAmount: updatedItem.amount,
      oldDueDate,
      newDueDate: updatedItem.dueDate,
      reason: String(reason || '').trim(),
    };
    return {
      nextItems,
      totalAmount,
      paidAmount,
      remainingAmount,
      status,
      nextAuditLog: [...(Array.isArray(currentAuditLog) ? currentAuditLog : []), auditEntry],
    };
  };

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const sRes = await client.query(`SELECT * FROM installments WHERE id = $1 FOR UPDATE`, [scheduleId]);
      const sched = sRes.rows[0];
      if (!sched) throw new AppError(404, 'جدول السداد غير موجود.', 'NOT_FOUND');
      const result = applyUpdate(sched.installments_data || [], sched.audit_log || []);
      const uRes = await client.query(
        `UPDATE installments
         SET total_amount = $1, paid_amount = $2, remaining_amount = $3,
             installments_data = $4, status = $5, audit_log = $6, updated_at = $7
         WHERE id = $8
         RETURNING *`,
        [
          result.totalAmount,
          result.paidAmount,
          result.remainingAmount,
          JSON.stringify(result.nextItems),
          result.status,
          JSON.stringify(result.nextAuditLog),
          now,
          scheduleId,
        ]
      );
      return mapScheduleRow(uRes.rows[0], true);
    });
  }

  let updated = null;
  await withJsonTransaction((db) => {
    const sched = (db.installments || []).find((s) => s.id === scheduleId);
    if (!sched) throw new AppError(404, 'جدول السداد غير موجود.', 'NOT_FOUND');
    const result = applyUpdate(sched.items || [], sched.auditLog || []);
    sched.items = result.nextItems;
    sched.totalAmount = result.totalAmount;
    sched.paidAmount = result.paidAmount;
    sched.remainingAmount = result.remainingAmount;
    sched.status = result.status;
    sched.auditLog = result.nextAuditLog;
    sched.updatedAt = now;
    updated = mapScheduleRow(sched, false);
  });
  return updated;
}

/**
 * Records a REAL financial collection linked to an installment item.
 * - Admin: deposits into selected active cashbox.
 * - Representative: FORCED strictly into the rep's own linked personal cashbox (no direct drawer access).
 * - Customer: 403 Forbidden (customers cannot self-mark paid).
 * - Internal cashbox transfers later from rep cashbox -> drawer do NOT double-count customer collection.
 */
export async function recordScheduledPayment(
  { scheduleId, itemId, amount, cashboxId, notes = '', paymentMethod = 'cash' },
  actor
) {
  if (!actor) throw new AppError(401, 'يجب تسجيل الدخول أولاً.', 'UNAUTHORIZED');
  if (actor.role === 'customer') {
    throw new AppError(403, 'لا يمكن للعميل تسجيل الدفع ذاتيًا؛ يتم التسجيل بعد التحصيل الفعلي.', 'CUSTOMER_CANNOT_SELF_PAY');
  }
  const amt = round2(Number(amount || 0));
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new AppError(400, 'مبلغ التحصيل يجب أن يكون أكبر من صفر.', 'INVALID_AMOUNT');
  }
  const now = nowIso();
  const dateStr = todayIso();
  const isRep = actor.role === 'representative';
  const methodLabel = paymentMethod === 'transfer' ? 'تحويل' : paymentMethod === 'card' ? 'بطاقة' : 'نقدي';

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const sRes = await client.query(`SELECT * FROM installments WHERE id = $1 FOR UPDATE`, [scheduleId]);
      const sched = sRes.rows[0];
      if (!sched) throw new AppError(404, 'جدول السداد غير موجود.', 'NOT_FOUND');

      const items = Array.isArray(sched.installments_data) ? [...sched.installments_data] : [];
      const targetIdx = items.findIndex((it) => it.id === itemId);
      if (targetIdx === -1) throw new AppError(404, 'الدفعة غير موجودة.', 'INSTALLMENT_ITEM_NOT_FOUND');

      const target = enrichItemStatus(items[targetIdx], dateStr);
      const itemRem = round2(target.amount - target.paidAmount);
      if (itemRem <= 0.005) {
        throw new AppError(400, 'هذه الدفعة مسددة بالكامل بالفعل.', 'ALREADY_PAID');
      }
      if (amt > itemRem + 0.005) {
        throw new AppError(
          400,
          `المبلغ المدخل (${amt.toFixed(2)}) أكبر من المتبقي على هذه الدفعة (${itemRem.toFixed(2)}).`,
          'AMOUNT_EXCEEDS_REMAINING'
        );
      }

      // Resolve target cashbox strictly
      let resolvedCb = null;
      if (isRep) {
        const repRes = await client.query(`SELECT * FROM representatives WHERE user_id = $1 LIMIT 1`, [actor.id]);
        const repRow = repRes.rows[0];
        if (!repRow) throw new AppError(403, 'حساب المندوب غير مرتبط بملف مندوب.', 'REP_NOT_FOUND');
        const repCb = await ensureRepCustodyCashboxPg(client, repRow.id, repRow.name);
        if (cashboxId && cashboxId !== repCb.id) {
          throw new AppError(403, 'المندوب يمكنه التحصيل داخل خزينته الشخصية فقط.', 'FORBIDDEN_CASHBOX');
        }
        const cbLock = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [repCb.id]);
        resolvedCb = cbLock.rows[0];
      } else {
        const chosenId = String(cashboxId || '').trim();
        if (!chosenId) throw new AppError(400, 'يرجى اختيار الخزينة المستلمة للتحصيل.', 'CASHBOX_REQUIRED');
        const cbLock = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [chosenId]);
        resolvedCb = cbLock.rows[0];
      }
      if (!resolvedCb) throw new AppError(404, 'الخزينة غير موجودة.', 'CASHBOX_NOT_FOUND');

      const txId = generateServerId('FT');
      const txNumber = `RCP-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;
      const paymentEntry = {
        transactionId: txId,
        transactionNumber: txNumber,
        amount: amt,
        date: dateStr,
        createdAt: now,
        paymentMethod: methodLabel,
        cashboxId: resolvedCb.id,
        cashboxName: resolvedCb.name,
        recordedByUserId: actor.id,
        recordedByName: actor.fullName || actor.username || '',
        recordedByRole: actor.role,
        notes: String(notes || '').trim(),
      };

      const nextPaid = round2(target.paidAmount + amt);
      const updatedItem = enrichItemStatus(
        {
          ...target,
          paidAmount: nextPaid,
          paidDate: nextPaid >= target.amount - 0.005 ? dateStr : target.paidDate,
          payments: [...(target.payments || []), paymentEntry],
        },
        dateStr
      );
      items[targetIdx] = updatedItem;

      const totalPaid = round2(items.reduce((acc, it) => acc + Number(it.paidAmount || 0), 0));
      const totalRem = round2(Math.max(0, Number(sched.total_amount || 0) - totalPaid));
      const nextStatus = totalRem <= 0.005 ? 'completed' : 'active';
      const nextAudit = [
        ...(Array.isArray(sched.audit_log) ? sched.audit_log : []),
        {
          id: generateServerId('AUD'),
          action: 'payment_recorded',
          at: now,
          byUserId: actor.id,
          byName: actor.fullName || actor.username || '',
          itemId,
          installmentNumber: updatedItem.installmentNumber,
          amount: amt,
          transactionNumber: txNumber,
          cashboxName: resolvedCb.name,
        },
      ];

      await client.query(
        `UPDATE installments
         SET paid_amount = $1, remaining_amount = $2, installments_data = $3,
             status = $4, audit_log = $5, updated_at = $6
         WHERE id = $7`,
        [totalPaid, totalRem, JSON.stringify(items), nextStatus, JSON.stringify(nextAudit), now, scheduleId]
      );

      const nextCbBalance = round2(Number(resolvedCb.current_balance || 0) + amt);
      await client.query(`UPDATE cashboxes SET current_balance = $1 WHERE id = $2`, [nextCbBalance, resolvedCb.id]);
      await client.query(`UPDATE customers SET current_balance = current_balance - $1 WHERE id = $2`, [amt, sched.customer_id]);

      const actorCtx = await resolveActorIdentityPgTx(client, actor);
      const transactionParams = [
        txId,
        txNumber,
        dateStr,
        amt,
        resolvedCb.id,
        resolvedCb.name,
        nextCbBalance,
        scheduleId,
        sched.schedule_number,
        sched.customer_id,
        sched.customer_name,
        `سداد دفعة رقم ${updatedItem.installmentNumber} من جدول ${sched.schedule_number} (${methodLabel})`,
        String(notes || '').trim(),
        actor.id,
        actor.fullName || actor.username || '',
      ];
      const bindTransactionValue = (value) => {
        transactionParams.push(value);
        return `${transactionParams.length}`;
      };
      // Use SQL NULL for absent optional actor IDs instead of binding an untyped
      // JavaScript null; pg-mem cannot infer the type for those nullable binds.
      const actorIdentitySql = actorCtx.actorIdentityId
        ? bindTransactionValue(String(actorCtx.actorIdentityId))
        : 'NULL';
      const actorEmployeeSql = actorCtx.actorEmployeeId
        ? bindTransactionValue(String(actorCtx.actorEmployeeId))
        : 'NULL';
      const actingRole = actorCtx.actingRole || actor.role || null;
      const actingRoleSql = actingRole
        ? bindTransactionValue(String(actingRole).slice(0, 32))
        : 'NULL';
      const createdAtSql = bindTransactionValue(now);
      await client.query(
        `INSERT INTO financial_transactions (
          id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after,
          category, related_doc_type, related_doc_id, related_doc_number, related_entity_id, related_entity_name, description, notes,
          created_by_user_id, created_by, actor_identity_id, actor_employee_id, acting_role, created_at
        ) VALUES ($1,$2,$3,'customer_payment',$4,$5,$6,$7,'سداد قسط مجدول','installment_schedule',$8,$9,$10,$11,$12,$13,$14,$15,${actorIdentitySql},${actorEmployeeSql},${actingRoleSql},${createdAtSql})`,
        transactionParams
      );

      const finalRow = await client.query(`SELECT * FROM installments WHERE id = $1`, [scheduleId]);
      return {
        schedule: mapScheduleRow(finalRow.rows[0], true),
        receipt: paymentEntry,
      };
    });
  }

  let output = null;
  await withJsonTransaction((db) => {
    const sched = (db.installments || []).find((s) => s.id === scheduleId);
    if (!sched) throw new AppError(404, 'جدول السداد غير موجود.', 'NOT_FOUND');
    const items = Array.isArray(sched.items) ? [...sched.items] : [];
    const targetIdx = items.findIndex((it) => it.id === itemId);
    if (targetIdx === -1) throw new AppError(404, 'الدفعة غير موجودة.', 'INSTALLMENT_ITEM_NOT_FOUND');

    const target = enrichItemStatus(items[targetIdx], dateStr);
    const itemRem = round2(target.amount - target.paidAmount);
    if (itemRem <= 0.005) throw new AppError(400, 'هذه الدفعة مسددة بالكامل بالفعل.', 'ALREADY_PAID');
    if (amt > itemRem + 0.005) {
      throw new AppError(
        400,
        `المبلغ المدخل (${amt.toFixed(2)}) أكبر من المتبقي على هذه الدفعة (${itemRem.toFixed(2)}).`,
        'AMOUNT_EXCEEDS_REMAINING'
      );
    }

    let resolvedCb = null;
    if (isRep) {
      const rep = (db.representatives || []).find((r) => r.userId === actor.id);
      if (!rep) throw new AppError(403, 'حساب المندوب غير مرتبط بملف مندوب.', 'REP_NOT_FOUND');
      const repCb = ensureRepCustodyCashboxJson(db, rep.id);
      if (cashboxId && cashboxId !== repCb.id) {
        throw new AppError(403, 'المندوب يمكنه التحصيل داخل خزينته الشخصية فقط.', 'FORBIDDEN_CASHBOX');
      }
      resolvedCb = repCb;
    } else {
      const chosenId = String(cashboxId || '').trim();
      resolvedCb = (db.cashboxes || []).find((c) => c.id === chosenId);
    }
    if (!resolvedCb) throw new AppError(404, 'الخزينة غير موجودة.', 'CASHBOX_NOT_FOUND');

    const txId = generateServerId('FT');
    const txNumber = `RCP-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;
    const paymentEntry = {
      transactionId: txId,
      transactionNumber: txNumber,
      amount: amt,
      date: dateStr,
      createdAt: now,
      paymentMethod: methodLabel,
      cashboxId: resolvedCb.id,
      cashboxName: resolvedCb.name,
      recordedByUserId: actor.id,
      recordedByName: actor.fullName || actor.username || '',
      recordedByRole: actor.role,
      notes: String(notes || '').trim(),
    };

    const nextPaid = round2(target.paidAmount + amt);
    const updatedItem = enrichItemStatus(
      {
        ...target,
        paidAmount: nextPaid,
        paidDate: nextPaid >= target.amount - 0.005 ? dateStr : target.paidDate,
        payments: [...(target.payments || []), paymentEntry],
      },
      dateStr
    );
    items[targetIdx] = updatedItem;

    sched.items = items;
    sched.paidAmount = round2(items.reduce((acc, it) => acc + Number(it.paidAmount || 0), 0));
    sched.remainingAmount = round2(Math.max(0, Number(sched.totalAmount || 0) - sched.paidAmount));
    sched.status = sched.remainingAmount <= 0.005 ? 'completed' : 'active';
    sched.auditLog = [
      ...(Array.isArray(sched.auditLog) ? sched.auditLog : []),
      {
        id: generateServerId('AUD'),
        action: 'payment_recorded',
        at: now,
        byUserId: actor.id,
        byName: actor.fullName || actor.username || '',
        itemId,
        installmentNumber: updatedItem.installmentNumber,
        amount: amt,
        transactionNumber: txNumber,
        cashboxName: resolvedCb.name,
      },
    ];
    sched.updatedAt = now;

    resolvedCb.currentBalance = round2(Number(resolvedCb.currentBalance || 0) + amt);
    const cust = (db.customers || []).find((c) => c.id === sched.customerId);
    if (cust) cust.currentBalance = round2(Number(cust.currentBalance || 0) - amt);

    const actorCtxJson = resolveActorIdentityJsonTx(db, actor);
    if (!Array.isArray(db.financialTransactions)) db.financialTransactions = [];
    db.financialTransactions.unshift({
      id: txId,
      transactionNumber: txNumber,
      date: dateStr,
      type: 'customer_payment',
      cashboxId: resolvedCb.id,
      cashboxName: resolvedCb.name,
      balanceAfter: resolvedCb.currentBalance,
      amount: amt,
      category: 'سداد قسط مجدول',
      relatedDocType: 'installment_schedule',
      relatedDocId: scheduleId,
      relatedDocNumber: sched.scheduleNumber,
      partyId: sched.customerId,
      partyName: sched.customerName,
      description: `سداد دفعة رقم ${updatedItem.installmentNumber} من جدول ${sched.scheduleNumber} (${methodLabel})`,
      notes: String(notes || '').trim(),
      createdByUserId: actor.id,
      createdBy: actor.fullName || actor.username || '',
      actorIdentityId: actorCtxJson.actorIdentityId,
      actorEmployeeId: actorCtxJson.actorEmployeeId,
      actingRole: actorCtxJson.actingRole,
      createdAt: now,
    });

    output = {
      schedule: mapScheduleRow(sched, false),
      receipt: paymentEntry,
    };
  });
  return output;
}
