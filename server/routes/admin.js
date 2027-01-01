import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import { Router } from 'express';

const require = createRequire(import.meta.url);
import {
  getStaffBootstrapData,
  createAdminUser,
  updateAdminUser,
  deleteAdminUser,
  createSupplier,
  updateSupplier,
  deleteSupplier,
  recordSupplierPayment,
  settleSupplierAdvance,
  getSupplierStatementData,
  createCashbox,
  updateCashbox,
  transferCashbox,
  addExpenseOrIncome,
  executeCashOperation,
  addCheque,
  updateChequeStatus,
  addInstallmentSchedule,
  payInstallment,
  addRepresentative,
  updateRepresentative,
  getRepresentativeAccountStatement,
  addEmployee,
  updateEmployee,
  updateSystemSettings,
  updateSalesIndicatorsSettings,
  getRolePermissionPresets,
  updateRolePermissionPresets,
  exportFullBackup,
  restoreFullBackup,
} from '../db/stores/inventoryAdminStore.js';
import { getLegacyOwnershipDiagnostics } from '../db/stores/invoicesStore.js';
import { listAuditLogs } from '../db/stores/authStore.js';
import { getSystemSettingsSafe, getSupplierProductPriceHistory } from '../db/stores/catalogStore.js';
import {
  setCustomerScheduledCollectionEnabled,
  listPaymentPlans,
  createPaymentPlan,
  updatePaymentPlanItem,
  recordScheduledPayment,
} from '../db/stores/paymentPlansStore.js';
import {
  listAdminNotifications,
  markAdminNotificationRead,
  markAllAdminNotificationsRead,
} from '../db/stores/stockAvailabilityStore.js';
import {
  listPairingTokens,
  createPairingToken,
  revokePairingToken,
  listPairedDevices,
  approvePairedDevice,
  revokePairedDevice,
  pushConnectionConfigUpdate,
  updateTunnelRuntimeStatus,
  getTunnelRuntimeStatus,
  getLanDiscoveryRuntimeStatus,
  resolveSafeConnectionProfiles,
  parseValidAndroidSha256Fingerprints,
} from '../db/stores/connectionPairingStore.js';
import { listValidLanInterfaces } from '../discovery/lanDiscoveryService.js';
import {
  checkPostgresHealth,
  initializeSchema,
  isStrictPostgresMode,
  readPositivePortEnv,
  readPriorityBoolEnv,
  resolveDefaultPgBackupsDir,
} from '../db/postgres.js';
import { runDataMigration, rollbackMigration, readMigrationLogs } from '../db/migrator.js';
import {
  listIdentitiesOverview,
  runSafeIdentityAuditAndBackfill,
  linkEntityToIdentityManual,
  resolveIdentityConflictManual,
} from '../db/identityManager.js';
import { getDataPaths } from '../config/dataPaths.js';
import {
  requireAuth,
  requireStaff,
  requireAdmin,
  requirePermission,
  requireAnyPermission,
  asyncHandler,
} from '../middleware/auth.js';
import { hasGranularPerm } from '../db/stores/mode.js';

const router = Router();

router.use(requireAuth, requireStaff);

function blockRepAndCustomer(req, res, next) {
  const role = req.auth?.user?.role;
  if (role === 'representative' || role === 'customer') {
    return res.status(403).json({
      ok: false,
      code: 'FORBIDDEN_ADMIN_ROUTE',
      error: 'هذا المسار غير متاح لحسابات المناديب أو العملاء',
    });
  }
  return next();
}

router.get(
  '/bootstrap',
  asyncHandler(async (req, res) => {
    const data = await getStaffBootstrapData(req.auth.user);
    res.json({ ok: true, data });
  })
);

router.get(
  '/notifications',
  blockRepAndCustomer,
  asyncHandler(async (req, res) => {
    const data = await listAdminNotifications(req.auth.user, {
      unreadOnly: req.query?.unreadOnly,
      limit: req.query?.limit,
    });
    res.json({ ok: true, ...data });
  })
);

