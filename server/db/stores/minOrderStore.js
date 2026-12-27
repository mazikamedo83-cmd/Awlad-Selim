import { getPool, withTransaction } from '../postgres.js';
import { readJsonDatabase, withJsonTransaction } from '../jsonLedger.js';
import { generateServerId } from '../../utils/crypto.js';
import { AppError, nowIso, round2, buildPgInPredicate } from '../../utils/errors.js';
import { isPgMode, isoTimestamp } from './mode.js';
import { recordAuditLog } from './authStore.js';

const GLOBAL_SETTINGS_ROW_ID = 'default';
const MAX_MIN_ORDER_AMOUNT = 100000000;

export const VALID_SCOPE_MODES = new Set(['all', 'selected_only', 'all_except_excluded']);

export function assertMinOrderManager(user) {
  if (!user) {
    throw new AppError(401, 'يجب تسجيل الدخول أولًا', 'UNAUTHORIZED');
  }
  const role = String(user.role || '').toLowerCase();
  if (role === 'customer' || role === 'representative') {
    throw new AppError(403, 'تعديل إعدادات الحد الأدنى للطلبات مخصص للأدمن أو أصحاب صلاحية إعدادات النظام فقط', 'FORBIDDEN');
  }
  if (role === 'admin') return;
  if (user.permissions && user.permissions.canManageSettings === true) return;
  throw new AppError(403, 'تعديل إعدادات الحد الأدنى للطلبات مخصص للأدمن أو أصحاب صلاحية إعدادات النظام فقط', 'FORBIDDEN');
}

export function normalizeMinOrderAmount(raw, fieldLabel = 'قيمة الحد الأدنى') {
  if (raw === undefined || raw === null || raw === '') {
    throw new AppError(400, `${fieldLabel} مطلوبة`, 'INVALID_MIN_ORDER_AMOUNT');
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > MAX_MIN_ORDER_AMOUNT) {
    throw new AppError(
      400,
      `${fieldLabel} يجب أن تكون رقمًا صحيحًا غير سالب (0 أو أكثر)`,
      'INVALID_MIN_ORDER_AMOUNT'
    );
  }
  return round2(num);
}

export function normalizeScopeMode(raw) {
  const mode = String(raw || '').trim();
  if (!VALID_SCOPE_MODES.has(mode)) {
    throw new AppError(
      400,
      'طريقة تحديد العملاء غير صالحة. القيم المسموحة: جميع العملاء، عملاء محددون، أو جميع العملاء مع استثناء عملاء.',
      'INVALID_SCOPE_MODE'
    );
  }
  return mode;
}

/**
 * Pure policy resolution engine shared by PostgreSQL and JSON modes.
 */
export function resolvePolicyFromState({ isEnabled, scopeMode, defaultMinAmount, override }) {
  const enabled = isEnabled !== false;
  const mode = VALID_SCOPE_MODES.has(scopeMode) ? scopeMode : 'all';
  const defaultAmt = round2(Math.max(0, Number(defaultMinAmount ?? 0)));

  const rawCustom =
    override && override.minOrderAmount !== null && override.minOrderAmount !== undefined && override.minOrderAmount !== ''
      ? Number(override.minOrderAmount)
      : null;
  const hasCustom = rawCustom !== null && Number.isFinite(rawCustom) && rawCustom >= 0;
  const customAmt = hasCustom ? round2(rawCustom) : null;
  const isExempt = Boolean(override?.isExempt);
  const isTargeted = Boolean(override?.isTargeted);

  if (!enabled) {
    return {
      isEnabled: false,
      scopeMode: mode,
      applies: false,
      isExempt,
      isTargeted,
      effectiveMinAmount: 0,
      defaultMinAmount: defaultAmt,
      customMinAmount: customAmt,
      source: 'disabled',
      reason: 'system_disabled',
    };
  }

  if (isExempt) {
    return {
      isEnabled: true,
      scopeMode: mode,
      applies: false,
      isExempt: true,
      isTargeted,
      effectiveMinAmount: 0,
      defaultMinAmount: defaultAmt,
      customMinAmount: customAmt,
      source: 'customer_exempt',
      reason: 'customer_exempt',
    };
  }

  if (mode === 'selected_only') {
    if (!isTargeted && !hasCustom) {
      return {
        isEnabled: true,
        scopeMode: mode,
        applies: false,
        isExempt: false,
        isTargeted: false,
        effectiveMinAmount: 0,
        defaultMinAmount: defaultAmt,
        customMinAmount: null,
        source: 'not_targeted',
        reason: 'not_in_selected_scope',
      };
    }
    return {
      isEnabled: true,
      scopeMode: mode,
      applies: true,
      isExempt: false,
      isTargeted: true,
      effectiveMinAmount: hasCustom ? customAmt : defaultAmt,
      defaultMinAmount: defaultAmt,
      customMinAmount: customAmt,
      source: hasCustom ? 'customer_override' : 'global_default',
      reason: hasCustom ? 'applied_custom' : 'applied_global',
    };
  }

  // 'all' or 'all_except_excluded' (exempt already returned above)
  return {
    isEnabled: true,
    scopeMode: mode,
    applies: true,
    isExempt: false,
    isTargeted,
    effectiveMinAmount: hasCustom ? customAmt : defaultAmt,
    defaultMinAmount: defaultAmt,
    customMinAmount: customAmt,
    source: hasCustom ? 'customer_override' : 'global_default',
    reason: hasCustom ? 'applied_custom' : 'applied_global',
  };
}

export function evaluateMinOrderCheck(orderTotal, minInfo) {
  const currentTotal = round2(Math.max(0, Number(orderTotal || 0)));
  const isEnabled = minInfo?.isEnabled !== false;
  const scopeMode = VALID_SCOPE_MODES.has(minInfo?.scopeMode) ? minInfo.scopeMode : 'all';
  const applies = minInfo?.applies !== false && isEnabled;

  if (!applies) {
    return {
      allowed: true,
      applies: false,
      isEnabled,
      scopeMode,
      isExempt: Boolean(minInfo?.isExempt),
      isTargeted: Boolean(minInfo?.isTargeted),
      reason: minInfo?.reason || (isEnabled ? 'customer_exempt' : 'system_disabled'),
      minOrderAmount: 0,
      defaultMinOrderAmount: round2(Math.max(0, Number(minInfo?.defaultMinAmount ?? 0))),
      customMinOrderAmount:
        minInfo?.customMinAmount !== null && minInfo?.customMinAmount !== undefined
          ? round2(Math.max(0, Number(minInfo.customMinAmount)))
          : null,
      source: minInfo?.source || (isEnabled ? 'customer_exempt' : 'disabled'),
      currentOrderTotal: currentTotal,
      remainingAmount: 0,
      currency: 'ج.م',
      messageAr: '',
    };
  }

  const minAmount = round2(Math.max(0, Number(minInfo?.effectiveMinAmount ?? 0)));
  const allowed = currentTotal + 1e-9 >= minAmount;
  const remainingAmount = allowed ? 0 : round2(Math.max(0, minAmount - currentTotal));
  return {
    allowed,
    applies: true,
    isEnabled: true,
    scopeMode,
    isExempt: false,
    isTargeted: Boolean(minInfo?.isTargeted),
    reason: minInfo?.reason || (minInfo?.source === 'customer_override' ? 'applied_custom' : 'applied_global'),
    minOrderAmount: minAmount,
    defaultMinOrderAmount: round2(Math.max(0, Number(minInfo?.defaultMinAmount ?? minAmount))),
    customMinOrderAmount:
      minInfo?.customMinAmount !== null && minInfo?.customMinAmount !== undefined
        ? round2(Math.max(0, Number(minInfo.customMinAmount)))
        : null,
    source: minInfo?.source === 'customer_override' ? 'customer_override' : 'global_default',
    currentOrderTotal: currentTotal,
    remainingAmount,
    currency: 'ج.م',
    messageAr: allowed
      ? ''
      : `الحد الأدنى للطلب هو ${minAmount} جنيه، وقيمة طلبك الحالية ${currentTotal} جنيه، والمتبقي لإتمام الطلب ${remainingAmount} جنيه.`,
  };
}

