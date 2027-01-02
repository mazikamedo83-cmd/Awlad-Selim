import {
  User,
  Product,
  Warehouse,
  Customer,
  Supplier,
  Invoice,
  InvoiceReturn,
  Cashbox,
  FinancialTransaction,
  Cheque,
  InstallmentSchedule,
  Representative,
  RepTransfer,
  Employee,
  ExpenseIncomeRecord,
  StockMovement,
  AuditLogItem,
  SystemSettings,
  RepItemTransferRequest,
  ServerConnectionSettings,
  ProductGroup,
  ProductCategory,
  UnitCatalogItem,
  CustomerItemOrderRequest,
  MigrationLogEntry,
  OwnerPersonalAccount,
  OwnerPersonalTransaction,
  StockCountSession,
  StockTransferRequest,
  OrderAdvancePayment,
  SyncConflictRecord,
  RepCustodyOperation,
  PurchaseReceiverOption,
  PurchaseReturnRequest,
  SalesReturnRequest,
  UnifiedIdentity,
  IdentityRoleLink,
  IdentityConflict,
  SyncDispatchBatch,
  DispatchRecipientOption,
  RepTransferTarget,
  RepCustodyReturnRequest,
} from '../types';
import { getKV, setKV, removeKV } from './localDb';

const OFFLINE_ORDERS_QUEUE_NAMESPACE = 'offline_customer_orders_queue_v1';

export interface DatabaseState {
  users: User[];
  products: Product[];
  warehouses: Warehouse[];
  customers: Customer[];
  suppliers: Supplier[];
  invoices: Invoice[];
  invoiceReturns: InvoiceReturn[];
  cashboxes: Cashbox[];
  financialTransactions: FinancialTransaction[];
  cheques: Cheque[];
  installments: InstallmentSchedule[];
  representatives: Representative[];
  repTransferTargets?: RepTransferTarget[];
  repTransfers: RepTransfer[];
  repItemTransfers?: RepItemTransferRequest[];
  repCustodyOperations?: RepCustodyOperation[];
  repCustodyReturnRequests?: RepCustodyReturnRequest[];
  customerItemOrders?: CustomerItemOrderRequest[];
  orderAdvancePayments?: OrderAdvancePayment[];
  syncConflicts?: SyncConflictRecord[];
  employees: Employee[];
  expenseIncomes: ExpenseIncomeRecord[];
  stockMovements: StockMovement[];
  productGroups?: ProductGroup[];
  categories?: ProductCategory[];
  productUnits?: UnitCatalogItem[];
  ownerAccounts?: OwnerPersonalAccount[];
  ownerTransactions?: OwnerPersonalTransaction[];
  stockCounts?: StockCountSession[];
  stockTransferRequests?: StockTransferRequest[];
  purchaseReceivers?: PurchaseReceiverOption[];
  purchaseReturnRequests?: PurchaseReturnRequest[];
  salesReturnRequests?: SalesReturnRequest[];
  auditLogs?: AuditLogItem[];
  identities?: UnifiedIdentity[];
  identityRoles?: IdentityRoleLink[];
  identityConflicts?: IdentityConflict[];
  syncDispatchBatches?: SyncDispatchBatch[];
  dispatchRecipients?: DispatchRecipientOption[];
  settings: SystemSettings;
  serverSettings?: ServerConnectionSettings;
  migrationLogs?: MigrationLogEntry[];
}