router.post(
  '/notifications/read-all',
  blockRepAndCustomer,
  asyncHandler(async (req, res) => {
    const result = await markAllAdminNotificationsRead(req.auth.user);
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/notifications/:id/read',
  blockRepAndCustomer,
  asyncHandler(async (req, res) => {
    const notification = await markAdminNotificationRead(req.params.id, req.auth.user);
    res.json({ ok: true, notification });
  })
);

router.get(
  '/server-info',
  blockRepAndCustomer,
  requirePermission('canManageSettings'),
  asyncHandler(async (req, res) => {
    const port = readPositivePortEnv(['TEJARTY_ACTIVE_PORT', 'AWLAD_ACTIVE_PORT', 'PORT', 'API_PORT'], 3000);
    const lanCandidates = listValidLanInterfaces(port);
    const lanIps = lanCandidates.map((c) => c.ip);
    const lanUrls = lanCandidates.map((c) => ({ ip: c.ip, url: c.url, ifaceName: c.ifaceName }));

    let installInfo = null;
    try {
      const { resolveProgramDataPaths } = require('../../electron/smartSetup/dpapiVault.cjs');
      const pdPaths = resolveProgramDataPaths();
      if (pdPaths.installManifestPath && fs.existsSync(pdPaths.installManifestPath)) {
        const rawManifest = JSON.parse(fs.readFileSync(pdPaths.installManifestPath, 'utf8'));
        installInfo = {
          version: rawManifest.version || '3.0.0',
          installedAt: rawManifest.installedAt || null,
          updatedAt: rawManifest.updatedAt || null,
          serviceTaskName: rawManifest.serviceTaskName || null,
          firewallRuleName: rawManifest.firewallRuleName || null,
          postgresService: rawManifest.postgres?.serviceName || null,
          postgresDatabase: rawManifest.postgres?.database || 'tejarty_store',
          tablesVerified: rawManifest.tablesVerified || 0,
          logsDir: pdPaths.logsDir,
        };
      }
    } catch {
      installInfo = null;
    }

    const { dataDir } = getDataPaths();
    const pgHealth = await checkPostgresHealth();
    const forwardedProto = String(req.get('x-forwarded-proto') || req.protocol || 'http')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const sys = await getSystemSettingsSafe();
    const connectionConfig = resolveSafeConnectionProfiles(sys, lanUrls, port);
    const { summary: devicesSummary } = await listPairedDevices();
    const androidFingerprints = parseValidAndroidSha256Fingerprints(
      process.env.ANDROID_APP_SHA256_FINGERPRINTS || ''
    );
    const androidAppLinkHost = String(process.env.ANDROID_APP_LINK_HOST || '').trim().toLowerCase();
    const androidAppLinksReady =
      androidFingerprints.length > 0 && Boolean(androidAppLinkHost) && androidAppLinkHost !== 'awladselim.app';
    res.json({
      ok: true,
      hostname: os.hostname(),
      port,
      listeningHost: '0.0.0.0',
      lanIps,
      lanUrls,
      detectedPrimaryLanIp: lanIps[0] || null,
      detectedPrimaryLanUrl: lanUrls[0]?.url || '',
      dataDir,
      isElectron: readPriorityBoolEnv(['TEJARTY_ELECTRON', 'AWLAD_ELECTRON']) === true,
      electronDesktop: readPriorityBoolEnv(['TEJARTY_ELECTRON', 'AWLAD_ELECTRON']) === true,
      backgroundService: readPriorityBoolEnv(['TEJARTY_BACKGROUND_SERVICE', 'AWLAD_BACKGROUND_SERVICE']) === true,
      strictMode: isStrictPostgresMode(),
      databaseAvailable: pgHealth.status === 'online',
      databaseMode:
        pgHealth.status === 'online'
          ? 'postgresql-enterprise'
          : isStrictPostgresMode()
          ? 'postgresql-strict-unavailable'
          : 'postgresql-unavailable',
      postgresStatus: pgHealth.status,
      installInfo,
      protocol: forwardedProto,
      httpsActive: forwardedProto === 'https' || Boolean(req.secure),
      trustProxy: Boolean(req.app.get('trust proxy')),
      tunnelStatus: getTunnelRuntimeStatus(),
      lanDiscovery: getLanDiscoveryRuntimeStatus(),
      connectionConfig,
      devicesSummary,
      appLinksConfigured: {
        android: androidAppLinksReady,
        ios: Boolean(String(process.env.APPLE_TEAM_ID || '').trim()),
        androidDetails: {
          packageName: (process.env.ANDROID_APP_ID || 'com.awladselim.erp').trim(),
          appLinkHost: androidAppLinkHost && androidAppLinkHost !== 'awladselim.app' ? androidAppLinkHost : null,
          hasValidFingerprints: androidFingerprints.length > 0,
          fingerprintsCount: androidFingerprints.length,
        },
      },
    });
  })
);

// Smart Device Pairing & Connection Management (Permitted Admin / Settings Manager only)
router.get(
  '/pairing/tokens',
  blockRepAndCustomer,
  requirePermission('canManageSettings'),
  asyncHandler(async (_req, res) => {
    const tokens = await listPairingTokens();
    res.json({ ok: true, tokens });
  })
);

router.post(
  '/pairing/tokens',
  blockRepAndCustomer,
  requirePermission('canManageSettings'),
  asyncHandler(async (req, res) => {
    const created = await createPairingToken(req.body || {}, req.auth.user, req);
    res.status(201).json({ ok: true, ...created });
  })
);

router.post(
  '/pairing/tokens/:id/revoke',
  blockRepAndCustomer,
  requirePermission('canManageSettings'),
  asyncHandler(async (req, res) => {
    const result = await revokePairingToken(req.params.id, req.auth.user);
    res.json(result);
  })
);

router.get(
  '/devices',
  blockRepAndCustomer,
  requirePermission('canManageSettings'),
  asyncHandler(async (_req, res) => {
    const result = await listPairedDevices();
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/devices/:deviceId/approve',
  blockRepAndCustomer,
  requirePermission('canManageSettings'),
  asyncHandler(async (req, res) => {
    const device = await approvePairedDevice(req.params.deviceId, req.auth.user);
    res.json({ ok: true, device });
  })
);

router.post(
  '/devices/:deviceId/revoke',
  blockRepAndCustomer,
  requirePermission('canManageSettings'),
  asyncHandler(async (req, res) => {
    const device = await revokePairedDevice(req.params.deviceId, req.auth.user);
    res.json({ ok: true, device });
  })
);

router.post(
  '/devices/:deviceId/resend-link',
  blockRepAndCustomer,
  requirePermission('canManageSettings'),
  asyncHandler(async (req, res) => {
    const { devices } = await listPairedDevices();
    const target = devices.find((d) => d.deviceId === req.params.deviceId);
    const created = await createPairingToken(
      {
        ...(req.body || {}),
        targetUserId: req.body?.targetUserId ?? target?.linkedUserId ?? '',
        targetDeviceType:
          req.body?.targetDeviceType ||
          (target?.deviceType && target.deviceType !== 'web' ? target.deviceType : 'any'),
        notes: req.body?.notes || (target ? `إعادة ربط الجهاز: ${target.deviceName}` : ''),
      },
      req.auth.user,
      req
    );
    res.status(201).json({ ok: true, ...created });
  })
);

router.post(
  '/connection/push-update',
  blockRepAndCustomer,
  requirePermission('canManageSettings'),
  asyncHandler(async (req, res) => {
    const connectionConfig = await pushConnectionConfigUpdate(req.auth.user);
    res.json({ ok: true, connectionConfig });
  })
);

router.post(
  '/tunnel-status',
  blockRepAndCustomer,
  requirePermission('canManageSettings'),
  asyncHandler(async (req, res) => {
    const result = await updateTunnelRuntimeStatus(req.body || {}, req.auth.user);
    res.json({ ok: true, ...result });
  })
);

// Users management
router.post(
  '/users',
  blockRepAndCustomer,
  requirePermission('canManageUsers'),
  asyncHandler(async (req, res) => {
    const user = await createAdminUser(req.body || {}, req.auth.user);
    res.status(201).json({ ok: true, user });
  })
);

router.put(
  '/users/:id',
  blockRepAndCustomer,
  requirePermission('canManageUsers'),
  asyncHandler(async (req, res) => {
    const user = await updateAdminUser(req.params.id, req.body || {}, req.auth.user);
    res.json({ ok: true, user });
  })
);

router.delete(
  '/users/:id',
  blockRepAndCustomer,
  requirePermission('canManageUsers'),
  asyncHandler(async (req, res) => {
    await deleteAdminUser(req.params.id, req.auth.user);
    res.json({ ok: true });
  })
);

router.get(
  '/audit-logs',
  blockRepAndCustomer,
  requirePermission('canManageUsers'),
  asyncHandler(async (req, res) => {
    const logs = await listAuditLogs(req.query.limit);
    res.json({ ok: true, logs });
  })
);

router.get(
  '/identities',
  blockRepAndCustomer,
  requirePermission('canManageUsers'),
  asyncHandler(async (_req, res) => {
    const overview = await listIdentitiesOverview();
    res.json({ ok: true, ...overview });
  })
);

router.post(
  '/identities/audit',
  blockRepAndCustomer,
  requirePermission('canManageUsers'),
  asyncHandler(async (req, res) => {
    const result = await runSafeIdentityAuditAndBackfill({
      executedBy: req.auth.user.fullName,
      createBackup: Boolean(req.body?.createBackup !== false),
    });
    const overview = await listIdentitiesOverview();
    res.json({ ok: true, result, ...overview });
  })
);

router.post(
  '/identities/link',
  blockRepAndCustomer,
  requirePermission('canManageUsers'),
  asyncHandler(async (req, res) => {
    const result = await linkEntityToIdentityManual(req.body || {}, req.auth.user);
    const overview = await listIdentitiesOverview();
    res.json({ ok: true, result, ...overview });
  })
);

router.post(
  '/identities/conflicts/:id/resolve',
  blockRepAndCustomer,
  requirePermission('canManageUsers'),
  asyncHandler(async (req, res) => {
    const resolved = await resolveIdentityConflictManual(req.params.id, req.body || {}, req.auth.user);
    const overview = await listIdentitiesOverview();
    res.json({ ok: true, ...resolved, ...overview });
  })
);

router.get(
  '/permission-presets',
  blockRepAndCustomer,
  requirePermission('canManageUsers'),
  asyncHandler(async (_req, res) => {
    const presets = await getRolePermissionPresets();
    res.json({ ok: true, presets });
  })
);

router.put(
  '/permission-presets',
  blockRepAndCustomer,
  requirePermission('canManageUsers'),
  asyncHandler(async (req, res) => {
    const presets = await updateRolePermissionPresets(req.body?.presets || req.body || {}, req.auth.user);
    res.json({ ok: true, presets });
  })
);

// Suppliers
router.post('/suppliers', asyncHandler(async (req, res) => {
  if (!hasGranularPerm(req.auth.user, 'canAddSupplier')) {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN_ADD_SUPPLIER', error: 'ليس لديك صلاحية إضافة موردين' });
  }
  const supplier = await createSupplier(req.body || {}, req.auth.user);
  res.status(201).json({ ok: true, supplier });
}));
router.put('/suppliers/:id', blockRepAndCustomer, asyncHandler(async (req, res) => {
  if (!hasGranularPerm(req.auth.user, 'canEditSupplier')) {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN_EDIT_SUPPLIER', error: 'ليس لديك صلاحية تعديل بيانات الموردين' });
  }
  await updateSupplier(req.params.id, req.body || {}, req.auth.user);
  res.json({ ok: true });
}));
router.delete('/suppliers/:id', blockRepAndCustomer, asyncHandler(async (req, res) => {
  if (!hasGranularPerm(req.auth.user, 'canDeleteSupplier')) {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN_DELETE_SUPPLIER', error: 'ليس لديك صلاحية حذف الموردين' });
  }
  await deleteSupplier(req.params.id, req.auth.user);
  res.json({ ok: true });
}));
function blockRepFromAdminTreasury(req, res) {
  const role = req.auth?.user?.role;
  if (role === 'representative' || role === 'customer') {
    res.status(403).json({
      ok: false,
      code: 'FORBIDDEN_REP_CASHBOX_OP',
      error: 'العمليات الإدارية للخزائن والمصروفات والموردين غير متاحة للمندوبين',
    });
    return true;
  }
  return false;
}

function forbidRepAndCustomerTreasury(req, res, next) {
  if (blockRepFromAdminTreasury(req, res)) return;
  next();
}

router.post('/suppliers/payment', forbidRepAndCustomerTreasury, asyncHandler(async (req, res) => {
  if (!hasGranularPerm(req.auth.user, 'canPaySupplier')) {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN_PAY_SUPPLIER', error: 'ليس لديك صلاحية سداد دفعات للموردين' });
  }
  const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
  const result = await recordSupplierPayment(req.body || {}, req.auth.user, idempotencyKey);
  res.json({ ok: true, ...result });
}));
router.post('/suppliers/:id/settle-advance', forbidRepAndCustomerTreasury, asyncHandler(async (req, res) => {
  if (!hasGranularPerm(req.auth.user, 'canPaySupplier')) {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN_PAY_SUPPLIER', error: 'ليس لديك صلاحية تسوية دفعات الموردين' });
  }
  const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
  const result = await settleSupplierAdvance(
    { ...(req.body || {}), supplierId: req.params.id },
    req.auth.user,
    idempotencyKey
  );
  res.json({ ok: true, ...result });
}));
router.get('/suppliers/:id/statement', asyncHandler(async (req, res) => {
  const u = req.auth.user;
  if (u.role === 'customer') {
    return res.status(403).json({
      ok: false,
      code: 'FORBIDDEN_PERMISSION',
      error: 'غير مصرح للعملاء بعرض كشف حساب المورد',
    });
  }
  if (u.role === 'representative') {
    if (!u.permissions?.canCreatePurchase && !u.permissions?.canManagePurchases) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_REP_SUPPLIER_STATEMENT',
        error: 'عرض كشف حساب المورد متاح فقط للمندوبين المصرح لهم بإنشاء أو إدارة المشتريات',
      });
    }
  } else if (!hasGranularPerm(u, 'canViewSupplierStatement')) {
    return res.status(403).json({
      ok: false,
      code: 'FORBIDDEN_SUPPLIER_STATEMENT',
      error: 'ليس لديك صلاحية عرض كشف حساب المورد',
    });
  }
  const statement = await getSupplierStatementData(req.params.id, u);
  res.json({ ok: true, ...statement, statement });
}));

router.get('/suppliers/:id/price-history', requireAnyPermission('canManageAccounts', 'canManagePurchases', 'canCreatePurchase', 'canViewReports'), asyncHandler(async (req, res) => {
  const u = req.auth.user;
  if (u.role === 'customer') {
    return res.status(403).json({
      ok: false,
      code: 'FORBIDDEN_PERMISSION',
      error: 'غير مصرح للعملاء بعرض أسعار الموردين',
    });
  }
  if (u.role === 'representative' && !u.permissions?.canCreatePurchase && !u.permissions?.canManagePurchases) {
    return res.status(403).json({
      ok: false,
      code: 'FORBIDDEN_REP_SUPPLIER_PRICES',
      error: 'عرض سجل أسعار المورد متاح فقط للمندوبين المصرح لهم بإنشاء أو إدارة المشتريات',
    });
  }
  const productId = req.query?.productId ? String(req.query.productId) : '';
  const history = await getSupplierProductPriceHistory(req.params.id, productId);
  res.json({ ok: true, history, priceHistory: history });
}));

// Cashboxes & Expenses
router.post('/cashboxes', forbidRepAndCustomerTreasury, requirePermission('canManageCashboxes'), asyncHandler(async (req, res) => {
  const cashbox = await createCashbox(req.body || {}, req.auth.user);
  res.status(201).json({ ok: true, cashbox });
}));
router.put('/cashboxes/:id', forbidRepAndCustomerTreasury, requirePermission('canManageCashboxes'), asyncHandler(async (req, res) => {
  const result = await updateCashbox(req.params.id, req.body || {}, req.auth.user);
  res.json({ ok: true, cashbox: result.cashbox });
}));
router.post('/cashboxes/transfer', forbidRepAndCustomerTreasury, requirePermission('canManageCashboxes'), asyncHandler(async (req, res) => {
  await transferCashbox(req.body || {}, req.auth.user);
  res.json({ ok: true });
}));
router.post('/expenses', forbidRepAndCustomerTreasury, asyncHandler(async (req, res) => {
  const u = req.auth.user;
  if (!hasGranularPerm(u, 'canAddExpense')) {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN_ADD_EXPENSE', error: 'ليس لديك صلاحية تسجيل المصروفات أو الإيرادات' });
  }
  const record = await addExpenseOrIncome(req.body || {}, u);
  res.status(201).json({ ok: true, record });
}));
router.post('/cash-operations', forbidRepAndCustomerTreasury, asyncHandler(async (req, res) => {
  const u = req.auth.user;
  const isTransfer = req.body?.type === 'cashbox_transfer';
  if (isTransfer) {
    if (u.role !== 'admin' && !u.permissions?.canManageCashboxes) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_PERMISSION', error: 'ليس لديك صلاحية الترحيل بين الخزائن' });
    }
  } else if (!hasGranularPerm(u, 'canAddCashOperation')) {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN_CASH_OPERATION', error: 'ليس لديك صلاحية تنفيذ العمليات النقدية' });
  }
  const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
  const result = await executeCashOperation(req.body || {}, u, idempotencyKey);
  res.status(result.deduplicated ? 200 : 201).json({ ok: true, ...result });
}));