function ensureJsonMinOrderState(db) {
  if (!db.storeOrderSettings || typeof db.storeOrderSettings !== 'object') {
    db.storeOrderSettings = {
      id: GLOBAL_SETTINGS_ROW_ID,
      defaultMinOrderAmount: 0,
      isEnabled: true,
      scopeMode: 'selected_only',
      updatedByUserId: null,
      updatedByName: 'system',
      updatedAt: nowIso(),
    };
  } else {
    // Legacy global thresholds are retired. Individual customer overrides remain untouched.
    db.storeOrderSettings.defaultMinOrderAmount = 0;
    db.storeOrderSettings.isEnabled = true;
    db.storeOrderSettings.scopeMode = 'selected_only';
  }
  if (!Array.isArray(db.customerMinOrderOverrides)) {
    db.customerMinOrderOverrides = [];
  }
  if (!Array.isArray(db.minOrderAuditLogs)) {
    db.minOrderAuditLogs = [];
  }
}

export async function resolveEffectiveMinOrderPgTx(client, customerId, { lock = false } = {}) {
  const lockSql = lock ? ' FOR SHARE' : '';
  const globalRes = await client.query(
    `SELECT default_min_order_amount, is_enabled, scope_mode FROM store_order_settings WHERE id = $1 LIMIT 1${lockSql}`,
    [GLOBAL_SETTINGS_ROW_ID]
  );
  if (!globalRes.rows[0]) {
    throw new AppError(
      500,
      'إعدادات الحد الأدنى للطلبات غير مهيأة في قاعدة البيانات. يرجى تشغيل الترحيلات أولًا.',
      'MIN_ORDER_SETTINGS_MISSING'
    );
  }
  const gRow = globalRes.rows[0];
  const defaultMinAmount = round2(Number(gRow.default_min_order_amount));
  const isEnabled = gRow.is_enabled !== false;
  const scopeMode = VALID_SCOPE_MODES.has(gRow.scope_mode) ? gRow.scope_mode : 'all';

  let override = null;
  if (customerId) {
    const ovRes = await client.query(
      `SELECT min_order_amount, is_exempt, is_targeted
       FROM customer_min_order_overrides
       WHERE customer_id = $1 LIMIT 1${lockSql}`,
      [String(customerId)]
    );
    if (ovRes.rows[0]) {
      const r = ovRes.rows[0];
      override = {
        minOrderAmount: r.min_order_amount !== null && r.min_order_amount !== undefined ? round2(Number(r.min_order_amount)) : null,
        isExempt: Boolean(r.is_exempt),
        isTargeted: Boolean(r.is_targeted),
      };
    }
  }

  return resolvePolicyFromState({
    isEnabled,
    scopeMode,
    defaultMinAmount,
    override,
  });
}

export function resolveEffectiveMinOrderJsonTx(db, customerId) {
  ensureJsonMinOrderState(db);
  const g = db.storeOrderSettings;
  const ov = customerId
    ? db.customerMinOrderOverrides.find((item) => item.customerId === String(customerId))
    : null;
  return resolvePolicyFromState({
    isEnabled: g.isEnabled !== false,
    scopeMode: g.scopeMode || 'all',
    defaultMinAmount: Number(g.defaultMinOrderAmount ?? 0),
    override: ov
      ? {
          minOrderAmount:
            ov.minOrderAmount !== null && ov.minOrderAmount !== undefined ? round2(Number(ov.minOrderAmount)) : null,
          isExempt: Boolean(ov.isExempt),
          isTargeted: Boolean(ov.isTargeted),
        }
      : null,
  });
}

export async function assertCustomerOrderMeetsMinimumPgTx(client, customerId, orderTotal, { requesterType = 'customer' } = {}) {
  if (requesterType !== 'customer') return null;
  const minInfo = await resolveEffectiveMinOrderPgTx(client, customerId, { lock: true });
  const check = evaluateMinOrderCheck(orderTotal, minInfo);
  if (!check.allowed) {
    throw new AppError(400, check.messageAr, 'MIN_ORDER_NOT_MET', check);
  }
  return check;
}

export function assertCustomerOrderMeetsMinimumJsonTx(db, customerId, orderTotal, { requesterType = 'customer' } = {}) {
  if (requesterType !== 'customer') return null;
  const minInfo = resolveEffectiveMinOrderJsonTx(db, customerId);
  const check = evaluateMinOrderCheck(orderTotal, minInfo);
  if (!check.allowed) {
    throw new AppError(400, check.messageAr, 'MIN_ORDER_NOT_MET', check);
  }
  return check;
}

export async function getEffectiveMinOrderForCustomer(customerId) {
  if (await isPgMode()) {
    const pool = getPool();
    const info = await resolveEffectiveMinOrderPgTx(pool, customerId, { lock: false });
    return { ...info, currency: 'ج.م' };
  }
  const db = await readJsonDatabase();
  const info = resolveEffectiveMinOrderJsonTx(db, customerId);
  return { ...info, currency: 'ج.م' };
}

