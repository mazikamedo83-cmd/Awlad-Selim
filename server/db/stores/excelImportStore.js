import { getPool, withTransaction } from '../postgres.js';
import {
  readJsonDatabase,
  withJsonTransaction,
  nextJsonSequence,
} from '../jsonLedger.js';
import { generateServerId } from '../../utils/crypto.js';
import {
  AppError,
  nowIso,
  todayIso,
  round2,
  round3,
  normalizePhoneDigits,
  buildPgInPredicate,
} from '../../utils/errors.js';
import {
  findPgIdempotency,
  savePgIdempotency,
  findJsonIdempotency,
  saveJsonIdempotency,
  buildScopedIdemKey,
} from '../../utils/idempotency.js';
import {
  isPgMode,
  normalizeCustomerPhonesList,
  assertValidEgyptianPhone,
  isoTimestamp,
} from './mode.js';
import { recordAuditLog } from './authStore.js';
import {
  normalizeArabicProductText,
  normalizeWholesaleTiers,
  generateNextUniqueProductCodeFromList,
} from './catalogStore.js';

const ALLOWED_ENTITIES = new Set(['customers', 'suppliers', 'products']);
const MAX_ROWS_PER_IMPORT = 15000;
const CHUNK_SIZE = 100;

function normalizeText(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ـ/g, '')
    .replace(/\s+/g, ' ');
}

function cleanStr(value, maxLen = 500) {
  if (value === undefined || value === null) return '';
  return String(value).trim().slice(0, maxLen);
}

function parseFiniteNum(raw, { fieldLabel, allowNegative = false, allowBlank = true, defaultValue = 0, decimals = 2 } = {}) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return allowBlank ? { ok: true, value: defaultValue, provided: false } : { ok: false, error: `${fieldLabel} مطلوب` };
  }
  const normalized = String(raw)
    .trim()
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[٬,]/g, '')
    .replace(/٫/g, '.');
  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    return { ok: false, error: `قيمة غير صالحة في حقل ${fieldLabel}: "${String(raw).slice(0, 32)}"` };
  }
  if (!allowNegative && num < 0) {
    return { ok: false, error: `لا يُسمح بقيمة سالبة في حقل ${fieldLabel} (${num})` };
  }
  const rounded = decimals === 3 ? round3(num) : round2(num);
  return { ok: true, value: rounded, provided: true };
}

function parseBooleanAllowCredit(raw, defaultValue = true) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return defaultValue;
  if (typeof raw === 'boolean') return raw;
  const norm = normalizeText(raw);
  if (['نعم', 'اجل', 'بالاجل', 'credit', 'deferred', 'true', '1', 'yes', 'مسموح', 'مفتوح'].includes(norm)) {
    return true;
  }
  if (['لا', 'نقدي', 'كاش', 'فوري', 'cash', 'false', '0', 'no', 'ممنوع', 'مغلق'].includes(norm)) {
    return false;
  }
  return defaultValue;
}

function sanitizeImageRef(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: true, value: undefined };
  if (/^(javascript|vbscript|data:text\/html)/i.test(s)) return { ok: false, error: 'رابط الصورة غير آمن' };
  if (
    /^https?:\/\/\S+$/i.test(s) ||
    /^\/(uploads|assets|images|product-images)\/\S*$/i.test(s) ||
    /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(s)
  ) {
    return { ok: true, value: s.slice(0, 200000) };
  }
  return { ok: false, error: 'رابط الصورة غير آمن أو غير صالح' };
}

function stripDangerousObjectKeys(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const safe = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    safe[k] = v;
  }
  return safe;
}

function mapPgBatchRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    entityType: r.entity_type,
    sourceProgram: r.source_program || 'excel',
    fileName: r.file_name || '',
    sheetName: r.sheet_name || '',
    duplicateMode: r.duplicate_mode || 'skip',
    allowUpdateBalancesAndStock: Boolean(r.allow_update_balances_and_stock),
    defaultWarehouseId: r.default_warehouse_id || undefined,
    totalRows: Number(r.total_rows || 0),
    createdCount: Number(r.created_count || 0),
    updatedCount: Number(r.updated_count || 0),
    skippedCount: Number(r.skipped_count || 0),
    errorCount: Number(r.error_count || 0),
    status: r.status || 'committed',
    mapping: r.mapping || {},
    summary: r.summary || {},
    createdByUserId: r.created_by_user_id || undefined,
    createdByName: r.created_by_name || '',
    rolledBackByUserId: r.rolled_back_by_user_id || undefined,
    rolledBackByName: r.rolled_back_by_name || undefined,
    rolledBackAt: r.rolled_back_at ? isoTimestamp(r.rolled_back_at) : undefined,
    createdAt: isoTimestamp(r.created_at),
  };
}

function mapPgPresetRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    entityType: r.entity_type,
    sourceProgram: r.source_program || 'custom',
    mapping: r.mapping || {},
    options: r.options || {},
    createdByUserId: r.created_by_user_id || undefined,
    createdByName: r.created_by_name || '',
    createdAt: isoTimestamp(r.created_at),
    updatedAt: isoTimestamp(r.updated_at || r.created_at),
  };
}

function entityTypeArabic(entityType) {
  if (entityType === 'customers') return 'العملاء';
  if (entityType === 'suppliers') return 'الموردين';
  return 'الأصناف والمنتجات';
}

function generateSequentialCode(prefix, counterRef, usedCodesLower) {
  while (true) {
    counterRef.value += 1;
    const candidate = `${prefix}-${String(counterRef.value).padStart(4, '0')}`;
    const lower = candidate.toLowerCase();
    if (!usedCodesLower.has(lower)) {
      usedCodesLower.add(lower);
      return candidate;
    }
  }
}

function normalizeCustomerImportRow(rawRow, idx) {
  const row = stripDangerousObjectKeys(rawRow);
  const name = cleanStr(row.name, 200);
  if (!name) {
    return { valid: false, rowNumber: Number(row._rowNumber || idx + 1), error: 'اسم العميل مطلوب' };
  }
  const obRes = parseFiniteNum(row.openingBalance, { fieldLabel: 'الرصيد الافتتاحي', allowNegative: true, allowBlank: true, defaultValue: 0 });
  if (!obRes.ok) return { valid: false, rowNumber: Number(row._rowNumber || idx + 1), name, error: obRes.error };

  const clRes = parseFiniteNum(row.creditLimit, { fieldLabel: 'الحد الائتماني', allowNegative: false, allowBlank: true, defaultValue: null });
  if (!clRes.ok) return { valid: false, rowNumber: Number(row._rowNumber || idx + 1), name, error: clRes.error };

  const phone = cleanStr(row.phone, 32);
  try {
    assertValidEgyptianPhone(phone);
    assertValidEgyptianPhone(row.secondaryPhone, { fieldLabel: 'رقم الهاتف الإضافي' });
  } catch (error) {
    return { valid: false, rowNumber: Number(row._rowNumber || idx + 1), name, error: error.message };
  }
  const secondaryPhone = cleanStr(row.secondaryPhone, 32);
  try {
    assertValidEgyptianPhone(phone);
    assertValidEgyptianPhone(secondaryPhone, { fieldLabel: 'رقم الهاتف الإضافي' });
  } catch (error) {
    return { valid: false, rowNumber: Number(row._rowNumber || idx + 1), name, error: error.message };
  }
  const allowCredit =
    row.allowCredit !== undefined && row.allowCredit !== ''
      ? parseBooleanAllowCredit(row.allowCredit, true)
      : row.dealingType !== undefined && row.dealingType !== ''
      ? parseBooleanAllowCredit(row.dealingType, true)
      : true;

  return {
    valid: true,
    rowNumber: Number(row._rowNumber || idx + 1),
    action: ['create', 'update', 'skip'].includes(row._action) ? row._action : undefined,
    code: cleanStr(row.code, 64),
    name,
    shopName: cleanStr(row.shopName, 200),
    phone,
    normalizedPhone: normalizePhoneDigits(phone),
    secondaryPhone,
    address: cleanStr(row.address, 400),
    governorate: cleanStr(row.governorate, 120),
    area: cleanStr(row.area, 120),
    city: cleanStr(row.city, 120),
    customerGroup: cleanStr(row.customerGroup, 120),
    openingBalance: obRes.value,
    openingBalanceProvided: obRes.provided,
    creditLimit: clRes.provided && clRes.value > 0 ? clRes.value : null,
    creditLimitProvided: clRes.provided,
    allowCredit,
    allowCreditProvided:
      (row.allowCredit !== undefined && String(row.allowCredit).trim() !== '') ||
      (row.dealingType !== undefined && String(row.dealingType).trim() !== ''),
    notes: cleanStr(row.notes, 1000),
    status: normalizeText(row.status) === 'blocked' || normalizeText(row.status) === 'موقوف' ? 'blocked' : 'active',
  };
}

function normalizeSupplierImportRow(rawRow, idx) {
  const row = stripDangerousObjectKeys(rawRow);
  const name = cleanStr(row.name, 200);
  if (!name) {
    return { valid: false, rowNumber: Number(row._rowNumber || idx + 1), error: 'اسم المورد مطلوب' };
  }
  const obRes = parseFiniteNum(row.openingBalance, { fieldLabel: 'الرصيد الافتتاحي', allowNegative: true, allowBlank: true, defaultValue: 0 });
  if (!obRes.ok) return { valid: false, rowNumber: Number(row._rowNumber || idx + 1), name, error: obRes.error };

  const phone = cleanStr(row.phone, 32);
  const secondaryPhone = cleanStr(row.secondaryPhone, 32);
  const contactInfo = cleanStr(row.contactInfo, 300);

  return {
    valid: true,
    rowNumber: Number(row._rowNumber || idx + 1),
    action: ['create', 'update', 'skip'].includes(row._action) ? row._action : undefined,
    code: cleanStr(row.code, 64),
    name,
    companyName: cleanStr(row.companyName, 200),
    phone,
    normalizedPhone: normalizePhoneDigits(phone),
    secondaryPhone,
    address: cleanStr(row.address, 400),
    governorate: cleanStr(row.governorate, 120),
    area: cleanStr(row.area, 120),
    contactInfo,
    openingBalance: obRes.value,
    openingBalanceProvided: obRes.provided,
    notes: cleanStr(row.notes, 1000),
    status: normalizeText(row.status) === 'suspended' || normalizeText(row.status) === 'موقوف' ? 'suspended' : 'active',
  };
}