// Cheques & Installments
router.post('/cheques', forbidRepAndCustomerTreasury, requirePermission('canManageAccounts'), asyncHandler(async (req, res) => {
  const cheque = await addCheque(req.body || {}, req.auth.user);
  res.status(201).json({ ok: true, cheque });
}));
router.post('/cheques/:id/status', forbidRepAndCustomerTreasury, requirePermission('canManageAccounts'), asyncHandler(async (req, res) => {
  await updateChequeStatus(req.params.id, req.body || {}, req.auth.user);
  res.json({ ok: true });
}));
router.post('/installments', forbidRepAndCustomerTreasury, requirePermission('canManageAccounts'), asyncHandler(async (req, res) => {
  const schedule = await addInstallmentSchedule(req.body || {}, req.auth.user);
  res.status(201).json({ ok: true, schedule });
}));
router.post('/installments/:id/pay', forbidRepAndCustomerTreasury, requirePermission('canManageAccounts'), asyncHandler(async (req, res) => {
  await payInstallment({ ...(req.body || {}), scheduleId: req.params.id }, req.auth.user);
  res.json({ ok: true });
}));

// Scheduled Collection System (تحصيل مجدول / جدول السداد)
router.get('/payment-plans', asyncHandler(async (req, res) => {
  const actor = req.auth.user?.role === 'customer'
    ? { ...req.auth.user, customerId: req.auth.customerProfile?.id }
    : req.auth.user;
  const plans = await listPaymentPlans(
    { customerId: req.query?.customerId, status: req.query?.status },
    actor
  );
  res.json({ ok: true, plans });
}));
router.put('/payment-plans/customers/:customerId/toggle', blockRepAndCustomer, asyncHandler(async (req, res) => {
  const result = await setCustomerScheduledCollectionEnabled(
    { customerId: req.params.customerId, enabled: req.body?.enabled },
    req.auth.user
  );
  res.json({ ok: true, ...result });
}));
router.post('/payment-plans', blockRepAndCustomer, asyncHandler(async (req, res) => {
  const schedule = await createPaymentPlan(req.body || {}, req.auth.user);
  res.status(201).json({ ok: true, schedule });
}));
router.put('/payment-plans/:id/items/:itemId', blockRepAndCustomer, asyncHandler(async (req, res) => {
  const schedule = await updatePaymentPlanItem(
    {
      scheduleId: req.params.id,
      itemId: req.params.itemId,
      amount: req.body?.amount,
      dueDate: req.body?.dueDate,
      reason: req.body?.reason,
    },
    req.auth.user
  );
  res.json({ ok: true, schedule });
}));
router.post('/payment-plans/:id/pay', asyncHandler(async (req, res) => {
  const result = await recordScheduledPayment(
    {
      scheduleId: req.params.id,
      itemId: req.body?.itemId || req.body?.installmentItemId,
      amount: req.body?.amount,
      cashboxId: req.body?.cashboxId,
      notes: req.body?.notes,
      paymentMethod: req.body?.paymentMethod,
    },
    req.auth.user
  );
  res.status(201).json({ ok: true, ...result });
}));