export async function getMinOrderAdminSettings() {
  if (await isPgMode()) {
    const pool = getPool();
    const [globalRes, ovRes, custRes, auditRes] = await Promise.all([
      pool.query(`SELECT * FROM store_order_settings WHERE id = $1 LIMIT 1`, [GLOBAL_SETTINGS_ROW_ID]),
      pool.query(
        `SELECT o.*, c.name AS customer_name, c.code AS customer_code, c.phone AS customer_phone, c.customer_group
         FROM customer_min_order_overrides o
         LEFT JOIN customers c ON c.id = o.customer_id
         ORDER BY o.updated_at DESC`
      ),
      pool.query(
        `SELECT id, code, name, phone, shop_name, customer_group, status
         FROM customers
         ORDER BY name ASC`
      ),
      pool.query(
        `SELECT * FROM min_order_audit_logs
         ORDER BY changed_at DESC
         LIMIT 100`
      ),
    ]);

    const globalRow = globalRes.rows[0];
    if (!globalRow) {
      throw new AppError(
        500,
        'إعدادات الحد الأدنى للطلبات غير مهيأة في قاعدة البيانات.',
        'MIN_ORDER_SETTINGS_MISSING'
      );
    }
    const defaultMinOrderAmount = round2(Number(globalRow.default_min_order_amount));
    const isEnabled = globalRow.is_enabled !== false;
    const scopeMode = VALID_SCOPE_MODES.has(globalRow.scope_mode) ? globalRow.scope_mode : 'all';

    const overrideByCustomerId = new Map();
    const overrides = ovRes.rows.map((r) => {
      const mapped = {
        id: r.id,
        customerId: r.customer_id,
        customerName: r.customer_name || '',
        customerCode: r.customer_code || '',
        customerPhone: r.customer_phone || '',
        customerGroup: r.customer_group || '',
        minOrderAmount:
          r.min_order_amount !== null && r.min_order_amount !== undefined ? round2(Number(r.min_order_amount)) : null,
        isExempt: Boolean(r.is_exempt),
        isTargeted: Boolean(r.is_targeted),
        notes: r.notes || '',
        updatedByUserId: r.updated_by_user_id || null,
        updatedByName: r.updated_by_name || '',
        createdAt: isoTimestamp(r.created_at),
        updatedAt: isoTimestamp(r.updated_at),
      };
      overrideByCustomerId.set(r.customer_id, mapped);
      return mapped;
    });

    const customers = custRes.rows.map((c) => {
      const ov = overrideByCustomerId.get(c.id) || null;
      const resolved = resolvePolicyFromState({
        isEnabled,
        scopeMode,
        defaultMinAmount: defaultMinOrderAmount,
        override: ov,
      });
      return {
        id: c.id,
        code: c.code || '',
        name: c.name || '',
        phone: c.phone || '',
        shopName: c.shop_name || '',
        customerGroup: c.customer_group || '',
        status: c.status || 'active',
        customMinOrderAmount: resolved.customMinAmount,
        isExempt: resolved.isExempt,
        isTargeted: resolved.isTargeted,
        applies: resolved.applies,
        reason: resolved.reason,
        overrideNotes: ov ? ov.notes : '',
        effectiveMinOrderAmount: resolved.effectiveMinAmount,
        source: resolved.source,
        updatedAt: ov ? ov.updatedAt : null,
      };
    });

    const auditLogs = auditRes.rows.map((a) => ({
      id: a.id,
      scope: a.scope,
      customerId: a.customer_id || null,
      customerName: a.customer_name || '',
      action: a.action,
      oldAmount: a.old_amount !== null && a.old_amount !== undefined ? round2(Number(a.old_amount)) : null,
      newAmount: a.new_amount !== null && a.new_amount !== undefined ? round2(Number(a.new_amount)) : null,
      changedByUserId: a.changed_by_user_id || null,
      changedByName: a.changed_by_name || '',
      changedAt: isoTimestamp(a.changed_at),
    }));

    return {
      defaultMinOrderAmount,
      isEnabled,
      scopeMode,
      updatedByName: globalRow.updated_by_name || '',
      updatedAt: isoTimestamp(globalRow.updated_at),
      currency: 'ج.م',
      overrides,
      customers,
      auditLogs,
    };
  }

  const db = await readJsonDatabase();
  ensureJsonMinOrderState(db);
  const defaultMinOrderAmount = round2(Number(db.storeOrderSettings.defaultMinOrderAmount));
  const isEnabled = db.storeOrderSettings.isEnabled !== false;
  const scopeMode = VALID_SCOPE_MODES.has(db.storeOrderSettings.scopeMode) ? db.storeOrderSettings.scopeMode : 'all';

  const overrideByCustomerId = new Map(
    db.customerMinOrderOverrides.map((o) => [o.customerId, o])
  );
  const custById = new Map((db.customers || []).map((c) => [c.id, c]));
  const overrides = db.customerMinOrderOverrides
    .map((o) => {
      const c = custById.get(o.customerId);
      return {
        ...o,
        minOrderAmount:
          o.minOrderAmount !== null && o.minOrderAmount !== undefined ? round2(Number(o.minOrderAmount)) : null,
        isExempt: Boolean(o.isExempt),
        isTargeted: Boolean(o.isTargeted),
        customerName: c?.name || '',
        customerCode: c?.code || '',
        customerPhone: c?.phone || '',
        customerGroup: c?.customerGroup || '',
      };
    })
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const customers = (db.customers || [])
    .map((c) => {
      const ov = overrideByCustomerId.get(c.id) || null;
      const resolved = resolvePolicyFromState({
        isEnabled,
        scopeMode,
        defaultMinAmount: defaultMinOrderAmount,
        override: ov
          ? {
              minOrderAmount:
                ov.minOrderAmount !== null && ov.minOrderAmount !== undefined ? round2(Number(ov.minOrderAmount)) : null,
              isExempt: Boolean(ov.isExempt),
              isTargeted: Boolean(ov.isTargeted),
            }
          : null,
      });
      return {
        id: c.id,
        code: c.code || '',
        name: c.name || '',
        phone: c.phone || '',
        shopName: c.shopName || '',
        customerGroup: c.customerGroup || '',
        status: c.status || 'active',
        customMinOrderAmount: resolved.customMinAmount,
        isExempt: resolved.isExempt,
        isTargeted: resolved.isTargeted,
        applies: resolved.applies,
        reason: resolved.reason,
        overrideNotes: ov ? ov.notes || '' : '',
        effectiveMinOrderAmount: resolved.effectiveMinAmount,
        source: resolved.source,
        updatedAt: ov ? ov.updatedAt : null,
      };
    })
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  const auditLogs = [...db.minOrderAuditLogs]
    .sort((a, b) => String(b.changedAt || '').localeCompare(String(a.changedAt || '')))
    .slice(0, 100);

  return {
    defaultMinOrderAmount,
    isEnabled,
    scopeMode,
    updatedByName: db.storeOrderSettings.updatedByName || '',
    updatedAt: db.storeOrderSettings.updatedAt || null,
    currency: 'ج.م',
    overrides,
    customers,
    auditLogs,
  };
}

/**
 * Updates global minimum order settings.
 * Supports both legacy signature `updateGlobalMinOrderAmount(amountNumber, actor)`
 * and object form `updateGlobalMinOrderAmount({ defaultMinOrderAmount, isEnabled, scopeMode }, actor)`.
 */