function normalizeProductImportRow(rawRow, idx) {
  const row = stripDangerousObjectKeys(rawRow);
  const name = cleanStr(row.name, 250);
  if (!name) {
    return { valid: false, rowNumber: Number(row._rowNumber || idx + 1), error: 'اسم الصنف مطلوب' };
  }

  const buyRes = parseFiniteNum(row.purchasePrice, { fieldLabel: 'سعر الشراء', allowNegative: false, allowBlank: true, defaultValue: 0 });
  if (!buyRes.ok) return { valid: false, rowNumber: Number(row._rowNumber || idx + 1), name, error: buyRes.error };

  const sellRes = parseFiniteNum(row.sellingPrice, { fieldLabel: 'سعر البيع', allowNegative: false, allowBlank: true, defaultValue: 0 });
  if (!sellRes.ok) return { valid: false, rowNumber: Number(row._rowNumber || idx + 1), name, error: sellRes.error };

  const minRes = parseFiniteNum(row.minStockLevel, { fieldLabel: 'الحد الأدنى للمخزون', allowNegative: false, allowBlank: true, defaultValue: 0 });
  if (!minRes.ok) return { valid: false, rowNumber: Number(row._rowNumber || idx + 1), name, error: minRes.error };

  const qtyRes = parseFiniteNum(row.openingQuantity, { fieldLabel: 'الرصيد الافتتاحي / الكمية', allowNegative: false, allowBlank: true, defaultValue: 0, decimals: 3 });
  if (!qtyRes.ok) return { valid: false, rowNumber: Number(row._rowNumber || idx + 1), name, error: qtyRes.error };

  const wholesaleTiers = [];
  if (Array.isArray(row.wholesaleTiers)) {
    for (let i = 0; i < row.wholesaleTiers.length; i++) {
      const t = row.wholesaleTiers[i];
      if (!t) continue;
      const pCheck = parseFiniteNum(t.price, { fieldLabel: t.name || `شريحة سعر ${i + 1}`, allowNegative: false, allowBlank: true, defaultValue: 0 });
      if (!pCheck.ok) {
        return { valid: false, rowNumber: Number(row._rowNumber || idx + 1), name, error: pCheck.error };
      }
      if (pCheck.provided && pCheck.value > 0) {
        wholesaleTiers.push({
          name: cleanStr(t.name || `سعر ${i + 1}`, 64),
          minQty: Math.max(1, Number(t.minQty || 1)),
          unitName: t.unitName ? cleanStr(t.unitName, 32) : undefined,
          price: pCheck.value,
        });
      }
    }
  }
  const extraPriceDefs = [
    ['wholesalePrice', 'سعر الجملة', 1],
    ['halfWholesalePrice', 'سعر نصف الجملة', 1],
    ['retailPrice', 'سعر القطاعي', 1],
  ];
  for (const [key, label, minQty] of extraPriceDefs) {
    if (row[key] !== undefined && String(row[key]).trim() !== '') {
      const tierRes = parseFiniteNum(row[key], { fieldLabel: label, allowNegative: false, allowBlank: true, defaultValue: 0 });
      if (!tierRes.ok) {
        return { valid: false, rowNumber: Number(row._rowNumber || idx + 1), name, error: tierRes.error };
      }
      if (tierRes.provided && tierRes.value > 0 && !wholesaleTiers.some((wt) => wt.name === label)) {
        wholesaleTiers.push({ name: label, minQty, price: tierRes.value });
      }
    }
  }

  const imageRes = sanitizeImageRef(row.image);
  if (!imageRes.ok) {
    return { valid: false, rowNumber: Number(row._rowNumber || idx + 1), name, error: imageRes.error };
  }

  return {
    valid: true,
    rowNumber: Number(row._rowNumber || idx + 1),
    action: ['create', 'update', 'skip'].includes(row._action) ? row._action : undefined,
    code: cleanStr(row.code, 64),
    barcode: cleanStr(row.barcode, 64),
    name,
    groupName: cleanStr(row.group || row.groupName, 120),
    category: cleanStr(row.category, 120) || 'عام',
    baseUnit: cleanStr(row.baseUnit, 32) || 'قطعة',
    brand: cleanStr(row.brand, 120),
    purchasePrice: buyRes.value,
    purchasePriceProvided: buyRes.provided,
    sellingPrice: sellRes.value,
    sellingPriceProvided: sellRes.provided,
    wholesaleTiers,
    minStockLevel: minRes.value,
    minStockProvided: minRes.provided,
    openingQuantity: qtyRes.value,
    openingQuantityProvided: qtyRes.provided,
    image: imageRes.value,
    notes: cleanStr(row.notes, 1000),
    status: normalizeText(row.status) === 'archived' || normalizeText(row.status) === 'موقوف' ? 'archived' : 'active',
  };
}

export async function listImportBatches({ entityType, limit = 50 } = {}) {
  const safeLimit = Math.min(200, Math.max(1, Number(limit || 50)));
  if (await isPgMode()) {
    const pool = getPool();
    const res = entityType && ALLOWED_ENTITIES.has(entityType)
      ? await pool.query(
          `SELECT * FROM import_batches WHERE entity_type = $1 ORDER BY created_at DESC LIMIT $2`,
          [entityType, safeLimit]
        )
      : await pool.query(`SELECT * FROM import_batches ORDER BY created_at DESC LIMIT $1`, [safeLimit]);
    return (res.rows || []).map(mapPgBatchRow);
  }
  const db = readJsonDatabase();
  const list = Array.isArray(db.importBatches) ? db.importBatches : [];
  return list
    .filter((b) => !entityType || b.entityType === entityType)
    .slice(0, safeLimit)
    .map(({ recordOps: _omitted, ...rest }) => rest);
}

export async function listImportMappingPresets(entityType = '') {
  if (await isPgMode()) {
    const pool = getPool();
    const res = entityType && ALLOWED_ENTITIES.has(entityType)
      ? await pool.query(
          `SELECT * FROM import_mapping_presets WHERE entity_type = $1 ORDER BY updated_at DESC`,
          [entityType]
        )
      : await pool.query(`SELECT * FROM import_mapping_presets ORDER BY updated_at DESC`);
    return (res.rows || []).map(mapPgPresetRow);
  }
  const db = readJsonDatabase();
  const list = Array.isArray(db.importMappingPresets) ? db.importMappingPresets : [];
  return list.filter((p) => !entityType || p.entityType === entityType);
}

export async function saveImportMappingPreset(payload, actor) {
  const name = cleanStr(payload?.name, 120);
  const entityType = cleanStr(payload?.entityType, 24);
  if (!name) throw new AppError(400, 'اسم القالب مطلوب', 'INVALID_PRESET_NAME');
  if (!ALLOWED_ENTITIES.has(entityType)) throw new AppError(400, 'نوع البيانات غير صالح', 'INVALID_ENTITY_TYPE');
  const sourceProgram = cleanStr(payload?.sourceProgram || 'custom', 64) || 'custom';
  const mapping = stripDangerousObjectKeys(payload?.mapping || {});
  const options = stripDangerousObjectKeys(payload?.options || {});
  const now = nowIso();
  const id = payload?.id ? cleanStr(payload.id, 64) : generateServerId('IMPSET');

  if (await isPgMode()) {
    const saved = await withTransaction(async (client) => {
      const existing = payload?.id
        ? await client.query(`SELECT * FROM import_mapping_presets WHERE id = $1 LIMIT 1`, [id])
        : { rows: [] };
      if (existing.rows[0]) {
        await client.query(
          `UPDATE import_mapping_presets SET name = $1, source_program = $2, mapping = $3, options = $4, updated_at = $5 WHERE id = $6`,
          [name, sourceProgram, JSON.stringify(mapping), JSON.stringify(options), now, id]
        );
      } else {
        await client.query(
          `INSERT INTO import_mapping_presets (id, name, entity_type, source_program, mapping, options, created_by_user_id, created_by_name, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)`,
          [id, name, entityType, sourceProgram, JSON.stringify(mapping), JSON.stringify(options), actor.id, actor.fullName || actor.username, now]
        );
      }
      const res = await client.query(`SELECT * FROM import_mapping_presets WHERE id = $1`, [id]);
      return mapPgPresetRow(res.rows[0]);
    });
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `حفظ قالب ربط أعمدة Excel (${name} - ${entityTypeArabic(entityType)})`,
      module: 'استيراد البيانات',
      recordId: saved.id,
    });
    return saved;
  }

  const saved = await withJsonTransaction((db) => {
    if (!Array.isArray(db.importMappingPresets)) db.importMappingPresets = [];
    const idx = db.importMappingPresets.findIndex((p) => p.id === id);
    const entry = {
      id,
      name,
      entityType,
      sourceProgram,
      mapping,
      options,
      createdByUserId: actor.id,
      createdByName: actor.fullName || actor.username,
      createdAt: idx >= 0 ? db.importMappingPresets[idx].createdAt : now,
      updatedAt: now,
    };
    if (idx >= 0) db.importMappingPresets[idx] = entry;
    else db.importMappingPresets.unshift(entry);
    return entry;
  });
  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `حفظ قالب ربط أعمدة Excel (${name} - ${entityTypeArabic(entityType)})`,
    module: 'استيراد البيانات',
    recordId: saved.id,
  });
  return saved;
}

export async function deleteImportMappingPreset(id, actor) {
  const cleanId = cleanStr(id, 64);
  if (!cleanId) throw new AppError(400, 'معرّف القالب مطلوب', 'INVALID_PRESET_ID');
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(`DELETE FROM import_mapping_presets WHERE id = $1 RETURNING id, name`, [cleanId]);
    if (!res.rows[0]) throw new AppError(404, 'القالب غير موجود', 'PRESET_NOT_FOUND');
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `حذف قالب ربط أعمدة Excel (${res.rows[0].name})`,
      module: 'استيراد البيانات',
      recordId: cleanId,
    });
    return { ok: true };
  }
  await withJsonTransaction((db) => {
    const list = db.importMappingPresets || [];
    const target = list.find((p) => p.id === cleanId);
    if (!target) throw new AppError(404, 'القالب غير موجود', 'PRESET_NOT_FOUND');
    db.importMappingPresets = list.filter((p) => p.id !== cleanId);
  });
  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `حذف قالب ربط أعمدة Excel`,
    module: 'استيراد البيانات',
    recordId: cleanId,
  });
  return { ok: true };
}

