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
  let d = String(raw || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('0020') && d.length >= 13) d = '0' + d.slice(4);
  else if (d.startsWith('20') && d.length >= 12) d = '0' + d.slice(2);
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
  const isDefault = Boolean(cb.isDefault ?? cb.is_default);
  if (canViewCashboxBalances(user)) {
    return {
      id,
      name,
      type,
      ...(cb.accountNumber ?? cb.account_number ? { accountNumber: cb.accountNumber ?? cb.account_number } : {}),
      openingBalance: Number(cb.openingBalance ?? cb.opening_balance ?? 0),
      currentBalance: Number(cb.currentBalance ?? cb.current_balance ?? 0),
      isDefault,
    };
  }
  return {
    id,
    name,
    type,
    isDefault,
    balanceHidden: true,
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

  const cleanValue = (val, depth) => {
    if (val === null || val === undefined) return val;
    if (typeof val === 'boolean') return val;
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    if (typeof val === 'string') {
      return val.length > maxStringLength ? val.slice(0, maxStringLength) : val;
    }
    if (depth >= maxDepth) return undefined;
    if (Array.isArray(val)) {
      const outArr = [];
      for (let i = 0; i < Math.min(val.length, maxArray); i++) {
        const cleaned = cleanValue(val[i], depth + 1);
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
        const cleaned = cleanValue(v, depth + 1);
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