export async function updateGlobalMinOrderAmount(input, actor) {
  assertMinOrderManager(actor);
  const isObject = input !== null && typeof input === 'object' && !Array.isArray(input);
  const hasAmount = !isObject || input.defaultMinOrderAmount !== undefined || input.amount !== undefined;
  const hasEnabled = isObject && input.isEnabled !== undefined;
  const hasScopeMode = isObject && input.scopeMode !== undefined;

  const amount = hasAmount
    ? normalizeMinOrderAmount(isObject ? (input.defaultMinOrderAmount ?? input.amount) : input, 'الحد الأدنى العام للطلب')
    : undefined;
  const nextEnabledInput = hasEnabled ? Boolean(input.isEnabled) : undefined;
  const nextScopeModeInput = hasScopeMode ? normalizeScopeMode(input.scopeMode) : undefined;
  if (amount !== undefined && amount !== 0) {
    throw new AppError(400, 'تم إلغاء الحد العام؛ حدد قيمة مستقلة لكل عميل بدلًا منه.', 'GLOBAL_MIN_ORDER_DISABLED');
  }
  if (nextEnabledInput === false || (nextScopeModeInput !== undefined && nextScopeModeInput !== 'selected_only')) {
    throw new AppError(400, 'نظام الحد الأدنى يعمل للعملاء المحددين فقط ولا يمكن تحويله إلى حد عام.', 'CUSTOMER_ONLY_MIN_ORDER_POLICY');
  }
  const now = nowIso();

  let auditSummary = [];

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const prevRes = await client.query(
        `SELECT default_min_order_amount, is_enabled, scope_mode FROM store_order_settings WHERE id = $1 FOR UPDATE`,
        [GLOBAL_SETTINGS_ROW_ID]
      );
      const prevRow = prevRes.rows[0];
      const oldAmount = prevRow ? round2(Number(prevRow.default_min_order_amount)) : null;
      const oldEnabled = prevRow ? prevRow.is_enabled !== false : true;
      const oldScopeMode = prevRow && VALID_SCOPE_MODES.has(prevRow.scope_mode) ? prevRow.scope_mode : 'all';

      const finalAmount = 0;
      const finalEnabled = true;
      const finalScopeMode = 'selected_only';

      await client.query(
        `INSERT INTO store_order_settings (id, default_min_order_amount, is_enabled, scope_mode, updated_by_user_id, updated_by_name, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO UPDATE SET
           default_min_order_amount = EXCLUDED.default_min_order_amount,
           is_enabled = EXCLUDED.is_enabled,
           scope_mode = EXCLUDED.scope_mode,
           updated_by_user_id = EXCLUDED.updated_by_user_id,
           updated_by_name = EXCLUDED.updated_by_name,
           updated_at = EXCLUDED.updated_at`,
        [
          GLOBAL_SETTINGS_ROW_ID,
          finalAmount,
          finalEnabled,
          finalScopeMode,
          actor.id || null,
          actor.fullName || actor.username || '',
          now,
        ]
      );

      if (amount !== undefined) {
        await client.query(
          `INSERT INTO min_order_audit_logs (
            id, scope, customer_id, customer_name, action, old_amount, new_amount,
            changed_by_user_id, changed_by_name, changed_at
          ) VALUES ($1,'global',NULL,'','set_global',$2,$3,$4,$5,$6)`,
          [
            generateServerId('MOA'),
            oldAmount,
            finalAmount,
            actor.id || null,
            actor.fullName || actor.username || '',
            now,
          ]
        );
        auditSummary.push(`الحد العام: ${finalAmount} ج.م`);
      }

      if (nextEnabledInput !== undefined && nextEnabledInput !== oldEnabled) {
        await client.query(
          `INSERT INTO min_order_audit_logs (
            id, scope, customer_id, customer_name, action, old_amount, new_amount,
            changed_by_user_id, changed_by_name, changed_at
          ) VALUES ($1,'global',NULL,$2,'set_enabled',$3,$4,$5,$6,$7)`,
          [
            generateServerId('MOA'),
            finalEnabled ? 'تفعيل النظام' : 'تعطيل النظام',
            oldEnabled ? 1 : 0,
            finalEnabled ? 1 : 0,
            actor.id || null,
            actor.fullName || actor.username || '',
            now,
          ]
        );
        auditSummary.push(finalEnabled ? 'تفعيل النظام' : 'تعطيل النظام');
      }

      if (nextScopeModeInput !== undefined && nextScopeModeInput !== oldScopeMode) {
        const modeLabel =
          finalScopeMode === 'selected_only'
            ? 'عملاء محددون'
            : finalScopeMode === 'all_except_excluded'
            ? 'جميع العملاء مع استثناء عملاء'
            : 'جميع العملاء';
        await client.query(
          `INSERT INTO min_order_audit_logs (
            id, scope, customer_id, customer_name, action, old_amount, new_amount,
            changed_by_user_id, changed_by_name, changed_at
          ) VALUES ($1,'global',NULL,$2,'set_scope_mode',NULL,NULL,$3,$4,$5)`,
          [
            generateServerId('MOA'),
            modeLabel,
            actor.id || null,
            actor.fullName || actor.username || '',
            now,
          ]
        );
        auditSummary.push(`النطاق: ${modeLabel}`);
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      ensureJsonMinOrderState(db);
      const oldAmount = round2(Number(db.storeOrderSettings.defaultMinOrderAmount));
      const oldEnabled = db.storeOrderSettings.isEnabled !== false;
      const oldScopeMode = VALID_SCOPE_MODES.has(db.storeOrderSettings.scopeMode)
        ? db.storeOrderSettings.scopeMode
        : 'all';

      const finalAmount = 0;
      const finalEnabled = true;
      const finalScopeMode = 'selected_only';

      db.storeOrderSettings = {
        id: GLOBAL_SETTINGS_ROW_ID,
        defaultMinOrderAmount: finalAmount,
        isEnabled: finalEnabled,
        scopeMode: finalScopeMode,
        updatedByUserId: actor.id || null,
        updatedByName: actor.fullName || actor.username || '',
        updatedAt: now,
      };

      if (amount !== undefined) {
        db.minOrderAuditLogs.push({
          id: generateServerId('MOA'),
          scope: 'global',
          customerId: null,
          customerName: '',
          action: 'set_global',
          oldAmount,
          newAmount: finalAmount,
          changedByUserId: actor.id || null,
          changedByName: actor.fullName || actor.username || '',
          changedAt: now,
        });
        auditSummary.push(`الحد العام: ${finalAmount} ج.م`);
      }

      if (nextEnabledInput !== undefined && nextEnabledInput !== oldEnabled) {
        db.minOrderAuditLogs.push({
          id: generateServerId('MOA'),
          scope: 'global',
          customerId: null,
          customerName: finalEnabled ? 'تفعيل النظام' : 'تعطيل النظام',
          action: 'set_enabled',
          oldAmount: oldEnabled ? 1 : 0,
          newAmount: finalEnabled ? 1 : 0,
          changedByUserId: actor.id || null,
          changedByName: actor.fullName || actor.username || '',
          changedAt: now,
        });
        auditSummary.push(finalEnabled ? 'تفعيل النظام' : 'تعطيل النظام');
      }

      if (nextScopeModeInput !== undefined && nextScopeModeInput !== oldScopeMode) {
        const modeLabel =
          finalScopeMode === 'selected_only'
            ? 'عملاء محددون'
            : finalScopeMode === 'all_except_excluded'
            ? 'جميع العملاء مع استثناء عملاء'
            : 'جميع العملاء';
        db.minOrderAuditLogs.push({
          id: generateServerId('MOA'),
          scope: 'global',
          customerId: null,
          customerName: modeLabel,
          action: 'set_scope_mode',
          oldAmount: null,
          newAmount: null,
          changedByUserId: actor.id || null,
          changedByName: actor.fullName || actor.username || '',
          changedAt: now,
        });
        auditSummary.push(`النطاق: ${modeLabel}`);
      }
    });
  }

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName || actor.username || '',
    action: `تحديث إعدادات الحد الأدنى للطلب (${auditSummary.join(' · ') || 'بدون تغيير'})`,
    module: 'إعدادات المتجر',
    recordId: GLOBAL_SETTINGS_ROW_ID,
  });

  return getMinOrderAdminSettings();
}

