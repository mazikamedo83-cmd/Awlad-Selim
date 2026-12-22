import { Router } from 'express';
import {
  listImportBatches,
  listImportMappingPresets,
  saveImportMappingPreset,
  deleteImportMappingPreset,
  executeBulkExcelImport,
  rollbackImportBatch,
} from '../db/stores/excelImportStore.js';
import {
  requireAuth,
  requireStaff,
  asyncHandler,
} from '../middleware/auth.js';
import { hasGranularPerm } from '../db/stores/mode.js';
import { AppError } from '../utils/errors.js';

const router = Router();

router.use(requireAuth);
router.use(requireStaff);

function assertNotRepOrCustomer(user) {
  if (!user || user.role === 'customer' || user.role === 'representative') {
    throw new AppError(403, 'نظام استيراد البيانات من Excel مخصص لموظفي وإدارة الشركة فقط.', 'FORBIDDEN_STAFF_ONLY');
  }
}

export function assertEntityImportPermission(user, entityType, needsUpdate = false) {
  assertNotRepOrCustomer(user);
  if (user.role === 'admin') return;
  const p = user.permissions || {};

  if (entityType === 'customers') {
    if (!hasGranularPerm(user, 'canImportCustomers')) {
      throw new AppError(403, 'ليس لديك صلاحية استيراد بيانات العملاء.', 'FORBIDDEN_PERMISSION');
    }
    if (needsUpdate && !hasGranularPerm(user, 'canEditCustomer') && !p.canEdit) {
      throw new AppError(403, 'تحديث بيانات العملاء المكررة يتطلب صلاحية التعديل.', 'FORBIDDEN_PERMISSION');
    }
    return;
  }

  if (entityType === 'suppliers') {
    if (!hasGranularPerm(user, 'canImportSuppliers')) {
      throw new AppError(403, 'ليس لديك صلاحية استيراد بيانات الموردين.', 'FORBIDDEN_PERMISSION');
    }
    if (needsUpdate && !hasGranularPerm(user, 'canEditSupplier') && !p.canEdit) {
      throw new AppError(403, 'تحديث بيانات الموردين المكررين يتطلب صلاحية التعديل.', 'FORBIDDEN_PERMISSION');
    }
    return;
  }

  if (entityType === 'products') {
    if (!hasGranularPerm(user, 'canImportProducts')) {
      throw new AppError(403, 'ليس لديك صلاحية استيراد بيانات الأصناف والمخزون.', 'FORBIDDEN_PERMISSION');
    }
    if (needsUpdate && !hasGranularPerm(user, 'canEditProduct') && !p.canEdit) {
      throw new AppError(403, 'تحديث بيانات الأصناف المكررة يتطلب صلاحية التعديل.', 'FORBIDDEN_PERMISSION');
    }
    return;
  }

  throw new AppError(400, 'نوع الاستيراد غير معروف', 'INVALID_ENTITY_TYPE');
}

function assertAnyImportViewPermission(user) {
  assertNotRepOrCustomer(user);
  if (user.role === 'admin') return;
  const allowed =
    hasGranularPerm(user, 'canImportCustomers') ||
    hasGranularPerm(user, 'canImportSuppliers') ||
    hasGranularPerm(user, 'canImportProducts');
  if (!allowed) {
    throw new AppError(403, 'ليس لديك صلاحية الوصول إلى نظام استيراد البيانات من Excel.', 'FORBIDDEN_PERMISSION');
  }
}

router.get(
  '/batches',
  asyncHandler(async (req, res) => {
    assertAnyImportViewPermission(req.auth.user);
    const entityType = typeof req.query?.entityType === 'string' ? req.query.entityType : undefined;
    const batches = await listImportBatches({ entityType, limit: Number(req.query?.limit || 50) });
    res.json({ ok: true, batches });
  })
);

router.get(
  '/presets',
  asyncHandler(async (req, res) => {
    assertAnyImportViewPermission(req.auth.user);
    const entityType = typeof req.query?.entityType === 'string' ? req.query.entityType : '';
    const presets = await listImportMappingPresets(entityType);
    res.json({ ok: true, presets });
  })
);

router.post(
  '/presets',
  asyncHandler(async (req, res) => {
    const entityType = String(req.body?.entityType || '').trim();
    assertEntityImportPermission(req.auth.user, entityType, false);
    const preset = await saveImportMappingPreset(req.body || {}, req.auth.user);
    res.status(201).json({ ok: true, preset });
  })
);

router.delete(
  '/presets/:id',
  asyncHandler(async (req, res) => {
    assertAnyImportViewPermission(req.auth.user);
    await deleteImportMappingPreset(req.params.id, req.auth.user);
    res.json({ ok: true });
  })
);

router.post(
  '/execute',
  asyncHandler(async (req, res) => {
    const entityType = String(req.body?.entityType || '').trim();
    const duplicateMode = String(req.body?.duplicateMode || 'skip').trim();
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    const needsUpdate = duplicateMode === 'update' || rows.some((r) => r?._action === 'update');
    assertEntityImportPermission(req.auth.user, entityType, needsUpdate);

    const idemKey = String(req.get('idempotency-key') || req.body?.idempotencyKey || '').trim();
    const result = await executeBulkExcelImport(req.body || {}, req.auth.user, idemKey);
    res.status(result.deduplicated ? 200 : 201).json({ ok: true, ...result });
  })
);

router.post(
  '/batches/:id/rollback',
  asyncHandler(async (req, res) => {
    assertNotRepOrCustomer(req.auth.user);
    const user = req.auth.user;
    if (user.role !== 'admin' && !user.permissions?.canDelete && !user.permissions?.canManageSettings) {
      const batches = await listImportBatches({ limit: 100 });
      const target = batches.find((b) => b.id === req.params.id);
      if (target) {
        assertEntityImportPermission(user, target.entityType, true);
      } else {
        assertAnyImportViewPermission(user);
      }
    }
    const result = await rollbackImportBatch(req.params.id, req.auth.user);
    res.json({ ok: true, ...result });
  })
);

export default router;
