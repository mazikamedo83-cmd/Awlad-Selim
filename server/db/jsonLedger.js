import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isStrictPostgresMode } from './postgres.js';
import { AppError } from '../utils/errors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let dataDir = '';
let databaseFile = '';
let sessionsFile = '';
let auditLogsFile = '';
let idempotencyFile = '';

export function refreshDataPathsFromEnv() {
  const configuredDir = process.env.TEJARTY_DATA_DIR || process.env.AWLAD_DATA_DIR;
  dataDir = configuredDir
    ? path.resolve(configuredDir)
    : path.join(__dirname, '..', 'data');
  databaseFile = path.join(dataDir, 'database.json');
  sessionsFile = path.join(dataDir, 'sessions.json');
  auditLogsFile = path.join(dataDir, 'audit_logs.json');
  idempotencyFile = path.join(dataDir, 'idempotency.json');
  if (!isStrictPostgresMode()) fs.mkdirSync(dataDir, { recursive: true });
  return { dataDir, databaseFile, sessionsFile, auditLogsFile, idempotencyFile };
}

// Initialize defaults for entry points that do not load an environment file.
refreshDataPathsFromEnv();

export function assertJsonLedgerAllowed(operation = 'json_ledger_access') {
  if (isStrictPostgresMode()) {
    throw new AppError(
      503,
      'يُمنع الوصول إلى قاعدة JSON المحلية في وضع الإنتاج الصارم (Production Strict Mode). قاعدة البيانات المركزية هي PostgreSQL فقط.',
      'DATABASE_UNAVAILABLE',
      { strictMode: true, blockedJsonOperation: operation }
    );
  }
}

// Async mutex queue to serialize concurrent writes in JSON Ledger mode
let mutexChain = Promise.resolve();

export function withJsonMutex(fn) {
  // Keep the strict PostgreSQL-only boundary at the transaction/mutex layer
  // too, so a future caller cannot enqueue JSON-ledger writes by bypassing
  // the guarded read/write helpers.
  assertJsonLedgerAllowed('with_json_mutex');
  const next = mutexChain.then(() => fn());
  mutexChain = next.catch(() => {});
  return next;
}

export async function flushJsonWrites() {
  assertJsonLedgerAllowed('flush_json_writes');
  await mutexChain.catch(() => {});
}