export async function setCustomerMinOrderOverride(customerId, rawAmount, notes = '', actor, extraFlags = {}) {
  if (!extraFlags?.skipManagerCheck) {
    assertMinOrderManager(actor);
  }
  const cleanId = String(customerId || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف العميل مطلوب', 'INVALID_CUSTOMER_ID');
  const amount = normalizeMinOrderAmount(rawAmount, 'الحد الأدنى المخصص للعميل');
  const cleanNotes = String(notes || '').trim().slice(0, 300);
  const now = nowIso();

  let customerName = '';
  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const custRes = await client.query(`SELECT id, name FROM customers WHERE id = $1 LIMIT 1`, [cleanId]);
      if (!custRes.rows[0]) throw new AppError(404, 'ملف العميل غير موجود', 'CUSTOMER_NOT_FOUND');
      customerName = custRes.rows[0].name || '';

      const gRes = await client.query(`SELECT scope_mode FROM store_order_settings WHERE id = $1 LIMIT 1`, [GLOBAL_SETTINGS_ROW_ID]);
      const scopeMode = gRes.rows[0]?.scope_mode || 'all';

      const prevRes = await client.query(
        `SELECT min_order_amount, is_exempt, is_targeted FROM customer_min_order_overrides WHERE customer_id = $1 FOR UPDATE`,
        [cleanId]
      );
      const prevRow = prevRes.rows[0];
      const oldAmount =
        prevRow && prevRow.min_order_amount !== null && prevRow.min_order_amount !== undefined
          ? round2(Number(prevRow.min_order_amount))
          : null;
      const nextExempt = extraFlags.isExempt !== undefined ? Boolean(extraFlags.isExempt) : Boolean(prevRow?.is_exempt);
      const nextTargeted =
        extraFlags.isTargeted !== undefined
          ? Boolean(extraFlags.isTargeted)
          : scopeMode === 'selected_only' && !nextExempt
          ? true
          : Boolean(prevRow?.is_targeted);

      await client.query(
        `INSERT INTO customer_min_order_overrides (
          id, customer_id, min_order_amount, is_exempt, is_targeted, notes, updated_by_user_id, updated_by_name, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
        ON CONFLICT (customer_id) DO UPDATE SET
          min_order_amount = EXCLUDED.min_order_amount,
          is_exempt = EXCLUDED.is_exempt,
          is_targeted = EXCLUDED.is_targeted,
          notes = EXCLUDED.notes,
          updated_by_user_id = EXCLUDED.updated_by_user_id,
          updated_by_name = EXCLUDED.updated_by_name,
          updated_at = EXCLUDED.updated_at`,
        [
          generateServerId('CMO'),
          cleanId,
          amount,
          nextExempt,
          nextTargeted,
          cleanNotes,
          actor.id || null,
          actor.fullName || actor.username || '',
          now,
        ]
      );

      await client.query(
        `INSERT INTO min_order_audit_logs (
          id, scope, customer_id, customer_name, action, old_amount, new_amount,
          changed_by_user_id, changed_by_name, changed_at
        ) VALUES ($1,'customer_override',$2,$3,'set_override',$4,$5,$6,$7,$8)`,
        [
          generateServerId('MOA'),
          cleanId,
          customerName,
          oldAmount,
          amount,
          actor.id || null,
          actor.fullName || actor.username || '',
          now,
        ]
      );
    });
  } else {
    await withJsonTransaction(async (db) => {
      ensureJsonMinOrderState(db);
      const cust = (db.customers || []).find((c) => c.id === cleanId);
      if (!cust) throw new AppError(404, 'ملف العميل غير موجود', 'CUSTOMER_NOT_FOUND');
      customerName = cust.name || '';
      const scopeMode = db.storeOrderSettings.scopeMode || 'all';
      const existing = db.customerMinOrderOverrides.find((o) => o.customerId === cleanId);
      const oldAmount =
        existing && existing.minOrderAmount !== null && existing.minOrderAmount !== undefined
          ? round2(Number(existing.minOrderAmount))
          : null;
      const nextExempt = extraFlags.isExempt !== undefined ? Boolean(extraFlags.isExempt) : Boolean(existing?.isExempt);
      const nextTargeted =
        extraFlags.isTargeted !== undefined
          ? Boolean(extraFlags.isTargeted)
          : scopeMode === 'selected_only' && !nextExempt
          ? true
          : Boolean(existing?.isTargeted);

      if (existing) {
        existing.minOrderAmount = amount;
        existing.isExempt = nextExempt;
        existing.isTargeted = nextTargeted;
        existing.notes = cleanNotes;
        existing.updatedByUserId = actor.id || null;
        existing.updatedByName = actor.fullName || actor.username || '';
        existing.updatedAt = now;
      } else {
        db.customerMinOrderOverrides.push({
          id: generateServerId('CMO'),
          customerId: cleanId,
          minOrderAmount: amount,
          isExempt: nextExempt,
          isTargeted: nextTargeted,
          notes: cleanNotes,
          updatedByUserId: actor.id || null,
          updatedByName: actor.fullName || actor.username || '',
          createdAt: now,
          updatedAt: now,
        });
      }
      db.minOrderAuditLogs.push({
        id: generateServerId('MOA'),
        scope: 'customer_override',
        customerId: cleanId,
        customerName,
        action: 'set_override',
        oldAmount,
        newAmount: amount,
        changedByUserId: actor.id || null,
        changedByName: actor.fullName || actor.username || '',
        changedAt: now,
      });
    });
  }

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName || actor.username || '',
    action: `تحديد حد أدنى مخصص للعميل (${customerName}): ${amount} ج.م`,
    module: 'إعدادات المتجر',
    recordId: cleanId,
  });

  return getMinOrderAdminSettings();
}