export function generateId(prefix: string = 'AS'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 7)}`.toUpperCase();
}

export function getEmptyClientDatabaseState(): DatabaseState {
  return {
    users: [],
    products: [],
    warehouses: [],
    customers: [],
    suppliers: [],
    invoices: [],
    invoiceReturns: [],
    cashboxes: [],
    financialTransactions: [],
    cheques: [],
    installments: [],
    representatives: [],
    repTransferTargets: [],
    repTransfers: [],
    repItemTransfers: [],
    repCustodyOperations: [],
    repCustodyReturnRequests: [],
    customerItemOrders: [],
    orderAdvancePayments: [],
    syncConflicts: [],
    employees: [],
    expenseIncomes: [],
    stockMovements: [],
    productGroups: [],
    categories: [],
    productUnits: [],
    ownerAccounts: [],
    ownerTransactions: [],
    stockCounts: [],
    syncDispatchBatches: [],
    dispatchRecipients: [],
    stockTransferRequests: [],
    purchaseReceivers: [],
    purchaseReturnRequests: [],
    salesReturnRequests: [],
    auditLogs: [],
    identities: [],
    identityRoles: [],
    identityConflicts: [],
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
      invoiceNotes: '',
      allowNegativeStock: false,
    },
    serverSettings: {
      serverIp: typeof window !== 'undefined' ? window.location.hostname : 'localhost',
      hostname: typeof window !== 'undefined' ? window.location.hostname : 'localhost',
      port: typeof window !== 'undefined' ? Number(window.location.port || (window.location.protocol === 'https:' ? 443 : 3000)) : 3000,
      apiBaseUrl: typeof window !== 'undefined' ? window.location.origin : '',
      connectionType: 'local_network',
      activeMode: 'local_network',
      profiles: {
        activeMode: 'local_network',
        localNetwork: {
          ip: typeof window !== 'undefined' ? window.location.hostname || '192.168.1.100' : '192.168.1.100',
          port: 3000,
          hostname: 'tejarty-store-server',
        },
        freeRemote: { tunnelUrl: '' },
        proRemote: { domainUrl: '' },
        cloudVps: { vpsUrl: '', notes: '' },
        enforceHttpsForRemote: true,
      },
      serverStatus: 'checking',
      databaseStatus: 'connected',
      latencyMs: 0,
      syncStatus: 'connected',
    },
    migrationLogs: [],
  };
}

export interface QueuedCustomerOrder {
  idempotencyKey: string;
  payload: {
    customerId?: string;
    customerName?: string;
    requesterType?: 'customer' | 'representative' | 'staff';
    items: Array<{
      productId: string;
      productName: string;
      unit: string;
      unitFactor?: number;
      unitPrice?: number;
      quantity: number;
    }>;
    notes?: string;
    deliveryAddress?: string;
    geoCoordinates?: string;
    shopName?: string;
    customerPhone?: string;
  };
  queuedAt: string;
}

function offlineQueueStorageKey(userId?: string): string {
  const uid = String(userId || '').trim();
  return uid || 'default';
}

/**
 * Reads the durable queue from the platform's primary local database:
 * SQLite on Windows, Android, and supported web runtimes. A legacy
 * localStorage queue is imported only after SQLite accepts the write, then
 * the old copy is removed. IndexedDB is migration-only, never an active store.
 */
export async function loadOfflineOrdersQueue(userId?: string): Promise<QueuedCustomerOrder[]> {
  const key = offlineQueueStorageKey(userId);
  const current = await getKV<QueuedCustomerOrder[]>(OFFLINE_ORDERS_QUEUE_NAMESPACE, key);
  if (Array.isArray(current)) return current;

  const legacyKey = `awlad_selim_offline_orders_queue_v3${key === 'default' ? '' : `_${key}`}`;
  let legacyRaw: string | null = null;
  try {
    legacyRaw = localStorage.getItem(legacyKey);
  } catch (error) {
    throw new Error('تعذر قراءة طابور الطلبات القديم؛ لم يتم تجاهل البيانات.', { cause: error });
  }
  if (!legacyRaw) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(legacyRaw);
  } catch (error) {
    throw new Error('بيانات طابور الطلبات القديم غير صالحة؛ احتفظنا بالنسخة الأصلية.', { cause: error });
  }
  if (!Array.isArray(parsed)) {
    throw new Error('تنسيق طابور الطلبات القديم غير صالح؛ لم يتم حذف البيانات الأصلية.');
  }

  await setKV(OFFLINE_ORDERS_QUEUE_NAMESPACE, key, parsed);
  const verifiedQueue = await getKV<QueuedCustomerOrder[]>(OFFLINE_ORDERS_QUEUE_NAMESPACE, key);
  if (!Array.isArray(verifiedQueue) || JSON.stringify(verifiedQueue) !== JSON.stringify(parsed)) {
    throw new Error('SQLite offline orders queue migration read-back did not match; legacy source was retained.');
  }
  try {
    localStorage.removeItem(legacyKey);
  } catch (error) {
    throw new Error('تم حفظ نسخة الطابور في قاعدة البيانات المحلية، لكن تعذر حذف النسخة القديمة.', { cause: error });
  }
  return parsed as QueuedCustomerOrder[];
}

export async function saveOfflineOrdersQueue(queue: QueuedCustomerOrder[], userId?: string): Promise<void> {
  await setKV(
    OFFLINE_ORDERS_QUEUE_NAMESPACE,
    offlineQueueStorageKey(userId),
    Array.isArray(queue) ? queue : []
  );
}

const READ_CACHE_NAMESPACE = 'mobile_read_cache_v2';
const READ_CACHE_KEY_PREFIX = 'awlad_selim_read_cache_v2_';
const LEGACY_READ_CACHE_KEY = 'awlad_selim_read_cache_v1';

export interface MobileReadCacheSnapshot<T = any> {
  userId: string;
  role: string;
  cachedAt: string;
  data: T;
}

/**
 * Durable read cache is stored in the platform SQLite database. The old
 * localStorage entries are import-only and are retired only after SQLite
 * confirms the migrated value.
 */
export async function saveReadCache<T = any>(userId: string, role: string, data: T): Promise<void> {
  if (!userId || !role) return;
  const payload: MobileReadCacheSnapshot<T> = {
    userId,
    role,
    cachedAt: new Date().toISOString(),
    data,
  };
  await setKV(READ_CACHE_NAMESPACE, userId, payload);
  const verified = await getKV<MobileReadCacheSnapshot<T>>(READ_CACHE_NAMESPACE, userId);
  if (!verified || JSON.stringify(verified) !== JSON.stringify(payload)) {
    throw new Error('SQLite read-cache write verification failed; existing legacy copies were retained.');
  }
  try {
    localStorage.removeItem(`${READ_CACHE_KEY_PREFIX}${userId}`);
    localStorage.removeItem(LEGACY_READ_CACHE_KEY);
  } catch {
    // A committed SQLite copy remains authoritative; legacy cleanup is best effort.
  }
}

export async function loadReadCache<T = any>(
  userId: string,
  role: string
): Promise<MobileReadCacheSnapshot<T> | null> {
  if (!userId || !role) return null;
  const current = await getKV<MobileReadCacheSnapshot<T>>(READ_CACHE_NAMESPACE, userId);
  if (current?.userId === userId && current?.role === role && current?.data) return current;

  // Import legacy cache once; malformed or mismatched source data is retained.
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(`${READ_CACHE_KEY_PREFIX}${userId}`) ||
      localStorage.getItem(LEGACY_READ_CACHE_KEY);
  } catch (error) {
    throw new Error('تعذر قراءة ذاكرة القراءة القديمة؛ لم يتم تجاهل البيانات.', { cause: error });
  }
  if (!raw) return null;
  let parsed: MobileReadCacheSnapshot<T>;
  try {
    parsed = JSON.parse(raw) as MobileReadCacheSnapshot<T>;
  } catch (error) {
    throw new Error('ذاكرة القراءة القديمة غير صالحة؛ احتفظنا بالنسخة الأصلية.', { cause: error });
  }
  if (parsed?.userId !== userId || parsed?.role !== role || !parsed?.data) return null;
  await setKV(READ_CACHE_NAMESPACE, userId, parsed);
  const verifiedCache = await getKV<MobileReadCacheSnapshot<T>>(READ_CACHE_NAMESPACE, userId);
  if (!verifiedCache || JSON.stringify(verifiedCache) !== JSON.stringify(parsed)) {
    throw new Error('SQLite read-cache migration read-back did not match; legacy source was retained.');
  }
  try {
    localStorage.removeItem(`${READ_CACHE_KEY_PREFIX}${userId}`);
    localStorage.removeItem(LEGACY_READ_CACHE_KEY);
  } catch (error) {
    throw new Error('تم ترحيل ذاكرة القراءة إلى SQLite لكن تعذر حذف النسخة القديمة.', { cause: error });
  }
  return parsed;
}

export async function clearReadCache(userId?: string): Promise<void> {
  if (userId) await removeKV(READ_CACHE_NAMESPACE, userId);
  else {
    // The namespace is intentionally not bulk-cleared without an explicit
    // user key; only the historical global browser cache can be retired here.
    try { localStorage.removeItem(LEGACY_READ_CACHE_KEY); } catch { /* best effort */ }
  }
  if (userId) {
    try { localStorage.removeItem(`${READ_CACHE_KEY_PREFIX}${userId}`); } catch { /* best effort */ }
  }
}

// Non-destructive guard: preserve any legacy browser-side database snapshots untouched
export function purgeLegacyLocalDatabaseCache(): void {
  // Intentionally left non-destructive so legacy browser data is never wiped automatically.
}