export async function executeBulkExcelImport(payload, actor, rawIdempotencyKey = '') {
  const entityType = cleanStr(payload?.entityType, 24);
  if (!ALLOWED_ENTITIES.has(entityType)) {
    throw new AppError(400, 'نوع الاستيراد غير صالح (customers / suppliers / products)', 'INVALID_ENTITY_TYPE');
  }
  const rawRows = Array.isArray(payload?.rows) ? payload.rows : [];
  if (rawRows.length === 0) {
    throw new AppError(400, 'لا توجد صفوف صالحة للاستيراد', 'EMPTY_IMPORT_ROWS');
  }
  if (rawRows.length > MAX_ROWS_PER_IMPORT) {
    throw new AppError(
      400,
      `الحد الأقصى للدفعة الواحدة هو ${MAX_ROWS_PER_IMPORT} صف. يرجى تقسيم الملف إلى دفعات أصغر.`,
      'TOO_MANY_ROWS'
    );
  }

  const duplicateMode = ['skip', 'update', 'manual'].includes(payload?.duplicateMode)
    ? payload.duplicateMode
    : 'skip';
  const allowUpdateBalancesAndStock = Boolean(payload?.allowUpdateBalancesAndStock);
  const skipInvalidRows = payload?.skipInvalidRows !== false;
  const fileName = cleanStr(payload?.fileName || 'import.xlsx', 255);
  const sheetName = cleanStr(payload?.sheetName || '', 120);
  const sourceProgram = cleanStr(payload?.sourceProgram || 'excel', 64);
  const defaultWarehouseId = cleanStr(payload?.defaultWarehouseId, 64);
  const mapping = stripDangerousObjectKeys(payload?.mapping || {});
  const batchId = generateServerId('IMP');
  const now = nowIso();
  const today = todayIso();

  const normalizedRows = rawRows.map((row, idx) => {
    if (entityType === 'customers') return normalizeCustomerImportRow(row, idx);
    if (entityType === 'suppliers') return normalizeSupplierImportRow(row, idx);
    return normalizeProductImportRow(row, idx);
  });

  const invalidRows = normalizedRows.filter((r) => !r.valid);
  if (invalidRows.length > 0 && !skipInvalidRows) {
    throw new AppError(
      400,
      `تحتوي البيانات على ${invalidRows.length} صف غير صالح. مثال: صف ${invalidRows[0].rowNumber}: ${invalidRows[0].error}`,
      'VALIDATION_FAILED',
      { rejectedRows: invalidRows.slice(0, 50) }
    );
  }

  const validRows = normalizedRows.filter((r) => r.valid);
  const rejectedRows = invalidRows.map((r) => ({ rowNumber: r.rowNumber, name: r.name || '', reason: r.error }));

  if (validRows.length === 0) {
    throw new AppError(
      400,
      `جميع الصفوف (${invalidRows.length}) تحتوي على أخطاء ولا توجد صفوف صالحة للاستيراد.`,
      'NO_VALID_ROWS',
      { rejectedRows: rejectedRows.slice(0, 50) }
    );
  }

  const scopedIdem = buildScopedIdemKey(`excel_import:${entityType}`, actor, rawIdempotencyKey);

  if (await isPgMode()) {
    const result = await withTransaction(async (client) => {
      if (scopedIdem) {
        const cached = await findPgIdempotency(client, scopedIdem);
        if (cached) {
          return { ...cached, deduplicated: true };
        }
      }

      const recordOps = [];
      let createdCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;
      const skippedDetails = [];

      if (entityType === 'customers') {
        const exRes = await client.query(`SELECT * FROM customers`);
        const existingList = exRes.rows || [];
        const byCode = new Map();
        const byPhone = new Map();
        const byName = new Map();
        const usedCodesLower = new Set();
        const codeCounter = { value: existingList.length + 1000 };

        for (const c of existingList) {
          if (c.code) {
            const lc = String(c.code).trim().toLowerCase();
            byCode.set(lc, c);
            usedCodesLower.add(lc);
          }
          const nph = c.normalized_phone || normalizePhoneDigits(c.phone);
          if (nph && !byPhone.has(nph)) byPhone.set(nph, c);
          const nname = normalizeText(c.name);
          if (nname && !byName.has(nname)) byName.set(nname, c);
        }

        const newCustomers = [];
        const newIdentities = [];
        const newIdentityRoles = [];

        for (const item of validRows) {
          const codeKey = item.code ? item.code.toLowerCase() : '';
          let match =
            (codeKey && byCode.get(codeKey)) ||
            (item.normalizedPhone && byPhone.get(item.normalizedPhone)) ||
            byName.get(normalizeText(item.name)) ||
            null;

          if (match) {
            const resolvedAction =
              item.action === 'skip' || item.action === 'update'
                ? item.action
                : duplicateMode === 'update'
                ? 'update'
                : 'skip';
            if (resolvedAction !== 'update') {
              skippedCount += 1;
              skippedDetails.push({ rowNumber: item.rowNumber, name: item.name, reason: 'duplicate_skipped', existingId: match.id });
              continue;
            }

            const prevSnapshot = {
              name: match.name,
              shop_name: match.shop_name,
              phone: match.phone,
              secondary_phone: match.secondary_phone,
              phones: match.phones,
              address: match.address,
              governorate: match.governorate,
              area: match.area,
              city: match.city,
              customer_group: match.customer_group,
              opening_balance: Number(match.opening_balance || 0),
              current_balance: Number(match.current_balance || 0),
              credit_limit: match.credit_limit,
              allow_credit: match.allow_credit,
              notes: match.notes,
              version: Number(match.version || 1),
            };

            const nextPhone = item.phone || match.phone || '';
            const nextSecondary = item.secondaryPhone || match.secondary_phone || null;
            const nextPhones = normalizeCustomerPhonesList(match.phones, nextPhone, nextSecondary || '');
            let nextOpening = Number(match.opening_balance || 0);
            let nextCurrent = Number(match.current_balance || 0);
            if (allowUpdateBalancesAndStock && item.openingBalanceProvided) {
              const delta = round2(item.openingBalance - nextOpening);
              nextOpening = item.openingBalance;
              nextCurrent = round2(nextCurrent + delta);
            }
            const nextCreditLimit = item.creditLimitProvided ? item.creditLimit : match.credit_limit;
            const nextAllowCredit = item.allowCreditProvided ? item.allowCredit : match.allow_credit;
            const nextVersion = Number(match.version || 1) + 1;

            await client.query(
              `UPDATE customers SET
                name = $1, shop_name = $2, phone = $3, normalized_phone = $4, secondary_phone = $5, phones = $6,
                address = $7, governorate = $8, area = $9, city = $10, customer_group = $11,
                opening_balance = $12, current_balance = $13, credit_limit = $14, allow_credit = $15,
                notes = $16, import_batch_id = $17, source_file_name = $18, version = $19, updated_at = $20
               WHERE id = $21`,
              [
                item.name || match.name,
                item.shopName || match.shop_name || null,
                nextPhone,
                normalizePhoneDigits(nextPhone),
                nextSecondary,
                JSON.stringify(nextPhones),
                item.address || match.address || '',
                item.governorate || match.governorate || '',
                item.area || match.area || null,
                item.city || match.city || '',
                item.customerGroup || match.customer_group || '',
                nextOpening,
                nextCurrent,
                nextCreditLimit,
                nextAllowCredit,
                item.notes || match.notes || '',
                batchId,
                fileName,
                nextVersion,
                now,
                match.id,
              ]
            );

            match.version = nextVersion;
            match.name = item.name || match.name;
            match.opening_balance = nextOpening;
            match.current_balance = nextCurrent;

            recordOps.push({
              op: 'updated',
              id: match.id,
              code: match.code,
              name: match.name,
              appliedVersion: nextVersion,
              previousSnapshot: prevSnapshot,
            });
            updatedCount += 1;
            continue;
          }

          if (item.action === 'skip') {
            skippedCount += 1;
            skippedDetails.push({ rowNumber: item.rowNumber, name: item.name, reason: 'manual_skip' });
            continue;
          }

          const finalCode =
            item.code && !usedCodesLower.has(item.code.toLowerCase())
              ? (usedCodesLower.add(item.code.toLowerCase()), item.code)
              : generateSequentialCode('CUS', codeCounter, usedCodesLower);
          const id = generateServerId('CUS');
          const idnId = generateServerId('IDN');
          const idrId = generateServerId('IDR');
          const phonesList = normalizeCustomerPhonesList([], item.phone, item.secondaryPhone);

          const rowRec = {
            id,
            code: finalCode,
            identity_id: idnId,
            name: item.name,
            phone: item.phone,
            normalized_phone: item.normalizedPhone,
            secondary_phone: item.secondaryPhone || null,
            phones: JSON.stringify(phonesList),
            shop_name: item.shopName || null,
            address: item.address || '',
            governorate: item.governorate || '',
            area: item.area || null,
            city: item.city || '',
            opening_balance: item.openingBalance,
            current_balance: item.openingBalance,
            credit_limit: item.creditLimit,
            allow_credit: item.allowCredit,
            customer_group: item.customerGroup || '',
            notes: item.notes || '',
            status: item.status || 'active',
            import_batch_id: batchId,
            imported_from_file: true,
            source_file_name: fileName,
          };

          newCustomers.push(rowRec);
          newIdentities.push({
            id: idnId,
            identity_type: item.shopName ? 'organization' : 'person',
            full_name: item.name,
            primary_phone: item.phone || '',
            normalized_phone: item.normalizedPhone || '',
            secondary_phone: item.secondaryPhone || '',
            address: item.address || '',
            notes: item.notes || '',
          });
          newIdentityRoles.push({
            id: idrId,
            identity_id: idnId,
            role_key: 'customer',
            linked_record_type: 'customer',
            linked_record_id: id,
          });

          byCode.set(finalCode.toLowerCase(), rowRec);
          if (item.normalizedPhone && !byPhone.has(item.normalizedPhone)) byPhone.set(item.normalizedPhone, rowRec);
          const nn = normalizeText(item.name);
          if (nn && !byName.has(nn)) byName.set(nn, rowRec);

          recordOps.push({ op: 'created', id, code: finalCode, name: item.name, identityId: idnId });
          createdCount += 1;
        }

        for (let i = 0; i < newIdentities.length; i += CHUNK_SIZE) {
          const chunk = newIdentities.slice(i, i + CHUNK_SIZE);
          const vals = [];
          const placeholders = chunk
            .map((idn, idx) => {
              const b = idx * 9;
              vals.push(
                idn.id,
                idn.identity_type,
                idn.full_name,
                idn.primary_phone,
                idn.normalized_phone,
                idn.secondary_phone,
                idn.address,
                idn.notes,
                now
              );
              return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},'active',$${b + 8},$${b + 9},$${b + 9})`;
            })
            .join(',');
          await client.query(
            `INSERT INTO identities (id, identity_type, full_name, primary_phone, normalized_phone, secondary_phone, address, status, notes, created_at, updated_at)
             VALUES ${placeholders}`,
            vals
          );
        }

        for (let i = 0; i < newCustomers.length; i += CHUNK_SIZE) {
          const chunk = newCustomers.slice(i, i + CHUNK_SIZE);
          const vals = [];
          const placeholders = chunk
            .map((c, idx) => {
              const b = idx * 23;
              vals.push(
                c.id,
                c.code,
                c.identity_id,
                c.name,
                c.phone,
                c.normalized_phone,
                c.secondary_phone,
                c.phones,
                c.shop_name,
                c.address,
                c.governorate,
                c.area,
                c.city,
                c.opening_balance,
                c.current_balance,
                c.credit_limit,
                c.allow_credit,
                c.customer_group,
                c.notes,
                c.status,
                c.import_batch_id,
                c.source_file_name,
                now
              );
              return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12},$${b + 13},$${b + 14},$${b + 15},$${b + 16},$${b + 17},$${b + 18},'{}'::jsonb,$${b + 19},$${b + 20},$${b + 21},TRUE,$${b + 22},$${b + 23},$${b + 23})`;
            })
            .join(',');
          await client.query(
            `INSERT INTO customers (
              id, code, identity_id, name, phone, normalized_phone, secondary_phone, phones, shop_name,
              address, governorate, area, city, opening_balance, current_balance, credit_limit, allow_credit,
              customer_group, price_history, notes, status, import_batch_id, imported_from_file, source_file_name,
              created_at, updated_at
            ) VALUES ${placeholders}`,
            vals
          );
        }

        for (let i = 0; i < newIdentityRoles.length; i += CHUNK_SIZE) {
          const chunk = newIdentityRoles.slice(i, i + CHUNK_SIZE);
          const vals = [];
          const placeholders = chunk
            .map((r, idx) => {
              const b = idx * 6;
              vals.push(r.id, r.identity_id, r.role_key, r.linked_record_type, r.linked_record_id, now);
              return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},TRUE,'active',$${b + 6},$${b + 6})`;
            })
            .join(',');
          await client.query(
            `INSERT INTO identity_roles (id, identity_id, role_key, linked_record_type, linked_record_id, is_primary, status, created_at, updated_at)
             VALUES ${placeholders}`,
            vals
          );
        }
      } else if (entityType === 'suppliers') {
        const exRes = await client.query(`SELECT * FROM suppliers`);
        const existingList = exRes.rows || [];
        const byCode = new Map();
        const byPhone = new Map();
        const byName = new Map();
        const usedCodesLower = new Set();
        const codeCounter = { value: existingList.length + 2000 };

        for (const s of existingList) {
          if (s.code) {
            const lc = String(s.code).trim().toLowerCase();
            byCode.set(lc, s);
            usedCodesLower.add(lc);
          }
          const nph = s.normalized_phone || normalizePhoneDigits(s.phone);
          if (nph && !byPhone.has(nph)) byPhone.set(nph, s);
          const nname = normalizeText(s.name);
          if (nname && !byName.has(nname)) byName.set(nname, s);
        }

        const newSuppliers = [];
        const newIdentities = [];
        const newIdentityRoles = [];

        for (const item of validRows) {
          const codeKey = item.code ? item.code.toLowerCase() : '';
          const match =
            (codeKey && byCode.get(codeKey)) ||
            (item.normalizedPhone && byPhone.get(item.normalizedPhone)) ||
            byName.get(normalizeText(item.name)) ||
            null;

          if (match) {
            const resolvedAction =
              item.action === 'skip' || item.action === 'update'
                ? item.action
                : duplicateMode === 'update'
                ? 'update'
                : 'skip';
            if (resolvedAction !== 'update') {
              skippedCount += 1;
              skippedDetails.push({ rowNumber: item.rowNumber, name: item.name, reason: 'duplicate_skipped', existingId: match.id });
              continue;
            }

            const prevSnapshot = {
              name: match.name,
              company_name: match.company_name,
              phone: match.phone,
              secondary_phone: match.secondary_phone,
              address: match.address,
              governorate: match.governorate,
              area: match.area,
              contact_info: match.contact_info,
              opening_balance: Number(match.opening_balance || 0),
              current_balance: Number(match.current_balance || 0),
              notes: match.notes,
              version: Number(match.version || 1),
            };

            const nextPhone = item.phone || match.phone || '';
            let nextOpening = Number(match.opening_balance || 0);
            let nextCurrent = Number(match.current_balance || 0);
            if (allowUpdateBalancesAndStock && item.openingBalanceProvided) {
              const delta = round2(item.openingBalance - nextOpening);
              nextOpening = item.openingBalance;
              nextCurrent = round2(nextCurrent + delta);
            }
            const nextVersion = Number(match.version || 1) + 1;

            await client.query(
              `UPDATE suppliers SET
                name = $1, company_name = $2, phone = $3, secondary_phone = $4, normalized_phone = $5,
                address = $6, governorate = $7, area = $8, contact_info = $9,
                opening_balance = $10, current_balance = $11, notes = $12,
                import_batch_id = $13, source_file_name = $14, version = $15, updated_at = $16
               WHERE id = $17`,
              [
                item.name || match.name,
                item.companyName || match.company_name || '',
                nextPhone,
                item.secondaryPhone || match.secondary_phone || null,
                normalizePhoneDigits(nextPhone),
                item.address || match.address || '',
                item.governorate || match.governorate || '',
                item.area || match.area || '',
                item.contactInfo || match.contact_info || '',
                nextOpening,
                nextCurrent,
                item.notes || match.notes || '',
                batchId,
                fileName,
                nextVersion,
                now,
                match.id,
              ]
            );

            match.version = nextVersion;
            match.name = item.name || match.name;
            match.opening_balance = nextOpening;
            match.current_balance = nextCurrent;

            recordOps.push({
              op: 'updated',
              id: match.id,
              code: match.code,
              name: match.name,
              appliedVersion: nextVersion,
              previousSnapshot: prevSnapshot,
            });
            updatedCount += 1;
            continue;
          }

          if (item.action === 'skip') {
            skippedCount += 1;
            skippedDetails.push({ rowNumber: item.rowNumber, name: item.name, reason: 'manual_skip' });
            continue;
          }

          const finalCode =
            item.code && !usedCodesLower.has(item.code.toLowerCase())
              ? (usedCodesLower.add(item.code.toLowerCase()), item.code)
              : generateSequentialCode('SUPP', codeCounter, usedCodesLower);
          const id = generateServerId('SUPP');
          const idnId = generateServerId('IDN');
          const idrId = generateServerId('IDR');

          const rowRec = {
            id,
            code: finalCode,
            identity_id: idnId,
            name: item.name,
            company_name: item.companyName || '',
            phone: item.phone,
            secondary_phone: item.secondaryPhone || null,
            normalized_phone: item.normalizedPhone,
            address: item.address || '',
            governorate: item.governorate || '',
            area: item.area || '',
            contact_info: item.contactInfo || '',
            opening_balance: item.openingBalance,
            current_balance: item.openingBalance,
            notes: item.notes || '',
            status: item.status || 'active',
            import_batch_id: batchId,
            imported_from_file: true,
            source_file_name: fileName,
          };

          newSuppliers.push(rowRec);
          newIdentities.push({
            id: idnId,
            identity_type: item.companyName ? 'organization' : 'person',
            full_name: item.name,
            primary_phone: item.phone || '',
            normalized_phone: item.normalizedPhone || '',
            secondary_phone: item.secondaryPhone || '',
            address: item.address || '',
            notes: item.notes || '',
          });
          newIdentityRoles.push({
            id: idrId,
            identity_id: idnId,
            role_key: 'supplier',
            linked_record_type: 'supplier',
            linked_record_id: id,
          });

          byCode.set(finalCode.toLowerCase(), rowRec);
          if (item.normalizedPhone && !byPhone.has(item.normalizedPhone)) byPhone.set(item.normalizedPhone, rowRec);
          const nn = normalizeText(item.name);
          if (nn && !byName.has(nn)) byName.set(nn, rowRec);

          recordOps.push({ op: 'created', id, code: finalCode, name: item.name, identityId: idnId });
          createdCount += 1;
        }

        for (let i = 0; i < newIdentities.length; i += CHUNK_SIZE) {
          const chunk = newIdentities.slice(i, i + CHUNK_SIZE);
          const vals = [];
          const placeholders = chunk
            .map((idn, idx) => {
              const b = idx * 9;
              vals.push(
                idn.id,
                idn.identity_type,
                idn.full_name,
                idn.primary_phone,
                idn.normalized_phone,
                idn.secondary_phone,
                idn.address,
                idn.notes,
                now
              );
              return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},'active',$${b + 8},$${b + 9},$${b + 9})`;
            })
            .join(',');
          await client.query(
            `INSERT INTO identities (id, identity_type, full_name, primary_phone, normalized_phone, secondary_phone, address, status, notes, created_at, updated_at)
             VALUES ${placeholders}`,
            vals
          );
        }

        for (let i = 0; i < newSuppliers.length; i += CHUNK_SIZE) {
          const chunk = newSuppliers.slice(i, i + CHUNK_SIZE);
          const vals = [];
          const placeholders = chunk
            .map((s, idx) => {
              const b = idx * 19;
              vals.push(
                s.id,
                s.code,
                s.identity_id,
                s.name,
                s.company_name,
                s.phone,
                s.secondary_phone,
                s.normalized_phone,
                s.address,
                s.governorate,
                s.area,
                s.contact_info,
                s.opening_balance,
                s.current_balance,
                s.notes,
                s.status,
                s.import_batch_id,
                s.source_file_name,
                now
              );
              return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12},$${b + 13},$${b + 14},$${b + 15},$${b + 16},$${b + 17},TRUE,$${b + 18},$${b + 19},$${b + 19})`;
            })
            .join(',');
          await client.query(
            `INSERT INTO suppliers (
              id, code, identity_id, name, company_name, phone, secondary_phone, normalized_phone,
              address, governorate, area, contact_info, opening_balance, current_balance,
              notes, status, import_batch_id, imported_from_file, source_file_name, created_at, updated_at
            ) VALUES ${placeholders}`,
            vals
          );
        }

        for (let i = 0; i < newIdentityRoles.length; i += CHUNK_SIZE) {
          const chunk = newIdentityRoles.slice(i, i + CHUNK_SIZE);
          const vals = [];
          const placeholders = chunk
            .map((r, idx) => {
              const b = idx * 6;
              vals.push(r.id, r.identity_id, r.role_key, r.linked_record_type, r.linked_record_id, now);
              return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},TRUE,'active',$${b + 6},$${b + 6})`;
            })
            .join(',');
          await client.query(
            `INSERT INTO identity_roles (id, identity_id, role_key, linked_record_type, linked_record_id, is_primary, status, created_at, updated_at)
             VALUES ${placeholders}`,
            vals
          );
        }
      } else {
        // Products import
        const [exProdRes, grpRes, catRes, untRes, whRes] = await Promise.all([
          client.query(`SELECT * FROM products`),
          client.query(`SELECT * FROM product_groups`),
          client.query(`SELECT * FROM product_categories`),
          client.query(`SELECT * FROM product_units_catalog`),
          client.query(`SELECT * FROM warehouses ORDER BY is_default DESC, created_at ASC`),
        ]);

        const warehouses = whRes.rows || [];
        const targetWh =
          (defaultWarehouseId && warehouses.find((w) => w.id === defaultWarehouseId)) ||
          warehouses.find((w) => w.is_default) ||
          warehouses[0] ||
          null;

        const existingList = exProdRes.rows || [];
        const byCode = new Map();
        const byBarcode = new Map();
        const byName = new Map();
        const usedCodesLower = new Set();
        const codeCounter = { value: existingList.length + 1000 };

        for (const p of existingList) {
          if (p.code) {
            const lc = String(p.code).trim().toLowerCase();
            byCode.set(lc, p);
            usedCodesLower.add(lc);
          }
          if (p.barcode) {
            const lbc = String(p.barcode).trim().toLowerCase();
            if (!byBarcode.has(lbc)) byBarcode.set(lbc, p);
          }
          const nn = normalizeArabicProductText(p.name);
          if (nn && !byName.has(nn)) byName.set(nn, p);
        }

        const groupsByNorm = new Map();
        for (const g of grpRes.rows || []) {
          groupsByNorm.set(g.normalized_name || normalizeArabicProductText(g.name), g);
        }
        const catsByKey = new Map();
        for (const c of catRes.rows || []) {
          const gk = String(c.group_id || '');
          const nk = c.normalized_name || normalizeArabicProductText(c.name);
          catsByKey.set(`${gk}::${nk}`, c);
        }
        const unitsByNorm = new Map();
        for (const u of untRes.rows || []) {
          unitsByNorm.set(u.normalized_name || normalizeArabicProductText(u.name), u);
        }

        const ensureGroup = async (groupName) => {
          const clean = cleanStr(groupName, 120);
          if (!clean) return { id: null, name: '' };
          const norm = normalizeArabicProductText(clean);
          const found = groupsByNorm.get(norm);
          if (found) return { id: found.id, name: found.name };
          const id = generateServerId('GRP');
          await client.query(
            `INSERT INTO product_groups (id, name, normalized_name, description, status, created_at, updated_at)
             VALUES ($1,$2,$3,'','active',$4,$4)`,
            [id, clean, norm, now]
          );
          const rec = { id, name: clean, normalized_name: norm };
          groupsByNorm.set(norm, rec);
          return { id, name: clean };
        };

        const ensureCategory = async (catName, groupId, groupName) => {
          const clean = cleanStr(catName, 120) || 'عام';
          const norm = normalizeArabicProductText(clean);
          const gk = String(groupId || '');
          const key = `${gk}::${norm}`;
          const found = catsByKey.get(key);
          if (found) return { id: found.id, name: found.name };
          const id = generateServerId('CAT');
          await client.query(
            `INSERT INTO product_categories (id, name, normalized_name, group_id, group_name, description, status, created_at)
             VALUES ($1,$2,$3,$4,$5,'','active',$6)`,
            [id, clean, norm, gk, groupName || '', now]
          );
          const rec = { id, name: clean, normalized_name: norm, group_id: gk, group_name: groupName || '' };
          catsByKey.set(key, rec);
          return { id, name: clean };
        };

        const ensureUnit = async (unitName) => {
          const clean = cleanStr(unitName, 32) || 'قطعة';
          const norm = normalizeArabicProductText(clean);
          const found = unitsByNorm.get(norm);
          if (found) return { id: found.id, name: found.name };
          const id = generateServerId('UNT');
          await client.query(
            `INSERT INTO product_units_catalog (id, name, normalized_name, short_code, notes, status, created_at, updated_at)
             VALUES ($1,$2,$3,'','','active',$4,$4)`,
            [id, clean, norm, now]
          );
          const rec = { id, name: clean, normalized_name: norm };
          unitsByNorm.set(norm, rec);
          return { id, name: clean };
        };

        const newProducts = [];
        const newStockMovements = [];
        let moveSeq = 1;

        for (const item of validRows) {
          const codeKey = item.code ? item.code.toLowerCase() : '';
          const bcKey = item.barcode ? item.barcode.toLowerCase() : '';
          const match =
            (codeKey && byCode.get(codeKey)) ||
            (bcKey && byBarcode.get(bcKey)) ||
            byName.get(normalizeArabicProductText(item.name)) ||
            null;

          const grp = await ensureGroup(item.groupName);
          const cat = await ensureCategory(item.category, grp.id, grp.name);
          const unt = await ensureUnit(item.baseUnit);

          if (match) {
            const resolvedAction =
              item.action === 'skip' || item.action === 'update'
                ? item.action
                : duplicateMode === 'update'
                ? 'update'
                : 'skip';
            if (resolvedAction !== 'update') {
              skippedCount += 1;
              skippedDetails.push({ rowNumber: item.rowNumber, name: item.name, reason: 'duplicate_skipped', existingId: match.id });
              continue;
            }

            const prevSnapshot = {
              name: match.name,
              barcode: match.barcode || '',
              category: match.category,
              category_id: match.category_id,
              group_id: match.group_id,
              group_name: match.group_name,
              base_unit: match.base_unit,
              unit_id: match.unit_id,
              purchase_price: Number(match.purchase_price || 0),
              selling_price: Number(match.selling_price || 0),
              min_stock_level: Number(match.min_stock_level || 0),
              wholesale_tiers: match.wholesale_tiers || [],
              stock_per_warehouse: match.stock_per_warehouse || {},
              image: match.image || null,
              notes: match.notes || '',
              version: Number(match.version || 1),
            };

            const nextStockMap = { ...(match.stock_per_warehouse || {}) };
            if (allowUpdateBalancesAndStock && item.openingQuantityProvided && targetWh) {
              const prevQty = round3(Number(nextStockMap[targetWh.id] || 0));
              const nextQty = round3(item.openingQuantity);
              const delta = round3(nextQty - prevQty);
              nextStockMap[targetWh.id] = nextQty;
              if (Math.abs(delta) > 0.0001) {
                newStockMovements.push({
                  id: generateServerId('STK'),
                  movement_number: `IMP-ADJ-${Date.now().toString().slice(-6)}-${moveSeq++}`,
                  product_id: match.id,
                  product_name: item.name || match.name,
                  warehouse_id: targetWh.id,
                  warehouse_name: targetWh.name,
                  movement_type: 'adjustment',
                  quantity: Math.abs(delta),
                  unit: unt.name || match.base_unit,
                  unit_cost: item.purchasePriceProvided ? item.purchasePrice : Number(match.purchase_price || 0),
                  balance_before: prevQty,
                  balance_after: nextQty,
                  notes: `تعديل مخزون عبر استيراد Excel (${fileName})`,
                });
              }
            }

            const nextBarcode = item.barcode || match.barcode || '';
            const mergedTiers =
              item.wholesaleTiers.length > 0
                ? normalizeWholesaleTiers(item.wholesaleTiers, match.id)
                : match.wholesale_tiers || [];
            const nextVersion = Number(match.version || 1) + 1;

            await client.query(
              `UPDATE products SET
                name = $1, barcode = $2, category = $3, category_id = $4, group_id = $5, group_name = $6,
                base_unit = $7, unit_id = $8, brand = COALESCE($9, brand),
                purchase_price = $10, selling_price = $11, wholesale_tiers = $12,
                min_stock_level = $13, stock_per_warehouse = $14, image = COALESCE($15, image),
                notes = $16, import_batch_id = $17, source_file_name = $18, version = $19, updated_at = $20
               WHERE id = $21`,
              [
                item.name || match.name,
                nextBarcode,
                cat.name,
                cat.id,
                grp.id || match.group_id || null,
                grp.name || match.group_name || '',
                unt.name,
                unt.id,
                item.brand || null,
                item.purchasePriceProvided ? item.purchasePrice : Number(match.purchase_price || 0),
                item.sellingPriceProvided ? item.sellingPrice : Number(match.selling_price || 0),
                JSON.stringify(mergedTiers),
                item.minStockProvided ? item.minStockLevel : Number(match.min_stock_level || 0),
                JSON.stringify(nextStockMap),
                item.image || null,
                item.notes || match.notes || '',
                batchId,
                fileName,
                nextVersion,
                now,
                match.id,
              ]
            );

            match.version = nextVersion;
            match.name = item.name || match.name;
            match.stock_per_warehouse = nextStockMap;

            recordOps.push({
              op: 'updated',
              id: match.id,
              code: match.code,
              name: match.name,
              appliedVersion: nextVersion,
              previousSnapshot: prevSnapshot,
            });
            updatedCount += 1;
            continue;
          }

          if (item.action === 'skip') {
            skippedCount += 1;
            skippedDetails.push({ rowNumber: item.rowNumber, name: item.name, reason: 'manual_skip' });
            continue;
          }

          const finalCode =
            item.code && !usedCodesLower.has(item.code.toLowerCase())
              ? (usedCodesLower.add(item.code.toLowerCase()), item.code)
              : generateSequentialCode('PRD', codeCounter, usedCodesLower);
          const id = generateServerId('PRD');
          const tiers = normalizeWholesaleTiers(item.wholesaleTiers, id);
          const stockMap = {};
          if (targetWh && item.openingQuantity > 0) {
            stockMap[targetWh.id] = round3(item.openingQuantity);
            newStockMovements.push({
              id: generateServerId('STK'),
              movement_number: `OPEN-${Date.now().toString().slice(-6)}-${moveSeq++}`,
              product_id: id,
              product_name: item.name,
              warehouse_id: targetWh.id,
              warehouse_name: targetWh.name,
              movement_type: 'opening',
              quantity: round3(item.openingQuantity),
              unit: unt.name,
              unit_cost: item.purchasePrice,
              balance_before: 0,
              balance_after: round3(item.openingQuantity),
              notes: `رصيد افتتاحي من استيراد Excel (${fileName})`,
            });
          }

          const rowRec = {
            id,
            code: finalCode,
            barcode: item.barcode || '',
            name: item.name,
            category: cat.name,
            category_id: cat.id,
            group_id: grp.id || null,
            group_name: grp.name || '',
            base_unit: unt.name,
            unit_id: unt.id,
            brand: item.brand || '',
            wholesale_tiers: JSON.stringify(tiers),
            purchase_price: item.purchasePrice,
            selling_price: item.sellingPrice,
            min_stock_level: item.minStockLevel,
            reorder_level: item.minStockLevel,
            stock_per_warehouse: JSON.stringify(stockMap),
            image: item.image || null,
            notes: item.notes || '',
            status: item.status || 'active',
            import_batch_id: batchId,
            source_file_name: fileName,
          };

          newProducts.push(rowRec);
          byCode.set(finalCode.toLowerCase(), rowRec);
          if (item.barcode) byBarcode.set(item.barcode.toLowerCase(), rowRec);
          const nn = normalizeArabicProductText(item.name);
          if (nn && !byName.has(nn)) byName.set(nn, rowRec);

          recordOps.push({ op: 'created', id, code: finalCode, name: item.name });
          createdCount += 1;
        }

        for (let i = 0; i < newProducts.length; i += CHUNK_SIZE) {
          const chunk = newProducts.slice(i, i + CHUNK_SIZE);
          const vals = [];
          const placeholders = chunk
            .map((p, idx) => {
              const b = idx * 23;
              vals.push(
                p.id,
                p.code,
                p.barcode,
                p.name,
                p.category,
                p.category_id,
                p.group_id,
                p.group_name,
                p.base_unit,
                p.unit_id,
                p.brand,
                p.wholesale_tiers,
                p.purchase_price,
                p.selling_price,
                p.min_stock_level,
                p.reorder_level,
                p.stock_per_warehouse,
                p.image,
                p.notes,
                p.status,
                p.import_batch_id,
                p.source_file_name,
                now
              );
              return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12},$${b + 13},$${b + 14},$${b + 15},$${b + 16},$${b + 17},$${b + 18},$${b + 19},$${b + 20},$${b + 21},TRUE,$${b + 22},$${b + 23},$${b + 23})`;
            })
            .join(',');
          await client.query(
            `INSERT INTO products (
              id, code, barcode, name, category, category_id, group_id, group_name, base_unit, unit_id,
              brand, wholesale_tiers, purchase_price, selling_price, min_stock_level, reorder_level,
              stock_per_warehouse, image, notes, status, import_batch_id, imported_from_file, source_file_name,
              created_at, updated_at
            ) VALUES ${placeholders}`,
            vals
          );
        }

        for (let i = 0; i < newStockMovements.length; i += CHUNK_SIZE) {
          const chunk = newStockMovements.slice(i, i + CHUNK_SIZE);
          const mvVals = [];
          const mvPlaceholders = chunk
            .map((sm, idx) => {
              const b = idx * 18;
              mvVals.push(
                sm.id,
                sm.movement_number,
                today,
                sm.product_id,
                sm.product_name,
                sm.warehouse_id,
                sm.warehouse_name,
                sm.movement_type,
                sm.quantity,
                sm.unit,
                sm.unit_cost,
                sm.balance_before,
                sm.balance_after,
                sm.movement_type === 'opening' ? 'opening' : 'adjustment',
                sm.notes,
                actor.id,
                actor.fullName || actor.username,
                now
              );
              return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},1,$${b + 11},$${b + 12},$${b + 13},$${b + 14},$${b + 15},$${b + 16},$${b + 17},$${b + 18})`;
            })
            .join(',');
          await client.query(
            `INSERT INTO stock_movements (
              id, movement_number, date, product_id, product_name, warehouse_id, warehouse_name,
              movement_type, quantity, unit, unit_factor, unit_cost, balance_before, balance_after,
              related_doc_type, notes, created_by_user_id, created_by, created_at
            ) VALUES ${mvPlaceholders}`,
            mvVals
          );
        }
      }

      const summary = {
        rejectedCount: rejectedRows.length,
        rejectedRows: rejectedRows.slice(0, 100),
        skippedDetails: skippedDetails.slice(0, 100),
      };

      await client.query(
        `INSERT INTO import_batches (
          id, entity_type, source_program, file_name, sheet_name, duplicate_mode, allow_update_balances_and_stock,
          default_warehouse_id, total_rows, created_count, updated_count, skipped_count, error_count,
          status, mapping, record_ops, summary, idempotency_key, created_by_user_id, created_by_name, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'committed',$14,$15,$16,$17,$18,$19,$20)`,
        [
          batchId,
          entityType,
          sourceProgram,
          fileName,
          sheetName,
          duplicateMode,
          allowUpdateBalancesAndStock,
          defaultWarehouseId || null,
          rawRows.length,
          createdCount,
          updatedCount,
          skippedCount,
          rejectedRows.length,
          JSON.stringify(mapping),
          JSON.stringify(recordOps),
          JSON.stringify(summary),
          scopedIdem || null,
          actor.id,
          actor.fullName || actor.username,
          now,
        ]
      );

      const batchRow = await client.query(`SELECT * FROM import_batches WHERE id = $1`, [batchId]);
      const responseObj = {
        batch: mapPgBatchRow(batchRow.rows[0]),
        createdCount,
        updatedCount,
        skippedCount,
        errorCount: rejectedRows.length,
        rejectedRows: rejectedRows.slice(0, 100),
        skippedDetails: skippedDetails.slice(0, 100),
      };

      if (scopedIdem) {
        await savePgIdempotency(client, scopedIdem, actor, `excel_import:${entityType}`, responseObj);
      }
      return responseObj;
    });

    if (!result.deduplicated) {
      await recordAuditLog({
        userId: actor.id,
        userName: actor.fullName,
        action: `استيراد ${entityTypeArabic(entityType)} من Excel (${fileName}): إضافة ${result.createdCount}، تحديث ${result.updatedCount}، تخطي ${result.skippedCount}`,
        module: 'استيراد البيانات',
        recordId: result.batch.id,
      });
    }
    return result;
  }

  // JSON Ledger mode
  const result = await withJsonTransaction((db) => {
    if (scopedIdem) {
      const cached = findJsonIdempotency(scopedIdem);
      if (cached) return { ...cached, deduplicated: true };
    }
    if (!Array.isArray(db.importBatches)) db.importBatches = [];
    if (!Array.isArray(db.identities)) db.identities = [];
    if (!Array.isArray(db.identityRoles)) db.identityRoles = [];

    const recordOps = [];
    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    const skippedDetails = [];

    if (entityType === 'customers') {
      const byCode = new Map();
      const byPhone = new Map();
      const byName = new Map();
      const usedCodesLower = new Set();
      const codeCounter = { value: (db.customers || []).length + 1000 };

      for (const c of db.customers || []) {
        if (c.code) {
          const lc = String(c.code).trim().toLowerCase();
          byCode.set(lc, c);
          usedCodesLower.add(lc);
        }
        const nph = normalizePhoneDigits(c.phone);
        if (nph && !byPhone.has(nph)) byPhone.set(nph, c);
        const nn = normalizeText(c.name);
        if (nn && !byName.has(nn)) byName.set(nn, c);
      }

      for (const item of validRows) {
        const codeKey = item.code ? item.code.toLowerCase() : '';
        const match =
          (codeKey && byCode.get(codeKey)) ||
          (item.normalizedPhone && byPhone.get(item.normalizedPhone)) ||
          byName.get(normalizeText(item.name)) ||
          null;

        if (match) {
          const resolvedAction =
            item.action === 'skip' || item.action === 'update'
              ? item.action
              : duplicateMode === 'update'
              ? 'update'
              : 'skip';
          if (resolvedAction !== 'update') {
            skippedCount += 1;
            skippedDetails.push({ rowNumber: item.rowNumber, name: item.name, reason: 'duplicate_skipped', existingId: match.id });
            continue;
          }
          const prevSnapshot = structuredClone({
            name: match.name,
            shopName: match.shopName,
            phone: match.phone,
            secondaryPhone: match.secondaryPhone,
            phones: match.phones,
            address: match.address,
            governorate: match.governorate,
            area: match.area,
            city: match.city,
            customerGroup: match.customerGroup,
            openingBalance: Number(match.openingBalance || 0),
            currentBalance: Number(match.currentBalance || 0),
            creditLimit: match.creditLimit,
            allowCredit: match.allowCredit,
            notes: match.notes,
            version: Number(match.version || 1),
          });
          if (item.name) match.name = item.name;
          if (item.shopName) match.shopName = item.shopName;
          if (item.phone) match.phone = item.phone;
          if (item.secondaryPhone) match.secondaryPhone = item.secondaryPhone;
          match.phones = normalizeCustomerPhonesList(match.phones, match.phone, match.secondaryPhone || '');
          if (item.address) match.address = item.address;
          if (item.governorate) match.governorate = item.governorate;
          if (item.area) match.area = item.area;
          if (item.city) match.city = item.city;
          if (item.customerGroup) match.customerGroup = item.customerGroup;
          if (item.creditLimitProvided) match.creditLimit = item.creditLimit ?? undefined;
          if (item.allowCreditProvided) match.allowCredit = item.allowCredit;
          if (item.notes) match.notes = item.notes;
          if (allowUpdateBalancesAndStock && item.openingBalanceProvided) {
            const delta = round2(item.openingBalance - Number(match.openingBalance || 0));
            match.openingBalance = item.openingBalance;
            match.currentBalance = round2(Number(match.currentBalance || 0) + delta);
          }
          match.importBatchId = batchId;
          match.sourceFileName = fileName;
          match.version = Number(match.version || 1) + 1;
          match.updatedAt = now;
          recordOps.push({
            op: 'updated',
            id: match.id,
            code: match.code,
            name: match.name,
            appliedVersion: match.version,
            previousSnapshot: prevSnapshot,
          });
          updatedCount += 1;
          continue;
        }

        if (item.action === 'skip') {
          skippedCount += 1;
          skippedDetails.push({ rowNumber: item.rowNumber, name: item.name, reason: 'manual_skip' });
          continue;
        }

        const finalCode =
          item.code && !usedCodesLower.has(item.code.toLowerCase())
            ? (usedCodesLower.add(item.code.toLowerCase()), item.code)
            : generateSequentialCode('CUS', codeCounter, usedCodesLower);
        const id = generateServerId('CUS');
        const idnId = generateServerId('IDN');
        const created = {
          id,
          code: finalCode,
          identityId: idnId,
          name: item.name,
          shopName: item.shopName || undefined,
          phone: item.phone,
          secondaryPhone: item.secondaryPhone || undefined,
          phones: normalizeCustomerPhonesList([], item.phone, item.secondaryPhone),
          address: item.address || '',
          governorate: item.governorate || undefined,
          area: item.area || undefined,
          city: item.city || undefined,
          customerGroup: item.customerGroup || undefined,
          openingBalance: item.openingBalance,
          currentBalance: item.openingBalance,
          ...(item.creditLimit ? { creditLimit: item.creditLimit } : {}),
          allowCredit: item.allowCredit,
          priceHistory: {},
          notes: item.notes || '',
          status: item.status || 'active',
          importBatchId: batchId,
          importedFromFile: true,
          sourceFileName: fileName,
          version: 1,
          createdAt: now,
          updatedAt: now,
        };
        db.customers.unshift(created);
        db.identities.unshift({
          id: idnId,
          identityType: item.shopName ? 'organization' : 'person',
          fullName: item.name,
          primaryPhone: item.phone || '',
          normalizedPhone: item.normalizedPhone || '',
          secondaryPhone: item.secondaryPhone || '',
          address: item.address || '',
          status: 'active',
          notes: item.notes || '',
          createdAt: now,
          updatedAt: now,
        });
        db.identityRoles.unshift({
          id: generateServerId('IDR'),
          identityId: idnId,
          roleKey: 'customer',
          linkedRecordType: 'customer',
          linkedRecordId: id,
          isPrimary: true,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        });
        byCode.set(finalCode.toLowerCase(), created);
        if (item.normalizedPhone && !byPhone.has(item.normalizedPhone)) byPhone.set(item.normalizedPhone, created);
        const nn = normalizeText(item.name);
        if (nn && !byName.has(nn)) byName.set(nn, created);
        recordOps.push({ op: 'created', id, code: finalCode, name: item.name, identityId: idnId });
        createdCount += 1;
      }
    } else if (entityType === 'suppliers') {
      const byCode = new Map();
      const byPhone = new Map();
      const byName = new Map();
      const usedCodesLower = new Set();
      const codeCounter = { value: (db.suppliers || []).length + 2000 };

      for (const s of db.suppliers || []) {
        if (s.code) {
          const lc = String(s.code).trim().toLowerCase();
          byCode.set(lc, s);
          usedCodesLower.add(lc);
        }
        const nph = normalizePhoneDigits(s.phone);
        if (nph && !byPhone.has(nph)) byPhone.set(nph, s);
        const nn = normalizeText(s.name);
        if (nn && !byName.has(nn)) byName.set(nn, s);
      }

      for (const item of validRows) {
        const codeKey = item.code ? item.code.toLowerCase() : '';
        const match =
          (codeKey && byCode.get(codeKey)) ||
          (item.normalizedPhone && byPhone.get(item.normalizedPhone)) ||
          byName.get(normalizeText(item.name)) ||
          null;

        if (match) {
          const resolvedAction =
            item.action === 'skip' || item.action === 'update'
              ? item.action
              : duplicateMode === 'update'
              ? 'update'
              : 'skip';
          if (resolvedAction !== 'update') {
            skippedCount += 1;
            skippedDetails.push({ rowNumber: item.rowNumber, name: item.name, reason: 'duplicate_skipped', existingId: match.id });
            continue;
          }
          const prevSnapshot = structuredClone({
            name: match.name,
            companyName: match.companyName,
            phone: match.phone,
            secondaryPhone: match.secondaryPhone,
            address: match.address,
            governorate: match.governorate,
            area: match.area,
            contactInfo: match.contactInfo,
            openingBalance: Number(match.openingBalance || 0),
            currentBalance: Number(match.currentBalance || 0),
            notes: match.notes,
            version: Number(match.version || 1),
          });
          if (item.name) match.name = item.name;
          if (item.companyName) match.companyName = item.companyName;
          if (item.phone) match.phone = item.phone;
          if (item.secondaryPhone) match.secondaryPhone = item.secondaryPhone;
          if (item.address) match.address = item.address;
          if (item.governorate) match.governorate = item.governorate;
          if (item.area) match.area = item.area;
          if (item.contactInfo) match.contactInfo = item.contactInfo;
          if (item.notes) match.notes = item.notes;
          if (allowUpdateBalancesAndStock && item.openingBalanceProvided) {
            const delta = round2(item.openingBalance - Number(match.openingBalance || 0));
            match.openingBalance = item.openingBalance;
            match.currentBalance = round2(Number(match.currentBalance || 0) + delta);
          }
          match.importBatchId = batchId;
          match.sourceFileName = fileName;
          match.version = Number(match.version || 1) + 1;
          match.updatedAt = now;
          recordOps.push({
            op: 'updated',
            id: match.id,
            code: match.code,
            name: match.name,
            appliedVersion: match.version,
            previousSnapshot: prevSnapshot,
          });
          updatedCount += 1;
          continue;
        }

        if (item.action === 'skip') {
          skippedCount += 1;
          skippedDetails.push({ rowNumber: item.rowNumber, name: item.name, reason: 'manual_skip' });
          continue;
        }

        const finalCode =
          item.code && !usedCodesLower.has(item.code.toLowerCase())
            ? (usedCodesLower.add(item.code.toLowerCase()), item.code)
            : generateSequentialCode('SUPP', codeCounter, usedCodesLower);
        const id = generateServerId('SUPP');
        const idnId = generateServerId('IDN');
        const created = {
          id,
          code: finalCode,
          identityId: idnId,
          name: item.name,
          companyName: item.companyName || undefined,
          phone: item.phone,
          secondaryPhone: item.secondaryPhone || undefined,
          address: item.address || '',
          governorate: item.governorate || undefined,
          area: item.area || undefined,
          contactInfo: item.contactInfo || undefined,
          openingBalance: item.openingBalance,
          currentBalance: item.openingBalance,
          notes: item.notes || '',
          status: item.status || 'active',
          importBatchId: batchId,
          importedFromFile: true,
          sourceFileName: fileName,
          version: 1,
          createdAt: now,
          updatedAt: now,
        };
        db.suppliers.unshift(created);
        db.identities.unshift({
          id: idnId,
          identityType: item.companyName ? 'organization' : 'person',
          fullName: item.name,
          primaryPhone: item.phone || '',
          normalizedPhone: item.normalizedPhone || '',
          secondaryPhone: item.secondaryPhone || '',
          address: item.address || '',
          status: 'active',
          notes: item.notes || '',
          createdAt: now,
          updatedAt: now,
        });
        db.identityRoles.unshift({
          id: generateServerId('IDR'),
          identityId: idnId,
          roleKey: 'supplier',
          linkedRecordType: 'supplier',
          linkedRecordId: id,
          isPrimary: true,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        });
        byCode.set(finalCode.toLowerCase(), created);
        if (item.normalizedPhone && !byPhone.has(item.normalizedPhone)) byPhone.set(item.normalizedPhone, created);
        const nn = normalizeText(item.name);
        if (nn && !byName.has(nn)) byName.set(nn, created);
        recordOps.push({ op: 'created', id, code: finalCode, name: item.name, identityId: idnId });
        createdCount += 1;
      }
    } else {
      // Products JSON mode
      const targetWh =
        (defaultWarehouseId && (db.warehouses || []).find((w) => w.id === defaultWarehouseId)) ||
        (db.warehouses || []).find((w) => w.isDefault) ||
        (db.warehouses || [])[0] ||
        null;

      const byCode = new Map();
      const byBarcode = new Map();
      const byName = new Map();
      const usedCodesLower = new Set();
      const codeCounter = { value: (db.products || []).length + 1000 };

      for (const p of db.products || []) {
        if (p.code) {
          const lc = String(p.code).trim().toLowerCase();
          byCode.set(lc, p);
          usedCodesLower.add(lc);
        }
        if (p.barcode) {
          const lbc = String(p.barcode).trim().toLowerCase();
          if (!byBarcode.has(lbc)) byBarcode.set(lbc, p);
        }
        const nn = normalizeArabicProductText(p.name);
        if (nn && !byName.has(nn)) byName.set(nn, p);
      }

      const ensureGroupJson = (groupName) => {
        const clean = cleanStr(groupName, 120);
        if (!clean) return { id: undefined, name: '' };
        const norm = normalizeArabicProductText(clean);
        const found = (db.productGroups || []).find((g) => normalizeArabicProductText(g.name) === norm);
        if (found) return { id: found.id, name: found.name };
        const id = generateServerId('GRP');
        const rec = { id, name: clean, description: '', status: 'active', createdAt: now, updatedAt: now };
        db.productGroups.push(rec);
        return { id, name: clean };
      };

      const ensureCategoryJson = (catName, groupId, groupName) => {
        const clean = cleanStr(catName, 120) || 'عام';
        const norm = normalizeArabicProductText(clean);
        const found = (db.categories || []).find(
          (c) => String(c.groupId || '') === String(groupId || '') && normalizeArabicProductText(c.name) === norm
        );
        if (found) return { id: found.id, name: found.name };
        const id = generateServerId('CAT');
        const rec = { id, name: clean, groupId: groupId || '', groupName: groupName || '', description: '', status: 'active', createdAt: now };
        db.categories.push(rec);
        return { id, name: clean };
      };

      const ensureUnitJson = (unitName) => {
        const clean = cleanStr(unitName, 32) || 'قطعة';
        const norm = normalizeArabicProductText(clean);
        const found = (db.productUnits || []).find((u) => normalizeArabicProductText(u.name) === norm);
        if (found) return { id: found.id, name: found.name };
        const id = generateServerId('UNT');
        const rec = { id, name: clean, shortCode: '', notes: '', status: 'active', createdAt: now, updatedAt: now };
        db.productUnits.push(rec);
        return { id, name: clean };
      };

      for (const item of validRows) {
        const codeKey = item.code ? item.code.toLowerCase() : '';
        const bcKey = item.barcode ? item.barcode.toLowerCase() : '';
        const match =
          (codeKey && byCode.get(codeKey)) ||
          (bcKey && byBarcode.get(bcKey)) ||
          byName.get(normalizeArabicProductText(item.name)) ||
          null;

        const grp = ensureGroupJson(item.groupName);
        const cat = ensureCategoryJson(item.category, grp.id, grp.name);
        const unt = ensureUnitJson(item.baseUnit);

        if (match) {
          const resolvedAction =
            item.action === 'skip' || item.action === 'update'
              ? item.action
              : duplicateMode === 'update'
              ? 'update'
              : 'skip';
          if (resolvedAction !== 'update') {
            skippedCount += 1;
            skippedDetails.push({ rowNumber: item.rowNumber, name: item.name, reason: 'duplicate_skipped', existingId: match.id });
            continue;
          }
          const prevSnapshot = structuredClone({
            name: match.name,
            barcode: match.barcode || '',
            category: match.category,
            categoryId: match.categoryId,
            groupId: match.groupId,
            groupName: match.groupName,
            baseUnit: match.baseUnit,
            unitId: match.unitId,
            purchasePrice: Number(match.purchasePrice || 0),
            sellingPrice: Number(match.sellingPrice || 0),
            minStockLevel: Number(match.minStockLevel || 0),
            wholesaleTiers: match.wholesaleTiers || [],
            stockPerWarehouse: match.stockPerWarehouse || {},
            image: match.image,
            notes: match.notes || '',
            version: Number(match.version || 1),
          });
          if (item.name) match.name = item.name;
          if (item.barcode) match.barcode = item.barcode;
          match.category = cat.name;
          match.categoryId = cat.id;
          if (grp.id) {
            match.groupId = grp.id;
            match.groupName = grp.name;
          }
          match.baseUnit = unt.name;
          match.unitId = unt.id;
          if (item.brand) match.brand = item.brand;
          if (item.purchasePriceProvided) match.purchasePrice = item.purchasePrice;
          if (item.sellingPriceProvided) match.sellingPrice = item.sellingPrice;
          if (item.wholesaleTiers.length > 0) match.wholesaleTiers = normalizeWholesaleTiers(item.wholesaleTiers, match.id);
          if (item.minStockProvided) match.minStockLevel = item.minStockLevel;
          if (item.image) match.image = item.image;
          if (item.notes) match.notes = item.notes;
          if (allowUpdateBalancesAndStock && item.openingQuantityProvided && targetWh) {
            match.stockPerWarehouse = { ...(match.stockPerWarehouse || {}) };
            const prevQty = round3(Number(match.stockPerWarehouse[targetWh.id] || 0));
            const nextQty = round3(item.openingQuantity);
            const delta = round3(nextQty - prevQty);
            match.stockPerWarehouse[targetWh.id] = nextQty;
            if (Math.abs(delta) > 0.0001) {
              const mvSeq = nextJsonSequence(db, 'stockMovementNo');
              db.stockMovements.unshift({
                id: generateServerId('STK'),
                movementNumber: `STK-${String(mvSeq).padStart(5, '0')}`,
                date: today,
                type: 'adjustment',
                productId: match.id,
                productName: match.name,
                warehouseId: targetWh.id,
                warehouseName: targetWh.name,
                quantity: Math.abs(delta),
                unit: unt.name,
                unitFactor: 1,
                unitCost: match.purchasePrice || 0,
                balanceBefore: prevQty,
                balanceAfter: nextQty,
                relatedDocType: 'adjustment',
                notes: `تعديل مخزون عبر استيراد Excel (${fileName})`,
                createdByUserId: actor.id,
                createdBy: actor.fullName || actor.username,
                createdAt: now,
              });
            }
          }
          match.importBatchId = batchId;
          match.sourceFileName = fileName;
          match.version = Number(match.version || 1) + 1;
          match.updatedAt = now;
          recordOps.push({
            op: 'updated',
            id: match.id,
            code: match.code,
            name: match.name,
            appliedVersion: match.version,
            previousSnapshot: prevSnapshot,
          });
          updatedCount += 1;
          continue;
        }

        if (item.action === 'skip') {
          skippedCount += 1;
          skippedDetails.push({ rowNumber: item.rowNumber, name: item.name, reason: 'manual_skip' });
          continue;
        }

        const finalCode =
          item.code && !usedCodesLower.has(item.code.toLowerCase())
            ? (usedCodesLower.add(item.code.toLowerCase()), item.code)
            : generateSequentialCode('PRD', codeCounter, usedCodesLower) || generateNextUniqueProductCodeFromList(db.products);
        const id = generateServerId('PRD');
        const stockMap = {};
        if (targetWh && item.openingQuantity > 0) {
          stockMap[targetWh.id] = round3(item.openingQuantity);
          const mvSeq = nextJsonSequence(db, 'stockMovementNo');
          db.stockMovements.unshift({
            id: generateServerId('STK'),
            movementNumber: `STK-${String(mvSeq).padStart(5, '0')}`,
            date: today,
            type: 'opening',
            productId: id,
            productName: item.name,
            warehouseId: targetWh.id,
            warehouseName: targetWh.name,
            quantity: round3(item.openingQuantity),
            unit: unt.name,
            unitFactor: 1,
            unitCost: item.purchasePrice,
            balanceBefore: 0,
            balanceAfter: round3(item.openingQuantity),
            relatedDocType: 'opening',
            notes: `رصيد افتتاحي من استيراد Excel (${fileName})`,
            createdByUserId: actor.id,
            createdBy: actor.fullName || actor.username,
            createdAt: now,
          });
        }

        const created = {
          id,
          code: finalCode,
          barcode: item.barcode || '',
          name: item.name,
          category: cat.name,
          categoryId: cat.id,
          groupId: grp.id,
          groupName: grp.name,
          baseUnit: unt.name,
          unitId: unt.id,
          units: [],
          brand: item.brand || undefined,
          wholesaleTiers: normalizeWholesaleTiers(item.wholesaleTiers, id),
          purchasePrice: item.purchasePrice,
          sellingPrice: item.sellingPrice,
          minStockLevel: item.minStockLevel,
          reorderLevel: item.minStockLevel,
          ...(item.image ? { image: item.image } : {}),
          stockPerWarehouse: stockMap,
          notes: item.notes || '',
          status: item.status || 'active',
          importBatchId: batchId,
          importedFromFile: true,
          sourceFileName: fileName,
          version: 1,
          createdAt: now,
          updatedAt: now,
        };
        db.products.unshift(created);
        byCode.set(finalCode.toLowerCase(), created);
        if (item.barcode) byBarcode.set(item.barcode.toLowerCase(), created);
        const nn = normalizeArabicProductText(item.name);
        if (nn && !byName.has(nn)) byName.set(nn, created);
        recordOps.push({ op: 'created', id, code: finalCode, name: item.name });
        createdCount += 1;
      }
    }

    const batchRecord = {
      id: batchId,
      entityType,
      sourceProgram,
      fileName,
      sheetName,
      duplicateMode,
      allowUpdateBalancesAndStock,
      defaultWarehouseId: defaultWarehouseId || undefined,
      totalRows: rawRows.length,
      createdCount,
      updatedCount,
      skippedCount,
      errorCount: rejectedRows.length,
      status: 'committed',
      mapping,
      recordOps,
      summary: {
        rejectedCount: rejectedRows.length,
        rejectedRows: rejectedRows.slice(0, 100),
        skippedDetails: skippedDetails.slice(0, 100),
      },
      idempotencyKey: scopedIdem || undefined,
      createdByUserId: actor.id,
      createdByName: actor.fullName || actor.username,
      createdAt: now,
    };
    db.importBatches.unshift(batchRecord);

    const { recordOps: _omitOps, ...publicBatch } = batchRecord;
    const responseObj = {
      batch: publicBatch,
      createdCount,
      updatedCount,
      skippedCount,
      errorCount: rejectedRows.length,
      rejectedRows: rejectedRows.slice(0, 100),
      skippedDetails: skippedDetails.slice(0, 100),
    };
    if (scopedIdem) {
      saveJsonIdempotency(scopedIdem, responseObj);
    }
    return responseObj;
  });

  if (!result.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `استيراد ${entityTypeArabic(entityType)} من Excel (${fileName}): إضافة ${result.createdCount}، تحديث ${result.updatedCount}، تخطي ${result.skippedCount}`,
      module: 'استيراد البيانات',
      recordId: result.batch.id,
    });
  }
  return result;
}