export async function setCustomerMinOrderFlags(customerId, { isExempt, isTargeted, notes } = {}, actor) {
  assertMinOrderManager(actor);
  const cleanId = String(customerId || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف العميل مطلوب', 'INVALID_CUSTOMER_ID');
  if (isExempt === undefined && isTargeted === undefined) {
    throw new AppError(400, 'يرجى تحديد حالة التفعيل أو الاستثناء المطلوب تعديلها', 'INVALID_FLAGS');
  }
  const hasNotes = notes !== undefined;
  const cleanNotes = hasNotes ? String(notes || '').trim().slice(0, 300) : null;
  const now = nowIso();
  let customerName = '';

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const custRes = await client.query(`SELECT id, name FROM customers WHERE id = $1 LIMIT 1`, [cleanId]);
      if (!custRes.rows[0]) throw new AppError(404, 'ملف العميل غير موجود', 'CUSTOMER_NOT_FOUND');
      customerName = custRes.rows[0].name || '';

      const prevRes = await client.query(
        `SELECT min_order_amount, is_exempt, is_targeted, notes FROM customer_min_order_overrides WHERE customer_id = $1 FOR UPDATE`,
        [cleanId]
      );
      const prevRow = prevRes.rows[0];
      const existingAmt =
        prevRow && prevRow.min_order_amount !== null && prevRow.min_order_amount !== undefined
          ? round2(Number(prevRow.min_order_amount))
          : null;
      const nextExempt = isExempt !== undefined ? Boolean(isExempt) : Boolean(prevRow?.is_exempt);
      const nextTargeted = isTargeted !== undefined ? Boolean(isTargeted) : Boolean(prevRow?.is_targeted);
      const finalNotes = hasNotes ? cleanNotes : (prevRow?.notes || '');

      await client.query(
        `INSERT INTO customer_min_order_overrides (
          id, customer_id, min_order_amount, is_exempt, is_targeted, notes, updated_by_user_id, updated_by_name, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
        ON CONFLICT (customer_id) DO UPDATE SET
          is_exempt = EXCLUDED.is_exempt,
          is_targeted = EXCLUDED.is_targeted,
          notes = EXCLUDED.notes,
          updated_by_user_id = EXCLUDED.updated_by_user_id,
          updated_by_name = EXCLUDED.updated_by_name,
          updated_at = EXCLUDED.updated_at`,
        [
          generateServerId('CMO'),
          cleanId,
          existingAmt,
          nextExempt,
          nextTargeted,
          finalNotes,
          actor.id || null,
          actor.fullName || actor.username || '',
          now,
        ]
      );

      if (isExempt !== undefined) {
        await client.query(
          `INSERT INTO min_order_audit_logs (
            id, scope, customer_id, customer_name, action, old_amount, new_amount,
            changed_by_user_id, changed_by_name, changed_at
          ) VALUES ($1,'customer_override',$2,$3,'set_exempt',$4,$5,$6,$7,$8)`,
          [
            generateServerId('MOA'),
            cleanId,
            customerName,
            prevRow?.is_exempt ? 1 : 0,
            nextExempt ? 1 : 0,
            actor.id || null,
            actor.fullName || actor.username || '',
            now,
          ]
        );
      }

      if (isTargeted !== undefined) {
        await client.query(
          `INSERT INTO min_order_audit_logs (
            id, scope, customer_id, customer_name, action, old_amount, new_amount,
            changed_by_user_id, changed_by_name, changed_at
          ) VALUES ($1,'customer_override',$2,$3,'set_targeted',$4,$5,$6,$7,$8)`,
          [
            generateServerId('MOA'),
            cleanId,
            customerName,
            prevRow?.is_targeted ? 1 : 0,
            nextTargeted ? 1 : 0,
            actor.id || null,
            actor.fullName || actor.username || '',
            now,
          ]
        );
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      ensureJsonMinOrderState(db);
      const cust = (db.customers || []).find((c) => c.id === cleanId);
      if (!cust) throw new AppError(404, 'ملف العميل غير موجود', 'CUSTOMER_NOT_FOUND');
      customerName = cust.name || '';
      let existing = db.customerMinOrderOverrides.find((o) => o.customerId === cleanId);
      const oldExempt = Boolean(existing?.isExempt);
      const oldTargeted = Boolean(existing?.isTargeted);
      const nextExempt = isExempt !== undefined ? Boolean(isExempt) : oldExempt;
      const nextTargeted = isTargeted !== undefined ? Boolean(isTargeted) : oldTargeted;

      if (existing) {
        existing.isExempt = nextExempt;
        existing.isTargeted = nextTargeted;
        if (hasNotes) existing.notes = cleanNotes;
        existing.updatedByUserId = actor.id || null;
        existing.updatedByName = actor.fullName || actor.username || '';
        existing.updatedAt = now;
      } else {
        existing = {
          id: generateServerId('CMO'),
          customerId: cleanId,
          minOrderAmount: null,
          isExempt: nextExempt,
          isTargeted: nextTargeted,
          notes: hasNotes ? cleanNotes : '',
          updatedByUserId: actor.id || null,
          updatedByName: actor.fullName || actor.username || '',
          createdAt: now,
          updatedAt: now,
        };
        db.customerMinOrderOverrides.push(existing);
      }

      if (isExempt !== undefined) {
        db.minOrderAuditLogs.push({
          id: generateServerId('MOA'),
          scope: 'customer_override',
          customerId: cleanId,
          customerName,
          action: 'set_exempt',
          oldAmount: oldExempt ? 1 : 0,
          newAmount: nextExempt ? 1 : 0,
          changedByUserId: actor.id || null,
          changedByName: actor.fullName || actor.username || '',
          changedAt: now,
        });
      }
      if (isTargeted !== undefined) {
        db.minOrderAuditLogs.push({
          id: generateServerId('MOA'),
          scope: 'customer_override',
          customerId: cleanId,
          customerName,
          action: 'set_targeted',
          oldAmount: oldTargeted ? 1 : 0,
          newAmount: nextTargeted ? 1 : 0,
          changedByUserId: actor.id || null,
          changedByName: actor.fullName || actor.username || '',
          changedAt: now,
        });
      }
    });
  }

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName || actor.username || '',
    action: `تحديث حالة الحد الأدنى للعميل (${customerName})`,
    module: 'إعدادات المتجر',
    recordId: cleanId,
  });

  return getMinOrderAdminSettings();
}