// Representatives
router.post('/representatives', blockRepAndCustomer, requirePermission('canManageReps'), asyncHandler(async (req, res) => {
  const representative = await addRepresentative(req.body || {}, req.auth.user);
  res.status(201).json({ ok: true, representative });
}));
router.put('/representatives/:id', blockRepAndCustomer, requirePermission('canManageReps'), asyncHandler(async (req, res) => {
  await updateRepresentative(req.params.id, req.body || {}, req.auth.user);
  res.json({ ok: true });
}));
router.get('/representatives/:id/statement', asyncHandler(async (req, res) => {
  if (!hasGranularPerm(req.auth.user, 'canViewRepStatement')) {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN_REP_STATEMENT', error: 'ليس لديك صلاحية عرض كشف حساب المندوب' });
  }
  const data = await getRepresentativeAccountStatement(req.params.id, req.auth.user);
  res.json({ ok: true, statement: data, ...data });
}));

// Employees
router.post('/employees', blockRepAndCustomer, requirePermission('canManageEmployees'), asyncHandler(async (req, res) => {
  const employee = await addEmployee(req.body || {}, req.auth.user);
  res.status(201).json({ ok: true, employee });
}));
router.put('/employees/:id', blockRepAndCustomer, requirePermission('canManageEmployees'), asyncHandler(async (req, res) => {
  await updateEmployee(req.params.id, req.body || {}, req.auth.user);
  res.json({ ok: true });
}));