export function createEmptyDatabaseState() {
  return {
    installationId: '',
    users: [],
    warehouses: [
      {
        id: 'wh-main',
        name: 'المستودع الرئيسي',
        code: 'WH-01',
        location: 'المقر الرئيسي',
        isDefault: true,
        status: 'active',
      },
    ],
    productGroups: [],
    categories: [],
    productUnits: [],
    products: [],
    customers: [],
    suppliers: [],
    invoices: [],
    invoiceReturns: [],
    purchaseReturnRequests: [],
    salesReturnRequests: [],
    cashboxes: [
      {
        id: 'cb-main',
        name: 'الدرج',
        type: 'cashbox',
        accountCode: 'CB-0001',
        subtype: 'main_cashbox',
        accountNumber: '',
        branchId: null,
        representativeId: null,
        responsibleUserId: null,
        responsibleUserName: '',
        status: 'active',
        allowedUserIds: [],
        notes: '',
        isSystem: false,
        isPrimary: true,
        isArchived: false,
        openingBalance: 0,
        currentBalance: 0,
        isDefault: true,
      },
    ],
    financialTransactions: [],
    cheques: [],
    installments: [],
    representatives: [],
    repTransfers: [],
    repItemTransfers: [],
    customerItemOrders: [],
    employees: [],
    expenseIncomes: [],
    stockMovements: [],
    ownerAccounts: [],
    ownerTransactions: [],
    stockCounts: [],
    stockTransferRequests: [],
    pairingTokens: [],
    pairedDevices: [],
    orderAdvancePayments: [],
    syncConflicts: [],
    syncOperationLogs: [],
    syncDispatchBatches: [],
    repSettlementBatches: [],
    userSyncStates: {},
    repCustodyOperations: [],
    repCustodyReturnRequests: [],
    identities: [],
    identityRoles: [],
    identityConflicts: [],
    marketingCollections: [],
    marketingCollectionProducts: [],
    marketingOffers: [],
    marketingOfferImages: [],
    marketingBanners: [],
    marketingBrands: [],
    marketingSectionBrands: [],
    stockAvailabilityRequests: [],
    adminNotifications: [],
    customerActivationLogs: [],
    customerContactRequests: [],
    userNotifications: [],
    pushDevices: [],
    notificationDeliveries: [],
    importBatches: [],
    importMappingPresets: [],
    offerRedemptions: [],
    salesRoutes: [],
    customerRouteHistory: [],
    storeOrderSettings: {
      id: 'default',
      defaultMinOrderAmount: 1500,
      isEnabled: true,
      scopeMode: 'all',
      updatedByUserId: null,
      updatedByName: 'system',
      updatedAt: new Date().toISOString(),
    },
    customerMinOrderOverrides: [],
    minOrderAuditLogs: [],
    treasuryTransfers: [],
    treasuryLedgerEntries: [],
    repCustodyLedger: [],
    repCustodyExpenses: [],
    repCustodySettlements: [],
    treasuryReconciliations: [],
    customerCarts: [],
    settings: {
      companyName: 'تجارتي ستور',
      companySubtitle: 'شركة تجارتي ستور لتجارة الجملة والتوزيع',
      phone1: '',
      phone2: '',
      address: '',
      commercialRegistration: '',
      taxNumber: '',
      currency: 'ج.م',
      defaultPrintMode: 'thermal80',
      invoiceNotes: 'شكرًا لتعاملكم معنا',
      allowNegativeStock: false,
      customerServicePhone: '',
      customerServiceWhatsapp: '',
      customerServiceMessage: 'تم استلام بيانات تسجيلك بنجاح. برجاء التواصل مع خدمة العملاء لتفعيل حسابك والاستمتاع بخدمات تجارتي ستور.',
      extraSettings: {},
    },
    sequences: {
      customerOrderNo: 0,
      salesInvoiceNo: 0,
      purchaseInvoiceNo: 0,
      salesReturnNo: 0,
      purchaseReturnNo: 0,
      stockMovementNo: 0,
      finTxNo: 0,
      repTransferNo: 0,
      repItemTransferNo: 0,
      expenseNo: 0,
      ownerTxNo: 0,
      stockCountNo: 0,
      stockTransferNo: 0,
      cashOpNo: 0,
      orderAdvanceNo: 0,
      quoteNo: 0,
      repCustodyOpNo: 0,
      purchaseReturnReqNo: 0,
      salesReturnReqNo: 0,
      repCustodyReturnReqNo: 0,
      syncDispatchNo: 0,
      stockAvailabilityReqNo: 0,
      treasuryAccountCode: 1,
      treasuryTransferNo: 0,
      custodyEntryNo: 0,
      custodyExpenseNo: 0,
      custodySettlementNo: 0,
      treasuryReconciliationNo: 0,
    },
    lastSavedAt: new Date().toISOString(),
    version: '3.0.0',
  };
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readJsonFile(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function normalizeDbState(raw) {
  const base = createEmptyDatabaseState();
  const db = raw && typeof raw === 'object' ? { ...base, ...raw } : base;
  const arrayKeys = [
    'users',
    'warehouses',
    'productGroups',
    'categories',
    'productUnits',
    'products',
    'customers',
    'suppliers',
    'invoices',
    'invoiceReturns',
    'purchaseReturnRequests',
    'salesReturnRequests',
    'cashboxes',
    'financialTransactions',
    'cheques',
    'installments',
    'representatives',
    'repTransfers',
    'repItemTransfers',
    'customerItemOrders',
    'employees',
    'expenseIncomes',
    'stockMovements',
    'ownerAccounts',
    'ownerTransactions',
    'stockCounts',
    'stockTransferRequests',
    'pairingTokens',
    'pairedDevices',
    'orderAdvancePayments',
    'syncConflicts',
    'syncOperationLogs',
    'syncDispatchBatches',
    'repCustodyOperations',
    'repCustodyReturnRequests',
    'identities',
    'identityRoles',
    'identityConflicts',
    'marketingCollections',
    'marketingCollectionProducts',
    'marketingOffers',
    'marketingOfferImages',
    'marketingBanners',
    'marketingBrands',
    'marketingSectionBrands',
    'stockAvailabilityRequests',
    'adminNotifications',
    'customerActivationLogs',
    'customerContactRequests',
    'userNotifications',
    'pushDevices',
    'notificationDeliveries',
    'importBatches',
    'importMappingPresets',
    'offerRedemptions',
    'salesRoutes',
    'customerRouteHistory',
    'treasuryTransfers',
    'treasuryLedgerEntries',
    'repCustodyLedger',
    'repCustodyExpenses',
    'repCustodySettlements',
    'treasuryReconciliations',
    'customerCarts',
  ];
  for (const key of arrayKeys) {
    if (!Array.isArray(db[key])) db[key] = [];
  }
  if (!db.settings || typeof db.settings !== 'object') {
    db.settings = base.settings;
  } else {
    db.settings = { ...base.settings, ...db.settings, extraSettings: db.settings.extraSettings || {} };
  }
  db.installationId = typeof db.installationId === 'string' ? db.installationId.trim() : '';
  db.userSyncStates = db.userSyncStates && typeof db.userSyncStates === 'object' && !Array.isArray(db.userSyncStates)
    ? db.userSyncStates
    : {};
  db.sequences = { ...base.sequences, ...(db.sequences || {}) };
  return db;
}

export function readJsonDatabase() {
  assertJsonLedgerAllowed('readJsonDatabase');
  const raw = readJsonFile(databaseFile, null);
  if (!raw) return createEmptyDatabaseState();
  return normalizeDbState(raw);
}

export function hasJsonDatabaseFile() {
  assertJsonLedgerAllowed('hasJsonDatabaseFile');
  return fs.existsSync(databaseFile);
}

export function writeJsonDatabase(db) {
  assertJsonLedgerAllowed('writeJsonDatabase');
  const normalized = normalizeDbState(db);
  normalized.lastSavedAt = new Date().toISOString();
  normalized.version = '3.0.0';
  atomicWriteJson(databaseFile, normalized);
  return normalized;
}

export async function withJsonTransaction(callback) {
  assertJsonLedgerAllowed('withJsonTransaction');
  return withJsonMutex(async () => {
    assertJsonLedgerAllowed('withJsonTransaction_inner');
    const current = readJsonDatabase();
    const working = structuredClone(current);
    let committed = false;
    const result = await callback(working, () => {
      writeJsonDatabase(working);
      committed = true;
    });
    if (!committed) {
      writeJsonDatabase(working);
    }
    return result;
  });
}

// Sessions Store (stored separately from main accounting database)
export function readJsonSessions() {
  assertJsonLedgerAllowed('readJsonSessions');
  const arr = readJsonFile(sessionsFile, []);
  return Array.isArray(arr) ? arr : [];
}

export function writeJsonSessions(sessions) {
  assertJsonLedgerAllowed('writeJsonSessions');
  atomicWriteJson(sessionsFile, sessions);
}

// Audit Logs Store
export function readJsonAuditLogs() {
  assertJsonLedgerAllowed('readJsonAuditLogs');
  const arr = readJsonFile(auditLogsFile, []);
  return Array.isArray(arr) ? arr : [];
}

export function appendJsonAuditLog(entry) {
  assertJsonLedgerAllowed('appendJsonAuditLog');
  return withJsonMutex(() => {
    assertJsonLedgerAllowed('appendJsonAuditLog_inner');
    const logs = readJsonAuditLogs();
    logs.unshift(entry);
    if (logs.length > 5000) logs.length = 5000;
    atomicWriteJson(auditLogsFile, logs);
    return entry;
  });
}

// Idempotency Store
export function readJsonIdempotency() {
  assertJsonLedgerAllowed('readJsonIdempotency');
  const obj = readJsonFile(idempotencyFile, {});
  return obj && typeof obj === 'object' ? obj : {};
}

export function writeJsonIdempotency(map) {
  assertJsonLedgerAllowed('writeJsonIdempotency');
  atomicWriteJson(idempotencyFile, map);
}

export function nextJsonSequence(db, seqKey, items = [], field = '', regex = null) {
  // Keep the legacy sequence helper fail-closed as well: no JSON-backed
  // transaction code may mutate even an in-memory JSON ledger in PG-only mode.
  assertJsonLedgerAllowed('nextJsonSequence');
  let maxExisting = Number(db.sequences?.[seqKey] || 0);
  if (field && regex && Array.isArray(items)) {
    for (const it of items) {
      const m = String(it?.[field] || '').match(regex);
      if (m && m[1]) {
        const val = Number.parseInt(m[1], 10);
        if (Number.isFinite(val) && val > maxExisting) maxExisting = val;
      }
    }
  }
  const next = maxExisting + 1;
  db.sequences = db.sequences || {};
  db.sequences[seqKey] = next;
  return next;
}

export function getDataPaths() {
  return { dataDir, databaseFile, sessionsFile, auditLogsFile, idempotencyFile };
}