export async function bulkSetCustomerMinOrderOverrides(customerIds, rawAmount, notes = '', actor) {
  assertMinOrderManager(actor);
  const uniqueIds = Array.from(
    new Set((Array.isArray(customerIds) ? customerIds : []).map((id) => String(id || '').trim()).filter(Boolean))
  );
  if (uniqueIds.length === 0) {
    throw new AppError(400, 'يرجى تحديد عميل واحد على الأقل لتطبيق الحد المخصص', 'EMPTY_CUSTOMER_LIST');
  }
  if (uniqueIds.length > 500) {
    throw new AppError(400, 'لا يمكن تعديل أكثر من 500 عميل في عملية واحدة', 'BULK_LIMIT_EXCEEDED');
  }
  const amount = normalizeMinOrderAmount(rawAmount, 'الحد الأدنى المخصص للعملاء');
  const cleanNotes = String(notes || '').trim().slice(0, 300);
  const now = nowIso();

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const cParams = [];
      const cPred = buildPgInPredicate('id', uniqueIds, cParams);
      const custRes = await client.query(`SELECT id, name FROM customers WHERE ${cPred}`, cParams);
      const nameById = new Map(custRes.rows.map((r) => [r.id, r.name || '']));
      const missingIds = uniqueIds.filter((id) => !nameById.has(id));
      if (missingIds.length > 0) {
        throw new AppError(404, `بعض العملاء المحددين غير موجودين (${missingIds.slice(0, 3).join(', ')})`, 'CUSTOMER_NOT_FOUND');
      }

      const gRes = await client.query(`SELECT scope_mode FROM store_order_settings WHERE id = $1 LIMIT 1`, [GLOBAL_SETTINGS_ROW_ID]);
      const scopeMode = gRes.rows[0]?.scope_mode || 'all';

      const oParams = [];
      const oPred = buildPgInPredicate('customer_id', uniqueIds, oParams);
      const prevRes = await client.query(
        `SELECT customer_id, min_order_amount, is_exempt, is_targeted FROM customer_min_order_overrides WHERE ${oPred} FOR UPDATE`,
        oParams
      );
      const prevById = new Map(prevRes.rows.map((r) => [r.customer_id, r]));

      for (const cid of uniqueIds) {
        const prev = prevById.get(cid);
        const oldAmount =
          prev && prev.min_order_amount !== null && prev.min_order_amount !== undefined
            ? round2(Number(prev.min_order_amount))
            : null;
        const nextExempt = Boolean(prev?.is_exempt);
        const nextTargeted = scopeMode === 'selected_only' && !nextExempt ? true : Boolean(prev?.is_targeted);
        await client.query(
          `INSERT INTO customer_min_order_overrides (
            id, customer_id, min_order_amount, is_exempt, is_targeted, notes, updated_by_user_id, updated_by_name, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
          ON CONFLICT (customer_id) DO UPDATE SET
            min_order_amount = EXCLUDED.min_order_amount,
            is_exempt = EXCLUDED.is_exempt,
            is_targeted = EXCLUDED.is_targeted,
            notes = EXCLUDED.notes,
            updated_by_user_id = EXCLUDED.updated_by_user_id,
            updated_by_name = EXCLUDED.updated_by_name,
            updated_at = EXCLUDED.updated_at`,
          [
            generateServerId('CMO'),
            cid,
            amount,
            nextExempt,
            nextTargeted,
            cleanNotes,
            actor.id || null,
            actor.fullName || actor.username || '',
            now,
          ]
        );
        await client.query(
          `INSERT INTO min_order_audit_logs (
            id, scope, customer_id, customer_name, action, old_amount, new_amount,
            changed_by_user_id, changed_by_name, changed_at
          ) VALUES ($1,'bulk_override',$2,$3,'set_override',$4,$5,$6,$7,$8)`,
          [
            generateServerId('MOA'),
            cid,
            nameById.get(cid) || '',
            oldAmount,
            amount,
            actor.id || null,
            actor.fullName || actor.username || '',
            now,
          ]
        );
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      ensureJsonMinOrderState(db);
      const custById = new Map((db.customers || []).map((c) => [c.id, c]));
      const missingIds = uniqueIds.filter((id) => !custById.has(id));
      if (missingIds.length > 0) {
        throw new AppError(404, `بعض العملاء المحددين غير موجودين (${missingIds.slice(0, 3).join(', ')})`, 'CUSTOMER_NOT_FOUND');
      }
      const scopeMode = db.storeOrderSettings.scopeMode || 'all';
      for (const cid of uniqueIds) {
        const cust = custById.get(cid);
        const existing = db.customerMinOrderOverrides.find((o) => o.customerId === cid);
        const oldAmount =
          existing && existing.minOrderAmount !== null && existing.minOrderAmount !== undefined
            ? round2(Number(existing.minOrderAmount))
            : null;
        const nextExempt = Boolean(existing?.isExempt);
        const nextTargeted = scopeMode === 'selected_only' && !nextExempt ? true : Boolean(existing?.isTargeted);
        if (existing) {
          existing.minOrderAmount = amount;
          existing.isExempt = nextExempt;
          existing.isTargeted = nextTargeted;
          existing.notes = cleanNotes;
          existing.updatedByUserId = actor.id || null;
          existing.updatedByName = actor.fullName || actor.username || '';
          existing.updatedAt = now;
        } else {
          db.customerMinOrderOverrides.push({
            id: generateServerId('CMO'),
            customerId: cid,
            minOrderAmount: amount,
            isExempt: nextExempt,
            isTargeted: nextTargeted,
            notes: cleanNotes,
            updatedByUserId: actor.id || null,
            updatedByName: actor.fullName || actor.username || '',
            createdAt: now,
            updatedAt: now,
          });
        }
        db.minOrderAuditLogs.push({
          id: generateServerId('MOA'),
          scope: 'bulk_override',
          customerId: cid,
          customerName: cust?.name || '',
          action: 'set_override',
          oldAmount,
          newAmount: amount,
          changedByUserId: actor.id || null,
          changedByName: actor.fullName || actor.username || '',
          changedAt: now,
        });
      }
    });
  }

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName || actor.username || '',
    action: `تطبيق حد أدنى مخصص (${amount} ج.م) على ${uniqueIds.length} عملاء`,
    module: 'إعدادات المتجر',
    recordId: uniqueIds.slice(0, 5).join(','),
  });

  return { updatedCount: uniqueIds.length, ...(await getMinOrderAdminSettings()) };
}