// System Settings
router.put('/settings', blockRepAndCustomer, requirePermission('canManageSettings'), asyncHandler(async (req, res) => {
  const settings = await updateSystemSettings(req.body || {}, req.auth.user);
  res.json({ ok: true, settings });
}));
router.put('/settings/sales-indicators', blockRepAndCustomer, requireAdmin, asyncHandler(async (req, res) => {
  const result = await updateSalesIndicatorsSettings(req.body || {}, req.auth.user);
  res.json({ ok: true, ...result });
}));

// Backup Export & Safe Restore (Admin or Settings Manager only)
router.get('/backup/export', blockRepAndCustomer, requirePermission('canManageSettings'), asyncHandler(async (req, res) => {
  const backup = await exportFullBackup(req.auth.user);
  res.json({ ok: true, backup });
}));
router.post('/backup/restore', blockRepAndCustomer, requireAdmin, asyncHandler(async (req, res) => {
  const result = await restoreFullBackup(req.body?.backup || req.body, req.auth.user);
  res.json(result);
}));

// Database Diagnostics & Migration (Admin only)
router.get('/db/health', blockRepAndCustomer, requirePermission('canManageSettings'), asyncHandler(async (_req, res) => {
  const health = await checkPostgresHealth();
  res.json({ ok: true, health });
}));
router.post('/db/init-schema', blockRepAndCustomer, requireAdmin, asyncHandler(async (_req, res) => {
  const result = await initializeSchema(null, {
    backupsDir: resolveDefaultPgBackupsDir(),
    requireBackupOnExistingData: true,
    backupReason: 'admin_db_init_schema',
  });
  if (!result.success) return res.status(500).json({ ok: false, code: result.code, error: result.error });
  res.json({ ok: true, message: result.message });
}));
router.get('/diagnostics/legacy-ownership', blockRepAndCustomer, requireAdmin, asyncHandler(async (_req, res) => {
  const diagnostics = await getLegacyOwnershipDiagnostics();
  res.json({ ok: true, diagnostics });
}));
router.get('/migration/logs', blockRepAndCustomer, requirePermission('canManageSettings'), asyncHandler(async (_req, res) => {
  res.json({ ok: true, logs: readMigrationLogs() });
}));
router.post('/migration/run', blockRepAndCustomer, requireAdmin, asyncHandler(async (req, res) => {
  const pgHealth = await checkPostgresHealth();
  if (pgHealth.status !== 'online') {
    return res.status(400).json({
      ok: false,
      code: 'POSTGRES_NOT_READY',
      error: 'لا يمكن تنفيذ الترحيل قبل إعداد متغيرات PostgreSQL وتشغيل خدمة قاعدة البيانات بنجاح. تم الاحتفاظ بجميع البيانات الحالية دون أي تغيير.',
    });
  }
  if (!req.body?.database && isStrictPostgresMode()) {
    return res.status(400).json({
      ok: false,
      code: 'MIGRATION_SOURCE_REQUIRED',
      error: 'في وضع الإنتاج الصارم (Strict Mode)، يجب تمرير بيانات النسخة الاحتياطية صراحة في الطلب لتنفيذ الترحيل.',
    });
  }
  if (!req.body?.database || typeof req.body.database !== 'object' || Array.isArray(req.body.database)) {
    return res.status(400).json({
      ok: false,
      code: 'MIGRATION_SOURCE_REQUIRED',
      error: 'يجب إرسال بيانات النسخة الاحتياطية صراحةً كمصدر للترحيل. لن تتم قراءة قاعدة JSON تلقائيًا.',
    });
  }
  const sourceData = req.body.database;
  const sourceCollections = [
    'users', 'warehouses', 'productGroups', 'categories', 'productUnits', 'products',
    'customers', 'suppliers', 'invoices', 'invoiceReturns', 'cashboxes',
    'financialTransactions', 'cheques', 'installments', 'representatives',
    'repTransfers', 'repItemTransfers', 'customerItemOrders', 'employees',
    'expenseIncomes', 'stockMovements', 'ownerAccounts', 'ownerTransactions',
    'stockCounts', 'stockTransferRequests', 'purchaseReturnRequests',
    'salesReturnRequests', 'repCustodyReturnRequests', 'auditLogs',
  ];
  const hasSourceData = sourceCollections.some((key) =>
    Array.isArray(sourceData[key]) && sourceData[key].length > 0
  ) || Boolean(sourceData.settings && typeof sourceData.settings === 'object' && !Array.isArray(sourceData.settings));
  if (!hasSourceData) {
    return res.status(400).json({
      ok: false,
      code: 'MIGRATION_SOURCE_EMPTY',
      error: 'ملف الترحيل لا يحتوي على سجلات أو إعدادات معروفة. تم إيقاف العملية لحماية قاعدة البيانات من ترحيل نسخة فارغة.',
    });
  }
  const result = await runDataMigration(req.body.database, req.auth.user.fullName, { isTestRun: Boolean(req.body?.isTestRun) });
  if (!result.success) return res.status(500).json({ ok: false, error: result.error, log: result.log });
  res.json({ ok: true, log: result.log });
}));
router.post('/migration/rollback', blockRepAndCustomer, requireAdmin, asyncHandler(async (req, res) => {
  if (isStrictPostgresMode()) {
    return res.status(403).json({
      ok: false,
      code: 'STRICT_MODE_DESTRUCTIVE_BLOCKED',
      error:
        'يُمنع التراجع إلى JSON أو مسح جداول PostgreSQL في وضع الإنتاج الصارم (Production Strict Mode) لحماية البيانات ومنع انقسامها.',
    });
  }
  const result = await rollbackMigration(req.body?.migrationId || req.body?.backupFile, req.auth.user.fullName);
  if (!result.success) return res.status(400).json({ ok: false, code: result.code, error: result.error });
  res.json({ ok: true, ...result });
}));

export default router;
