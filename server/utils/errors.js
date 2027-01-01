export class AppError extends Error {
  constructor(status, message, code = 'APP_ERROR', details = undefined) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function round3(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

export function todayIso() {
  return new Date().toISOString().split('T')[0];
}

export function nowIso() {
  return new Date().toISOString();
}

export function sanitizeUser(user) {
  if (!user) return null;
  const { passwordHash, password_hash, passwordAlgo, password_algo, ...safe } = user;
  return {
    id: safe.id,
    fullName: safe.fullName ?? safe.full_name ?? '',
    username: safe.username,
    phone: safe.phone || '',
    address: safe.address || '',
    notes: safe.notes || '',
    role: safe.role,
    jobTitle: safe.jobTitle ?? safe.job_title ?? '',
    department: safe.department || '',
    identityId: safe.identityId ?? safe.identity_id ?? undefined,
    employeeId: safe.employeeId ?? safe.employee_id ?? undefined,
    activeRole: safe.activeRole ?? safe.active_role ?? undefined,
    additionalRoles: Array.isArray(safe.additionalRoles ?? safe.additional_roles)
      ? (safe.additionalRoles ?? safe.additional_roles)
      : undefined,
    isActive: safe.isActive ?? safe.is_active ?? true,
    mustChangePassword: safe.mustChangePassword ?? safe.must_change_password ?? false,
    lastLogin: safe.lastLogin ?? safe.last_login ?? undefined,
    permissions: safe.permissions || {},
    shortcuts: Array.isArray(safe.shortcuts) ? safe.shortcuts : [],
    createdAt: safe.createdAt ?? safe.created_at ?? nowIso(),
  };
}

export function isRepVanWarehouse(wh) {
  if (!wh || typeof wh !== 'object') return false;
  const code = String(wh.code || '').trim().toUpperCase();
  const name = String(wh.name || '').trim();
  const location = String(wh.location || '').trim();
  const id = String(wh.id || '').trim().toUpperCase();
  if (code.startsWith('VAN-') || id.startsWith('WH-VAN')) return true;
  if (location.includes('سيارة مندوب') || name.startsWith('سيارة المندوب')) return true;
  return false;
}

export function computeProductSellableQty(product, warehouses = null) {
  const stockMap = (product && typeof product.stockPerWarehouse === 'object' && product.stockPerWarehouse) || {};
  if (Array.isArray(warehouses) && warehouses.length > 0) {
    const whMap = new Map(warehouses.map((w) => [w.id, w]));
    let sum = 0;
    for (const [whId, rawQty] of Object.entries(stockMap)) {
      const wh = whMap.get(whId);
      if (!wh) continue;
      if (String(wh.status || 'active') !== 'active') continue;
      if (isRepVanWarehouse(wh)) continue;
      sum += Number(rawQty || 0);
    }
    return round3(sum);
  }
  let fallbackSum = 0;
  for (const [whId, rawQty] of Object.entries(stockMap)) {
    const upperId = String(whId || '').toUpperCase();
    if (upperId.startsWith('VAN-') || upperId.startsWith('WH-VAN')) continue;
    fallbackSum += Number(rawQty || 0);
  }
  return round3(fallbackSum);
}

export function sanitizeProductForCustomer(product, allowPriceView = true, warehouses = null) {
  const sellableQty = computeProductSellableQty(product, warehouses);
  const minStock = Number(product.minStockLevel || 0);
  const isAvailable = sellableQty > minStock;
  return {
    id: product.id,
    code: product.code,
    barcode: product.barcode || '',
    name: product.name,
    category: product.category,
    categoryId: product.categoryId,
    groupId: product.groupId,
    groupName: product.groupName || '',
    brandId: product.brandId || undefined,
    brand: product.brand || undefined,
    shortDescription: product.shortDescription || undefined,
    baseUnit: product.baseUnit,
    units: Array.isArray(product.units)
      ? product.units.map((u) => ({
          id: u.id,
          name: u.name,
          conversionFactor: Number(u.conversionFactor || 1),
          sellingPrice: allowPriceView ? Number(u.sellingPrice || 0) : 0,
          ...(allowPriceView && u.wholesaleSellingPrice !== undefined && u.wholesaleSellingPrice !== null
            ? { wholesaleSellingPrice: Number(u.wholesaleSellingPrice) }
            : {}),
          ...(allowPriceView && u.retailSellingPrice !== undefined && u.retailSellingPrice !== null
            ? { retailSellingPrice: Number(u.retailSellingPrice) }
            : {}),
          barcode: u.barcode || '',
        }))
      : [],
    wholesaleTiers: allowPriceView && Array.isArray(product.wholesaleTiers)
      ? product.wholesaleTiers.map((t, idx) => ({
          id: String(t?.id || `${product.id}-WT-${idx + 1}`),
          name: String(t?.name || ''),
          minQty: Number(t?.minQty || 1),
          unitName: t?.unitName ? String(t.unitName) : undefined,
          price: Number(t?.price || 0),
        }))
      : [],
    size: product.size,
    color: product.color,
    class1: product.class1 || undefined,
    class2: product.class2 || undefined,
    image: product.image || undefined,
    sellingPrice: allowPriceView ? Number(product.sellingPrice || 0) : 0,
    ...(allowPriceView && product.wholesaleSellingPrice !== undefined && product.wholesaleSellingPrice !== null
      ? { wholesaleSellingPrice: Number(product.wholesaleSellingPrice) }
      : {}),
    ...(allowPriceView && product.retailSellingPrice !== undefined && product.retailSellingPrice !== null
      ? { retailSellingPrice: Number(product.retailSellingPrice) }
      : {}),
    isFeatured: Boolean(product.isFeatured),
    showInWholesale: product.showInWholesale !== false,
    showInRetail: product.showInRetail !== false,
    hidePrices: !allowPriceView,
    inStock: isAvailable,
    isAvailableForOrder: isAvailable,
    availableQty: Math.max(0, round3(sellableQty)),
    status: product.status || 'active',
    notes: product.notes || '',
    createdAt: product.createdAt,
    updatedAt: product.updatedAt || product.createdAt,
    ...(product.version !== undefined && product.version !== null ? { version: Number(product.version) } : {}),
  };
}

export function sanitizeProductForRepresentative(product) {
  if (!product) return product;
  return {
    ...product,
    purchasePrice: 0,
    units: Array.isArray(product.units)
      ? product.units.map((u) => ({
          ...u,
          purchasePrice: 0,
        }))
      : [],
  };
}

export function sanitizeInvoiceForRepresentative(invoice) {
  if (!invoice || invoice.type === 'purchase') return invoice;
  const zeroItems = (list) =>
    Array.isArray(list)
      ? list.map((it) => ({
          ...it,
          purchasePriceAtTime: 0,
        }))
      : list;
  return {
    ...invoice,
    items: zeroItems(invoice.items),
    ...(Array.isArray(invoice.editHistory)
      ? {
          editHistory: invoice.editHistory.map((h) => ({
            ...h,
            before: h?.before ? { ...h.before, items: zeroItems(h.before.items) } : h?.before,
            after: h?.after ? { ...h.after, items: zeroItems(h.after.items) } : h?.after,
          })),
        }
      : {}),
  };
}

function allocateProportionalCents(targetAmount, weights) {
  const count = weights.length;
  if (count === 0) return [];
  const targetCents = Math.round(Number(targetAmount || 0) * 100);
  if (targetCents === 0) return new Array(count).fill(0);
  const safe = weights.map((w) => (Number.isFinite(Number(w)) && Number(w) > 0 ? Number(w) : 0));
  const totalW = safe.reduce((a, b) => a + b, 0);
  if (totalW <= 0) {
    const out = new Array(count).fill(0);
    out[0] = targetCents / 100;
    return out;
  }
  const raw = safe.map((w, idx) => {
    const exact = (targetCents * w) / totalW;
    const floored = exact >= 0 ? Math.floor(exact) : Math.ceil(exact);
    return { idx, floored, rem: exact - floored, w };
  });
  let diff = targetCents - raw.reduce((a, r) => a + r.floored, 0);
  const sorted = [...raw].sort((a, b) =>
    diff >= 0 ? b.rem - a.rem || b.w - a.w || a.idx - b.idx : a.rem - b.rem || b.w - a.w || a.idx - b.idx
  );
  const step = diff >= 0 ? 1 : -1;
  let i = 0;
  while (diff !== 0 && sorted.length > 0) {
    sorted[i % sorted.length].floored += step;
    diff -= step;
    i += 1;
  }
  const out = new Array(count).fill(0);
  for (const r of raw) out[r.idx] = r.floored / 100;
  return out;
}

/**
 * Redacts a sales invoice strictly for customer-facing APIs, exports, and prints.
 * Exposes ONLY 4-column group-consolidated rows (المجموعة | إجمالي الكمية | الوحدة | إجمالي القيمة).
 * Strips ALL individual product names, flavors, codes, barcodes, productIds, unit prices, costs,
 * notes, edit history, and cashbox/internal identifiers.
 * Never sums incompatible units into one number.
 */
export function redactInvoiceForCustomer(invoice, { allowPriceView = true } = {}) {
  if (!invoice) return invoice;
  const rawItems = Array.isArray(invoice.items) ? invoice.items : [];
  const buckets = new Map();
  let sumLineDiscounts = 0;

  for (const it of rawItems) {
    const groupName = String(it?.categoryName || it?.groupName || 'مجموعة غير محددة').trim() || 'مجموعة غير محددة';
    const groupId = String(it?.categoryId || it?.groupId || `grp:${groupName.toLowerCase()}`);
    const unit = String(it?.unit || 'وحدة').trim() || 'وحدة';
    const qty = Number(it?.quantity || 0);
    const lineDisc = round2(it?.discount || 0);
    const lineGross = round2(it?.isFreeGift ? 0 : qty * Number(it?.unitPrice || 0));
    const lineNet = round2(
      it?.total !== undefined && it?.total !== null ? Number(it.total) : Math.max(0, lineGross - lineDisc)
    );
    sumLineDiscounts = round2(sumLineDiscounts + lineDisc);

    let bucket = buckets.get(groupId);
    if (!bucket) {
      bucket = {
        groupId,
        groupName,
        grossTotal: 0,
        lineNetTotal: 0,
        unitQtyMap: new Map(),
      };
      buckets.set(groupId, bucket);
    }
    bucket.grossTotal = round2(bucket.grossTotal + lineGross);
    bucket.lineNetTotal = round2(bucket.lineNetTotal + lineNet);
    bucket.unitQtyMap.set(unit, round2((bucket.unitQtyMap.get(unit) || 0) + qty));
  }

  const ordered = Array.from(buckets.values()).sort((a, b) =>
    a.groupName.localeCompare(b.groupName, 'ar')
  );
  const invDiscount = round2(invoice.discountTotal || 0);
  const invTax = round2(invoice.taxTotal || 0);
  const invGrand = round2(invoice.grandTotal || 0);
  const weights = ordered.map((b) => (b.lineNetTotal > 0 ? b.lineNetTotal : Math.max(0, b.grossTotal)));
  const invDiscDelta = Math.max(0, round2(invDiscount - sumLineDiscounts));
  const allocDisc = allocateProportionalCents(invDiscDelta, weights);
  const allocTax = allocateProportionalCents(invTax, weights);
  const preAdj = round2(ordered.reduce((a, b, i) => a + b.lineNetTotal - allocDisc[i] + allocTax[i], 0));
  const allocAdj = allocateProportionalCents(round2(invGrand - preAdj), weights);

  const consolidatedGroups = ordered.map((b, i) => {
    const unitQuantities = Array.from(b.unitQtyMap.entries()).map(([unit, quantity]) => ({ unit, quantity }));
    const hasMixedUnits = unitQuantities.length > 1;
    const totalValue = allowPriceView
      ? round2(b.lineNetTotal - allocDisc[i] + allocTax[i] + allocAdj[i])
      : 0;
    return {
      groupId: b.groupId,
      groupName: b.groupName,
      unitQuantities,
      hasMixedUnits,
      totalQuantity: !hasMixedUnits && unitQuantities.length === 1 ? unitQuantities[0].quantity : undefined,
      unit: !hasMixedUnits && unitQuantities.length === 1 ? unitQuantities[0].unit : undefined,
      totalValue,
    };
  });

  // Never expose individual items, flavors, productId, productName, barcode, unitPrice, or purchasePrice
  return {
    id: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    type: invoice.type,
    saleChannel: invoice.saleChannel,
    date: invoice.date,
    customerId: invoice.customerId,
    customerName: invoice.customerName,
    paymentType: invoice.paymentType,
    status: invoice.status,
    customerCopyMode: 'consolidated_groups',
    consolidatedGroups,
    items: [],
    subtotal: allowPriceView ? round2(invoice.subtotal || 0) : 0,
    discountTotal: allowPriceView ? invDiscount : 0,
    taxTotal: allowPriceView ? invTax : 0,
    grandTotal: allowPriceView ? invGrand : 0,
    paidAmount: allowPriceView ? round2(invoice.paidAmount || 0) : 0,
    appliedAdvanceAmount: allowPriceView ? round2(invoice.appliedAdvanceAmount || 0) : 0,
    remainingAmount: allowPriceView ? round2(invoice.remainingAmount || 0) : 0,
    payments: Array.isArray(invoice.payments)
      ? invoice.payments.map((p) => ({
          id: p.id,
          date: p.date,
          amount: allowPriceView ? round2(p.amount || 0) : 0,
          method: p.method,
        }))
      : [],
    createdAt: invoice.createdAt,
    updatedAt: invoice.updatedAt,
  };
}

export function isRepOwnerOfInvoice(inv, actor, repProfile = null) {
  if (!inv || !actor) return false;
  if (repProfile?.id && inv.representativeId === repProfile.id) return true;
  if (actor.id && inv.createdByUserId === actor.id) return true;
  if (actor.id && inv.sentByUserId === actor.id) return true;
  if (
    actor.id &&
    !inv.createdByUserId &&
    !inv.representativeId &&
    !inv.sentByUserId &&
    inv.createdBy === actor.id
  ) {
    return true;
  }
  return false;
}

export function buildPgInPredicate(columnSql, values, params) {
  const list = Array.isArray(values)
    ? Array.from(new Set(values.filter((v) => v !== null && v !== undefined && v !== '')))
    : [];
  if (list.length === 0) return '1 = 0';
  const placeholders = list.map((v) => {
    params.push(v);
    return `$${params.length}`;
  });
  return `${columnSql} IN (${placeholders.join(', ')})`;
}

export function getUnitSellingPrice(product, unitName, saleChannel = 'wholesale') {
  if (!product) return 0;
  const channel = saleChannel === 'retail' ? 'retail' : 'wholesale';
  const baseWholesale = Number(product.wholesaleSellingPrice ?? product.sellingPrice ?? 0);
  const baseRetail = Number(product.retailSellingPrice ?? product.sellingPrice ?? 0);

  if (!unitName || unitName === product.baseUnit) {
    return channel === 'retail' ? baseRetail : baseWholesale;
  }
  const unitObj = Array.isArray(product.units) ? product.units.find((u) => u.name === unitName) : null;
  if (unitObj) {
    const factor = Math.max(0.001, Number(unitObj.conversionFactor || 1));
    if (channel === 'retail') {
      if (unitObj.retailSellingPrice !== undefined && unitObj.retailSellingPrice !== null) {
        return Number(unitObj.retailSellingPrice);
      }
      if (product.retailSellingPrice !== undefined && product.retailSellingPrice !== null) {
        return round2(Number(product.retailSellingPrice) * factor);
      }
      return Number(unitObj.sellingPrice ?? Number(product.sellingPrice || 0) * factor);
    }
    if (unitObj.wholesaleSellingPrice !== undefined && unitObj.wholesaleSellingPrice !== null) {
      return Number(unitObj.wholesaleSellingPrice);
    }
    if (unitObj.sellingPrice !== undefined && unitObj.sellingPrice !== null) {
      return Number(unitObj.sellingPrice);
    }
    return round2(baseWholesale * factor);
  }
  return channel === 'retail' ? baseRetail : baseWholesale;
}

export function getUnitFactor(product, unitName) {
  if (!product || !unitName || unitName === product.baseUnit) return 1;
  const unitObj = Array.isArray(product.units) ? product.units.find((u) => u.name === unitName) : null;
  return unitObj ? Math.max(0.001, Number(unitObj.conversionFactor || 1)) : 1;
}

export function normalizePhoneDigits(raw) {
  const digitMap = {
    '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
    '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
    '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  };
  let d = Array.from(String(raw || ''), (ch) => digitMap[ch] || ch).join('').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('0020') && d.length === 14) d = '0' + d.slice(4);
  else if (d.startsWith('20') && d.length === 12) d = '0' + d.slice(2);
  return d;
}

export function buildPhoneLookupVariants(raw) {
  const trimmed = String(raw || '').trim();
  const normPhone = normalizePhoneDigits(trimmed);
  const set = new Set();
  if (trimmed) set.add(trimmed);
  if (normPhone) {
    set.add(normPhone);
    set.add(`+2${normPhone}`);
    set.add(`2${normPhone}`);
    set.add(`002${normPhone}`);
    if (normPhone.startsWith('0') && normPhone.length > 1) {
      const noZero = normPhone.slice(1);
      set.add(noZero);
      set.add(`+20${noZero}`);
      set.add(`20${noZero}`);
      set.add(`0020${noZero}`);
    }
  }
  const suffixPattern = normPhone.length >= 7 ? `%${normPhone.slice(-7)}%` : normPhone ? `%${normPhone}%` : '';
  return { normPhone, variants: Array.from(set), suffixPattern };
}

export function canViewCashboxBalances(user) {
  if (!user || user.role === 'customer' || user.role === 'representative') return false;
  if (user.role === 'admin') return true;
  const perms = user.permissions || {};
  return Boolean(perms.canManageCashboxes || perms.canManageAccounts || perms.canViewReports);
}

export function sanitizeCashboxForViewer(cb, user) {
  if (!cb) return cb;
  const id = cb.id;
  const name = cb.name;
  const type = cb.type || 'cashbox';
  const isPrimary = Boolean(cb.isPrimary ?? cb.is_primary ?? cb.isDefault ?? cb.is_default);
  const isDefault = isPrimary || Boolean(cb.isDefault ?? cb.is_default);
  const isArchived = Boolean(cb.isArchived ?? cb.is_archived);
  const archivedAt = cb.archivedAt ?? cb.archived_at ?? undefined;
  const subtype = cb.subtype || undefined;
  const status = cb.status || 'active';
  const accountCode = cb.accountCode ?? cb.account_code ?? undefined;
  const rawUpdatedAt = cb.updatedAt ?? cb.updated_at ?? cb.createdAt ?? cb.created_at ?? undefined;
  const updatedAt =
    rawUpdatedAt instanceof Date
      ? rawUpdatedAt.toISOString()
      : rawUpdatedAt
      ? String(rawUpdatedAt)
      : undefined;
  const rawVersion = cb.version !== undefined && cb.version !== null ? Number(cb.version) : NaN;
  const versionMeta = Number.isFinite(rawVersion) ? { version: rawVersion } : {};
  const tsMeta = updatedAt ? { updatedAt } : {};
  if (canViewCashboxBalances(user)) {
    return {
      id,
      name,
      type,
      ...(accountCode ? { accountCode } : {}),
      ...(subtype ? { subtype } : {}),
      status,
      ...(cb.accountNumber ?? cb.account_number ? { accountNumber: cb.accountNumber ?? cb.account_number } : {}),
      openingBalance: Number(cb.openingBalance ?? cb.opening_balance ?? 0),
      currentBalance: Number(cb.currentBalance ?? cb.current_balance ?? 0),
      isDefault,
      isPrimary,
      isArchived,
      ...(archivedAt ? { archivedAt } : {}),
      ...versionMeta,
      ...tsMeta,
    };
  }
  return {
    id,
    name,
    type,
    ...(accountCode ? { accountCode } : {}),
    ...(subtype ? { subtype } : {}),
    status,
    isDefault,
    isPrimary,
    isArchived,
    balanceHidden: true,
    ...versionMeta,
    ...tsMeta,
  };
}

export function canViewAllRepresentatives(user) {
  if (!user || user.role === 'customer' || user.role === 'representative') return false;
  return true;
}

export function canManageSyncConflictsGlobally(user) {
  if (!user || user.role === 'customer' || user.role === 'representative') return false;
  if (user.role === 'admin') return true;
  const perms = user.permissions || {};
  if (perms.canManageSyncConflicts === true) return true;
  if (user.role === 'manager' && (perms.canManageSettings === true || perms.canManageUsers === true)) {
    return true;
  }
  return false;
}

const SYNC_FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SYNC_SECRET_KEYS = new Set([
  'password',
  'passwordhash',
  'password_hash',
  'passwordalgo',
  'password_algo',
  'refreshtoken',
  'refresh_token',
  'refreshtokenhash',
  'refresh_token_hash',
  'accesstoken',
  'access_token',
  'tokenhash',
  'token_hash',
  'jwtsecret',
  'jwt_secret',
  'bootstrapsecret',
  'bootstrap_secret',
  'apikey',
  'api_key',
  'cashboxbalance',
  'cashbox_balance',
  'balanceafter',
  'balance_after',
]);
const SYNC_COST_KEYS = new Set([
  'purchaseprice',
  'purchase_price',
  'purchasepriceattime',
  'purchase_price_at_time',
  'costprice',
  'cost_price',
  'costvalue',
  'cost_value',
  'profit',
  'profitvalue',
  'profit_value',
  'commissionrate',
  'commission_rate',
]);

export function sanitizeSyncPayload(
  raw,
  { redactCosts = false, maxDepth = 5, maxKeys = 80, maxArray = 120, maxStringLength = 50000 } = {}
) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};

  const cleanValue = (val, depth, key = '') => {
    if (val === null || val === undefined) return val;
    if (typeof val === 'boolean') return val;
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    if (typeof val === 'string') {
      return val.length > maxStringLength ? val.slice(0, maxStringLength) : val;
    }
    if (depth >= maxDepth) return undefined;
    if (Array.isArray(val)) {
      const outArr = [];
      // Invoice/dispatch item lists are business records, not decorative arrays.
      // The old generic 120-entry cap silently truncated larger offline invoices.
      const arrayLimit = key.toLowerCase() === 'items' ? Math.max(maxArray, 2000) : maxArray;
      for (let i = 0; i < Math.min(val.length, arrayLimit); i++) {
        const cleaned = cleanValue(val[i], depth + 1, key);
        if (cleaned !== undefined) outArr.push(cleaned);
      }
      return outArr;
    }
    if (typeof val === 'object') {
      const outObj = {};
      let count = 0;
      for (const [k, v] of Object.entries(val)) {
        if (count >= maxKeys) break;
        if (!k || SYNC_FORBIDDEN_KEYS.has(k)) continue;
        const lowerKey = k.toLowerCase();
        if (SYNC_SECRET_KEYS.has(lowerKey)) continue;
        if (redactCosts && SYNC_COST_KEYS.has(lowerKey)) continue;
        const cleaned = cleanValue(v, depth + 1, k);
        if (cleaned !== undefined) {
          outObj[k] = cleaned;
          count++;
        }
      }
      return outObj;
    }
    return undefined;
  };

  const result = cleanValue(raw, 0);
  return result && typeof result === 'object' && !Array.isArray(result) ? result : {};
}