export async function rollbackImportBatch(batchId, actor) {
  const cleanId = cleanStr(batchId, 64);
  if (!cleanId) throw new AppError(400, 'معرّف دفعة الاستيراد مطلوب', 'INVALID_BATCH_ID');
  const now = nowIso();

  if (await isPgMode()) {
    const res = await withTransaction(async (client) => {
      const bRes = await client.query(`SELECT * FROM import_batches WHERE id = $1 FOR UPDATE`, [cleanId]);
      const batch = bRes.rows[0];
      if (!batch) throw new AppError(404, 'دفعة الاستيراد غير موجودة', 'IMPORT_BATCH_NOT_FOUND');
      if (batch.status === 'rolled_back' || batch.status === 'partially_rolled_back') {
        throw new AppError(409, 'تم التراجع عن هذه الدفعة مسبقًا', 'ALREADY_ROLLED_BACK');
      }

      const entityType = batch.entity_type;
      const ops = Array.isArray(batch.record_ops) ? batch.record_ops : [];
      const createdOps = ops.filter((o) => o.op === 'created');
      const updatedOps = ops.filter((o) => o.op === 'updated');

      const createdIds = createdOps.map((o) => o.id).filter(Boolean);
      const referencedIds = new Set();

      const collectRefs = async (prefix, columnSql, suffix = '') => {
        if (createdIds.length === 0) return;
        for (let i = 0; i < createdIds.length; i += CHUNK_SIZE) {
          const chunk = createdIds.slice(i, i + CHUNK_SIZE);
          const params = [];
          const predicate = buildPgInPredicate(columnSql, chunk, params);
          const r = await client.query(`${prefix} ${predicate} ${suffix}`, params);
          for (const row of r.rows || []) {
            const val = Object.values(row)[0];
            if (val) referencedIds.add(val);
          }
        }
      };

      if (entityType === 'customers') {
        await collectRefs(`SELECT DISTINCT customer_id FROM invoices WHERE`, 'customer_id');
        await collectRefs(`SELECT DISTINCT party_id FROM invoice_returns WHERE type = 'sales_return' AND`, 'party_id');
        await collectRefs(`SELECT DISTINCT customer_id FROM customer_item_orders WHERE`, 'customer_id');
        await collectRefs(`SELECT DISTINCT related_entity_id FROM financial_transactions WHERE`, 'related_entity_id');
        await collectRefs(`SELECT DISTINCT customer_id FROM installments WHERE`, 'customer_id');
        await collectRefs(`SELECT DISTINCT customer_id FROM order_advance_payments WHERE`, 'customer_id');
      } else if (entityType === 'suppliers') {
        await collectRefs(`SELECT DISTINCT supplier_id FROM invoices WHERE`, 'supplier_id');
        await collectRefs(`SELECT DISTINCT party_id FROM invoice_returns WHERE type = 'purchase_return' AND`, 'party_id');
        await collectRefs(`SELECT DISTINCT related_entity_id FROM financial_transactions WHERE`, 'related_entity_id');
      } else {
        await collectRefs(`SELECT DISTINCT product_id FROM invoice_items WHERE`, 'product_id');
        await collectRefs(`SELECT DISTINCT product_id FROM invoice_return_items WHERE`, 'product_id');
        await collectRefs(`SELECT DISTINCT product_id FROM customer_item_order_items WHERE`, 'product_id');
        await collectRefs(`SELECT DISTINCT product_id FROM stock_count_items WHERE`, 'product_id');
        await collectRefs(`SELECT DISTINCT product_id FROM stock_transfer_request_items WHERE`, 'product_id');
        await collectRefs(`SELECT DISTINCT product_id FROM rep_item_transfer_items WHERE`, 'product_id');
        await collectRefs(`SELECT DISTINCT product_id FROM stock_movements WHERE`, 'product_id', `AND movement_type <> 'opening'`);
      }

      const deletableIds = [];
      const deletableIdentityIds = [];
      const skippedItems = [];
      for (const op of createdOps) {
        if (referencedIds.has(op.id)) {
          skippedItems.push({ id: op.id, code: op.code, name: op.name, reason: 'referenced_in_transactions' });
        } else {
          deletableIds.push(op.id);
          if (op.identityId) deletableIdentityIds.push(op.identityId);
        }
      }

      if (deletableIds.length > 0) {
        for (let i = 0; i < deletableIds.length; i += CHUNK_SIZE) {
          const chunk = deletableIds.slice(i, i + CHUNK_SIZE);
          if (entityType === 'customers') {
            const pRole = [];
            const predRole = buildPgInPredicate('linked_record_id', chunk, pRole);
            await client.query(`DELETE FROM identity_roles WHERE linked_record_type = 'customer' AND ${predRole}`, pRole);
            const pCust = [];
            const predCust = buildPgInPredicate('id', chunk, pCust);
            await client.query(`DELETE FROM customers WHERE ${predCust}`, pCust);
          } else if (entityType === 'suppliers') {
            const pRole = [];
            const predRole = buildPgInPredicate('linked_record_id', chunk, pRole);
            await client.query(`DELETE FROM identity_roles WHERE linked_record_type = 'supplier' AND ${predRole}`, pRole);
            const pSupp = [];
            const predSupp = buildPgInPredicate('id', chunk, pSupp);
            await client.query(`DELETE FROM suppliers WHERE ${predSupp}`, pSupp);
          } else {
            const pSm = [];
            const predSm = buildPgInPredicate('product_id', chunk, pSm);
            await client.query(`DELETE FROM stock_movements WHERE ${predSm}`, pSm);
            const pPu = [];
            const predPu = buildPgInPredicate('product_id', chunk, pPu);
            await client.query(`DELETE FROM product_units WHERE ${predPu}`, pPu);
            const pProd = [];
            const predProd = buildPgInPredicate('id', chunk, pProd);
            await client.query(`DELETE FROM products WHERE ${predProd}`, pProd);
          }
        }
        if (deletableIdentityIds.length > 0) {
          for (let i = 0; i < deletableIdentityIds.length; i += CHUNK_SIZE) {
            const chunk = deletableIdentityIds.slice(i, i + CHUNK_SIZE);
            const pIdem = [];
            const predIdem = buildPgInPredicate('i.id', chunk, pIdem);
            await client.query(
              `DELETE FROM identities i WHERE ${predIdem} AND NOT EXISTS (SELECT 1 FROM identity_roles ir WHERE ir.identity_id = i.id)`,
              pIdem
            );
          }
        }
      }

      let restoredCount = 0;
      for (const op of updatedOps) {
        const snap = op.previousSnapshot;
        if (!snap) continue;
        if (entityType === 'customers') {
          const r = await client.query(
            `UPDATE customers SET
              name = $1, shop_name = $2, phone = $3, secondary_phone = $4, phones = $5,
              address = $6, governorate = $7, area = $8, city = $9, customer_group = $10,
              opening_balance = $11, current_balance = $12, credit_limit = $13, allow_credit = $14,
              notes = $15, version = $16, updated_at = $17
             WHERE id = $18 AND version = $19 RETURNING id`,
            [
              snap.name,
              snap.shop_name,
              snap.phone,
              snap.secondary_phone,
              JSON.stringify(snap.phones || []),
              snap.address,
              snap.governorate,
              snap.area,
              snap.city,
              snap.customer_group,
              snap.opening_balance,
              snap.current_balance,
              snap.credit_limit,
              snap.allow_credit,
              snap.notes,
              Number(snap.version || 1) + 1,
              now,
              op.id,
              op.appliedVersion,
            ]
          );
          if (r.rows[0]) restoredCount += 1;
          else skippedItems.push({ id: op.id, code: op.code, name: op.name, reason: 'modified_after_import' });
        } else if (entityType === 'suppliers') {
          const r = await client.query(
            `UPDATE suppliers SET
              name = $1, company_name = $2, phone = $3, secondary_phone = $4,
              address = $5, governorate = $6, area = $7, contact_info = $8,
              opening_balance = $9, current_balance = $10, notes = $11, version = $12, updated_at = $13
             WHERE id = $14 AND version = $15 RETURNING id`,
            [
              snap.name,
              snap.company_name,
              snap.phone,
              snap.secondary_phone,
              snap.address,
              snap.governorate,
              snap.area,
              snap.contact_info,
              snap.opening_balance,
              snap.current_balance,
              snap.notes,
              Number(snap.version || 1) + 1,
              now,
              op.id,
              op.appliedVersion,
            ]
          );
          if (r.rows[0]) restoredCount += 1;
          else skippedItems.push({ id: op.id, code: op.code, name: op.name, reason: 'modified_after_import' });
        } else {
          const r = await client.query(
            `UPDATE products SET
              name = $1, barcode = $2, category = $3, category_id = $4, group_id = $5, group_name = $6,
              base_unit = $7, unit_id = $8, purchase_price = $9, selling_price = $10, min_stock_level = $11,
              wholesale_tiers = $12, stock_per_warehouse = $13, image = $14, notes = $15, version = $16, updated_at = $17
             WHERE id = $18 AND version = $19 RETURNING id`,
            [
              snap.name,
              snap.barcode,
              snap.category,
              snap.category_id,
              snap.group_id,
              snap.group_name,
              snap.base_unit,
              snap.unit_id,
              snap.purchase_price,
              snap.selling_price,
              snap.min_stock_level,
              JSON.stringify(snap.wholesale_tiers || []),
              JSON.stringify(snap.stock_per_warehouse || {}),
              snap.image,
              snap.notes,
              Number(snap.version || 1) + 1,
              now,
              op.id,
              op.appliedVersion,
            ]
          );
          if (r.rows[0]) restoredCount += 1;
          else skippedItems.push({ id: op.id, code: op.code, name: op.name, reason: 'modified_after_import' });
        }
      }

      const nextStatus = skippedItems.length > 0 ? 'partially_rolled_back' : 'rolled_back';
      const bUpd = await client.query(
        `UPDATE import_batches SET status = $1, rolled_back_by_user_id = $2, rolled_back_by_name = $3, rolled_back_at = $4 WHERE id = $5 RETURNING *`,
        [nextStatus, actor.id, actor.fullName || actor.username, now, cleanId]
      );

      return {
        batch: mapPgBatchRow(bUpd.rows[0] || { ...batch, status: nextStatus, rolled_back_by_user_id: actor.id, rolled_back_by_name: actor.fullName || actor.username, rolled_back_at: now }),
        batchId: cleanId,
        entityType,
        revertedCreatedCount: deletableIds.length,
        restoredUpdatedCount: restoredCount,
        retainedReferencedCount: skippedItems.length,
        retainedItems: skippedItems.slice(0, 100),
      };
    });

    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `التراجع عن دفعة استيراد Excel (${cleanId}): حذف ${res.revertedCreatedCount}، استعادة ${res.restoredUpdatedCount}، تخطي ${res.retainedReferencedCount}`,
      module: 'استيراد البيانات',
      recordId: cleanId,
    });
    return res;
  }

  // JSON Ledger rollback
  const res = await withJsonTransaction((db) => {
    const batch = (db.importBatches || []).find((b) => b.id === cleanId);
    if (!batch) throw new AppError(404, 'دفعة الاستيراد غير موجودة', 'IMPORT_BATCH_NOT_FOUND');
    if (batch.status === 'rolled_back' || batch.status === 'partially_rolled_back') {
      throw new AppError(409, 'تم التراجع عن هذه الدفعة مسبقًا', 'ALREADY_ROLLED_BACK');
    }

    const entityType = batch.entityType;
    const ops = Array.isArray(batch.recordOps) ? batch.recordOps : [];
    const createdOps = ops.filter((o) => o.op === 'created');
    const updatedOps = ops.filter((o) => o.op === 'updated');

    const referencedIds = new Set();
    if (entityType === 'customers') {
      for (const i of db.invoices || []) if (i.customerId) referencedIds.add(i.customerId);
      for (const r of db.invoiceReturns || []) if (r.type === 'sales_return' && r.partyId) referencedIds.add(r.partyId);
      for (const o of db.customerItemOrders || []) if (o.customerId) referencedIds.add(o.customerId);
      for (const ft of db.financialTransactions || []) if (ft.partyId) referencedIds.add(ft.partyId);
      for (const inst of db.installments || []) if (inst.customerId) referencedIds.add(inst.customerId);
      for (const adv of db.orderAdvancePayments || []) if (adv.customerId) referencedIds.add(adv.customerId);
    } else if (entityType === 'suppliers') {
      for (const i of db.invoices || []) if (i.supplierId) referencedIds.add(i.supplierId);
      for (const r of db.invoiceReturns || []) if (r.type === 'purchase_return' && r.partyId) referencedIds.add(r.partyId);
      for (const ft of db.financialTransactions || []) if (ft.partyId) referencedIds.add(ft.partyId);
    } else {
      for (const i of db.invoices || []) for (const it of i.items || []) referencedIds.add(it.productId);
      for (const r of db.invoiceReturns || []) for (const it of r.items || []) referencedIds.add(it.productId);
      for (const o of db.customerItemOrders || []) for (const it of o.items || []) referencedIds.add(it.productId);
      for (const sc of db.stockCounts || []) for (const it of sc.items || []) referencedIds.add(it.productId);
      for (const tr of db.stockTransferRequests || []) for (const it of tr.items || []) referencedIds.add(it.productId);
      for (const rit of db.repItemTransfers || []) for (const it of rit.items || []) referencedIds.add(it.productId);
      for (const sm of db.stockMovements || []) if ((sm.type || sm.movementType) !== 'opening') referencedIds.add(sm.productId);
    }

    const deletableSet = new Set();
    const skippedItems = [];
    for (const op of createdOps) {
      if (referencedIds.has(op.id)) {
        skippedItems.push({ id: op.id, code: op.code, name: op.name, reason: 'referenced_in_transactions' });
      } else {
        deletableSet.add(op.id);
      }
    }

    if (deletableSet.size > 0) {
      if (entityType === 'customers') {
        db.customers = (db.customers || []).filter((c) => !deletableSet.has(c.id));
        db.identityRoles = (db.identityRoles || []).filter((ir) => !(ir.linkedRecordType === 'customer' && deletableSet.has(ir.linkedRecordId)));
      } else if (entityType === 'suppliers') {
        db.suppliers = (db.suppliers || []).filter((s) => !deletableSet.has(s.id));
        db.identityRoles = (db.identityRoles || []).filter((ir) => !(ir.linkedRecordType === 'supplier' && deletableSet.has(ir.linkedRecordId)));
      } else {
        db.products = (db.products || []).filter((p) => !deletableSet.has(p.id));
        db.stockMovements = (db.stockMovements || []).filter((m) => !deletableSet.has(m.productId));
      }
    }

    let restoredCount = 0;
    const targetList = entityType === 'customers' ? db.customers : entityType === 'suppliers' ? db.suppliers : db.products;
    for (const op of updatedOps) {
      const snap = op.previousSnapshot;
      if (!snap) continue;
      const cur = (targetList || []).find((x) => x.id === op.id);
      if (cur && Number(cur.version || 1) === Number(op.appliedVersion || 1)) {
        Object.assign(cur, snap, { version: Number(snap.version || 1) + 1, updatedAt: now });
        restoredCount += 1;
      } else {
        skippedItems.push({ id: op.id, code: op.code, name: op.name, reason: 'modified_after_import' });
      }
    }

    const nextStatus = skippedItems.length > 0 ? 'partially_rolled_back' : 'rolled_back';
    batch.status = nextStatus;
    batch.rolledBackByUserId = actor.id;
    batch.rolledBackByName = actor.fullName || actor.username;
    batch.rolledBackAt = now;
    const { recordOps: _omitOps, ...publicBatch } = batch;

    return {
      batch: publicBatch,
      batchId: cleanId,
      entityType,
      revertedCreatedCount: deletableSet.size,
      restoredUpdatedCount: restoredCount,
      retainedReferencedCount: skippedItems.length,
      retainedItems: skippedItems.slice(0, 100),
    };
  });

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `التراجع عن دفعة استيراد Excel (${cleanId}): حذف ${res.revertedCreatedCount}، استعادة ${res.restoredUpdatedCount}، تخطي ${res.retainedReferencedCount}`,
    module: 'استيراد البيانات',
    recordId: cleanId,
  });
  return res;
}