export async function bulkSetCustomerMinOrderFlags(
  customerIds,
  { isExempt, isTargeted, clearOverride = false, notes } = {},
  actor
) {
  assertMinOrderManager(actor);
  const uniqueIds = Array.from(
    new Set((Array.isArray(customerIds) ? customerIds : []).map((id) => String(id || '').trim()).filter(Boolean))
  );
  if (uniqueIds.length === 0) {
    throw new AppError(400, 'يرجى تحديد عميل واحد على الأقل لتنفيذ الإجراء الجماعي', 'EMPTY_CUSTOMER_LIST');
  }
  if (uniqueIds.length > 500) {
    throw new AppError(400, 'لا يمكن تعديل أكثر من 500 عميل في عملية واحدة', 'BULK_LIMIT_EXCEEDED');
  }
  if (!clearOverride && isExempt === undefined && isTargeted === undefined) {
    throw new AppError(400, 'يرجى تحديد الإجراء الجماعي المطلوب', 'INVALID_FLAGS');
  }
  const hasNotes = notes !== undefined;
  const cleanNotes = hasNotes ? String(notes || '').trim().slice(0, 300) : null;
  const now = nowIso();

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const cParams = [];
      const cPred = buildPgInPredicate('id', uniqueIds, cParams);
      const custRes = await client.query(`SELECT id, name FROM customers WHERE ${cPred}`, cParams);
      const nameById = new Map(custRes.rows.map((r) => [r.id, r.name || '']));
      const missingIds = uniqueIds.filter((id) => !nameById.has(id));
      if (missingIds.length > 0) {
        throw new AppError(404, `بعض العملاء المحددين غير موجودين (${missingIds.slice(0, 3).join(', ')})`, 'CUSTOMER_NOT_FOUND');
      }

      if (clearOverride) {
        const dParams = [];
        const dPred = buildPgInPredicate('customer_id', uniqueIds, dParams);
        await client.query(`DELETE FROM customer_min_order_overrides WHERE ${dPred}`, dParams);
        for (const cid of uniqueIds) {
          await client.query(
            `INSERT INTO min_order_audit_logs (
              id, scope, customer_id, customer_name, action, old_amount, new_amount,
              changed_by_user_id, changed_by_name, changed_at
            ) VALUES ($1,'bulk_override',$2,$3,'bulk_clear',NULL,NULL,$4,$5,$6)`,
            [generateServerId('MOA'), cid, nameById.get(cid) || '', actor.id || null, actor.fullName || actor.username || '', now]
          );
        }
        return;
      }

      const oParams = [];
      const oPred = buildPgInPredicate('customer_id', uniqueIds, oParams);
      const prevRes = await client.query(
        `SELECT customer_id, min_order_amount, is_exempt, is_targeted, notes FROM customer_min_order_overrides WHERE ${oPred} FOR UPDATE`,
        oParams
      );
      const prevById = new Map(prevRes.rows.map((r) => [r.customer_id, r]));

      for (const cid of uniqueIds) {
        const prev = prevById.get(cid);
        const existingAmt =
          prev && prev.min_order_amount !== null && prev.min_order_amount !== undefined
            ? round2(Number(prev.min_order_amount))
            : null;
        const nextExempt = isExempt !== undefined ? Boolean(isExempt) : Boolean(prev?.is_exempt);
        const nextTargeted = isTargeted !== undefined ? Boolean(isTargeted) : Boolean(prev?.is_targeted);
        const finalNotes = hasNotes ? cleanNotes : (prev?.notes || '');

        await client.query(
          `INSERT INTO customer_min_order_overrides (
            id, customer_id, min_order_amount, is_exempt, is_targeted, notes, updated_by_user_id, updated_by_name, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
          ON CONFLICT (customer_id) DO UPDATE SET
            is_exempt = EXCLUDED.is_exempt,
            is_targeted = EXCLUDED.is_targeted,
            notes = EXCLUDED.notes,
            updated_by_user_id = EXCLUDED.updated_by_user_id,
            updated_by_name = EXCLUDED.updated_by_name,
            updated_at = EXCLUDED.updated_at`,
          [generateServerId('CMO'), cid, existingAmt, nextExempt, nextTargeted, finalNotes, actor.id || null, actor.fullName || actor.username || '', now]
        );

        const actionName = isExempt !== undefined ? 'bulk_exempt' : 'bulk_targeted';
        const valNum = isExempt !== undefined ? (nextExempt ? 1 : 0) : (nextTargeted ? 1 : 0);
        await client.query(
          `INSERT INTO min_order_audit_logs (
            id, scope, customer_id, customer_name, action, old_amount, new_amount,
            changed_by_user_id, changed_by_name, changed_at
          ) VALUES ($1,'bulk_override',$2,$3,$4,NULL,$5,$6,$7,$8)`,
          [
            generateServerId('MOA'),
            cid,
            nameById.get(cid) || '',
            actionName,
            valNum,
            actor.id || null,
            actor.fullName || actor.username || '',
            now,
          ]
        );
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      ensureJsonMinOrderState(db);
      const custById = new Map((db.customers || []).map((c) => [c.id, c]));
      const missingIds = uniqueIds.filter((id) => !custById.has(id));
      if (missingIds.length > 0) {
        throw new AppError(404, `بعض العملاء المحددين غير موجودين (${missingIds.slice(0, 3).join(', ')})`, 'CUSTOMER_NOT_FOUND');
      }

      if (clearOverride) {
        const idSet = new Set(uniqueIds);
        db.customerMinOrderOverrides = db.customerMinOrderOverrides.filter((o) => !idSet.has(o.customerId));
        for (const cid of uniqueIds) {
          db.minOrderAuditLogs.push({
            id: generateServerId('MOA'),
            scope: 'bulk_override',
            customerId: cid,
            customerName: custById.get(cid)?.name || '',
            action: 'bulk_clear',
            oldAmount: null,
            newAmount: null,
            changedByUserId: actor.id || null,
            changedByName: actor.fullName || actor.username || '',
            changedAt: now,
          });
        }
        return;
      }

      for (const cid of uniqueIds) {
        const cust = custById.get(cid);
        const existing = db.customerMinOrderOverrides.find((o) => o.customerId === cid);
        const nextExempt = isExempt !== undefined ? Boolean(isExempt) : Boolean(existing?.isExempt);
        const nextTargeted = isTargeted !== undefined ? Boolean(isTargeted) : Boolean(existing?.isTargeted);

        if (existing) {
          existing.isExempt = nextExempt;
          existing.isTargeted = nextTargeted;
          if (hasNotes) existing.notes = cleanNotes;
          existing.updatedByUserId = actor.id || null;
          existing.updatedByName = actor.fullName || actor.username || '';
          existing.updatedAt = now;
        } else {
          db.customerMinOrderOverrides.push({
            id: generateServerId('CMO'),
            customerId: cid,
            minOrderAmount: null,
            isExempt: nextExempt,
            isTargeted: nextTargeted,
            notes: hasNotes ? cleanNotes : '',
            updatedByUserId: actor.id || null,
            updatedByName: actor.fullName || actor.username || '',
            createdAt: now,
            updatedAt: now,
          });
        }
        db.minOrderAuditLogs.push({
          id: generateServerId('MOA'),
          scope: 'bulk_override',
          customerId: cid,
          customerName: cust?.name || '',
          action: isExempt !== undefined ? 'bulk_exempt' : 'bulk_targeted',
          oldAmount: null,
          newAmount: isExempt !== undefined ? (nextExempt ? 1 : 0) : (nextTargeted ? 1 : 0),
          changedByUserId: actor.id || null,
          changedByName: actor.fullName || actor.username || '',
          changedAt: now,
        });
      }
    });
  }

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName || actor.username || '',
    action: clearOverride
      ? `إعادة تعيين إعدادات الحد الأدنى لعدد ${uniqueIds.length} عملاء إلى الوضع العام`
      : `تحديث حالة الحد الأدنى جماعيًا لعدد ${uniqueIds.length} عملاء`,
    module: 'إعدادات المتجر',
    recordId: uniqueIds.slice(0, 5).join(','),
  });

  return { updatedCount: uniqueIds.length, ...(await getMinOrderAdminSettings()) };
}

export async function clearCustomerMinOrderOverride(customerId, actor) {
  assertMinOrderManager(actor);
  const cleanId = String(customerId || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف العميل مطلوب', 'INVALID_CUSTOMER_ID');
  const now = nowIso();
  let customerName = '';
  let removedRecord = false;

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const custRes = await client.query(`SELECT id, name FROM customers WHERE id = $1 LIMIT 1`, [cleanId]);
      customerName = custRes.rows[0]?.name || '';

      const prevRes = await client.query(
        `SELECT min_order_amount FROM customer_min_order_overrides WHERE customer_id = $1 FOR UPDATE`,
        [cleanId]
      );
      if (!prevRes.rows[0]) return;
      removedRecord = true;
      const removedAmount =
        prevRes.rows[0].min_order_amount !== null && prevRes.rows[0].min_order_amount !== undefined
          ? round2(Number(prevRes.rows[0].min_order_amount))
          : null;

      await client.query(`DELETE FROM customer_min_order_overrides WHERE customer_id = $1`, [cleanId]);
      await client.query(
        `INSERT INTO min_order_audit_logs (
          id, scope, customer_id, customer_name, action, old_amount, new_amount,
          changed_by_user_id, changed_by_name, changed_at
        ) VALUES ($1,'customer_override',$2,$3,'clear_override',$4,NULL,$5,$6,$7)`,
        [
          generateServerId('MOA'),
          cleanId,
          customerName,
          removedAmount,
          actor.id || null,
          actor.fullName || actor.username || '',
          now,
        ]
      );
    });
  } else {
    await withJsonTransaction(async (db) => {
      ensureJsonMinOrderState(db);
      const cust = (db.customers || []).find((c) => c.id === cleanId);
      customerName = cust?.name || '';
      const idx = db.customerMinOrderOverrides.findIndex((o) => o.customerId === cleanId);
      if (idx < 0) return;
      removedRecord = true;
      const rawOld = db.customerMinOrderOverrides[idx].minOrderAmount;
      const removedAmount = rawOld !== null && rawOld !== undefined ? round2(Number(rawOld)) : null;
      db.customerMinOrderOverrides.splice(idx, 1);
      db.minOrderAuditLogs.push({
        id: generateServerId('MOA'),
        scope: 'customer_override',
        customerId: cleanId,
        customerName,
        action: 'clear_override',
        oldAmount: removedAmount,
        newAmount: null,
        changedByUserId: actor.id || null,
        changedByName: actor.fullName || actor.username || '',
        changedAt: now,
      });
    });
  }

  if (removedRecord) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName || actor.username || '',
      action: `إلغاء إعدادات الحد الأدنى الخاصة بالعميل (${customerName || cleanId}) وإعادته للوضع العام`,
      module: 'إعدادات المتجر',
      recordId: cleanId,
    });
  }

  return getMinOrderAdminSettings();
}