export function sanitizeGeoCoordinates(raw) {
  if (raw === undefined || raw === null) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return undefined;
  if (/^(javascript|data|vbscript):/i.test(trimmed) || /[<>]/.test(trimmed)) {
    throw new AppError(400, 'إحداثيات الموقع الجغرافي غير صالحة', 'INVALID_GEO_COORDINATES');
  }
  return trimmed;
}

export function isZeroZeroCoords(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001;
}

export function resolveCustomerGeoInput(input = {}, fallback = {}) {
  const hasExplicitLatLng = input.latitude !== undefined || input.longitude !== undefined;
  const hasGeoStr = input.geoCoordinates !== undefined;

  let lat = input.latitude !== undefined && input.latitude !== null && input.latitude !== ''
    ? Number(input.latitude)
    : undefined;
  let lng = input.longitude !== undefined && input.longitude !== null && input.longitude !== ''
    ? Number(input.longitude)
    : undefined;
  let geoStr = hasGeoStr ? sanitizeGeoCoordinates(input.geoCoordinates) : fallback.geoCoordinates;

  if (hasExplicitLatLng) {
    if (lat === undefined && lng === undefined) {
      geoStr = hasGeoStr ? geoStr : undefined;
    } else if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      throw new AppError(400, 'إحداثيات خط العرض أو خط الطول غير صالحة', 'INVALID_GEO_COORDINATES');
    } else if (isZeroZeroCoords(lat, lng)) {
      throw new AppError(400, 'إحداثيات (0, 0) غير صالحة؛ يرجى تحديد موقع حقيقي على الخريطة', 'ZERO_ZERO_COORDINATES');
    } else {
      lat = Number(lat.toFixed(6));
      lng = Number(lng.toFixed(6));
      geoStr = hasGeoStr && geoStr ? geoStr : `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    }
  } else if (hasGeoStr && geoStr) {
    const m = geoStr.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (m) {
      const parsedLat = Number(m[1]);
      const parsedLng = Number(m[2]);
      if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng) || parsedLat < -90 || parsedLat > 90 || parsedLng < -180 || parsedLng > 180) {
        throw new AppError(400, 'إحداثيات الموقع الجغرافي غير صالحة', 'INVALID_GEO_COORDINATES');
      }
      if (isZeroZeroCoords(parsedLat, parsedLng)) {
        throw new AppError(400, 'إحداثيات (0, 0) غير صالحة؛ يرجى تحديد موقع حقيقي على الخريطة', 'ZERO_ZERO_COORDINATES');
      }
      lat = Number(parsedLat.toFixed(6));
      lng = Number(parsedLng.toFixed(6));
    }
  } else if (!hasExplicitLatLng && !hasGeoStr) {
    lat = fallback.latitude;
    lng = fallback.longitude;
    geoStr = fallback.geoCoordinates;
  }

  const nextCity =
    input.city !== undefined
      ? (String(input.city || '').trim() || undefined)
      : (fallback.city || undefined);
  const nextCapturedAt =
    lat !== undefined && lng !== undefined
      ? (input.locationCapturedAt ? String(input.locationCapturedAt).trim() : (fallback.locationCapturedAt || nowIso()))
      : (input.clearLocation ? undefined : fallback.locationCapturedAt);

  return {
    geoCoordinates: geoStr,
    latitude: lat,
    longitude: lng,
    city: nextCity,
    locationCapturedAt: nextCapturedAt,
  };
}


