import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  DatabaseState,
  getEmptyClientDatabaseState,
  generateId,
} from '../services/storage';
import { setActivePrintTemplateConfig } from '../components/common/PdfExporter';
import { setActiveGlobalPrintSettings } from '../utils/globalPrintConfig';
import {
  apiRequest,
  ApiError,
  getConfiguredApiBaseUrl,
  setConfiguredApiBaseUrl,
  getStoredConnectionProfiles,
  getStoredInstallationId,
  saveStoredConnectionProfiles,
  resolveModeEndpointUrl,
  detectModeFromUrl,
  testServerHealth,
  getDefaultConnectionProfiles,
  isLoopbackServerHost,
  subscribeServerDbStatus,
  subscribeServerReachability,
  fetchIdentitiesOverview,
  runIdentityAuditApi,
  linkEntityToIdentityApi,
  resolveIdentityConflictApi,
  fetchAdminStorefrontApi,
  saveStorefrontDraftApi,
  publishStorefrontApi,
  toggleCustomerFavoriteApi,
  fetchPublishedMarketingApi,
  fetchAdminMarketingApi,
  fetchAvailabilityRequestsApi,
  createAvailabilityRequestApi,
  fetchAdminAvailabilityRequestsApi,
  updateAvailabilityRequestStatusApi,
  fetchAdminNotificationsApi,
  markAdminNotificationReadApi,
  markAllAdminNotificationsReadApi,
  fetchRepresentativeStatementApi,
  fetchSupplierPriceHistoryApi,
  createRepCustodyReturnRequestApi,
  approveRepCustodyReturnRequestApi,
  rejectRepCustodyReturnRequestApi,
  fetchSendReceiveActivityLogApi,
  fetchSyncSourceDocumentApi,
  confirmReceiveFromRepsApi,
  fetchReceiveFromRepsPreviewApi,
  fetchImportBatchesApi,
  fetchImportPresetsApi,
  saveImportPresetApi,
  deleteImportPresetApi,
  executeExcelImportApi,
  rollbackImportBatchApi,
  markNotificationReadApi,
  markAllNotificationsReadApi,
} from '../services/api';
import {
  DEFAULT_STOREFRONT_CONFIG,
  resolveActiveStorefrontOffer,
  ResolvedProductPromo,
} from '../utils/storefront';
import {
  deriveCustomerPriceHistoryFromLocalData,
  mergeServerAndLocalPendingPriceHistory,
} from '../utils/customerPriceHistory';
import {
  getOrCreatePersistentDeviceId,
  isWindowsDesktopApp,
  subscribeNetworkStatus,
} from '../services/native';
import {
  AUTO_SYNC_INTERVAL_MS,
  AutoSyncDisplayState,
  CASHBOX_DIRECT_EDIT_OPS,
  REPRESENTATIVE_DIRECT_EDIT_OPS,
  SyncChannel,
  WAREHOUSE_DIRECT_EDIT_OPS,
  collectPendingProtectedEntityIds,
  isAutoDeltaPushBlocked,
  isIncomingRecordStale,
  isManualDispatchOperation,
  mergeRecordsPreservingLocal,
  mergeSettingsPreservingLocal,
  resolveAutoSyncDisplayState,
} from '../services/autoSyncPolicy';
import { generateClientUniqueProductCode } from '../utils/productCode';
import { localDb } from '../services/localDb';
import { isRealSqliteAvailable } from '../services/sqliteDriver';
import { logDiagnostic } from '../services/diagnostics';
import { normalizeServerOrigin, refreshCachedUserAuthorization } from '../services/offlineAuth';
import {
  EMPTY_USER_SYNC_STATE,
  enqueueSyncOperation,
  executeManualReceiveConfirm,
  executeManualReceivePreview,
  executeManualSendSync,
  fetchReceivePreviewApi,
  flushAvailabilitySyncQueue,
  getSendReceiveHistory,
  getStoredUserSyncState,
  getSyncRefreshStats,
  runSyncCycle,
  runTechnicalOutboxSync,
  saveStoredUserSyncState,
  sendDispatchBatchToServer,
  SyncProgressUpdate,
  SyncRefreshSummary,
} from '../services/syncEngine';
import {
  canUserAccessSync,
  canUserReceiveSync,
  canUserSendSync,
} from '../utils/syncPermissions';
import { formatLocaleTime, tr } from '../i18n/translator';
import {
  Product,
  Customer,
  Supplier,
  Invoice,
  InvoiceReturn,
  Cashbox,
  Cheque,
  InstallmentSchedule,
  Representative,
  RepTransfer,
  Employee,
  ExpenseIncomeRecord,
  User,
  SystemSettings,
  NetworkSyncStatus,
  RepItemTransferRequest,
  RepItemTransferStatus,
  RepTransferItem,
  RepCustodyOperation,
  RepCustodyStatementResponse,
  ItemMovementReportResponse,
  ServerConnectionSettings,
  ProductGroup,
  ProductCategory,
  UnitCatalogItem,
  Warehouse,
  CustomerItemOrderRequest,
  OrderAdvancePayment,
  MigrationLogEntry,
  AuditLogItem,
  CashOperationPayload,
  FinancialTransaction,
  OwnerPersonalAccount,
  OwnerPersonalTransaction,
  StockCountSession,
  StockTransferRequest,
  CustomerPriceHistoryEntry,
  CustomerStatementResponse,
  SupplierStatementResponse,
  MobileNotificationItem,
  ConnectionMode,
  ConnectionProfilesConfig,
  SyncQueueItem,
  SyncConflictRecord,
  RoleDefaultPermissionPresets,
  PurchaseReturnRequest,
  PurchaseReturnRequestItem,
  SalesReturnRequest,
  SalesReturnRequestItem,
  UnifiedIdentity,
  IdentityRoleLink,
  IdentityConflict,
  IdentityEntityType,
  StorefrontConfig,
  MarketingCatalogSnapshot,
  MarketingAdminSnapshot,
  StockAvailabilityRequest,
  StockAvailabilityProductSummary,
  StockAvailabilityRequestStatus,
  AdminNotificationItem,
  SyncDispatchBatch,
  DispatchRecipientOption,
  ServerUserSyncState,
  ReceivePreviewResponse,
  ReceiveConfirmResponse,
  ReceiveFromRepsPreviewResponse,
  ReceiveFromRepsConfirmResponse,
  SendReceiveHistoryEntry,
  RepresentativeAccountStatement,
  SupplierPriceHistoryEntry,
  RepCustodyReturnRequest,
  SendReceiveActivityLogResponse,
  CloudSyncResult,
  ExcelImportBatch,
  ExcelImportEntityType,
  ExcelImportExecutePayload,
  ExcelImportExecuteResponse,
  ExcelImportMappingPreset,
} from '../types';
import { useAuth } from './AuthContext';

export interface DataContextType extends DatabaseState {
  networkStatus: NetworkSyncStatus;
  lastSyncTime: string;
  pendingChangesCount: number;
  offlineOrdersCount: number;
  lastError: string | null;
  isUsingOfflineCache: boolean;
  lastCacheTimestamp: string | null;
  lastServerSyncAt: string | null;
  isServerReachable: boolean;
  isSyncing: boolean;
  syncQueue: SyncQueueItem[];
  syncConflicts: SyncConflictRecord[];
  orderAdvancePayments: OrderAdvancePayment[];
  pendingSyncCount: number;
  failedSyncCount: number;
  conflictsCount: number;
  hasTentativeLocalBalances: boolean;
  customerStatement: CustomerStatementResponse | null;
  mobileNotifications: MobileNotificationItem[];
  unreadNotificationCount: number;
  markNotificationsRead: () => void;
  markSingleNotificationRead: (notificationId: string) => void;
  refreshMobileNotifications: () => Promise<void>;
  refreshCustomerStatement: () => Promise<void>;
  getCustomerStatement: (customerId: string) => Promise<CustomerStatementResponse | null>;
  getSupplierStatement: (supplierId: string) => Promise<SupplierStatementResponse | null>;
  getRepresentativeStatement: (repId: string) => Promise<RepresentativeAccountStatement | null>;
  getCustomerPriceHistory: (customerId: string, productId?: string) => Promise<Record<string, CustomerPriceHistoryEntry[]>>;
  getSupplierPriceHistory: (supplierId: string, productId?: string) => Promise<Record<string, SupplierPriceHistoryEntry[]>>;
  getSendReceiveActivityLog: (params?: { dateFrom?: string; dateTo?: string; repId?: string; operationType?: string; status?: string; docNumber?: string }) => Promise<SendReceiveActivityLogResponse | null>;
  getSyncSourceDocument: (docType: string, docId: string) => Promise<{ ok: boolean; document: any; auditTrail?: AuditLogItem[] } | null>;
  triggerSync: (forceAll?: boolean) => Promise<void>;
  triggerManualSync: () => Promise<void>;
  serverSyncState: ServerUserSyncState;
  lastSendSummary: SyncRefreshSummary | null;
  lastReceiveSummary: SyncRefreshSummary | null;
  sendReceiveHistory: SendReceiveHistoryEntry[];
  sendProgressPercent: number;
  sendProgressStage: string;
  receiveProgressPercent: number;
  receiveProgressStage: string;
  mandatorySendEnabled: boolean;
  mandatorySendIntervalMinutes: number;
  mandatorySendRemainingSeconds: number;
  isMandatorySending: boolean;
  isMandatorySendPendingRetry: boolean;
  triggerMandatorySendNow: () => Promise<{ ok: boolean; count: number; failedCount: number; error?: string }>;
  syncSendOnly: (options?: { includeHeldBatches?: boolean }) => Promise<{ ok: boolean; count: number; failedCount: number; conflictCount: number; error?: string }>;
  syncReceiveOnly: () => Promise<{ ok: boolean; count: number; error?: string }>;
  sendSyncOperations: (operationIds?: string[]) => Promise<{
    ok: boolean;
    sentCount: number;
    deduplicatedCount: number;
    failedCount: number;
    conflictCount: number;
    durationMs: number;
    sentAt: string | null;
    summary: Record<string, number>;
    syncState: ServerUserSyncState | null;
    error?: string;
  }>;
  previewReceiveUpdates: () => Promise<{
    ok: boolean;
    preview: ReceivePreviewResponse | null;
    durationMs: number;
    error?: string;
  }>;
  confirmReceiveUpdates: (options?: {
    idempotencyKey?: string;
    confirmCustodyIds?: string[];
    confirmCashTransferIds?: string[];
    confirmBatchIds?: string[];
    previewDurationMs?: number;
  }) => Promise<{
    ok: boolean;
    durationMs: number;
    response: ReceiveConfirmResponse | null;
    error?: string;
  }>;
  syncDispatchBatches: SyncDispatchBatch[];
  dispatchRecipients: DispatchRecipientOption[];
  incomingDispatchCount: number;
  windowsIncomingFromRepsCount: number;
  pendingSendReceiveCount: number;
  previewReceiveFromReps: () => Promise<{
    ok: boolean;
    preview: ReceiveFromRepsPreviewResponse | null;
    error?: string;
  }>;
  confirmReceiveFromReps: (options?: {
    idempotencyKey?: string;
    confirmBatchIds?: string[];
    confirmPurchaseInvoiceIds?: string[];
    confirmCashTransferIds?: string[];
    confirmPurchaseOnReceive?: boolean;
    allowRetryFailed?: boolean;
    retryFailedOnly?: boolean;
  }) => Promise<{
    ok: boolean;
    response: ReceiveFromRepsConfirmResponse | null;
    error?: string;
  }>;
  createAndSendDispatchBatch: (params: {
    selectedOperations: SyncQueueItem[];
    recipientUserId: string;
    notes?: string;
    existingDraftBatch?: SyncDispatchBatch;
  }) => Promise<{ success: boolean; queuedOfflineConfirmed?: boolean; batch?: SyncDispatchBatch; error?: string }>;
  retryDispatchBatch: (batch: SyncDispatchBatch) => Promise<{ success: boolean; queuedOfflineConfirmed?: boolean; batch?: SyncDispatchBatch; error?: string }>;
  confirmDispatchReceipt: (
    batchId: string,
    receiptNotesOrOptions?:
      | string
      | {
          receiptNotes?: string;
          hasDiscrepancy?: boolean;
          discrepancyNote?: string;
        }
  ) => Promise<{ success: boolean; batch?: SyncDispatchBatch; error?: string }>;
  markDispatchReceiving: (batchId: string) => Promise<{ success: boolean; batch?: SyncDispatchBatch; error?: string }>;
  failDispatchReceipt: (batchId: string, reason: string) => Promise<{ success: boolean; batch?: SyncDispatchBatch; error?: string }>;
  refreshDispatches: () => Promise<void>;
  resolveSyncConflict: (
    conflictId: string,
    action: 'keep_server' | 'apply_local' | 'dismiss',
    resolutionNotes?: string
  ) => Promise<{ success: boolean; error?: string }>;
  exportBackup: () => Promise<void>;
  importBackup: (fileContent: string) => Promise<{ success: boolean; error?: string }>;
  resetSystemToFresh: () => Promise<void>;
  refreshData: () => Promise<void>;
  isRefreshing: boolean;
  lastRefreshError: string | null;
  refreshScreenData: () => Promise<{ ok: boolean; error?: string }>;
  isCloudSyncing: boolean;
  lastCloudSyncResult: CloudSyncResult | null;
  cloudSyncLogs: SendReceiveHistoryEntry[];
  triggerCloudSync: () => Promise<CloudSyncResult>;
  retryFailedOutboxOps: () => Promise<{
    ok: boolean;
    syncedCount: number;
    failedCount: number;
    conflictCount: number;
    blockedSkippedCount?: number;
    error?: string;
  }>;
  hasServerUpdatesAvailable: boolean;
  autoSyncState: AutoSyncDisplayState;
  isAutoSyncing: boolean;
  lastAutoSyncError: string | null;
  lastSuccessfulSyncAt: string | null;
  pendingGeneralSyncCount: number;

  // Products & Inventory
  addProduct: (product: Omit<Product, 'id' | 'createdAt'> & { codeAutoGenerated?: boolean; idempotencyKey?: string }) => Promise<Product>;
  updateProduct: (id: string, updates: Partial<Product> & { preserveCode?: boolean }) => Promise<{ success?: boolean; queuedOffline?: boolean; product?: Product } | void>;
  deleteProduct: (id: string) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string }>;
  deleteImportedProducts: (payload?: { batchId?: string; deleteAllImported?: boolean }) => Promise<{ success: boolean; deletedCount?: number; skippedCount?: number; skippedItems?: Array<{ id: string; name: string; code: string }>; error?: string }>;
  toggleProductStatus: (id: string) => Promise<{ success: boolean; error?: string }>;
  transferStock: (productId: string, fromWarehouseId: string, toWarehouseId: string, quantity: number, notes: string) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string }>;
  adjustStock: (productId: string, warehouseId: string, newQuantity: number, reason: string) => Promise<{ success?: boolean; queuedOffline?: boolean } | void>;
  recordDamagedStock: (productId: string, warehouseId: string, quantity: number, reason: string) => Promise<{ success?: boolean; queuedOffline?: boolean } | void>;

  // Product Groups & Categories
  productGroups: ProductGroup[];
  addProductGroup: (name: string, description?: string, image?: string) => Promise<{ success: boolean; productGroup?: ProductGroup; queuedOffline?: boolean; error?: string }>;
  updateProductGroup: (id: string, updates: Partial<ProductGroup>) => Promise<{ success: boolean; productGroup?: ProductGroup; queuedOffline?: boolean; error?: string }>;
  reorderProductGroups: (orderedIds: string[]) => Promise<{ success: boolean; error?: string }>;
  deleteProductGroup: (id: string) => Promise<{ success: boolean; error?: string }>;
  toggleProductGroupStatus: (id: string) => Promise<{ success: boolean; error?: string }>;
  categories: ProductCategory[];
  addCategory: (name: string, description?: string, groupId?: string, image?: string) => Promise<{ success: boolean; category?: ProductCategory; queuedOffline?: boolean; error?: string }>;
  updateCategory: (id: string, updates: Partial<ProductCategory>) => Promise<{ success?: boolean; category?: ProductCategory; queuedOffline?: boolean } | void>;
  reorderProductCategories: (orderedIds: string[]) => Promise<{ success: boolean; error?: string }>;
  deleteCategory: (id: string) => Promise<{ success: boolean; error?: string }>;
  toggleCategoryStatus: (id: string) => Promise<void>;
  productUnits: UnitCatalogItem[];
  addProductUnit: (name: string, shortCode?: string, notes?: string) => Promise<{ success: boolean; productUnit?: UnitCatalogItem; queuedOffline?: boolean; error?: string }>;
  updateProductUnit: (id: string, updates: Partial<UnitCatalogItem>) => Promise<{ success: boolean; productUnit?: UnitCatalogItem; queuedOffline?: boolean; error?: string }>;
  deleteProductUnit: (id: string) => Promise<{ success: boolean; error?: string }>;
  toggleProductUnitStatus: (id: string) => Promise<{ success: boolean; error?: string }>;

  // Warehouses
  addWarehouse: (wh: Omit<Warehouse, 'id'>) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string; warehouse?: Warehouse }>;
  updateWarehouse: (id: string, updates: Partial<Warehouse>) => Promise<{ success?: boolean; queuedOffline?: boolean } | void>;
  toggleWarehouseStatus: (id: string) => Promise<{ success: boolean; error?: string }>;
  ensureRepVanWarehouse: (repName: string) => Promise<{ success: boolean; warehouse?: Warehouse; error?: string }>;

  // Customers & Suppliers
  addCustomer: (customer: Omit<Customer, 'id' | 'createdAt' | 'currentBalance' | 'priceHistory'>) => Promise<Customer>;
  updateCustomer: (id: string, updates: Partial<Customer>) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string } | void>;
  updateOwnCustomerProfile: (updates: Partial<Customer>) => Promise<{ success: boolean; customer?: Customer; error?: string }>;
  deleteCustomer: (id: string) => Promise<{ success: boolean; error?: string }>;
  linkCustomerUser: (customerId: string, payload: { existingUserId?: string; createUser?: { fullName?: string; username: string; password: string; phone?: string; mustChangePassword?: boolean } }) => Promise<{ success: boolean; customer?: Customer; user?: User; error?: string }>;
  repairUnlinkedCustomerUsers: () => Promise<{ success: boolean; repairedCount?: number; error?: string }>;
  toggleCustomerUserStatus: (customerId: string, isActive: boolean) => Promise<{ success: boolean; isActive?: boolean; error?: string }>;
  recordCustomerPayment: (customerId: string, amount: number, cashboxId: string, notes: string, paymentMethod?: 'cash' | 'bank' | 'cheque', invoiceId?: string) => Promise<{ success: boolean; queuedOffline?: boolean; collectionLocation?: string; error?: string }>;

  addSupplier: (supplier: Omit<Supplier, 'id' | 'createdAt' | 'currentBalance'>) => Promise<Supplier>;
  updateSupplier: (id: string, updates: Partial<Supplier>) => Promise<{ success?: boolean; queuedOffline?: boolean } | void>;
  deleteSupplier: (id: string) => Promise<void>;
  recordSupplierPayment: (supplierId: string, amount: number, cashboxId: string, notes: string) => Promise<{ success: boolean; code?: string; isAdvancePayment?: boolean; advanceCreditBalance?: number; queuedOffline?: boolean; error?: string }>;
  settleSupplierAdvance: (supplierId: string, payload: { invoiceId: string; amount: number; notes?: string; date?: string }) => Promise<{ success: boolean; availableAdvanceAfter?: number; settledAmount?: number; queuedOffline?: boolean; error?: string }>;

  // Sales & Purchases & Quotes
  createSalesInvoice: (invoice: Omit<Invoice, 'id' | 'invoiceNumber' | 'createdAt' | 'createdBy' | 'type'>) => Promise<{ success: boolean; error?: string; invoice?: Invoice; queuedOffline?: boolean }>;
  createPurchaseInvoice: (invoice: Omit<Invoice, 'id' | 'invoiceNumber' | 'createdAt' | 'createdBy' | 'type'> & { sendNow?: boolean; recipientUserId?: string; recipientName?: string; isRepPurchase?: boolean }) => Promise<{ success: boolean; error?: string; invoice?: Invoice; queuedOffline?: boolean }>;
  sendPurchaseInvoice: (invoiceId: string, payload?: { recipientUserId?: string; recipientName?: string; notes?: string }) => Promise<{ success: boolean; error?: string; invoice?: Invoice; queuedOffline?: boolean }>;
  receivePurchaseInvoice: (invoiceId: string, notes?: string) => Promise<{ success: boolean; error?: string; invoice?: Invoice }>;
  rejectPurchaseInvoice: (invoiceId: string, reason: string) => Promise<{ success: boolean; error?: string; invoice?: Invoice }>;
  deleteDraftPurchaseInvoice: (invoiceId: string) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string }>;
  createSalesQuote: (quoteData: Omit<Invoice, 'id' | 'invoiceNumber' | 'createdAt' | 'createdBy' | 'type'>) => Promise<{ success: boolean; error?: string; invoice?: Invoice; queuedOffline?: boolean }>;
  convertQuoteToInvoice: (quoteId: string, payload?: Partial<Invoice> & { paidAtInvoice?: number }) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string; invoice?: Invoice }>;
  markInvoiceReviewed: (invoiceId: string, reviewNotes?: string) => Promise<{ success: boolean; error?: string; invoice?: Invoice }>;
  confirmDraftInvoice: (invoiceId: string) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string; invoice?: Invoice }>;
  cancelInvoice: (invoiceId: string, reason: string) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string }>;
  addInvoicePayment: (invoiceId: string, payment: { amount: number; date?: string; paymentMethod: 'cash' | 'bank' | 'cheque'; cashboxId: string; notes?: string }) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string; invoice?: Invoice }>;
  editSalesInvoice: (invoiceId: string, updates: { date?: string; items?: Invoice['items']; discountTotal?: number; notes?: string; reason?: string }) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string; invoice?: Invoice }>;
  editPurchaseInvoice: (invoiceId: string, updates: { date?: string; supplierId?: string; supplierName?: string; warehouseId?: string; warehouseName?: string; items?: Invoice['items']; discountTotal?: number; paidAmount?: number; paymentType?: Invoice['paymentType']; notes?: string; reason?: string }) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string; invoice?: Invoice }>;

  // Returns & Rep Purchase Return Requests
  createReturn: (returnData: Omit<InvoiceReturn, 'id' | 'returnNumber' | 'createdAt' | 'createdBy'>) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string; invoiceReturn?: InvoiceReturn }>;
  purchaseReturnRequests: PurchaseReturnRequest[];
  createPurchaseReturnRequest: (payload: {
    originalInvoiceId: string;
    items: Array<Pick<PurchaseReturnRequestItem, 'productId' | 'productName' | 'unit' | 'unitFactor' | 'quantity' | 'unitPrice'>>;
    refundType?: 'balance' | 'cash';
    cashboxId?: string;
    reason: string;
    notes?: string;
    date?: string;
  }) => Promise<{ success: boolean; request?: PurchaseReturnRequest; queuedOffline?: boolean; error?: string }>;
  approvePurchaseReturnRequest: (
    requestId: string,
    payload?: { refundType?: 'balance' | 'cash'; cashboxId?: string; date?: string; notes?: string }
  ) => Promise<{ success: boolean; request?: PurchaseReturnRequest; invoiceReturn?: InvoiceReturn; error?: string }>;
  rejectPurchaseReturnRequest: (
    requestId: string,
    reason: string
  ) => Promise<{ success: boolean; request?: PurchaseReturnRequest; error?: string }>;
  salesReturnRequests: SalesReturnRequest[];
  createSalesReturnRequest: (payload: {
    originalInvoiceId: string;
    items: Array<Pick<SalesReturnRequestItem, 'productId' | 'productName' | 'unit' | 'unitFactor' | 'quantity' | 'unitPrice'>>;
    refundType?: 'cash' | 'balance';
    cashboxId?: string;
    reason: string;
    notes?: string;
    date?: string;
  }) => Promise<{ success: boolean; request?: SalesReturnRequest; queuedOffline?: boolean; error?: string }>;
  approveSalesReturnRequest: (
    requestId: string,
    payload?: { refundType?: 'cash' | 'balance'; cashboxId?: string; date?: string; notes?: string }
  ) => Promise<{ success: boolean; request?: SalesReturnRequest; invoiceReturn?: InvoiceReturn; error?: string }>;
  rejectSalesReturnRequest: (
    requestId: string,
    reason: string
  ) => Promise<{ success: boolean; request?: SalesReturnRequest; error?: string }>;

  // Financial & Cashboxes
  addCashbox: (cashbox: Omit<Cashbox, 'id' | 'currentBalance'>) => Promise<{ success?: boolean; queuedOffline?: boolean } | void>;
  updateCashbox: (id: string, updates: Partial<Cashbox>) => Promise<{ success?: boolean; queuedOffline?: boolean } | void>;
  transferBetweenCashboxes: (fromCashboxId: string, toCashboxId: string, amount: number, notes: string) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string }>;
  addExpenseIncome: (record: Omit<ExpenseIncomeRecord, 'id' | 'recordNumber' | 'createdAt' | 'createdBy'>) => Promise<void>;

  // Cheques & Installments
  addCheque: (cheque: Omit<Cheque, 'id' | 'createdAt'>) => Promise<void>;
  updateChequeStatus: (id: string, newStatus: Cheque['status'], cashboxId?: string, notes?: string) => Promise<void>;
  addInstallmentSchedule: (schedule: Omit<InstallmentSchedule, 'id' | 'createdAt' | 'scheduleNumber' | 'paidAmount' | 'remainingAmount'>) => Promise<void>;
  payInstallment: (scheduleId: string, installmentItemId: string, amount: number, cashboxId: string, notes?: string) => Promise<void>;

  // Representatives & Transfers
  addRepresentative: (rep: Omit<Representative, 'id' | 'currentBalance'>) => Promise<void>;
  updateRepresentative: (id: string, updates: Partial<Representative>) => Promise<void>;
  createRepTransfer: (transfer: {
    direction: 'owner_to_rep' | 'rep_to_owner' | 'rep_to_rep';
    senderId: string;
    senderName: string;
    receiverId: string;
    receiverName: string;
    amount: number;
    cashboxId?: string;
    notes?: string;
  }) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string; transfer?: RepTransfer }>;
  confirmRepTransferReceipt: (transferId: string, note?: string) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string }>;
  rejectRepTransfer: (transferId: string, reason: string) => Promise<{ success: boolean; error?: string }>;
  createRepItemTransfer: (transferData: Omit<RepItemTransferRequest, 'id' | 'requestNumber' | 'createdAt' | 'status' | 'createdBy'> & { autoDispatch?: boolean }) => Promise<{ success: boolean; queuedOffline?: boolean; request?: RepItemTransferRequest; error?: string }>;
  updateRepItemTransferStatus: (requestId: string, newStatus: RepItemTransferStatus, approvedItems?: RepTransferItem[], notes?: string, receivedItems?: Array<{ id?: string; productId: string; unit?: string; actualReceivedQty?: number; receivedQty?: number }>) => Promise<{ success: boolean; queuedOffline?: boolean; discrepancies?: any[]; error?: string }>;
  repCustodyOperations: RepCustodyOperation[];
  repCustodyReturnRequests: RepCustodyReturnRequest[];
  recordRepCustodyDelivery: (payload: { representativeId?: string; customerId?: string; customerName?: string; productId: string; quantity: number; unit?: string; unitFactor?: number; date?: string; notes?: string; idempotencyKey?: string }) => Promise<{ success: boolean; operation?: RepCustodyOperation; queuedOffline?: boolean; error?: string }>;
  recordRepCustodyReturn: (payload: { representativeId?: string; targetWarehouseId?: string; productId: string; quantity: number; unit?: string; unitFactor?: number; date?: string; notes?: string; idempotencyKey?: string }) => Promise<{ success: boolean; operation?: RepCustodyOperation; queuedOffline?: boolean; error?: string }>;
  createRepCustodyReturnRequest: (payload: { representativeId?: string; targetWarehouseId?: string; date?: string; notes?: string; idempotencyKey?: string; items: Array<{ productId: string; unit?: string; unitFactor?: number; requestedQty: number; notes?: string }> }) => Promise<{ success: boolean; request?: RepCustodyReturnRequest; error?: string }>;
  approveRepCustodyReturnRequest: (requestId: string, payload: { items?: Array<{ productId: string; unit?: string; actualReceivedQty: number; approvedQty: number; rejectionReason?: string }>; reviewNotes?: string }) => Promise<{ success: boolean; request?: RepCustodyReturnRequest; error?: string }>;
  rejectRepCustodyReturnRequest: (requestId: string, reason: string) => Promise<{ success: boolean; request?: RepCustodyReturnRequest; error?: string }>;
  recordRepCustodyAdjustment: (payload: { representativeId: string; productId: string; operationType: 'custody_damaged' | 'custody_shortage' | 'custody_adjustment'; quantity: number; unit?: string; unitFactor?: number; date?: string; notes?: string }) => Promise<{ success: boolean; operation?: RepCustodyOperation; error?: string }>;
  getRepCustodyStatement: (repId?: string, filters?: { dateFrom?: string; dateTo?: string }) => Promise<{ success: boolean; statement?: RepCustodyStatementResponse; error?: string }>;
  getItemMovementReport: (filters?: { productId?: string; warehouseId?: string; movementType?: string; representativeId?: string; dateFrom?: string; dateTo?: string; search?: string; class1?: string; class2?: string }) => Promise<{ success: boolean; report?: ItemMovementReportResponse; error?: string }>;

  // Customer & Representative Orders Lifecycle
  createCustomerItemOrder: (payload: Omit<CustomerItemOrderRequest, 'id' | 'requestNumber' | 'status' | 'createdAt'> & { idempotencyKey?: string }) => Promise<{ success: boolean; order?: CustomerItemOrderRequest; queuedOffline?: boolean; error?: string }>;
  reviewCustomerItemOrder: (id: string, notes?: string) => Promise<{ success: boolean; order?: CustomerItemOrderRequest; error?: string }>;
  approveCustomerItemOrder: (id: string, notes?: string) => Promise<{ success: boolean; order?: CustomerItemOrderRequest; error?: string }>;
  rejectCustomerItemOrder: (id: string, reason: string) => Promise<{ success: boolean; order?: CustomerItemOrderRequest; error?: string }>;
  assignOrderDeliveryRep: (
    orderId: string,
    repId: string,
    notes?: string,
    options?: { linkedRepTransferId?: string; linkedRepTransferNumber?: string }
  ) => Promise<{ success: boolean; order?: CustomerItemOrderRequest; error?: string }>;
  updateOrderDeliveryStatus: (
    orderId: string,
    payload: {
      status: 'out_for_delivery' | 'delivered' | 'delivery_failed';
      deliveryFailureReason?: string;
      collectedAmount?: number;
      cashboxId?: string;
      paymentMethod?: 'cash' | 'bank' | 'cheque';
      deliveryNotes?: string;
      deliveryProof?: string;
      deliveryRecipientName?: string;
    }
  ) => Promise<{ success: boolean; order?: CustomerItemOrderRequest; queuedOffline?: boolean; error?: string }>;
  advanceOrderStage: (
    orderId: string,
    payload: {
      status: 'preparing' | 'rep_assigned' | 'out_for_delivery' | 'delivered' | 'collected' | 'closed' | 'cancelled';
      deliveryRepId?: string;
      collectedAmount?: number;
      cashboxId?: string;
      paymentMethod?: 'cash' | 'bank' | 'cheque';
      deliveryNotes?: string;
      notes?: string;
      idempotencyKey?: string;
    }
  ) => Promise<{ success: boolean; order?: CustomerItemOrderRequest; queuedOffline?: boolean; overpaymentSurplus?: number; customerCreditAdded?: number; error?: string }>;
  recordOrderAdvancePayment: (
    orderId: string,
    payload: {
      amount: number;
      cashboxId?: string;
      paymentMethod?: 'cash' | 'bank' | 'cheque';
      date?: string;
      notes?: string;
    }
  ) => Promise<{ success: boolean; order?: CustomerItemOrderRequest; advancePayment?: OrderAdvancePayment; queuedOffline?: boolean; error?: string }>;
  convertOrderToInvoice: (orderId: string, invoicePayload: Partial<Invoice> & { paidAtInvoice?: number }) => Promise<{ success: boolean; order?: CustomerItemOrderRequest; invoice?: Invoice; error?: string }>;
  updateCustomerItemOrder: (id: string, status: CustomerItemOrderRequest['status'], reason?: string) => Promise<{ success: boolean; error?: string }>;
  updateCustomerItemOrderContent: (orderId: string, payload: { items: Array<{ productId: string; unit?: string; unitFactor?: number; quantity: number }>; notes?: string; deliveryAddress?: string; geoCoordinates?: string }) => Promise<{ success: boolean; order?: CustomerItemOrderRequest; error?: string }>;
  cancelCustomerItemOrder: (orderId: string, reason?: string) => Promise<{ success: boolean; order?: CustomerItemOrderRequest; error?: string }>;

  // Employees
  addEmployee: (employee: Omit<Employee, 'id'>) => Promise<{ success: boolean; error?: string }>;
  updateEmployee: (id: string, updates: Omit<Partial<Employee>, 'userId'> & { userId?: string | null }) => Promise<{ success: boolean; error?: string }>;

  // Users, Unified Identities & Settings
  auditLogs: AuditLogItem[];
  identities: UnifiedIdentity[];
  identityRoles: IdentityRoleLink[];
  identityConflicts: IdentityConflict[];
  refreshIdentitiesOverview: () => Promise<{ success: boolean; error?: string }>;
  runIdentityAudit: (createBackup?: boolean) => Promise<{ success: boolean; result?: any; error?: string }>;
  linkEntityToIdentity: (payload: {
    targetType: IdentityEntityType;
    targetId: string;
    identityId?: string | null;
    linkEmployeeId?: string | null;
    linkUserId?: string | null;
  }) => Promise<{ success: boolean; identityId?: string; error?: string }>;
  resolveIdentityConflict: (
    conflictId: string,
    payload: { status: 'resolved' | 'dismissed' | 'pending_review'; resolutionNotes?: string }
  ) => Promise<{ success: boolean; error?: string }>;
  permissionPresets: RoleDefaultPermissionPresets | null;
  loadPermissionPresets: () => Promise<RoleDefaultPermissionPresets | null>;
  updatePermissionPresets: (presets: Partial<RoleDefaultPermissionPresets>) => Promise<{ success: boolean; presets?: RoleDefaultPermissionPresets; error?: string }>;
  addUser: (userData: Omit<User, 'id' | 'createdAt'> & { password?: string; linkedCustomerId?: string; linkedRepId?: string; linkedEmployeeId?: string | null; autoCreateCustomerProfile?: boolean; autoCreateRepProfile?: boolean; applyRolePreset?: boolean }) => Promise<{ success: boolean; user?: User; linkedCustomerId?: string; linkedRepresentativeId?: string; error?: string }>;
  updateUser: (id: string, updates: Partial<User> & { newPassword?: string; linkedCustomerId?: string; linkedRepId?: string; linkedEmployeeId?: string | null; autoCreateCustomerProfile?: boolean; autoCreateRepProfile?: boolean; applyRolePreset?: boolean }) => Promise<{ success: boolean; user?: User; linkedCustomerId?: string; linkedRepresentativeId?: string; error?: string }>;
  deleteUser: (id: string) => Promise<{ success: boolean; error?: string }>;
  updateSettings: (newSettings: Partial<SystemSettings>) => Promise<void>;
  saveSalesIndicatorsSettings: (payload: {
    retailMode: import('../types').SalesIndicatorVisibilityMode;
    combinedMode: import('../types').SalesIndicatorVisibilityMode;
  }) => Promise<{ success: boolean; salesIndicators?: import('../types').SalesIndicatorsSettings; error?: string }>;

  // Server & Connectivity
  updateServerSettings: (
    newSettings: Partial<ServerConnectionSettings>,
    options?: {
      persistToServer?: boolean;
      applyToCurrentDevice?: boolean;
      targetDeviceUrl?: string;
    }
  ) => Promise<{ success: boolean; error?: string }>;
  testServerConnection: (customUrl?: string) => Promise<{
    success: boolean;
    latencyMs: number;
    mode?: string;
    protocol?: string;
    httpsActive?: boolean;
    lanUrls?: string[];
    version?: string;
    error?: string;
  }>;

  // Database Migration & Integrity
  migrationLogs: MigrationLogEntry[];
  runMigration: (executedBy?: string, isTestRun?: boolean) => Promise<{ success: boolean; log?: MigrationLogEntry; error?: string }>;
  rollbackMigration: (backupFile?: string) => Promise<{ success: boolean; error?: string }>;

  // Cash Operations & Global Category Rename
  executeCashOperation: (payload: CashOperationPayload) => Promise<{ success: boolean; transaction?: FinancialTransaction; expenseIncomeRecord?: ExpenseIncomeRecord; queuedOffline?: boolean; error?: string }>;
  renameCategoryGlobal: (categoryId: string, name: string) => Promise<{ success: boolean; error?: string }>;

  // Owner Personal Accounts
  ownerAccounts: OwnerPersonalAccount[];
  ownerTransactions: OwnerPersonalTransaction[];
  createOwnerAccount: (payload: { ownerName: string; accountName: string; description?: string; openingBalance?: number; notes?: string }) => Promise<{ success: boolean; account?: OwnerPersonalAccount; error?: string }>;
  updateOwnerAccount: (id: string, updates: Partial<OwnerPersonalAccount>) => Promise<{ success: boolean; account?: OwnerPersonalAccount; error?: string }>;
  createOwnerTransaction: (accountId: string, payload: { type: OwnerPersonalTransaction['type']; amount: number; date?: string; cashboxId?: string; reason?: string; notes?: string; idempotencyKey?: string }) => Promise<{ success: boolean; transaction?: OwnerPersonalTransaction; account?: OwnerPersonalAccount; error?: string }>;
  editOwnerTransaction: (txId: string, updates: { amount?: number; date?: string; notes?: string; reason: string }) => Promise<{ success: boolean; transaction?: OwnerPersonalTransaction; error?: string }>;

  // Stock Counts (Inventory Audit)
  stockCounts: StockCountSession[];
  createStockCount: (payload: { warehouseId: string; date?: string; notes?: string; items: Array<{ productId: string; actualQty: number; reason?: string }> }) => Promise<{ success: boolean; count?: StockCountSession; error?: string }>;
  updateStockCount: (id: string, payload: { date?: string; notes?: string; items: Array<{ productId: string; actualQty: number; reason?: string }> }) => Promise<{ success: boolean; count?: StockCountSession; error?: string }>;
  submitStockCount: (id: string) => Promise<{ success: boolean; count?: StockCountSession; error?: string }>;
  approveStockCount: (id: string, payload?: { reconcileMode?: 'apply_delta' | 'set_actual' | null; notes?: string }) => Promise<{ success: boolean; count?: StockCountSession; code?: string; diverged?: any[]; error?: string }>;
  rejectStockCount: (id: string, reason: string) => Promise<{ success: boolean; count?: StockCountSession; error?: string }>;

  // Multi-Item Stock Transfer Requests
  stockTransferRequests: StockTransferRequest[];
  createStockTransferRequest: (payload: { sourceWarehouseId?: string; targetWarehouseId?: string; sourceRepId?: string; sourceRepName?: string; targetRepId?: string; targetRepName?: string; date?: string; reason?: string; notes?: string; transferType?: string; items: Array<{ productId: string; unit?: string; unitFactor?: number; requestedQty: number; notes?: string }> }) => Promise<{ success: boolean; transfer?: StockTransferRequest; error?: string }>;
  submitStockTransferRequest: (id: string) => Promise<{ success: boolean; transfer?: StockTransferRequest; error?: string }>;
  approveStockTransferRequest: (id: string, notes?: string) => Promise<{ success: boolean; transfer?: StockTransferRequest; error?: string }>;
  rejectStockTransferRequest: (id: string, reason: string) => Promise<{ success: boolean; transfer?: StockTransferRequest; error?: string }>;
  executeStockTransferRequest: (id: string) => Promise<{ success: boolean; transfer?: StockTransferRequest; queuedOffline?: boolean; error?: string }>;

  // Storefront CMS & Marketing System
  publishedStorefront: StorefrontConfig;
  storefrontDraft: StorefrontConfig | null;
  storefrontPublishedAdmin: StorefrontConfig | null;
  publishedMarketing: MarketingCatalogSnapshot;
  marketingAdmin: MarketingAdminSnapshot | null;
  customerFavorites: string[];
  stockAvailabilityRequests: StockAvailabilityRequest[];
  availabilityProductSummaries: StockAvailabilityProductSummary[];
  availabilityRequestsOpenCount: number;
  adminNotifications: AdminNotificationItem[];
  adminNotificationsUnreadCount: number;
  refreshStorefrontAdmin: () => Promise<{ success: boolean; draft?: StorefrontConfig; published?: StorefrontConfig; error?: string }>;
  refreshMarketingAdmin: () => Promise<{ success: boolean; snapshot?: MarketingAdminSnapshot; error?: string }>;
  refreshPublishedMarketing: () => Promise<{ success: boolean; marketing?: MarketingCatalogSnapshot; error?: string }>;
  saveStorefrontDraft: (config: Partial<StorefrontConfig>) => Promise<{ success: boolean; draft?: StorefrontConfig; error?: string }>;
  publishStorefront: (config?: Partial<StorefrontConfig>) => Promise<{ success: boolean; draft?: StorefrontConfig; published?: StorefrontConfig; error?: string }>;
  toggleCustomerFavorite: (productId: string) => Promise<{ success: boolean; favoriteProductIds: string[]; isFavorite: boolean; queuedOffline?: boolean; error?: string }>;
  resolveActiveOfferForProduct: (product: Product, unitName?: string) => ResolvedProductPromo;
  refreshAvailabilityRequests: () => Promise<{ success: boolean; requests?: StockAvailabilityRequest[]; error?: string }>;
  createAvailabilityRequest: (payload: {
    productId: string;
    customerId?: string;
    requestedQty?: number;
    notes?: string;
  }) => Promise<{
    success: boolean;
    request?: StockAvailabilityRequest;
    deduplicated?: boolean;
    queuedOffline?: boolean;
    error?: string;
  }>;
  updateAvailabilityRequestStatus: (
    id: string,
    payload: { status: StockAvailabilityRequestStatus; notes?: string }
  ) => Promise<{ success: boolean; request?: StockAvailabilityRequest; error?: string }>;
  refreshAdminNotifications: () => Promise<void>;
  markAdminNotificationRead: (id: string) => Promise<void>;
  markAllAdminNotificationsRead: () => Promise<void>;

  // Excel Data Import
  listExcelImportBatches: (entityType?: ExcelImportEntityType) => Promise<{ success: boolean; batches: ExcelImportBatch[]; error?: string }>;
  listExcelImportPresets: (entityType?: ExcelImportEntityType) => Promise<{ success: boolean; presets: ExcelImportMappingPreset[]; error?: string }>;
  saveExcelImportPreset: (payload: { name: string; entityType: ExcelImportEntityType; sourceProgram?: string; mapping: Record<string, string> }) => Promise<{ success: boolean; preset?: ExcelImportMappingPreset; error?: string }>;
  deleteExcelImportPreset: (id: string) => Promise<{ success: boolean; error?: string }>;
  executeExcelImport: (payload: ExcelImportExecutePayload) => Promise<{
    success: boolean;
    queuedOffline?: boolean;
    response?: ExcelImportExecuteResponse;
    error?: string;
  }>;
  rollbackExcelImportBatch: (batchId: string) => Promise<{
    success: boolean;
    revertedCreatedCount?: number;
    restoredUpdatedCount?: number;
    retainedReferencedCount?: number;
    batch?: ExcelImportBatch;
    error?: string;
  }>;
}

const DEFAULT_MARKETING_CATALOG: MarketingCatalogSnapshot = {
  version: 1,
  allowPriceView: true,
  collections: [],
  offers: [],
  banners: [],
  productPricingById: {},
};

const DataContext = createContext<DataContextType | undefined>(undefined);

export function isNetworkFailure(err: any): boolean {
  if (err?.status === 503 || String(err?.code || '') === 'DATABASE_UNAVAILABLE') {
    return false;
  }
  if (typeof err?.status === 'number' && err.status >= 400) {
    return false;
  }
  return err?.status === 0 || (typeof navigator !== 'undefined' && navigator.onLine === false);
}

export function isLocalWindowsServerClient(): boolean {
  if (!isWindowsDesktopApp()) return false;
  const configured = String(getConfiguredApiBaseUrl() || '').trim();
  if (!configured) return true;
  return isLoopbackServerHost(configured);
}

export function shouldAllowOfflineFallback(err: any): boolean {
  // Never mask 503 DATABASE_UNAVAILABLE or server 4xx validation/auth errors behind offline queues.
  // True network failures (status === 0 / unreachable central server / offline device) always persist locally in SQLite outbox.
  return isNetworkFailure(err);
}

function mergeAvailabilityRequestsWithQueue(
  baseReqs: StockAvailabilityRequest[],
  queue: SyncQueueItem[],
  products: Product[],
  activeUser?: User | null
): StockAvailabilityRequest[] {
  const pendingAvailOps = (queue || []).filter(
    (q) => q.operationType === 'create_availability_request' && q.status !== 'synced'
  );
  const pendingOpById = new Map<string, SyncQueueItem>();
  for (const op of pendingAvailOps) {
    pendingOpById.set(op.operationId, op);
  }

  const normalizedBase: StockAvailabilityRequest[] = [];
  for (const req of baseReqs || []) {
    const reqOpKey = req.operationId || req.idempotencyKey || '';
    const isLocalArtifact = Boolean(req.isLocalPending || String(req.id || '').startsWith('LOC-AVR-'));
    if (isLocalArtifact) {
      const queuedItem = reqOpKey ? pendingOpById.get(reqOpKey) : undefined;
      if (!queuedItem) {
        // Already synced or removed from pending queue: skip stale local placeholder
        continue;
      }
      normalizedBase.push({
        ...req,
        syncStatus: queuedItem.status === 'failed' ? 'failed' : 'pending',
        isLocalPending: true,
        operationId: queuedItem.operationId,
        lastSyncError: queuedItem.lastError,
      });
      continue;
    }
    normalizedBase.push({
      ...req,
      syncStatus: 'synced',
      isLocalPending: false,
    });
  }

  for (const op of pendingAvailOps) {
    const p = op.payload || {};
    const reqId = op.localId || `LOC-AVR-${op.operationId.slice(-6)}`;
    const alreadyInList = normalizedBase.some(
      (r) =>
        (!r.isLocalPending && r.idempotencyKey === op.operationId) ||
        r.operationId === op.operationId ||
        r.id === reqId
    );
    if (!alreadyInList) {
      const prodObj = (products || []).find((pr) => pr.id === p.productId);
      normalizedBase.unshift({
        id: reqId,
        requestNumber: `LOC-${op.operationId.slice(-5).toUpperCase()}`,
        customerId: p.customerId || '',
        customerName: p.customerName || activeUser?.fullName || 'عميل',
        customerPhone: p.customerPhone || '',
        userId: activeUser?.id,
        productId: p.productId,
        productCode: prodObj?.code || '',
        productName: prodObj?.name || p.productName || 'صنف',
        productUnit: prodObj?.baseUnit || '',
        requestedQty: Math.max(1, Number(p.requestedQty || 1)),
        notes: p.notes || '',
        stockAtRequest: 0,
        minStockAtRequest: 0,
        status: 'new',
        statusHistory: [
          {
            status: 'new',
            byUserId: activeUser?.id,
            byName: activeUser?.fullName,
            at: op.createdAt,
          },
        ],
        idempotencyKey: op.operationId,
        originDeviceId: op.deviceId,
        syncStatus: op.status === 'failed' ? 'failed' : 'pending',
        isLocalPending: true,
        operationId: op.operationId,
        lastSyncError: op.lastError,
        createdAt: op.createdAt,
        updatedAt: op.updatedAt || op.createdAt,
      });
    }
  }

  return normalizedBase;
}

/**
 * Applies pending/failed local queue items optimistically onto a cached snapshot
 * so closing/reopening the app offline preserves every locally recorded invoice, order, payment, and balance.
 */
export function overlayPendingQueueOnState(
  base: DatabaseState,
  queue: SyncQueueItem[],
  includeAll = false
): DatabaseState {
  const pending = includeAll
    ? (queue || [])
    : (queue || []).filter((q) => q.status !== 'synced');
  if (pending.length === 0) return base;
  const allowNegativeStock = Boolean(base.settings?.allowNegativeStock);

  const productGroups = (base.productGroups || []).map((g) => ({ ...g }));
  const categories = (base.categories || []).map((c) => ({ ...c }));
  const productUnits = (base.productUnits || []).map((u) => ({ ...u }));
  const products = (base.products || []).map((p) => ({
    ...p,
    stockPerWarehouse: { ...(p.stockPerWarehouse || {}) },
  }));
  const customers = (base.customers || []).map((c) => ({ ...c }));
  const representatives = (base.representatives || []).map((r) => ({ ...r }));
  const suppliers = (base.suppliers || []).map((s) => ({ ...s }));
  const warehouses = (base.warehouses || []).map((w) => ({ ...w }));
  const cashboxes = (base.cashboxes || []).map((cb) => ({ ...cb }));
  const invoices = (base.invoices || []).map((inv) => ({
    ...inv,
    items: (inv.items || []).map((it) => ({ ...it })),
    payments: [...(inv.payments || [])],
  }));
  const orders = (base.customerItemOrders || []).map((o) => ({ ...o }));
  const advancePayments = (base.orderAdvancePayments || []).map((a) => ({ ...a }));
  const returns = (base.invoiceReturns || []).map((r) => ({ ...r }));
  const purchaseReturnRequests = (base.purchaseReturnRequests || []).map((r) => ({ ...r }));
  const salesReturnRequests = (base.salesReturnRequests || []).map((r) => ({ ...r }));
  const financialTransactions = [...(base.financialTransactions || [])];
  const expenseIncomes = [...(base.expenseIncomes || [])];
  const stockMovements = [...(base.stockMovements || [])];
  const repTransfers = (base.repTransfers || []).map((t) => ({ ...t }));
  const repItemTransfers = (base.repItemTransfers || []).map((t) => ({ ...t }));
  const repCustodyOperations = [...(base.repCustodyOperations || [])];
  const stockTransferRequests = (base.stockTransferRequests || []).map((t) => ({
    ...t,
    items: (t.items || []).map((it) => ({ ...it })),
  }));

  for (const op of pending) {
    const p = op.payload || {};
    if (op.operationType === 'create_order') {
      const targetId = op.localId || op.entityId || op.operationId;
      if (!orders.some((o) => o.id === targetId || o.localId === targetId)) {
        const estTotal = (p.items || []).reduce(
          (s: number, it: any) => s + Number(it.quantity || 0) * Number(it.unitPrice || 0),
          0
        );
        orders.unshift({
          id: targetId,
          requestNumber: `LOC-${op.operationId.slice(-5)}`,
          customerId: p.customerId || '',
          customerName: p.customerName || 'عميل',
          requesterType: p.requesterType || 'customer',
          items: p.items || [],
          totalEstimatedAmount: estTotal,
          notes: p.notes || '',
          deliveryAddress: p.deliveryAddress || '',
          geoCoordinates: p.geoCoordinates || '',
          shopName: p.shopName || '',
          customerPhone: p.customerPhone || '',
          status: 'pending',
          createdAt: op.createdAt,
          localId: targetId,
          operationId: op.operationId,
          syncStatus: op.status,
          originDeviceId: op.deviceId,
        });
      }
    } else if (op.operationType === 'create_sales_invoice') {
      const targetId = op.localId || op.entityId || op.operationId;
      if (!invoices.some((i) => i.id === targetId || i.localId === targetId)) {
        const cust = customers.find((c) => c.id === p.customerId);
        const subtotal = (p.items || []).reduce((s: number, it: any) => s + Number(it.total || 0), 0);
        const grandTotal = Math.max(0, subtotal - Number(p.discountTotal || 0));
        const paidAmount = Math.min(grandTotal, Number(p.paidAmount || 0));
        const remainingAmount = Math.max(0, grandTotal - paidAmount);

        invoices.unshift({
          id: targetId,
          invoiceNumber: `LOC-INV-${op.operationId.slice(-5)}`,
          type: 'sales',
          status: p.status === 'draft' ? 'draft' : 'confirmed',
          date: p.date || op.createdAt.slice(0, 10),
          customerId: p.customerId,
          customerName: p.customerName || cust?.name || 'عميل',
          representativeId: p.representativeId,
          representativeName: p.representativeName,
          reviewStatus: p.status !== 'draft' && p.representativeId ? 'needs_review' : 'not_required',
          warehouseId: p.warehouseId,
          warehouseName: p.warehouseName || '',
          items: p.items || [],
          subtotal,
          discountTotal: Number(p.discountTotal || 0),
          taxTotal: Number(p.taxTotal || 0),
          grandTotal,
          paidAmount,
          remainingAmount,
          paymentType: p.paymentType || (remainingAmount === 0 ? 'cash' : paidAmount > 0 ? 'partial' : 'credit'),
          paymentMethod: p.paymentMethod || 'cash',
          cashboxId: p.cashboxId,
          notes: p.notes || '',
          createdBy: op.userId,
          createdAt: op.createdAt,
          payments: [],
          localId: targetId,
          operationId: op.operationId,
          syncStatus: op.status,
          originDeviceId: op.deviceId,
        });

        if (p.status !== 'draft') {
          if (cust) cust.currentBalance = Number(cust.currentBalance || 0) + remainingAmount;
          const cb = cashboxes.find((c) => c.id === p.cashboxId);
          if (cb && paidAmount > 0) cb.currentBalance = Number(cb.currentBalance || 0) + paidAmount;
          if (p.representativeId && paidAmount > 0) {
            const repTarget = representatives.find((r) => r.id === p.representativeId);
            if (repTarget) repTarget.currentBalance = Number(repTarget.currentBalance || 0) + paidAmount;
          }
          if (p.warehouseId) {
            for (const it of p.items || []) {
              const prod = products.find((pr) => pr.id === it.productId);
              if (prod) {
                const qtyBase = Number(it.quantity || 0) * Number(it.unitFactor || 1);
                const curQty = Number(prod.stockPerWarehouse[p.warehouseId] || 0);
                prod.stockPerWarehouse[p.warehouseId] = allowNegativeStock ? curQty - qtyBase : Math.max(0, curQty - qtyBase);
              }
            }
          }
          if (paidAmount > 0 && !financialTransactions.some((t) => t.id === `FIN-${op.operationId}`)) {
            financialTransactions.unshift({
              id: `FIN-${op.operationId}`,
              transactionNumber: `LOC-FIN-${op.operationId.slice(-5)}`,
              date: p.date || op.createdAt.slice(0, 10),
              type: 'income',
              category: 'مبيعات',
              amount: paidAmount,
              cashboxId: p.cashboxId || '',
              cashboxName: cb?.name || 'تحصيل محلي',
              partyId: p.customerId,
              partyName: p.customerName || cust?.name || 'عميل',
              relatedDocId: targetId,
              relatedDocNumber: `LOC-INV-${op.operationId.slice(-5)}`,
              relatedDocType: 'sales',
              description: `تحصيل عند إصدار فاتورة محلية (${p.customerName || cust?.name || 'عميل'})`,
              createdBy: op.userId,
              createdAt: op.createdAt,
            });
          }
          if (cust) {
            cust.priceHistory = deriveCustomerPriceHistoryFromLocalData({
              customerId: cust.id,
              invoices,
              invoiceReturns: returns,
              customer: cust,
            });
          }
        }
      }
    } else if (op.operationType === 'create_purchase_invoice') {
      const targetId = op.localId || op.entityId || op.operationId;
      if (!invoices.some((i) => i.id === targetId || i.localId === targetId)) {
        const supp = suppliers.find((s) => s.id === p.supplierId);
        const subtotal = (p.items || []).reduce((s: number, it: any) => s + Number(it.total || 0), 0);
        const grandTotal = Math.max(0, subtotal - Number(p.discountTotal || 0));
        const paidAmount = Math.min(grandTotal, Number(p.paidAmount || 0));
        const remainingAmount = Math.max(0, grandTotal - paidAmount);
        const isDraftOrRep = p.status === 'draft' || Boolean(p.isRepPurchase);
        const nextDispatchStatus: Invoice['dispatchStatus'] = isDraftOrRep
          ? (p.sendNow ? 'sent' : 'draft')
          : 'confirmed';

        invoices.unshift({
          id: targetId,
          invoiceNumber: `LOC-PUR-${op.operationId.slice(-5)}`,
          type: 'purchase',
          status: isDraftOrRep ? 'draft' : 'confirmed',
          dispatchStatus: nextDispatchStatus,
          sentBy: p.sendNow ? (p.sentBy || op.userId) : undefined,
          sentByUserId: op.userId,
          sentAt: p.sendNow ? op.createdAt : undefined,
          recipientUserId: p.recipientUserId,
          recipientName: p.recipientName,
          date: p.date || op.createdAt.slice(0, 10),
          supplierId: p.supplierId,
          supplierName: p.supplierName || supp?.name || 'مورد',
          representativeId: p.representativeId,
          representativeName: p.representativeName,
          warehouseId: p.warehouseId,
          warehouseName: p.warehouseName || '',
          items: p.items || [],
          subtotal,
          discountTotal: Number(p.discountTotal || 0),
          taxTotal: Number(p.taxTotal || 0),
          grandTotal,
          paidAmount,
          remainingAmount,
          paymentType: p.paymentType || (remainingAmount === 0 ? 'cash' : paidAmount > 0 ? 'partial' : 'credit'),
          paymentMethod: p.paymentMethod || 'cash',
          cashboxId: p.cashboxId,
          notes: p.notes || '',
          createdBy: op.userId,
          createdAt: op.createdAt,
          payments: [],
          localId: targetId,
          operationId: op.operationId,
          syncStatus: op.status,
          originDeviceId: op.deviceId,
        });

        if (!isDraftOrRep) {
          if (supp) supp.currentBalance = Number(supp.currentBalance || 0) + remainingAmount;
          const cb = cashboxes.find((c) => c.id === p.cashboxId);
          if (cb && paidAmount > 0) cb.currentBalance = Number(cb.currentBalance || 0) - paidAmount;
          if (p.warehouseId) {
            for (const it of p.items || []) {
              const prod = products.find((pr) => pr.id === it.productId);
              if (prod) {
                const qtyBase = Number(it.quantity || 0) * Number(it.unitFactor || 1);
                prod.stockPerWarehouse[p.warehouseId] = Number(prod.stockPerWarehouse[p.warehouseId] || 0) + qtyBase;
              }
            }
          }
        }
      }
    } else if (op.operationType === 'send_purchase_invoice') {
      const targetId = p.invoiceId || op.entityId;
      const inv = invoices.find((i) => i.id === targetId || i.localId === targetId);
      if (inv && inv.status === 'draft') {
        inv.dispatchStatus = 'sent';
        inv.sentByUserId = op.userId;
        inv.sentAt = op.createdAt;
        if (p.recipientUserId !== undefined) inv.recipientUserId = p.recipientUserId;
        if (p.recipientName !== undefined) inv.recipientName = p.recipientName;
        inv.syncStatus = op.status;
      }
    } else if (op.operationType === 'edit_sales_invoice') {
      const targetId = p.invoiceId || op.entityId;
      const inv = invoices.find((i) => i.id === targetId || i.localId === targetId);
      if (inv && inv.status !== 'cancelled' && !(inv.editHistory || []).some((h: any) => h?.operationId === op.operationId)) {
        const oldGrand = Number(inv.grandTotal || 0);
        const oldDiscount = Number(inv.discountTotal || 0);
        const oldItemsCount = (inv.items || []).length;
        const nextItems = Array.isArray(p.items) ? p.items : inv.items;
        const nextSubtotal = nextItems.reduce(
          (s: number, it: any) => s + (it.unitPrice !== undefined ? Number(it.quantity || 0) * Number(it.unitPrice || 0) : Number(it.total || 0)),
          0
        );
        const itemDiscounts = nextItems.reduce((s: number, it: any) => s + Number(it.discount || 0), 0);
        const nextDiscount = p.discountTotal !== undefined ? Number(p.discountTotal || 0) : itemDiscounts || oldDiscount;
        const nextGrand = Math.max(0, nextSubtotal - nextDiscount + Number(inv.taxTotal || 0));
        const grandDiff = nextGrand - oldGrand;

        if (inv.status === 'confirmed' && inv.warehouseId && Array.isArray(p.items)) {
          for (const oldIt of inv.items || []) {
            const prod = products.find((pr) => pr.id === oldIt.productId);
            if (prod) {
              const qtyBase = Number(oldIt.quantity || 0) * Number(oldIt.unitFactor || 1);
              prod.stockPerWarehouse[inv.warehouseId] = Number(prod.stockPerWarehouse[inv.warehouseId] || 0) + qtyBase;
            }
          }
          for (const newIt of p.items) {
            const prod = products.find((pr) => pr.id === newIt.productId);
            if (prod) {
              const qtyBase = Number(newIt.quantity || 0) * Number(newIt.unitFactor || 1);
              const curQty = Number(prod.stockPerWarehouse[inv.warehouseId] || 0);
              prod.stockPerWarehouse[inv.warehouseId] = allowNegativeStock ? curQty - qtyBase : Math.max(0, curQty - qtyBase);
            }
          }
        }

        if (inv.status === 'confirmed' && inv.customerId && grandDiff !== 0) {
          const cust = customers.find((c) => c.id === inv.customerId);
          if (cust) cust.currentBalance = Number(cust.currentBalance || 0) + grandDiff;
        }

        inv.items = nextItems;
        inv.subtotal = nextSubtotal;
        inv.discountTotal = nextDiscount;
        inv.grandTotal = nextGrand;
        inv.remainingAmount = Math.max(0, nextGrand - Number(inv.paidAmount || 0));
        if (p.date) inv.date = p.date;
        if (p.notes !== undefined) inv.notes = p.notes;
        const hist = Array.isArray(inv.editHistory) ? [...inv.editHistory] : [];
        hist.push({
          operationId: op.operationId,
          editedBy: op.userId,
          editedAt: op.createdAt,
          reason: String(p.reason || ''),
          before: { grandTotal: oldGrand, discountTotal: oldDiscount, itemsCount: oldItemsCount },
          after: { date: inv.date, grandTotal: nextGrand, discountTotal: nextDiscount, itemsCount: nextItems.length },
        });
        inv.editHistory = hist;
        inv.syncStatus = op.status;
        if (inv.status === 'confirmed' && inv.customerId) {
          const custRef = customers.find((c) => c.id === inv.customerId);
          if (custRef) {
            custRef.priceHistory = deriveCustomerPriceHistoryFromLocalData({
              customerId: custRef.id,
              invoices,
              invoiceReturns: returns,
              customer: custRef,
            });
          }
        }
      }
    } else if (op.operationType === 'edit_purchase_invoice') {
      const targetId = p.invoiceId || op.entityId;
      const inv = invoices.find((i) => i.id === targetId || i.localId === targetId);
      if (inv && inv.status !== 'cancelled' && !(inv.editHistory || []).some((h: any) => h?.operationId === op.operationId)) {
        const oldGrand = Number(inv.grandTotal || 0);
        const oldRem = Number(inv.remainingAmount || 0);
        const oldWhId = inv.warehouseId;
        const nextWhId = p.warehouseId || oldWhId;
        const oldSuppId = inv.supplierId;
        const nextSuppId = p.supplierId !== undefined ? p.supplierId : oldSuppId;
        const oldDiscount = Number(inv.discountTotal || 0);
        const oldItemsCount = (inv.items || []).length;
        const nextItems = Array.isArray(p.items) ? p.items : inv.items;
        const nextSubtotal = nextItems.reduce(
          (s: number, it: any) => s + (it.unitPrice !== undefined ? Number(it.quantity || 0) * Number(it.unitPrice || 0) : Number(it.total || 0)),
          0
        );
        const itemDiscounts = nextItems.reduce((s: number, it: any) => s + Number(it.discount || 0), 0);
        const nextDiscount = p.discountTotal !== undefined ? Number(p.discountTotal || 0) : itemDiscounts || oldDiscount;
        const nextGrand = Math.max(0, nextSubtotal - nextDiscount + Number(inv.taxTotal || 0));
        const nextPaid = inv.status === 'draft' && p.paidAmount !== undefined ? Number(p.paidAmount || 0) : Number(inv.paidAmount || 0);
        const nextRem = Math.max(0, nextGrand - nextPaid);

        if (inv.status === 'confirmed') {
          if (oldWhId) {
            for (const oldIt of inv.items || []) {
              const prod = products.find((pr) => pr.id === oldIt.productId);
              if (prod) {
                const qtyBase = Number(oldIt.quantity || 0) * Number(oldIt.unitFactor || 1);
                const curQty = Number(prod.stockPerWarehouse[oldWhId] || 0);
                prod.stockPerWarehouse[oldWhId] = allowNegativeStock ? curQty - qtyBase : Math.max(0, curQty - qtyBase);
              }
            }
          }
          if (nextWhId) {
            for (const newIt of nextItems || []) {
              const prod = products.find((pr) => pr.id === newIt.productId);
              if (prod) {
                const qtyBase = Number(newIt.quantity || 0) * Number(newIt.unitFactor || 1);
                prod.stockPerWarehouse[nextWhId] = Number(prod.stockPerWarehouse[nextWhId] || 0) + qtyBase;
              }
            }
          }
          if ((oldSuppId || null) === (nextSuppId || null)) {
            const diffRem = nextRem - oldRem;
            if (nextSuppId && diffRem !== 0) {
              const supp = suppliers.find((s) => s.id === nextSuppId);
              if (supp) supp.currentBalance = Number(supp.currentBalance || 0) + diffRem;
            }
          } else {
            if (oldSuppId && oldRem !== 0) {
              const oldSupp = suppliers.find((s) => s.id === oldSuppId);
              if (oldSupp) oldSupp.currentBalance = Number(oldSupp.currentBalance || 0) - oldRem;
            }
            if (nextSuppId && nextRem !== 0) {
              const newSupp = suppliers.find((s) => s.id === nextSuppId);
              if (newSupp) newSupp.currentBalance = Number(newSupp.currentBalance || 0) + nextRem;
            }
          }
        }

        const hist = Array.isArray(inv.editHistory) ? [...inv.editHistory] : [];
        hist.push({
          operationId: op.operationId,
          editedBy: op.userId,
          editedAt: op.createdAt,
          reason: String(p.reason || ''),
          before: { grandTotal: oldGrand, discountTotal: oldDiscount, itemsCount: oldItemsCount },
          after: { date: p.date || inv.date, grandTotal: nextGrand, discountTotal: nextDiscount, itemsCount: nextItems.length },
        });
        inv.items = nextItems;
        inv.warehouseId = nextWhId;
        if (p.warehouseName) inv.warehouseName = p.warehouseName;
        inv.supplierId = nextSuppId;
        if (p.supplierName !== undefined) inv.supplierName = p.supplierName;
        inv.subtotal = nextSubtotal;
        inv.discountTotal = nextDiscount;
        inv.grandTotal = nextGrand;
        inv.paidAmount = nextPaid;
        inv.remainingAmount = nextRem;
        if (p.paymentType) inv.paymentType = p.paymentType;
        if (p.date) inv.date = p.date;
        if (p.notes !== undefined) inv.notes = p.notes;
        inv.editHistory = hist;
        inv.syncStatus = op.status;
      }
    } else if (op.operationType === 'delete_purchase_draft') {
      const targetId = p.invoiceId || op.entityId;
      const idx = invoices.findIndex((i) => i.id === targetId || i.localId === targetId);
      if (idx >= 0 && invoices[idx].type === 'purchase' && invoices[idx].status === 'draft') {
        invoices.splice(idx, 1);
      }
    } else if (op.operationType === 'add_invoice_payment') {
      const targetId = p.invoiceId || op.entityId;
      const amt = Number(p.amount || 0);
      const inv = invoices.find((i) => i.id === targetId || i.localId === targetId);
      if (inv && amt > 0 && !(inv.payments || []).some((pm) => pm.id === op.operationId)) {
        inv.paidAmount = Number(inv.paidAmount || 0) + amt;
        inv.remainingAmount = Math.max(0, Number(inv.grandTotal || 0) - inv.paidAmount);
        inv.paymentType = inv.remainingAmount === 0 ? 'cash' : 'partial';
        inv.syncStatus = op.status;
        const cb = cashboxes.find((c) => c.id === p.cashboxId);
        inv.payments = [
          ...(inv.payments || []),
          {
            id: op.operationId,
            invoiceId: inv.id,
            invoiceNumber: inv.invoiceNumber,
            amount: amt,
            date: p.date || op.createdAt.slice(0, 10),
            paymentMethod: p.paymentMethod || 'cash',
            cashboxId: p.cashboxId,
            cashboxName: cb?.name || '',
            notes: p.notes || '',
            createdBy: op.userId,
            createdAt: op.createdAt,
          },
        ];
        if (inv.type === 'sales' && inv.customerId) {
          const cust = customers.find((c) => c.id === inv.customerId);
          if (cust) cust.currentBalance = Number(cust.currentBalance || 0) - amt;
          if (cb) cb.currentBalance = Number(cb.currentBalance || 0) + amt;
        } else if (inv.type === 'purchase' && inv.supplierId) {
          const supp = suppliers.find((s) => s.id === inv.supplierId);
          if (supp) supp.currentBalance = Number(supp.currentBalance || 0) - amt;
          if (cb) cb.currentBalance = Number(cb.currentBalance || 0) - amt;
        }
      }
    } else if (op.operationType === 'record_customer_payment') {
      const finId = `FIN-${op.operationId}`;
      const payAmt = Number(p.amount || 0);
      const existingFinIndex = financialTransactions.findIndex((t) => t.id === finId);
      if (existingFinIndex >= 0) {
        financialTransactions[existingFinIndex] = { ...financialTransactions[existingFinIndex], syncStatus: op.status };
      } else if (payAmt > 0) {
        const cust = customers.find((c) => c.id === p.customerId);
        if (cust) cust.currentBalance = Number(cust.currentBalance || 0) - payAmt;
        const cb = cashboxes.find((c) => c.id === p.cashboxId);
        if (cb) cb.currentBalance = Number(cb.currentBalance || 0) + payAmt;
        const repTarget =
          (p.representativeId && representatives.find((r) => r.id === p.representativeId)) ||
          representatives.find((r) => r.userId === op.userId);
        if (repTarget) {
          repTarget.currentBalance = Number(repTarget.currentBalance || 0) + payAmt;
        }
        if (p.invoiceId) {
          const inv = invoices.find((i) => i.id === p.invoiceId || i.localId === p.invoiceId);
          if (inv) {
            inv.paidAmount = Number(inv.paidAmount || 0) + payAmt;
            inv.remainingAmount = Math.max(0, Number(inv.grandTotal || 0) - inv.paidAmount);
            inv.paymentType = inv.remainingAmount === 0 ? 'cash' : 'partial';
          }
        }
        financialTransactions.unshift({
          id: finId,
          transactionNumber: `LOC-PAY-${op.operationId.slice(-5)}`,
          date: p.date || op.createdAt.slice(0, 10),
          type: 'customer_payment',
          category: 'تحصيل عميل',
          amount: payAmt,
          cashboxId: p.cashboxId || '',
          cashboxName: cb?.name || 'تحصيل محلي',
          partyId: p.customerId,
          partyName: cust?.name || p.customerName || 'عميل',
          relatedDocId: p.invoiceId || undefined,
          relatedDocType: p.invoiceId ? 'sales' : undefined,
          description: `تحصيل محلي من العميل (${cust?.name || p.customerName || ''})`,
          notes: p.notes || '',
          syncStatus: op.status,
          createdBy: op.userId,
          createdAt: op.createdAt,
        });
      }
    } else if (op.operationType === 'record_order_advance') {
      const targetAdvId = op.localId || op.operationId;
      if (!advancePayments.some((a) => a.id === targetAdvId || a.operationId === op.operationId)) {
        const ord = orders.find((o) => o.id === p.orderId);
        const amt = Number(p.amount || 0);
        if (ord) {
          ord.advancePaidAmount = Number(ord.advancePaidAmount || 0) + amt;
          ord.syncStatus = op.status;
        }
        const cust = customers.find((c) => c.id === ord?.customerId);
        if (cust) cust.currentBalance = Number(cust.currentBalance || 0) - amt;
        const cb = cashboxes.find((c) => c.id === p.cashboxId);
        if (cb) cb.currentBalance = Number(cb.currentBalance || 0) + amt;
        advancePayments.unshift({
          id: targetAdvId,
          paymentNumber: `LOC-ADV-${op.operationId.slice(-5)}`,
          orderId: p.orderId,
          orderNumber: ord?.requestNumber || '',
          customerId: ord?.customerId || '',
          customerName: ord?.customerName || '',
          amount: amt,
          cashboxId: p.cashboxId,
          paymentMethod: p.paymentMethod || 'cash',
          date: p.date || op.createdAt.slice(0, 10),
          notes: p.notes || '',
          status: 'active',
          createdBy: op.userId,
          createdAt: op.createdAt,
          operationId: op.operationId,
          syncStatus: op.status,
        });
      }
    } else if (op.operationType === 'update_order_delivery') {
      const targetOrderId = p.orderId || op.entityId;
      const ord = orders.find((o) => o.id === targetOrderId || o.localId === targetOrderId);
      if (ord) {
        const appliedOps = ((ord as any).__appliedDeliveryOps || []) as string[];
        if (!appliedOps.includes(op.operationId)) {
          ord.status = p.status;
          if (p.deliveryNotes) ord.deliveryNotes = p.deliveryNotes;
          if (p.deliveryProof) ord.deliveryProof = p.deliveryProof;
          if (p.status === 'delivered') {
            ord.deliveredAt = op.createdAt;
            if (Number(p.collectedAmount || 0) > 0) {
              ord.collectedAmount = Number(p.collectedAmount || 0);
              ord.advancePaidAmount = Number(ord.advancePaidAmount || 0) + Number(p.collectedAmount || 0);
              const cust = customers.find((c) => c.id === ord.customerId);
              if (cust) cust.currentBalance = Number(cust.currentBalance || 0) - Number(p.collectedAmount || 0);
              const cb = cashboxes.find((c) => c.id === p.cashboxId);
              if (cb) cb.currentBalance = Number(cb.currentBalance || 0) + Number(p.collectedAmount || 0);
            }
          }
          ord.syncStatus = op.status;
          (ord as any).__appliedDeliveryOps = [...appliedOps, op.operationId];
        }
      }
    } else if (op.operationType === 'create_customer') {
      const targetId = op.localId || op.operationId;
      if (!customers.some((c) => c.id === targetId)) {
        const nextPhones = Array.isArray(p.phones) ? p.phones : undefined;
        const primaryPhone = p.phone || nextPhones?.[0]?.phone || nextPhones?.[0]?.number || '';
        const secondaryPhone = p.secondaryPhone || nextPhones?.[1]?.phone || nextPhones?.[1]?.number || undefined;
        customers.unshift({
          id: targetId,
          code: p.code || `LOC-${op.operationId.slice(-4)}`,
          name: p.name || '',
          shopName: p.shopName || '',
          shopPhoto: p.shopPhoto || p.photo || undefined,
          photo: p.shopPhoto || p.photo || undefined,
          phone: primaryPhone,
          secondaryPhone,
          phones: nextPhones,
          governorate: p.governorate || '',
          address: p.address || '',
          area: p.area || '',
          geoCoordinates: p.geoCoordinates || '',
          assignedRepId: p.assignedRepId || undefined,
          allowedRepIds: Array.isArray(p.allowedRepIds)
            ? p.allowedRepIds
            : p.assignedRepId
            ? [p.assignedRepId]
            : [],
          status: p.status || 'active',
          openingBalance: Number(p.openingBalance || 0),
          currentBalance: Number(p.openingBalance || 0),
          priceHistory: {},
          notes: p.notes || '',
          createdAt: op.createdAt,
          syncStatus: op.status,
          originDeviceId: op.deviceId,
        });
      }
    } else if (op.operationType === 'update_customer') {
      const targetId = p.customerId || op.entityId;
      const cust = customers.find((c) => c.id === targetId);
      if (cust) {
        if (p.name !== undefined) cust.name = p.name;
        if (Array.isArray(p.phones)) {
          cust.phones = p.phones;
          const primaryEntry = p.phones.find((x: any) => x?.isPrimary) || p.phones[0];
          const secondEntry = p.phones.find((x: any) => x !== primaryEntry);
          cust.phone = primaryEntry?.phone || primaryEntry?.number || p.phone || '';
          cust.secondaryPhone = secondEntry?.phone || secondEntry?.number || '';
        } else {
          if (p.phone !== undefined) cust.phone = p.phone;
          if (p.secondaryPhone !== undefined) cust.secondaryPhone = p.secondaryPhone;
        }
        if (p.clearShopPhoto === true) {
          cust.shopPhoto = '';
          cust.photo = '';
        } else if (p.shopPhoto || p.photo) {
          const nextPhoto = p.shopPhoto || p.photo;
          cust.shopPhoto = nextPhoto;
          cust.photo = nextPhoto;
        }
        if (p.governorate !== undefined) cust.governorate = p.governorate;
        if (p.address !== undefined) cust.address = p.address;
        if (p.shopName !== undefined) cust.shopName = p.shopName;
        if (p.area !== undefined) cust.area = p.area;
        if (p.geoCoordinates !== undefined) cust.geoCoordinates = p.geoCoordinates;
        if (p.notes !== undefined) cust.notes = p.notes;
        if (p.status !== undefined) cust.status = p.status;
        cust.syncStatus = op.status;
      }
    } else if (op.operationType === 'create_invoice_return') {
      const targetId = op.localId || op.operationId;
      if (!returns.some((r) => r.id === targetId)) {
        const partyId = p.partyId || p.customerId || p.supplierId || '';
        const partyName = p.partyName || p.customerName || p.supplierName || '';
        const totalAmt = Number(p.grandTotal ?? p.totalAmount ?? 0);
        returns.unshift({
          id: targetId,
          returnNumber: `LOC-RET-${op.operationId.slice(-5)}`,
          originalInvoiceId: p.originalInvoiceId || '',
          originalInvoiceNumber: p.originalInvoiceNumber || '',
          date: p.date || op.createdAt.slice(0, 10),
          type: p.type || 'sales_return',
          partyId,
          partyName,
          warehouseId: p.warehouseId || '',
          warehouseName: p.warehouseName || '',
          items: p.items || [],
          grandTotal: totalAmt,
          refundType: p.refundType || 'balance',
          cashboxId: p.cashboxId,
          reason: p.reason || '',
          createdBy: op.userId,
          createdAt: op.createdAt,
          syncStatus: op.status,
        });
        if (p.warehouseId) {
          for (const it of p.items || []) {
            const prod = products.find((pr) => pr.id === it.productId);
            if (prod) {
              const qtyBase = Number(it.quantity || 0) * Number(it.unitFactor || 1);
              prod.stockPerWarehouse[p.warehouseId] =
                p.type === 'purchase_return'
                  ? Number(prod.stockPerWarehouse[p.warehouseId] || 0) - qtyBase
                  : Number(prod.stockPerWarehouse[p.warehouseId] || 0) + qtyBase;
            }
          }
        }
        if (p.type === 'sales_return') {
          const origInv = invoices.find((i) => i.id === p.originalInvoiceId || i.localId === p.originalInvoiceId);
          if (origInv) {
            const retMap: Record<string, number> = { ...(origInv.returnedQuantityByItem || {}) };
            for (const it of p.items || []) {
              retMap[it.productId] = Number(retMap[it.productId] || 0) + Number(it.quantity || 0);
            }
            origInv.returnedQuantityByItem = retMap;
          }
          if (p.refundType === 'balance' && partyId) {
            const cust = customers.find((c) => c.id === partyId);
            if (cust) cust.currentBalance = Number(cust.currentBalance || 0) - totalAmt;
          } else if (p.refundType === 'cash' && p.cashboxId) {
            const cb = cashboxes.find((c) => c.id === p.cashboxId);
            if (cb) cb.currentBalance = Number(cb.currentBalance || 0) - totalAmt;
          }
          if (partyId) {
            const custRef = customers.find((c) => c.id === partyId);
            if (custRef) {
              custRef.priceHistory = deriveCustomerPriceHistoryFromLocalData({
                customerId: custRef.id,
                invoices,
                invoiceReturns: returns,
                customer: custRef,
              });
            }
          }
        } else if (p.type === 'purchase_return') {
          if (p.refundType === 'balance' && partyId) {
            const supp = suppliers.find((s) => s.id === partyId);
            if (supp) supp.currentBalance = Number(supp.currentBalance || 0) - totalAmt;
          } else if (p.refundType === 'cash' && p.cashboxId) {
            const cb = cashboxes.find((c) => c.id === p.cashboxId);
            if (cb) cb.currentBalance = Number(cb.currentBalance || 0) + totalAmt;
          }
        }
      }
    } else if (op.operationType === 'create_purchase_return_request') {
      const targetId = op.localId || op.entityId || op.operationId;
      if (!purchaseReturnRequests.some((r) => r.id === targetId)) {
        const origInv = invoices.find((i) => i.id === p.originalInvoiceId);
        const items = (Array.isArray(p.items) ? p.items : []).map((it: any) => ({
          productId: it.productId,
          productName: it.productName || '',
          unit: it.unit || '',
          unitFactor: Number(it.unitFactor || 1),
          quantity: Number(it.quantity || 0),
          unitPrice: Number(it.unitPrice || 0),
          total: Number(it.total ?? Number(it.quantity || 0) * Number(it.unitPrice || 0)),
        }));
        const grandTotal = items.reduce((s: number, it: any) => s + Number(it.total || 0), 0);
        purchaseReturnRequests.unshift({
          id: targetId,
          requestNumber: `LOC-PRR-${op.operationId.slice(-5)}`,
          date: p.date || op.createdAt.slice(0, 10),
          originalInvoiceId: p.originalInvoiceId || '',
          originalInvoiceNumber: origInv?.invoiceNumber || p.originalInvoiceNumber || '',
          supplierId: origInv?.supplierId || p.supplierId || '',
          supplierName: origInv?.supplierName || p.supplierName || 'مورد',
          warehouseId: origInv?.warehouseId || p.warehouseId || '',
          warehouseName: origInv?.warehouseName || p.warehouseName || '',
          requestedByUserId: op.userId,
          requestedByName: p.requestedByName || 'مندوب',
          items,
          grandTotal,
          refundType: p.refundType === 'cash' ? 'cash' : 'balance',
          cashboxId: p.refundType === 'cash' ? p.cashboxId : undefined,
          reason: p.reason || '',
          notes: p.notes || '',
          status: 'pending',
          syncStatus: op.status,
          createdAt: op.createdAt,
        });
      }
    } else if (op.operationType === 'create_sales_return_request') {
      const targetId = op.localId || op.entityId || op.operationId;
      if (!salesReturnRequests.some((r) => r.id === targetId)) {
        const origInv = invoices.find((i) => i.id === p.originalInvoiceId);
        const items = (Array.isArray(p.items) ? p.items : []).map((it: any) => ({
          productId: it.productId,
          productName: it.productName || '',
          unit: it.unit || '',
          unitFactor: Number(it.unitFactor || 1),
          quantity: Number(it.quantity || 0),
          unitPrice: Number(it.unitPrice || 0),
          total: Number(it.total ?? Number(it.quantity || 0) * Number(it.unitPrice || 0)),
        }));
        const grandTotal = items.reduce((s: number, it: any) => s + Number(it.total || 0), 0);
        salesReturnRequests.unshift({
          id: targetId,
          requestNumber: `LOC-SRR-${op.operationId.slice(-5)}`,
          date: p.date || op.createdAt.slice(0, 10),
          originalInvoiceId: p.originalInvoiceId || '',
          originalInvoiceNumber: origInv?.invoiceNumber || p.originalInvoiceNumber || '',
          customerId: origInv?.customerId || p.customerId || '',
          customerName: origInv?.customerName || p.customerName || 'عميل',
          warehouseId: origInv?.warehouseId || p.warehouseId || '',
          warehouseName: origInv?.warehouseName || p.warehouseName || '',
          requestedByUserId: op.userId,
          requestedByName: p.requestedByName || 'مندوب',
          items,
          grandTotal,
          refundType: p.refundType === 'balance' ? 'balance' : 'cash',
          cashboxId: undefined,
          reason: p.reason || '',
          notes: p.notes || '',
          status: 'pending',
          syncStatus: op.status,
          createdAt: op.createdAt,
        });
      }
    } else if (op.operationType === 'execute_cash_operation') {
      const targetId = op.localId || op.operationId;
      if (!financialTransactions.some((t) => t.id === targetId)) {
        const amt = Number(p.amount || 0);
        const cb = cashboxes.find((c) => c.id === p.cashboxId);
        const targetCb = p.targetCashboxId ? cashboxes.find((c) => c.id === p.targetCashboxId) : undefined;
        const opType = p.type;
        const isOutflow = opType === 'cash_withdrawal' || opType === 'cashbox_transfer' || opType === 'expense';
        if (cb && amt > 0) {
          cb.currentBalance = isOutflow
            ? Number(cb.currentBalance || 0) - amt
            : Number(cb.currentBalance || 0) + amt;
        }
        if (opType === 'cashbox_transfer' && targetCb && amt > 0) {
          targetCb.currentBalance = Number(targetCb.currentBalance || 0) + amt;
        }
        const txTypeMap: Record<string, FinancialTransaction['type']> = {
          cash_withdrawal: 'withdrawal',
          cash_deposit: 'deposit',
          cashbox_transfer: 'transfer',
          expense: 'expense',
          profit_deposit: 'income',
        };
        const category = p.category || (opType === 'expense' ? 'مصروفات تشغيل' : opType === 'profit_deposit' ? 'إيداع ربحي' : 'حركة نقدية');
        financialTransactions.unshift({
          id: targetId,
          transactionNumber: `LOC-COP-${op.operationId.slice(-5)}`,
          date: p.date || op.createdAt.slice(0, 10),
          type: txTypeMap[opType] || 'expense',
          cashboxId: p.cashboxId,
          cashboxName: cb?.name || '',
          targetCashboxId: targetCb?.id,
          targetCashboxName: targetCb?.name,
          amount: amt,
          category,
          partyName: p.recipientOrPayer || undefined,
          description: opType === 'cashbox_transfer' && targetCb ? `ترحيل محلي إلى ${targetCb.name}` : category,
          notes: p.notes || '',
          syncStatus: op.status,
          createdBy: op.userId,
          createdAt: op.createdAt,
        });
        if (opType === 'expense' || opType === 'profit_deposit') {
          expenseIncomes.unshift({
            id: `EXP-${targetId}`,
            recordNumber: `LOC-${opType === 'expense' ? 'EXP' : 'INC'}-${op.operationId.slice(-5)}`,
            type: opType === 'expense' ? 'expense' : 'income',
            category,
            amount: amt,
            date: p.date || op.createdAt.slice(0, 10),
            cashboxId: p.cashboxId,
            cashboxName: cb?.name || '',
            paymentMethod: 'cash',
            recipientOrPayer: p.recipientOrPayer || '',
            notes: p.notes || '',
            syncStatus: op.status,
            createdBy: op.userId,
            createdAt: op.createdAt,
          });
        }
      }
    } else if (op.operationType === 'create_supplier') {
      const targetId = op.localId || op.operationId;
      if (!suppliers.some((s) => s.id === targetId)) {
        suppliers.unshift({
          id: targetId,
          code: p.code || `SUP-LOC-${op.operationId.slice(-4)}`,
          name: p.name || '',
          phone: p.phone || '',
          address: p.address || '',
          status: p.status || 'active',
          openingBalance: Number(p.openingBalance || 0),
          currentBalance: Number(p.openingBalance || 0),
          notes: p.notes || '',
          createdAt: op.createdAt,
        });
      }
    } else if (op.operationType === 'create_sales_quote') {
      const targetId = op.localId || op.entityId || op.operationId;
      if (!invoices.some((i) => i.id === targetId || i.localId === targetId)) {
        const cust = customers.find((c) => c.id === p.customerId);
        const subtotal = (p.items || []).reduce((s: number, it: any) => s + Number(it.total || 0), 0);
        const grandTotal = Math.max(0, subtotal - Number(p.discountTotal || 0));
        invoices.unshift({
          id: targetId,
          invoiceNumber: `LOC-QUO-${op.operationId.slice(-5)}`,
          type: 'quote',
          status: 'draft',
          date: p.date || op.createdAt.slice(0, 10),
          customerId: p.customerId,
          customerName: p.customerName || cust?.name || 'عميل',
          warehouseId: p.warehouseId,
          warehouseName: p.warehouseName || '',
          items: p.items || [],
          subtotal,
          discountTotal: Number(p.discountTotal || 0),
          taxTotal: Number(p.taxTotal || 0),
          grandTotal,
          paidAmount: 0,
          remainingAmount: grandTotal,
          paymentType: 'credit',
          paymentMethod: 'cash',
          cashboxId: p.cashboxId || '',
          notes: p.notes || '',
          createdBy: op.userId,
          createdAt: op.createdAt,
          payments: [],
          localId: targetId,
          operationId: op.operationId,
          syncStatus: op.status,
          originDeviceId: op.deviceId,
        });
      }
    } else if (op.operationType === 'create_purchase_return') {
      const targetId = op.localId || op.operationId;
      if (!returns.some((r) => r.id === targetId)) {
        const partyId = p.partyId || p.supplierId || '';
        const partyName = p.partyName || p.supplierName || '';
        const totalAmt = Number(p.grandTotal ?? p.totalAmount ?? 0);
        returns.unshift({
          id: targetId,
          returnNumber: `LOC-PRET-${op.operationId.slice(-5)}`,
          originalInvoiceId: p.originalInvoiceId || '',
          originalInvoiceNumber: p.originalInvoiceNumber || '',
          date: p.date || op.createdAt.slice(0, 10),
          type: 'purchase_return',
          partyId,
          partyName,
          warehouseId: p.warehouseId || '',
          warehouseName: p.warehouseName || '',
          items: p.items || [],
          grandTotal: totalAmt,
          refundType: p.refundType || 'balance',
          cashboxId: p.cashboxId,
          reason: p.reason || '',
          createdBy: op.userId,
          createdAt: op.createdAt,
          syncStatus: op.status,
        });
        if (p.warehouseId) {
          for (const it of p.items || []) {
            const prod = products.find((pr) => pr.id === it.productId);
            if (prod) {
              const qtyBase = Number(it.quantity || 0) * Number(it.unitFactor || 1);
              prod.stockPerWarehouse[p.warehouseId] = Number(prod.stockPerWarehouse[p.warehouseId] || 0) - qtyBase;
            }
          }
        }
        if (p.refundType === 'balance' && partyId) {
          const supp = suppliers.find((s) => s.id === partyId);
          if (supp) supp.currentBalance = Number(supp.currentBalance || 0) - totalAmt;
        } else if (p.refundType === 'cash' && p.cashboxId) {
          const cb = cashboxes.find((c) => c.id === p.cashboxId);
          if (cb) cb.currentBalance = Number(cb.currentBalance || 0) + totalAmt;
        }
      }
    } else if (op.operationType === 'confirm_custody_receipt') {
      const reqId = p.requestId || op.entityId;
      const req = repItemTransfers.find((r) => r.id === reqId);
      if (req && req.status === 'executed') {
        req.status = 'received';
        req.receivedAt = op.createdAt;
        const isTwoStageReceipt =
          !req.transferMode ||
          req.transferMode === 'transfer' ||
          req.transferMode === 'custody_dispatch' ||
          req.transferMode === 'rep_to_rep';
        if (isTwoStageReceipt && req.targetWarehouseId) {
          for (const it of req.items || []) {
            const prod = products.find((pr) => pr.id === it.productId);
            const qty = Number(it.executedQty ?? it.approvedQty ?? it.requestedQty ?? 0);
            if (prod && qty > 0) {
              prod.stockPerWarehouse[req.targetWarehouseId] = Number(prod.stockPerWarehouse[req.targetWarehouseId] || 0) + qty;
            }
          }
        }
      }
    } else if (op.operationType === 'record_custody_delivery') {
      const targetId = op.localId || op.operationId;
      if (!repCustodyOperations.some((c) => c.id === targetId)) {
        const bQty = Number(p.quantity || 0) * Number(p.unitFactor || 1);
        const prod = products.find((pr) => pr.id === p.productId);
        const whId = p.warehouseId || '';
        if (prod && whId) {
          const curQty = Number(prod.stockPerWarehouse[whId] || 0);
          prod.stockPerWarehouse[whId] = allowNegativeStock ? curQty - bQty : Math.max(0, curQty - bQty);
        }
        repCustodyOperations.unshift({
          id: targetId,
          operationNumber: `LOC-CDL-${op.operationId.slice(-5)}`,
          representativeId: p.representativeId || '',
          representativeName: p.representativeName || '',
          warehouseId: whId,
          warehouseName: p.warehouseName || '',
          customerId: p.customerId,
          customerName: p.customerName,
          productId: p.productId,
          productName: prod?.name || p.productName || '',
          operationType: 'delivered_to_customer',
          quantity: Number(p.quantity || 0),
          unit: p.unit || prod?.baseUnit || 'قطعة',
          unitFactor: Number(p.unitFactor || 1),
          baseQuantity: bQty,
          date: p.date || op.createdAt.slice(0, 10),
          status: 'approved',
          notes: p.notes || '',
          createdBy: op.userId,
          createdAt: op.createdAt,
        });
      }
    } else if (op.operationType === 'record_custody_return') {
      const targetId = op.localId || op.operationId;
      if (!repCustodyOperations.some((c) => c.id === targetId)) {
        const bQty = Number(p.quantity || 0) * Number(p.unitFactor || 1);
        const prod = products.find((pr) => pr.id === p.productId);
        const whId = p.warehouseId || '';
        const targetWhId = p.targetWarehouseId || '';
        if (prod && whId) {
          const curQty = Number(prod.stockPerWarehouse[whId] || 0);
          prod.stockPerWarehouse[whId] = allowNegativeStock ? curQty - bQty : Math.max(0, curQty - bQty);
        }
        if (prod && targetWhId) {
          prod.stockPerWarehouse[targetWhId] = Number(prod.stockPerWarehouse[targetWhId] || 0) + bQty;
        }
        repCustodyOperations.unshift({
          id: targetId,
          operationNumber: `LOC-CRET-${op.operationId.slice(-5)}`,
          representativeId: p.representativeId || '',
          representativeName: p.representativeName || '',
          warehouseId: whId,
          warehouseName: p.warehouseName || '',
          targetWarehouseId: targetWhId || undefined,
          targetWarehouseName: p.targetWarehouseName || undefined,
          productId: p.productId,
          productName: prod?.name || p.productName || '',
          operationType: 'returned_to_warehouse',
          quantity: Number(p.quantity || 0),
          unit: p.unit || prod?.baseUnit || 'قطعة',
          unitFactor: Number(p.unitFactor || 1),
          baseQuantity: bQty,
          date: p.date || op.createdAt.slice(0, 10),
          status: 'approved',
          notes: p.notes || '',
          createdBy: op.userId,
          createdAt: op.createdAt,
        });
      }
    } else if (op.operationType === 'update_own_profile') {
      const targetId = p.customerId || op.entityId;
      const cust = customers.find((c) => !targetId || c.id === targetId);
      if (cust) {
        Object.assign(cust, {
          name: p.name ?? cust.name,
          shopName: p.shopName ?? cust.shopName,
          phone: p.phone ?? cust.phone,
          secondaryPhone: p.secondaryPhone ?? cust.secondaryPhone,
          phones: p.phones ?? cust.phones,
          governorate: p.governorate ?? cust.governorate,
          area: p.area ?? cust.area,
          city: p.city ?? cust.city,
          address: p.address ?? cust.address,
          geoCoordinates: p.geoCoordinates ?? cust.geoCoordinates,
          latitude: p.latitude !== undefined ? p.latitude : cust.latitude,
          longitude: p.longitude !== undefined ? p.longitude : cust.longitude,
          locationCapturedAt: p.locationCapturedAt !== undefined ? p.locationCapturedAt : cust.locationCapturedAt,
          syncStatus: op.status,
        });
      }
    } else if (op.operationType === 'update_customer_favorites') {
      const ids = Array.isArray(p.favoriteProductIds) ? p.favoriteProductIds.map(String) : null;
      if (ids && customers[0]) {
        customers[0].favoriteProductIds = ids;
      }
    } else if (op.operationType === 'create_product_group') {
      const targetId = op.localId || op.entityId || op.operationId;
      if (!productGroups.some((g) => g.id === targetId)) {
        productGroups.push({
          id: targetId,
          name: p.name || '',
          description: p.description || '',
          status: p.status === 'suspended' ? 'suspended' : 'active',
          createdAt: op.createdAt,
          updatedAt: op.createdAt,
        });
      }
    } else if (op.operationType === 'create_category') {
      const targetId = op.localId || op.entityId || op.operationId;
      if (!categories.some((c) => c.id === targetId)) {
        const matchedGroup = p.groupId ? productGroups.find((g) => g.id === p.groupId) : undefined;
        categories.push({
          id: targetId,
          name: p.name || '',
          groupId: p.groupId || undefined,
          groupName: matchedGroup?.name || p.groupName || '',
          description: p.description || '',
          status: p.status === 'suspended' ? 'suspended' : 'active',
          createdAt: op.createdAt,
        });
      }
    } else if (op.operationType === 'create_product_unit') {
      const targetId = op.localId || op.entityId || op.operationId;
      if (!productUnits.some((u) => u.id === targetId)) {
        productUnits.push({
          id: targetId,
          name: p.name || '',
          shortCode: p.shortCode || '',
          notes: p.notes || '',
          status: p.status === 'suspended' ? 'suspended' : 'active',
          createdAt: op.createdAt,
          updatedAt: op.createdAt,
        });
      }
    } else if (op.operationType === 'create_product') {
      const targetId = op.localId || op.entityId || op.operationId;
      if (!products.some((pr) => pr.id === targetId)) {
        const matchedCat = p.categoryId ? categories.find((c) => c.id === p.categoryId) : undefined;
        const matchedGrp =
          (p.groupId ? productGroups.find((g) => g.id === p.groupId) : undefined) ||
          (matchedCat?.groupId ? productGroups.find((g) => g.id === matchedCat.groupId) : undefined);
        const matchedUnit = p.unitId ? productUnits.find((u) => u.id === p.unitId) : undefined;
        products.unshift({
          id: targetId,
          code: p.code || generateClientUniqueProductCode(products, { offlineDeviceId: op.deviceId }),
          barcode: p.barcode || '',
          name: p.name || '',
          groupId: matchedGrp?.id || p.groupId || undefined,
          groupName: matchedGrp?.name || p.groupName || matchedCat?.groupName || '',
          categoryId: matchedCat?.id || p.categoryId || undefined,
          category: matchedCat?.name || p.category || 'عام',
          unitId: matchedUnit?.id || p.unitId || undefined,
          baseUnit: matchedUnit?.name || p.baseUnit || 'قطعة',
          units: Array.isArray(p.units) ? p.units : [],
          wholesaleTiers: Array.isArray(p.wholesaleTiers) ? p.wholesaleTiers : [],
          class1: p.class1 || undefined,
          class2: p.class2 || undefined,
          brandId: p.brandId || undefined,
          brand: p.brand || undefined,
          shortDescription: p.shortDescription || undefined,
          size: p.size || undefined,
          color: p.color || undefined,
          purchasePrice: Number(p.purchasePrice || 0),
          sellingPrice: Number(p.sellingPrice || 0),
          minStockLevel: Number(p.minStockLevel || 0),
          reorderLevel: p.reorderLevel !== undefined ? Number(p.reorderLevel) : undefined,
          stockPerWarehouse: { ...(p.stockPerWarehouse || {}) },
          image: p.image || undefined,
          imageUrl: p.image || undefined,
          notes: p.notes || '',
          status: p.status === 'archived' ? 'archived' : 'active',
          createdAt: op.createdAt,
        });
      }
    } else if (op.operationType === 'update_product') {
      const pid = p.productId || op.entityId;
      const prod = products.find((pr) => pr.id === pid);
      if (prod) {
        const matchedCat = p.categoryId ? categories.find((c) => c.id === p.categoryId) : undefined;
        const matchedGrp =
          (p.groupId ? productGroups.find((g) => g.id === p.groupId) : undefined) ||
          (matchedCat?.groupId ? productGroups.find((g) => g.id === matchedCat.groupId) : undefined);
        const matchedUnit = p.unitId ? productUnits.find((u) => u.id === p.unitId) : undefined;
        Object.assign(prod, {
          name: p.name ?? prod.name,
          code: p.code ?? prod.code,
          barcode: p.barcode ?? prod.barcode,
          groupId: p.groupId !== undefined ? p.groupId : prod.groupId,
          groupName: matchedGrp?.name ?? p.groupName ?? prod.groupName,
          categoryId: p.categoryId !== undefined ? p.categoryId : prod.categoryId,
          category: matchedCat?.name ?? p.category ?? prod.category,
          unitId: p.unitId !== undefined ? p.unitId : prod.unitId,
          baseUnit: matchedUnit?.name ?? p.baseUnit ?? prod.baseUnit,
          units: Array.isArray(p.units) ? p.units : prod.units,
          wholesaleTiers: Array.isArray(p.wholesaleTiers) ? p.wholesaleTiers : prod.wholesaleTiers,
          class1: p.class1 !== undefined ? p.class1 : prod.class1,
          class2: p.class2 !== undefined ? p.class2 : prod.class2,
          brandId: p.brandId !== undefined ? p.brandId : prod.brandId,
          brand: p.brand !== undefined ? p.brand : prod.brand,
          shortDescription: p.shortDescription !== undefined ? p.shortDescription : prod.shortDescription,
          size: p.size !== undefined ? p.size : prod.size,
          color: p.color !== undefined ? p.color : prod.color,
          purchasePrice: p.purchasePrice !== undefined ? Number(p.purchasePrice) : prod.purchasePrice,
          sellingPrice: p.sellingPrice !== undefined ? Number(p.sellingPrice) : prod.sellingPrice,
          minStockLevel:
            p.minStockLevel !== undefined
              ? Number(p.minStockLevel)
              : p.minStockAlert !== undefined
              ? Number(p.minStockAlert)
              : prod.minStockLevel,
          reorderLevel: p.reorderLevel !== undefined ? Number(p.reorderLevel) : prod.reorderLevel,
          status: p.status ?? prod.status,
          notes: p.notes ?? prod.notes,
          updatedAt: op.updatedAt || op.createdAt,
          image: p.clearImage ? undefined : (p.image !== undefined ? p.image : prod.image),
          imageUrl: p.clearImage ? undefined : (p.image !== undefined ? p.image : prod.imageUrl),
        });
      }
    } else if (op.operationType === 'delete_product') {
      const pid = p.productId || op.entityId;
      const idx = products.findIndex((pr) => pr.id === pid);
      if (idx >= 0) {
        products.splice(idx, 1);
      }
    } else if (op.operationType === 'adjust_stock') {
      const prod = products.find((pr) => pr.id === p.productId);
      const adjMarker = `LOC-ADJ-${op.operationId}`;
      if (prod && p.warehouseId && !stockMovements.some((m) => m.id === adjMarker)) {
        const prevQty = Number(prod.stockPerWarehouse[p.warehouseId] || 0);
        const targetQty = Math.max(0, Number(p.newQuantity ?? 0));
        prod.stockPerWarehouse[p.warehouseId] = targetQty;
        const wh = warehouses.find((w) => w.id === p.warehouseId);
        stockMovements.unshift({
          id: adjMarker,
          date: op.createdAt.slice(0, 10),
          type: 'adjustment',
          productId: prod.id,
          productName: prod.name,
          warehouseId: p.warehouseId,
          warehouseName: wh?.name || '',
          quantity: targetQty - prevQty,
          unitCost: Number(prod.purchasePrice || 0),
          referenceId: op.operationId,
          referenceNumber: `LOC-ADJ-${op.operationId.slice(-5)}`,
          notes: p.reason || 'تسوية جرد محلية',
          createdBy: op.userId,
          createdAt: op.createdAt,
        });
      }
    } else if (op.operationType === 'update_product_group') {
      const gid = p.groupId || op.entityId;
      const grp = productGroups.find((g) => g.id === gid);
      if (grp) Object.assign(grp, { ...p, id: gid, updatedAt: op.createdAt });
    } else if (op.operationType === 'update_category') {
      const cid = p.categoryId || op.entityId;
      const cat = categories.find((c) => c.id === cid);
      if (cat) Object.assign(cat, { ...p, id: cid });
    } else if (op.operationType === 'update_product_unit') {
      const uid = p.unitId || op.entityId;
      const unt = productUnits.find((u) => u.id === uid);
      if (unt) Object.assign(unt, { ...p, id: uid, updatedAt: op.createdAt });
    } else if (op.operationType === 'create_warehouse') {
      const wid = op.localId || op.entityId || op.operationId;
      if (!warehouses.some((w) => w.id === wid)) {
        warehouses.push({
          id: wid,
          code: p.code || wid.slice(-6),
          name: p.name || '',
          location: p.location || '',
          managerName: p.managerName || p.manager || '',
          phone: p.phone || '',
          isDefault: Boolean(p.isDefault),
          isRepWarehouse: Boolean(p.isRepWarehouse),
          status: p.status === 'suspended' ? 'suspended' : 'active',
          updatedAt: op.updatedAt || op.createdAt,
        });
      }
    } else if (op.operationType === 'update_warehouse') {
      const wid = p.warehouseId || op.entityId;
      const wh = warehouses.find((w) => w.id === wid);
      if (wh) Object.assign(wh, { ...p, id: wid, updatedAt: op.updatedAt || op.createdAt });
    } else if (op.operationType === 'update_supplier') {
      const sid = p.supplierId || op.entityId;
      const supp = suppliers.find((s) => s.id === sid);
      if (supp) {
        Object.assign(supp, {
          name: p.name ?? supp.name,
          phone: p.phone ?? supp.phone,
          address: p.address ?? supp.address,
          status: p.status ?? supp.status,
          notes: p.notes ?? supp.notes,
          updatedAt: op.updatedAt || op.createdAt,
        });
      }
    } else if (op.operationType === 'record_supplier_payment') {
      const finId = `FIN-${op.operationId}`;
      const payAmt = Number(p.amount || 0);
      if (payAmt > 0 && !financialTransactions.some((t) => t.id === finId)) {
        const supp = suppliers.find((s) => s.id === p.supplierId);
        if (supp) supp.currentBalance = Number(supp.currentBalance || 0) - payAmt;
        const cb = cashboxes.find((c) => c.id === p.cashboxId);
        if (cb) cb.currentBalance = Number(cb.currentBalance || 0) - payAmt;
        financialTransactions.unshift({
          id: finId,
          transactionNumber: `LOC-SPAY-${op.operationId.slice(-5)}`,
          date: p.date || op.createdAt.slice(0, 10),
          type: 'supplier_payment',
          category: 'سداد مورد',
          amount: payAmt,
          cashboxId: p.cashboxId || '',
          cashboxName: cb?.name || '',
          partyId: p.supplierId,
          partyName: supp?.name || 'مورد',
          description: p.notes || `سداد محلي للمورد (${supp?.name || ''})`,
          notes: p.notes || '',
          syncStatus: op.status,
          createdBy: op.userId,
          createdAt: op.createdAt,
        });
      }
    } else if (op.operationType === 'settle_supplier_advance') {
      const inv = invoices.find((i) => i.id === p.invoiceId || i.localId === p.invoiceId);
      const settleAmt = Number(p.amount || 0);
      if (inv && settleAmt > 0 && !(inv.payments || []).some((pm) => pm.id === op.operationId)) {
        const applied = Math.min(settleAmt, Number(inv.remainingAmount || 0));
        inv.paidAmount = Number(inv.paidAmount || 0) + applied;
        inv.remainingAmount = Math.max(0, Number(inv.grandTotal || 0) - inv.paidAmount);
        inv.paymentType = inv.remainingAmount === 0 ? 'cash' : 'partial';
        inv.syncStatus = op.status;
        inv.payments = [
          ...(inv.payments || []),
          {
            id: op.operationId,
            invoiceId: inv.id,
            invoiceNumber: inv.invoiceNumber,
            amount: applied,
            date: p.date || op.createdAt.slice(0, 10),
            paymentMethod: 'advance_settlement' as any,
            cashboxId: '',
            cashboxName: '',
            notes: p.notes || 'تسوية دفعة مقدمة محليًا',
            createdBy: op.userId,
            createdAt: op.createdAt,
          },
        ];
      }
    } else if (op.operationType === 'confirm_draft_invoice') {
      const invId = p.invoiceId || op.entityId;
      const inv = invoices.find((i) => i.id === invId || i.localId === invId);
      if (inv && inv.status === 'draft') {
        inv.status = 'confirmed';
        if (inv.type === 'purchase') inv.dispatchStatus = 'confirmed';
        inv.syncStatus = op.status;
        const paidAmt = Number(inv.paidAmount || 0);
        const remAmt = Number(inv.remainingAmount ?? Math.max(0, Number(inv.grandTotal || 0) - paidAmt));
        if (inv.type === 'sales') {
          if (inv.warehouseId) {
            for (const it of inv.items || []) {
              const prod = products.find((pr) => pr.id === it.productId);
              if (prod) {
                const qtyBase = Number(it.quantity || 0) * Number(it.unitFactor || 1);
                const curQty = Number(prod.stockPerWarehouse[inv.warehouseId] || 0);
                prod.stockPerWarehouse[inv.warehouseId] = allowNegativeStock ? curQty - qtyBase : Math.max(0, curQty - qtyBase);
              }
            }
          }
          const cust = inv.customerId ? customers.find((c) => c.id === inv.customerId) : undefined;
          if (cust) cust.currentBalance = Number(cust.currentBalance || 0) + remAmt;
          const cb = inv.cashboxId ? cashboxes.find((c) => c.id === inv.cashboxId) : undefined;
          if (cb && paidAmt > 0) cb.currentBalance = Number(cb.currentBalance || 0) + paidAmt;
        } else if (inv.type === 'purchase') {
          if (inv.warehouseId) {
            for (const it of inv.items || []) {
              const prod = products.find((pr) => pr.id === it.productId);
              if (prod) {
                const qtyBase = Number(it.quantity || 0) * Number(it.unitFactor || 1);
                prod.stockPerWarehouse[inv.warehouseId] = Number(prod.stockPerWarehouse[inv.warehouseId] || 0) + qtyBase;
              }
            }
          }
          const supp = inv.supplierId ? suppliers.find((s) => s.id === inv.supplierId) : undefined;
          if (supp) supp.currentBalance = Number(supp.currentBalance || 0) + remAmt;
          const cb = inv.cashboxId ? cashboxes.find((c) => c.id === inv.cashboxId) : undefined;
          if (cb && paidAmt > 0) cb.currentBalance = Number(cb.currentBalance || 0) - paidAmt;
        }
      }
    } else if (op.operationType === 'convert_quote_to_invoice') {
      const targetId = op.localId || op.operationId;
      const quote = invoices.find((i) => i.id === (p.quoteId || op.entityId));
      if (!invoices.some((i) => i.id === targetId || i.localId === targetId)) {
        const itemsList = Array.isArray(p.items) ? p.items : (quote?.items || []);
        const subtotal = itemsList.reduce((s: number, it: any) => s + Number(it.total || 0), 0);
        const discountTotal = p.discountTotal !== undefined ? Number(p.discountTotal) : Number(quote?.discountTotal || 0);
        const grandTotal = Math.max(0, subtotal - discountTotal);
        const paidAmt = Math.min(grandTotal, Number(p.paidAtInvoice ?? p.paidAmount ?? 0));
        const remAmt = Math.max(0, grandTotal - paidAmt);
        const whId = p.warehouseId || quote?.warehouseId || '';
        const custId = p.customerId || quote?.customerId;
        const cust = custId ? customers.find((c) => c.id === custId) : undefined;
        const nextStatus = p.status === 'draft' ? 'draft' : 'confirmed';
        invoices.unshift({
          id: targetId,
          invoiceNumber: `LOC-INV-${op.operationId.slice(-5)}`,
          type: 'sales',
          status: nextStatus,
          date: p.date || op.createdAt.slice(0, 10),
          customerId: custId,
          customerName: p.customerName || cust?.name || quote?.customerName || 'عميل',
          warehouseId: whId,
          warehouseName: p.warehouseName || quote?.warehouseName || '',
          items: itemsList,
          subtotal,
          discountTotal,
          taxTotal: 0,
          grandTotal,
          paidAmount: paidAmt,
          remainingAmount: remAmt,
          paymentType: p.paymentType || (remAmt === 0 ? 'cash' : paidAmt > 0 ? 'partial' : 'credit'),
          paymentMethod: p.paymentMethod || 'cash',
          cashboxId: p.cashboxId || '',
          notes: p.notes ?? quote?.notes ?? '',
          createdBy: op.userId,
          createdAt: op.createdAt,
          payments: [],
          localId: targetId,
          operationId: op.operationId,
          syncStatus: op.status,
        });
        if (quote) {
          quote.convertedInvoiceId = targetId;
        }
        if (nextStatus === 'confirmed') {
          if (whId) {
            for (const it of itemsList) {
              const prod = products.find((pr) => pr.id === it.productId);
              if (prod) {
                const qtyBase = Number(it.quantity || 0) * Number(it.unitFactor || 1);
                const curQty = Number(prod.stockPerWarehouse[whId] || 0);
                prod.stockPerWarehouse[whId] = allowNegativeStock ? curQty - qtyBase : Math.max(0, curQty - qtyBase);
              }
            }
          }
          if (cust) cust.currentBalance = Number(cust.currentBalance || 0) + remAmt;
          const cb = p.cashboxId ? cashboxes.find((c) => c.id === p.cashboxId) : undefined;
          if (cb && paidAmt > 0) cb.currentBalance = Number(cb.currentBalance || 0) + paidAmt;
        }
      }
    } else if (op.operationType === 'cancel_invoice') {
      const invId = p.invoiceId || op.entityId;
      const inv = invoices.find((i) => i.id === invId || i.localId === invId);
      if (inv && inv.status !== 'cancelled') {
        const wasConfirmed = inv.status === 'confirmed';
        if (wasConfirmed) {
          if (inv.warehouseId) {
            for (const it of inv.items || []) {
              const prod = products.find((pr) => pr.id === it.productId);
              if (prod) {
                const qtyBase = Number(it.quantity || 0) * Number(it.unitFactor || 1);
                const curQty = Number(prod.stockPerWarehouse[inv.warehouseId] || 0);
                prod.stockPerWarehouse[inv.warehouseId] =
                  inv.type === 'sales' ? curQty + qtyBase : Math.max(0, curQty - qtyBase);
              }
            }
          }
          const remAmt = Number(inv.remainingAmount || 0);
          const paidAmt = Number(inv.paidAmount || 0);
          if (inv.type === 'sales') {
            const cust = inv.customerId ? customers.find((c) => c.id === inv.customerId) : undefined;
            if (cust) cust.currentBalance = Number(cust.currentBalance || 0) - remAmt;
            const cb = inv.cashboxId ? cashboxes.find((c) => c.id === inv.cashboxId) : undefined;
            if (cb && paidAmt > 0) cb.currentBalance = Number(cb.currentBalance || 0) - paidAmt;
          } else if (inv.type === 'purchase') {
            const supp = inv.supplierId ? suppliers.find((s) => s.id === inv.supplierId) : undefined;
            if (supp) supp.currentBalance = Number(supp.currentBalance || 0) - remAmt;
            const cb = inv.cashboxId ? cashboxes.find((c) => c.id === inv.cashboxId) : undefined;
            if (cb && paidAmt > 0) cb.currentBalance = Number(cb.currentBalance || 0) + paidAmt;
          }
        }
        inv.status = 'cancelled';
        inv.cancelledAt = op.createdAt;
        inv.cancelledBy = op.userId;
        inv.cancelReason = p.reason || '';
        inv.syncStatus = op.status;
      }
    } else if (op.operationType === 'create_cashbox') {
      const cbId = op.localId || op.entityId || op.operationId;
      if (!cashboxes.some((c) => c.id === cbId)) {
        cashboxes.push({
          id: cbId,
          name: p.name || '',
          type: p.type || 'cashbox',
          openingBalance: Number(p.openingBalance || 0),
          currentBalance: Number(p.openingBalance || 0),
          accountNumber: p.accountNumber || '',
          isDefault: Boolean(p.isDefault),
          updatedAt: op.updatedAt || op.createdAt,
        });
      }
    } else if (op.operationType === 'update_cashbox') {
      const cbId = p.cashboxId || op.entityId;
      const cb = cashboxes.find((c) => c.id === cbId);
      if (cb) Object.assign(cb, { ...p, id: cbId, updatedAt: op.updatedAt || op.createdAt });
    } else if (op.operationType === 'transfer_stock') {
      const qty = Number(p.quantity || 0) * Number(p.unitFactor || 1);
      const prod = products.find((pr) => pr.id === p.productId);
      const txMarker = `LOC-TRF-${op.operationId}`;
      if (prod && qty > 0 && !(prod as any).__appliedTransferOps?.includes(txMarker)) {
        if (p.fromWarehouseId) {
          const curFrom = Number(prod.stockPerWarehouse[p.fromWarehouseId] || 0);
          prod.stockPerWarehouse[p.fromWarehouseId] = allowNegativeStock ? curFrom - qty : Math.max(0, curFrom - qty);
        }
        if (p.toWarehouseId) {
          prod.stockPerWarehouse[p.toWarehouseId] = Number(prod.stockPerWarehouse[p.toWarehouseId] || 0) + qty;
        }
        (prod as any).__appliedTransferOps = [...((prod as any).__appliedTransferOps || []), txMarker];
      }
    } else if (op.operationType === 'record_damaged_stock') {
      const qty = Number(p.quantity || 0) * Number(p.unitFactor || 1);
      const prod = products.find((pr) => pr.id === p.productId);
      const dmgMarker = `LOC-DMG-${op.operationId}`;
      if (prod && qty > 0 && p.warehouseId && !(prod as any).__appliedDamageOps?.includes(dmgMarker)) {
        const curQty = Number(prod.stockPerWarehouse[p.warehouseId] || 0);
        prod.stockPerWarehouse[p.warehouseId] = allowNegativeStock ? curQty - qty : Math.max(0, curQty - qty);
        (prod as any).__appliedDamageOps = [...((prod as any).__appliedDamageOps || []), dmgMarker];
      }
    } else if (op.operationType === 'create_rep_transfer') {
      const targetId = op.localId || op.entityId || op.operationId;
      if (!repTransfers.some((t) => t.id === targetId)) {
        const cb = cashboxes.find((c) => c.id === p.cashboxId);
        repTransfers.unshift({
          id: targetId,
          transferNumber: `LOC-TRF-${op.operationId.slice(-5)}`,
          date: op.createdAt.slice(0, 10),
          timestamp: op.createdAt,
          direction: p.direction || 'rep_to_owner',
          senderId: p.senderId || '',
          senderName: p.senderName || '',
          receiverId: p.receiverId || '',
          receiverName: p.receiverName || '',
          amount: Number(p.amount || 0),
          cashboxId: p.cashboxId || '',
          cashboxName: cb?.name || (p.direction === 'rep_to_rep' ? 'تحويل بين مناديب' : ''),
          notes: p.notes || '',
          status: 'awaiting_receipt',
          sentAt: op.createdAt,
          auditTrail: [
            {
              timestamp: op.createdAt,
              action: 'طلب تحويل مالي محلي (بانتظار الإرسال والاستلام)',
              user: op.userId,
              note: p.notes || '',
            },
          ],
        });
      }
    } else if (op.operationType === 'confirm_rep_transfer') {
      const trId = p.transferId || op.entityId;
      const tr = repTransfers.find((t) => t.id === trId);
      if (tr && tr.status === 'awaiting_receipt') {
        tr.status = 'received';
        tr.confirmedAt = op.createdAt;
        const amt = Number(tr.amount || 0);
        if (tr.direction === 'rep_to_rep') {
          const sRep = representatives.find((r) => r.id === tr.senderId);
          const rRep = representatives.find((r) => r.id === tr.receiverId);
          if (sRep) sRep.currentBalance = Number(sRep.currentBalance || 0) - amt;
          if (rRep) rRep.currentBalance = Number(rRep.currentBalance || 0) + amt;
        } else {
          const repId = tr.direction === 'rep_to_owner' ? tr.senderId : tr.receiverId;
          const rep = representatives.find((r) => r.id === repId);
          const cb = cashboxes.find((c) => c.id === tr.cashboxId);
          if (rep) {
            rep.currentBalance = tr.direction === 'rep_to_owner' ? Number(rep.currentBalance || 0) - amt : Number(rep.currentBalance || 0) + amt;
          }
          if (cb) {
            cb.currentBalance = tr.direction === 'rep_to_owner' ? Number(cb.currentBalance || 0) + amt : Number(cb.currentBalance || 0) - amt;
          }
        }
      }
    } else if (op.operationType === 'create_rep_item_transfer') {
      const targetId = op.localId || op.entityId || op.operationId;
      if (!repItemTransfers.some((r) => r.id === targetId)) {
        const isAuto = Boolean((p.transferMode === 'custody_dispatch' || p.transferMode === 'rep_to_rep') && p.autoDispatch);
        repItemTransfers.unshift({
          id: targetId,
          requestNumber: `LOC-RIT-${op.operationId.slice(-5)}`,
          date: p.date || op.createdAt.slice(0, 10),
          representativeId: p.representativeId || '',
          representativeName: p.representativeName || '',
          senderRepresentativeId: p.senderRepresentativeId,
          senderRepresentativeName: p.senderRepresentativeName,
          invoiceId: p.invoiceId,
          invoiceNumber: p.invoiceNumber,
          sourceWarehouseId: p.sourceWarehouseId || '',
          sourceWarehouseName: p.sourceWarehouseName || '',
          targetWarehouseId: p.targetWarehouseId || '',
          targetWarehouseName: p.targetWarehouseName || '',
          items: Array.isArray(p.items) ? p.items : [],
          status: isAuto ? 'executed' : 'pending',
          transferMode: p.transferMode || 'transfer',
          notes: p.notes || '',
          createdBy: op.userId,
          createdAt: op.createdAt,
        });
        if (isAuto && p.sourceWarehouseId) {
          for (const it of p.items || []) {
            const prod = products.find((pr) => pr.id === it.productId);
            const qty = Number(it.approvedQty ?? it.requestedQty ?? 0);
            if (prod && qty > 0) {
              const curQty = Number(prod.stockPerWarehouse[p.sourceWarehouseId] || 0);
              prod.stockPerWarehouse[p.sourceWarehouseId] = allowNegativeStock ? curQty - qty : Math.max(0, curQty - qty);
            }
          }
        }
      }
    } else if (op.operationType === 'advance_order_stage') {
      const targetOrderId = p.orderId || op.entityId;
      const ord = orders.find((o) => o.id === targetOrderId || o.localId === targetOrderId);
      if (ord) {
        const appliedOps = ((ord as any).__appliedStageOps || []) as string[];
        if (!appliedOps.includes(op.operationId)) {
          const rawStage = String(p.status ?? p.stage ?? '').trim().toLowerCase();
          const normalizedStage =
            rawStage === 'not_collected' || rawStage === 'uncollected' || rawStage === 'لم يتم التحصيل'
              ? 'delivered'
              : rawStage === 'canceled' || rawStage === 'ملغي' || rawStage === 'إلغاء'
              ? 'cancelled'
              : rawStage === 'partially_collected' || rawStage === 'partial_collected' || rawStage === 'partial'
              ? 'collected'
              : (rawStage || ord.status);
          ord.status = normalizedStage as CustomerItemOrderRequest['status'];
          if (normalizedStage === 'delivered' && !ord.deliveredAt) {
            ord.deliveredAt = op.createdAt;
          }
          if (p.deliveryRepId) {
            ord.deliveryRepId = p.deliveryRepId;
            const repMatch = representatives.find((r) => r.id === p.deliveryRepId);
            if (repMatch) ord.deliveryRepName = repMatch.name;
          }
          const noteText = String(p.notes || p.deliveryNotes || '').trim();
          if (noteText) ord.deliveryNotes = noteText;
          const collected = Math.max(0, Number(p.collectedAmount || 0));
          if (collected > 0) {
            const linkedInv = ord.invoiceId
              ? invoices.find((i) => i.id === ord.invoiceId || i.localId === ord.invoiceId)
              : undefined;
            if (linkedInv) {
              const invTotal = Number(linkedInv.grandTotal || 0);
              const invPrevPaid = Number(linkedInv.paidAmount || 0);
              const invRemNow = Math.max(0, invTotal - invPrevPaid);
              const invApplied = invTotal > 0 ? Math.min(collected, invRemNow) : collected;
              linkedInv.paidAmount = invPrevPaid + invApplied;
              linkedInv.remainingAmount = Math.max(0, invTotal - linkedInv.paidAmount);
              linkedInv.paymentType = linkedInv.remainingAmount <= 0.01 ? 'cash' : 'partial';
              ord.collectedAmount = linkedInv.paidAmount;
              ord.remainingAmount = linkedInv.remainingAmount;
              ord.invoicePaidAmount = linkedInv.paidAmount;
              ord.invoiceRemainingAmount = linkedInv.remainingAmount;
            } else {
              const ordTotal = Number(ord.totalAmount ?? ord.totalEstimatedAmount ?? 0);
              const prevAdv = Number(ord.advancePaidAmount || 0);
              const remOrder = ordTotal > 0 ? Math.max(0, ordTotal - prevAdv) : 0;
              const applied = ordTotal > 0 ? Math.min(collected, remOrder) : collected;
              ord.advancePaidAmount = prevAdv + applied;
              ord.collectedAmount = ord.advancePaidAmount;
              ord.remainingAmount = ordTotal > 0 ? Math.max(0, ordTotal - ord.advancePaidAmount) : 0;
              ord.invoicePaidAmount = ord.advancePaidAmount;
              ord.invoiceRemainingAmount = ord.remainingAmount;
            }
            ord.paymentStatus =
              Number(ord.invoiceRemainingAmount ?? ord.remainingAmount ?? 0) <= 0.01
                ? 'paid'
                : Number(ord.invoicePaidAmount ?? ord.advancePaidAmount ?? 0) > 0.01
                ? 'partial'
                : 'unpaid';
            const cust = customers.find((c) => c.id === ord.customerId);
            if (cust) cust.currentBalance = Number(cust.currentBalance || 0) - collected;
            const activeOperationalCbs = cashboxes.filter(
              (c) =>
                !c.isArchived &&
                (c.status || 'active') === 'active' &&
                c.id !== 'cb-in-transit' &&
                !['in_transit', 'rep_cashbox', 'employee_cashbox'].includes(String(c.subtype || '').toLowerCase())
            );
            const cb =
              (p.cashboxId ? cashboxes.find((c) => c.id === p.cashboxId) : undefined) ||
              activeOperationalCbs.find((c) => c.isPrimary) ||
              activeOperationalCbs.find((c) => c.isDefault) ||
              activeOperationalCbs[0];
            if (cb) cb.currentBalance = Number(cb.currentBalance || 0) + collected;
          }
          ord.updatedAt = op.createdAt;
          ord.syncStatus = op.status;
          (ord as any).__appliedStageOps = [...appliedOps, op.operationId];
        }
      }
    } else if (op.operationType === 'stock_transfer_create') {
      const targetId = op.localId || op.entityId || op.operationId;
      if (!stockTransferRequests.some((r) => r.id === targetId)) {
        const srcWh = base.warehouses?.find((w) => w.id === p.sourceWarehouseId);
        const dstWh = base.warehouses?.find((w) => w.id === p.targetWarehouseId);
        stockTransferRequests.unshift({
          id: targetId,
          transferNumber: `LOC-STR-${op.operationId.slice(-5)}`,
          date: p.date || op.createdAt.slice(0, 10),
          sourceWarehouseId: p.sourceWarehouseId || '',
          sourceWarehouseName: srcWh?.name || p.sourceWarehouseName || '',
          targetWarehouseId: p.targetWarehouseId || '',
          targetWarehouseName: dstWh?.name || p.targetWarehouseName || '',
          transferType: (p.transferType || 'warehouse_transfer') as StockTransferRequest['transferType'],
          status: p.autoSubmit ? 'submitted' : 'draft',
          reason: p.reason || '',
          notes: p.notes || '',
          createdBy: op.userId,
          createdAt: op.createdAt,
          updatedAt: op.createdAt,
          items: (Array.isArray(p.items) ? p.items : []).map((it: any, idx: number) => {
            const prod = products.find((pr) => pr.id === it.productId);
            return {
              id: it.id || `${targetId}-${idx}`,
              productId: it.productId,
              productCode: prod?.code || '',
              productBarcode: prod?.barcode || '',
              productName: prod?.name || it.productName || '',
              unit: it.unit || prod?.baseUnit || 'قطعة',
              unitFactor: Number(it.unitFactor || 1),
              requestedQty: Number(it.requestedQty || 0),
              availableQtySnapshot: Number(prod?.stockPerWarehouse?.[p.sourceWarehouseId] || 0),
              notes: it.notes || '',
            };
          }),
        });
      }
    } else if (op.operationType === 'stock_transfer_execute') {
      const targetId = p.transferId || p.id || op.entityId;
      const tr = stockTransferRequests.find((r) => r.id === targetId);
      if (tr && tr.status !== 'executed') {
        const appliedOps = ((tr as any).__appliedStockTransferOps || []) as string[];
        if (!appliedOps.includes(op.operationId)) {
          for (const it of tr.items || []) {
            const prod = products.find((pr) => pr.id === it.productId);
            const qtyBase = Number(it.requestedQty || 0) * Number(it.unitFactor || 1);
            if (prod && qtyBase > 0) {
              if (tr.sourceWarehouseId) {
                const curSrc = Number(prod.stockPerWarehouse[tr.sourceWarehouseId] || 0);
                prod.stockPerWarehouse[tr.sourceWarehouseId] = allowNegativeStock
                  ? curSrc - qtyBase
                  : Math.max(0, curSrc - qtyBase);
              }
              if (tr.targetWarehouseId) {
                prod.stockPerWarehouse[tr.targetWarehouseId] =
                  Number(prod.stockPerWarehouse[tr.targetWarehouseId] || 0) + qtyBase;
              }
            }
            it.executedQty = Number(it.requestedQty || 0);
          }
          tr.status = 'executed';
          tr.executedAt = op.createdAt;
          tr.updatedAt = op.createdAt;
          (tr as any).__appliedStockTransferOps = [...appliedOps, op.operationId];
        }
      }
    }
  }

  return {
    ...base,
    productGroups,
    categories,
    productUnits,
    warehouses,
    products,
    customers,
    representatives,
    suppliers,
    cashboxes,
    invoices,
    customerItemOrders: orders,
    orderAdvancePayments: advancePayments,
    invoiceReturns: returns,
    purchaseReturnRequests,
    salesReturnRequests,
    financialTransactions,
    expenseIncomes,
    stockMovements,
    repTransfers,
    repItemTransfers,
    repCustodyOperations,
    stockTransferRequests,
  };
}

export const DataProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentUser, isAuthenticated, handleServerAuthRevoked, refreshAuthContext } = useAuth();
  const [data, setData] = useState<DatabaseState>(() => getEmptyClientDatabaseState());
  const [networkStatus, setNetworkStatus] = useState<NetworkSyncStatus>('connected');
  const [lastSyncTime, setLastSyncTime] = useState<string>(formatLocaleTime(new Date()));
  const [lastServerSyncAt, setLastServerSyncAt] = useState<string | null>(null);
  const [syncQueue, setSyncQueue] = useState<SyncQueueItem[]>([]);
  const [syncConflicts, setSyncConflicts] = useState<SyncConflictRecord[]>([]);
  const [syncDispatchBatches, setSyncDispatchBatches] = useState<SyncDispatchBatch[]>([]);
  const [dispatchRecipients, setDispatchRecipients] = useState<DispatchRecipientOption[]>([]);
  const [isServerReachable, setIsServerReachable] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true
  );
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [isInitialLoaded, setIsInitialLoaded] = useState<boolean>(false);
  const [isUsingOfflineCache, setIsUsingOfflineCache] = useState<boolean>(false);
  const [lastCacheTimestamp, setLastCacheTimestamp] = useState<string | null>(null);
  const [customerStatement, setCustomerStatement] = useState<CustomerStatementResponse | null>(null);
  const [mobileNotifications, setMobileNotifications] = useState<MobileNotificationItem[]>([]);
  const [readNotificationIds, setReadNotificationIds] = useState<string[]>([]);
  const [serverSyncState, setServerSyncState] = useState<ServerUserSyncState>(() => ({ ...EMPTY_USER_SYNC_STATE }));
  const [lastSendSummary, setLastSendSummary] = useState<SyncRefreshSummary | null>(null);
  const [lastReceiveSummary, setLastReceiveSummary] = useState<SyncRefreshSummary | null>(null);
  const [sendReceiveHistory, setSendReceiveHistory] = useState<SendReceiveHistoryEntry[]>([]);
  const [sendProgressPercent, setSendProgressPercent] = useState<number>(0);
  const [sendProgressStage, setSendProgressStage] = useState<string>('');

  useEffect(() => {
    setActiveGlobalPrintSettings(data.settings);
    const tpl = data.settings?.extraSettings?.invoiceTemplate;
    setActivePrintTemplateConfig({
      showLogo: tpl?.showLogo,
      showCompanyName: tpl?.showCompanyName,
      showCompanyAddress: tpl?.showCompanyAddress,
      showCompanyPhones: tpl?.showCompanyPhones,
      footerText: tpl?.footerText || data.settings?.invoiceNotes,
      repPhoneConfig: tpl?.repPhoneConfig,
      customPrintFields: tpl?.customPrintFields,
    });
  }, [data.settings]);
  const [receiveProgressPercent, setReceiveProgressPercent] = useState<number>(0);
  const [receiveProgressStage, setReceiveProgressStage] = useState<string>('');
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [lastRefreshError, setLastRefreshError] = useState<string | null>(null);
  const [isCloudSyncing, setIsCloudSyncing] = useState<boolean>(false);
  const [lastCloudSyncResult, setLastCloudSyncResult] = useState<CloudSyncResult | null>(null);
  const [hasServerUpdatesAvailable, setHasServerUpdatesAvailable] = useState<boolean>(false);
  const [isAutoSyncing, setIsAutoSyncing] = useState<boolean>(false);
  const [lastAutoSyncError, setLastAutoSyncError] = useState<string | null>(null);
  const [lastSuccessfulSyncAt, setLastSuccessfulSyncAt] = useState<string | null>(null);
  const lastAutoSyncSuccessMsRef = useRef<number>(0);
  const autoSyncAuthStoppedRef = useRef<boolean>(false);
  const [publishedStorefront, setPublishedStorefront] = useState<StorefrontConfig>(DEFAULT_STOREFRONT_CONFIG);
  const [storefrontDraft, setStorefrontDraft] = useState<StorefrontConfig | null>(null);
  const [storefrontPublishedAdmin, setStorefrontPublishedAdmin] = useState<StorefrontConfig | null>(null);
  const [publishedMarketing, setPublishedMarketing] = useState<MarketingCatalogSnapshot>(DEFAULT_MARKETING_CATALOG);
  const [marketingAdmin, setMarketingAdmin] = useState<MarketingAdminSnapshot | null>(null);
  const [customerFavorites, setCustomerFavorites] = useState<string[]>([]);
  const [stockAvailabilityRequests, setStockAvailabilityRequests] = useState<StockAvailabilityRequest[]>([]);
  const [availabilityProductSummaries, setAvailabilityProductSummaries] = useState<StockAvailabilityProductSummary[]>([]);
  const [availabilityRequestsOpenCount, setAvailabilityRequestsOpenCount] = useState<number>(0);
  const [adminNotifications, setAdminNotifications] = useState<AdminNotificationItem[]>([]);
  const [adminNotificationsUnreadCount, setAdminNotificationsUnreadCount] = useState<number>(0);

  const hydratedUserRef = useRef<string | null>(null);
  const stockAvailabilityRequestsRef = useRef<StockAvailabilityRequest[]>([]);
  stockAvailabilityRequestsRef.current = stockAvailabilityRequests;
  const customerStatementRef = useRef<CustomerStatementResponse | null>(null);
  customerStatementRef.current = customerStatement;
  const adminNotificationsRef = useRef<AdminNotificationItem[]>([]);
  adminNotificationsRef.current = adminNotifications;
  const customerFavoritesRef = useRef<string[]>([]);
  customerFavoritesRef.current = customerFavorites;
  const baselineDbStateRef = useRef<DatabaseState | null>(null);
  const snapshotMetaRef = useRef<{
    installationId?: string;
    serverTime?: string;
    customerProfile?: any;
    representativeProfile?: any;
    mobileConfig?: any;
    publishedStorefront?: any;
    publishedMarketing?: any;
    customerFavorites?: string[];
  }>({});
  const isDbUnavailableRef = useRef<boolean>(false);
  const isServerReachableRef = useRef<boolean>(isServerReachable);
  isServerReachableRef.current = isServerReachable;
  const isSyncingRef = useRef<boolean>(false);

  const isCurrentlyOffline = useCallback((): boolean => {
    if (isDbUnavailableRef.current) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    if (typeof window !== 'undefined' && Boolean((window as any).awladDesktop?.offlineMode)) return true;
    if (!isServerReachableRef.current) return true;
    return false;
  }, []);
  const startupAutoSyncUserRef = useRef<string | null>(null);
  const technicalSyncPromiseRef = useRef<Promise<{
    ok: boolean;
    syncedCount: number;
    failedCount: number;
    conflictCount: number;
    error?: string;
  }> | null>(null);
  const refreshPromiseRef = useRef<Promise<{ ok: boolean; error?: string }> | null>(null);
  const cloudSyncPromiseRef = useRef<Promise<CloudSyncResult> | null>(null);
  const loadRoleScopedDataRef = useRef<(() => Promise<void>) | null>(null);
  const flushCustomerAvailabilityRequestsRef = useRef<
    ((options?: { ignoreBackoff?: boolean }) => Promise<void>) | null
  >(null);

  // Full manual control mode: mandatory countdown & background auto-sync are permanently disabled
  const mandatorySendEnabled = false;
  const mandatorySendIntervalMinutes = 0;
  const mandatorySendRemainingSeconds = 0;
  const isMandatorySending = false;
  const isMandatorySendPendingRetry = false;
  const resetMandatoryCountdown = useCallback(() => 0, []);

  const refreshSyncStatsFromLocal = useCallback(async () => {
    if (!currentUser?.id) {
      setLastSendSummary(null);
      setLastReceiveSummary(null);
      setSendReceiveHistory([]);
      setServerSyncState({ ...EMPTY_USER_SYNC_STATE });
      return;
    }
    const [stats, storedSyncState, history] = await Promise.all([
      getSyncRefreshStats(currentUser.id).catch(() => ({
        lastSendSummary: null,
        lastReceiveSummary: null,
      })),
      getStoredUserSyncState(currentUser.id).catch(() => ({ ...EMPTY_USER_SYNC_STATE })),
      getSendReceiveHistory(currentUser.id).catch(() => [] as SendReceiveHistoryEntry[]),
    ]);
    setLastSendSummary(stats.lastSendSummary);
    setLastReceiveSummary(stats.lastReceiveSummary);
    setSendReceiveHistory(history);
    setServerSyncState(storedSyncState);
  }, [currentUser?.id]);

  useEffect(() => {
    refreshSyncStatsFromLocal();
  }, [refreshSyncStatsFromLocal]);

  useEffect(() => {
    const unsubDb = subscribeServerDbStatus((available, message) => {
      if (!available) {
        isDbUnavailableRef.current = true;
        setIsServerReachable(true);
        setNetworkStatus('error');
        setLastError(
          message
            ? tr(message)
            : tr(
                'قاعدة البيانات المركزية (PostgreSQL) غير متاحة مؤقتًا. تم إيقاف العمليات لحماية البيانات ومنع انقسامها.',
                'Central PostgreSQL database is temporarily unavailable. Operations are paused to protect data integrity.'
              )
        );
      } else if (isDbUnavailableRef.current) {
        isDbUnavailableRef.current = false;
        setLastError(null);
        setNetworkStatus((prev) => (prev === 'error' ? 'connected' : prev));
      }
    });
    const unsubReach = subscribeServerReachability((reachable) => {
      isServerReachableRef.current = reachable;
      setIsServerReachable((prev) => (prev === reachable ? prev : reachable));
      if (!reachable && !isDbUnavailableRef.current) {
        setNetworkStatus('disconnected');
      }
    });
    return () => {
      unsubDb();
      unsubReach();
    };
  }, []);

  const refreshQueueAndConflictsFromLocal = useCallback(async (uid?: string) => {
    const targetUid = uid || currentUser?.id;
    if (!targetUid) {
      setSyncQueue([]);
      setSyncConflicts([]);
      return;
    }
    const [q, cf] = await Promise.all([
      localDb.listSyncQueue(targetUid),
      localDb.listConflicts(targetUid),
    ]);
    setSyncQueue(q);
    setSyncConflicts(cf);
    if (baselineDbStateRef.current) {
      setData((prev) => ({
        ...overlayPendingQueueOnState(baselineDbStateRef.current!, q),
        migrationLogs: prev.migrationLogs || [],
      }));
    }
  }, [currentUser?.id]);

  function mergeRecordsById<T extends { id?: string; version?: number; updatedAt?: string }>(
    existingList: T[] | undefined,
    incomingList: T[] | undefined
  ): T[] {
    const existing = Array.isArray(existingList) ? existingList : [];
    const incoming = Array.isArray(incomingList) ? incomingList : [];
    if (incoming.length === 0) return existing;
    const incomingById = new Map<string, T>();
    const newItems: T[] = [];
    for (const item of incoming) {
      if (item && item.id) {
        const id = String(item.id);
        const prevInBatch = incomingById.get(id);
        if (!prevInBatch || !isIncomingRecordStale(prevInBatch, item)) {
          incomingById.set(id, item);
        }
      }
    }
    const seen = new Set<string>();
    const updatedExisting = existing.map((item) => {
      const id = item && item.id ? String(item.id) : '';
      if (id && incomingById.has(id)) {
        seen.add(id);
        const candidate = incomingById.get(id)!;
        // Conflict safety: never overwrite a newer local record with an older incoming delta record
        return isIncomingRecordStale(item, candidate) ? item : candidate;
      }
      return item;
    });
    for (const item of incoming) {
      const id = item && item.id ? String(item.id) : '';
      if (!id) {
        newItems.push(item);
      } else if (!seen.has(id)) {
        seen.add(id);
        newItems.push(incomingById.get(id) || item);
      }
    }
    return [...newItems, ...updatedExisting];
  }

  const applyServerPullPayload = useCallback(
    async (pullData: any, activeUser: User) => {
      if (!pullData || !activeUser?.id) return;
      setHasServerUpdatesAvailable(false);

      const empty = getEmptyClientDatabaseState();
      const existingBase = baselineDbStateRef.current;
      const isDelta = Boolean(pullData.delta === true && existingBase);
      const currentQueue = await localDb.listSyncQueue(activeUser.id);
      const pendingCashboxIds = collectPendingProtectedEntityIds(currentQueue, CASHBOX_DIRECT_EDIT_OPS);
      const pendingWarehouseIds = collectPendingProtectedEntityIds(currentQueue, WAREHOUSE_DIRECT_EDIT_OPS);
      const pendingRepIds = collectPendingProtectedEntityIds(currentQueue, REPRESENTATIVE_DIRECT_EDIT_OPS);
      let nextStateBase: DatabaseState;
      let nextStmt: CustomerStatementResponse | null = null;

      if (pullData.scope === 'customer') {
        nextStateBase = {
          ...(isDelta ? existingBase! : empty),
          customers: pullData.customerProfile
            ? [pullData.customerProfile]
            : isDelta
            ? existingBase!.customers
            : [],
          products: isDelta
            ? mergeRecordsById(existingBase!.products, pullData.products)
            : pullData.products || [],
          productGroups: pullData.productGroups || (isDelta ? existingBase!.productGroups : []),
          categories: pullData.categories || (isDelta ? existingBase!.categories : []),
          productUnits: pullData.productUnits || (isDelta ? existingBase!.productUnits : []),
          customerItemOrders: isDelta
            ? mergeRecordsById(existingBase!.customerItemOrders, pullData.customerItemOrders)
            : pullData.customerItemOrders || [],
          orderAdvancePayments: isDelta
            ? mergeRecordsById(existingBase!.orderAdvancePayments, pullData.orderAdvancePayments)
            : pullData.orderAdvancePayments || [],
          invoices: isDelta
            ? mergeRecordsById(existingBase!.invoices, pullData.invoices)
            : pullData.invoices || [],
          invoiceReturns: isDelta
            ? mergeRecordsById(existingBase!.invoiceReturns, pullData.invoiceReturns)
            : pullData.invoiceReturns || [],
          syncConflicts: isDelta
            ? mergeRecordsById(existingBase!.syncConflicts, pullData.syncConflicts)
            : pullData.syncConflicts || [],
          settings: mergeSettingsPreservingLocal(
            isDelta ? existingBase!.settings : empty.settings,
            pullData.settings,
            currentQueue,
            empty.settings
          ),
        };
        nextStmt = pullData.statement
          ? {
              ...pullData.statement,
              customer: pullData.statement.customer || pullData.customerProfile || null,
              allowPriceView: pullData.statement.allowPriceView,
              summary: pullData.statement.summary,
              entries: pullData.statement.entries || [],
            }
          : isDelta
          ? customerStatementRef.current
          : null;
      } else {
        const localProfiles = getStoredConnectionProfiles();
        const serverConnConfig = pullData.settings?.extraSettings?.connectionConfig;
        const mergedProfiles: ConnectionProfilesConfig = serverConnConfig
          ? {
              ...getDefaultConnectionProfiles(),
              ...localProfiles,
              ...serverConnConfig,
              localNetwork: {
                ...getDefaultConnectionProfiles().localNetwork,
                ...localProfiles.localNetwork,
                ...(serverConnConfig.localNetwork || {}),
              },
              freeRemote: { ...localProfiles.freeRemote, ...(serverConnConfig.freeRemote || {}) },
              proRemote: { ...localProfiles.proRemote, ...(serverConnConfig.proRemote || {}) },
              cloudVps: { ...localProfiles.cloudVps, ...(serverConnConfig.cloudVps || {}) },
            }
          : localProfiles;

        if (serverConnConfig) {
          saveStoredConnectionProfiles(mergedProfiles);
        }

        const deviceBaseUrl = getConfiguredApiBaseUrl();
        const activeMode: ConnectionMode = deviceBaseUrl
          ? detectModeFromUrl(deviceBaseUrl, mergedProfiles)
          : mergedProfiles.activeMode;

        const hydratedServerSettings: ServerConnectionSettings = {
          ...empty.serverSettings!,
          serverIp: mergedProfiles.localNetwork.ip || '192.168.1.100',
          hostname: mergedProfiles.localNetwork.hostname || 'tejarty-store-server',
          port: Number(mergedProfiles.localNetwork.port || 3000) || 3000,
          apiBaseUrl: deviceBaseUrl || resolveModeEndpointUrl(activeMode, mergedProfiles),
          connectionType: activeMode,
          activeMode,
          profiles: mergedProfiles,
          serverStatus: 'online',
          databaseStatus: 'connected',
          syncStatus: 'connected',
        };

        if (isDelta && existingBase) {
          nextStateBase = {
            ...existingBase,
            ...pullData,
            cashboxes: mergeRecordsPreservingLocal(existingBase.cashboxes, pullData.cashboxes, {
              protectedIds: pendingCashboxIds,
              preserveMissing: true,
            }),
            warehouses: mergeRecordsPreservingLocal(existingBase.warehouses, pullData.warehouses, {
              protectedIds: pendingWarehouseIds,
              preserveMissing: true,
            }),
            representatives: mergeRecordsPreservingLocal(existingBase.representatives, pullData.representatives, {
              protectedIds: pendingRepIds,
              preserveMissing: true,
            }),
            settings: mergeSettingsPreservingLocal(
              existingBase.settings,
              pullData.settings,
              currentQueue,
              empty.settings
            ),
            products: mergeRecordsById(existingBase.products, pullData.products),
            customers: mergeRecordsById(existingBase.customers, pullData.customers),
            suppliers: mergeRecordsById(existingBase.suppliers, pullData.suppliers),
            invoices: mergeRecordsById(existingBase.invoices, pullData.invoices),
            invoiceReturns: mergeRecordsById(existingBase.invoiceReturns, pullData.invoiceReturns),
            customerItemOrders: mergeRecordsById(existingBase.customerItemOrders, pullData.customerItemOrders),
            orderAdvancePayments: mergeRecordsById(existingBase.orderAdvancePayments, pullData.orderAdvancePayments),
            financialTransactions: mergeRecordsById(existingBase.financialTransactions, pullData.financialTransactions),
            expenseIncomes: mergeRecordsById(existingBase.expenseIncomes, pullData.expenseIncomes),
            stockMovements: mergeRecordsById(existingBase.stockMovements, pullData.stockMovements),
            stockTransferRequests: mergeRecordsById(existingBase.stockTransferRequests, pullData.stockTransferRequests),
            repTransfers: mergeRecordsById(existingBase.repTransfers, pullData.repTransfers),
            repItemTransfers: mergeRecordsById(existingBase.repItemTransfers, pullData.repItemTransfers),
            repCustodyOperations: mergeRecordsById(existingBase.repCustodyOperations, pullData.repCustodyOperations),
            repCustodyReturnRequests: mergeRecordsById(existingBase.repCustodyReturnRequests, pullData.repCustodyReturnRequests),
            purchaseReturnRequests: mergeRecordsById(existingBase.purchaseReturnRequests, pullData.purchaseReturnRequests),
            salesReturnRequests: mergeRecordsById(existingBase.salesReturnRequests, pullData.salesReturnRequests),
            syncConflicts: mergeRecordsById(existingBase.syncConflicts, pullData.syncConflicts),
            productGroups: pullData.productGroups || existingBase.productGroups || [],
            productUnits: pullData.productUnits || existingBase.productUnits || [],
            purchaseReceivers: pullData.purchaseReceivers || existingBase.purchaseReceivers || [],
            identities: pullData.identities || existingBase.identities || [],
            identityRoles: pullData.identityRoles || existingBase.identityRoles || [],
            identityConflicts: pullData.identityConflicts || existingBase.identityConflicts || [],
            serverSettings: hydratedServerSettings,
          };
        } else {
          nextStateBase = {
            ...empty,
            ...pullData,
            cashboxes: mergeRecordsPreservingLocal(existingBase?.cashboxes, pullData.cashboxes, {
              protectedIds: pendingCashboxIds,
              preserveMissing: false,
            }),
            warehouses: mergeRecordsPreservingLocal(existingBase?.warehouses, pullData.warehouses, {
              protectedIds: pendingWarehouseIds,
              preserveMissing: false,
            }),
            representatives: mergeRecordsPreservingLocal(existingBase?.representatives, pullData.representatives, {
              protectedIds: pendingRepIds,
              preserveMissing: false,
            }),
            settings: mergeSettingsPreservingLocal(
              existingBase?.settings,
              pullData.settings,
              currentQueue,
              empty.settings
            ),
            productGroups: pullData.productGroups || [],
            productUnits: pullData.productUnits || [],
            repCustodyOperations: pullData.repCustodyOperations || [],
            repCustodyReturnRequests: pullData.repCustodyReturnRequests || [],
            purchaseReceivers: pullData.purchaseReceivers || [],
            purchaseReturnRequests: pullData.purchaseReturnRequests || [],
            salesReturnRequests: pullData.salesReturnRequests || [],
            identities: pullData.identities || [],
            identityRoles: pullData.identityRoles || [],
            identityConflicts: pullData.identityConflicts || [],
            serverSettings: hydratedServerSettings,
          };
        }
      }

      baselineDbStateRef.current = nextStateBase;
      const effectiveState = overlayPendingQueueOnState(nextStateBase, currentQueue);

      setData((prev) => ({
        ...effectiveState,
        migrationLogs: pullData.migrationLogs || prev.migrationLogs || [],
      }));
      const nextStorefront: StorefrontConfig =
        pullData.publishedStorefront ||
        pullData.settings?.extraSettings?.storefrontPublished ||
        DEFAULT_STOREFRONT_CONFIG;
      setPublishedStorefront(nextStorefront);

      const nextMarketing: MarketingCatalogSnapshot =
        pullData.publishedMarketing && !pullData.publishedMarketing.notModified
          ? pullData.publishedMarketing
          : snapshotMetaRef.current.publishedMarketing || DEFAULT_MARKETING_CATALOG;
      setPublishedMarketing(nextMarketing);

      const incomingAvailReqs: StockAvailabilityRequest[] = Array.isArray(pullData.stockAvailabilityRequests)
        ? pullData.stockAvailabilityRequests
        : [];
      const baseAvailReqs = isDelta
        ? mergeRecordsById(stockAvailabilityRequestsRef.current, incomingAvailReqs)
        : incomingAvailReqs;
      const mergedAvailReqs = mergeAvailabilityRequestsWithQueue(
        baseAvailReqs,
        currentQueue,
        nextStateBase.products || [],
        activeUser
      );
      setStockAvailabilityRequests(mergedAvailReqs);
      if (Array.isArray(pullData.availabilityProductSummaries)) {
        setAvailabilityProductSummaries(pullData.availabilityProductSummaries);
      }
      const openAvailCount =
        typeof pullData.availabilityRequestsOpenCount === 'number'
          ? pullData.availabilityRequestsOpenCount
          : mergedAvailReqs.filter((r) => ['new', 'waiting_restock', 'back_in_stock', 'reviewed'].includes(r.status)).length;
      setAvailabilityRequestsOpenCount(openAvailCount);

      const nextAdminNotifs: AdminNotificationItem[] = Array.isArray(pullData.adminNotifications)
        ? pullData.adminNotifications
        : isDelta
        ? adminNotificationsRef.current
        : [];
      setAdminNotifications(nextAdminNotifs);
      setAdminNotificationsUnreadCount(
        typeof pullData.adminNotificationsUnreadCount === 'number'
          ? pullData.adminNotificationsUnreadCount
          : nextAdminNotifs.filter((n) => !n.isRead).length
      );

      const favFromQueue = [...currentQueue]
        .reverse()
        .find((q) => q.status !== 'synced' && q.operationType === 'update_customer_favorites' && Array.isArray(q.payload?.favoriteProductIds));
      const nextFavorites: string[] = favFromQueue
        ? favFromQueue.payload.favoriteProductIds.map(String)
        : Array.isArray(pullData.customerFavorites)
        ? pullData.customerFavorites.map(String)
        : Array.isArray(pullData.customerProfile?.favoriteProductIds)
        ? pullData.customerProfile.favoriteProductIds.map(String)
        : isDelta
        ? customerFavoritesRef.current
        : [];
      setCustomerFavorites(nextFavorites);

      if (pullData.settings?.extraSettings?.storefrontDraft) {
        setStorefrontDraft(pullData.settings.extraSettings.storefrontDraft);
      }
      if (pullData.settings?.extraSettings?.storefrontPublished) {
        setStorefrontPublishedAdmin(pullData.settings.extraSettings.storefrontPublished);
      }

      setCustomerStatement(nextStmt);
      setSyncQueue(currentQueue);
      const nextConflicts = Array.isArray(nextStateBase.syncConflicts) ? nextStateBase.syncConflicts : [];
      setSyncConflicts(nextConflicts);
      await localDb.saveConflicts(activeUser.id, nextConflicts).catch(() => {});
      if (Array.isArray(pullData.dispatchRecipients)) {
        setDispatchRecipients(pullData.dispatchRecipients);
      }
      const serverBatches: SyncDispatchBatch[] = Array.isArray(pullData.syncDispatchBatches)
        ? pullData.syncDispatchBatches
        : [];
      const localBatches = await localDb.listDispatchBatches(activeUser.id);
      const mergedBatches: SyncDispatchBatch[] = [...serverBatches];
      for (const lb of localBatches) {
        const matched = mergedBatches.some(
          (sb) => sb.id === lb.id || (lb.clientBatchUuid && sb.clientBatchUuid === lb.clientBatchUuid)
        );
        if (!matched && (lb.isLocalOnly || lb.sendStatus === 'فشل الإرسال' || lb.sendStatus === 'جاري الإرسال')) {
          mergedBatches.unshift(lb);
        }
      }
      await localDb.saveDispatchBatches(activeUser.id, mergedBatches);
      setSyncDispatchBatches(mergedBatches);
      if (pullData.syncState) {
        const nextSyncState = { ...EMPTY_USER_SYNC_STATE, ...pullData.syncState };
        setServerSyncState(nextSyncState);
        await saveStoredUserSyncState(activeUser.id, nextSyncState).catch(() => {});
      }
      setIsUsingOfflineCache(false);
      setLastCacheTimestamp(null);
      const nowServerTime = pullData.serverTime || new Date().toISOString();
      setLastServerSyncAt(nowServerTime);
      setLastSuccessfulSyncAt(nowServerTime);
      lastAutoSyncSuccessMsRef.current = Date.now();
      setLastAutoSyncError(null);
      setLastSyncTime(formatLocaleTime(new Date()));
      await localDb.setMeta(`last_delta_sync_at:${activeUser.id}`, nowServerTime).catch(() => {});

      // Persist clean server baseline into multi-platform LocalDB (SQLite + Electron AES Vault / Capacitor Filesystem)
      const currentInstallationId = getStoredInstallationId();
      snapshotMetaRef.current = {
        installationId: currentInstallationId || undefined,
        serverTime: nowServerTime,
        customerProfile: pullData.customerProfile || null,
        representativeProfile: pullData.representativeProfile || null,
        mobileConfig: pullData.mobileConfig,
        publishedStorefront: nextStorefront,
        publishedMarketing: nextMarketing,
        customerFavorites: nextFavorites,
      };
      await localDb.saveSnapshot({
        userId: activeUser.id,
        scope: pullData.scope || 'staff',
        serverOrigin: normalizeServerOrigin(getConfiguredApiBaseUrl()),
        installationId: currentInstallationId || undefined,
        cachedAt: new Date().toISOString(),
        serverTime: nowServerTime,
        user: pullData.user || activeUser,
        customerProfile: pullData.customerProfile || null,
        representativeProfile: pullData.representativeProfile || null,
        mobileConfig: pullData.mobileConfig,
        data: {
          dbState: nextStateBase,
          customerStatement: nextStmt,
          publishedStorefront: nextStorefront,
          publishedMarketing: nextMarketing,
          customerFavorites: nextFavorites,
          stockAvailabilityRequests: mergedAvailReqs,
          adminNotifications: nextAdminNotifs,
        },
      });

      // Keep local auth permissions & active status synced with central DB
      if (pullData.user) {
        if (pullData.user.isActive === false) {
          await handleServerAuthRevoked(tr('تم إيقاف الحساب من الإدارة مركزيًا.', 'Account suspended centrally by administration.'));
          return;
        }
        await refreshCachedUserAuthorization({
          serverUrl: getConfiguredApiBaseUrl(),
          installationId: currentInstallationId,
          user: pullData.user,
          customerProfile: pullData.customerProfile || null,
          representativeProfile: pullData.representativeProfile || null,
        }).catch(() => {});
      }
    },
    [handleServerAuthRevoked]
  );

  // Read-only initial/CRUD & Pull-to-Refresh screen data loader
  // Strictly NEVER invokes Send/Receive-Confirm or executes financial/custody transfers.
  // Deduplicated with single-flight promise lock so rapid pulls never overlap.
  const refreshScreenData = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    if (!isAuthenticated || !currentUser) {
      setIsInitialLoaded(true);
      return { ok: true };
    }
    if (refreshPromiseRef.current) {
      return refreshPromiseRef.current;
    }

    const job = (async (): Promise<{ ok: boolean; error?: string }> => {
      setIsRefreshing(true);
      try {
        if (currentUser.role === 'customer') {
          const outcome = await runSyncCycle({ userId: currentUser.id, forceAll: false, mode: 'receive_only', silent: true });
          await refreshQueueAndConflictsFromLocal(currentUser.id);
          if (outcome.authRevoked) {
            await handleServerAuthRevoked(outcome.revokeReason);
            return { ok: false, error: outcome.revokeReason };
          }
          setIsServerReachable(outcome.serverReachable);
          if (outcome.serverReachable && outcome.ok && outcome.pullData) {
            await applyServerPullPayload(outcome.pullData, currentUser);
            setNetworkStatus(outcome.conflictCount > 0 || outcome.failedCount > 0 ? 'pending' : 'connected');
            setLastError(null);
            setLastRefreshError(null);
            return { ok: true };
          }
          const errMsg = outcome.error
            ? tr(outcome.error)
            : tr('تعذر تحديث بيانات الشاشة — بقيت بياناتك المحلية محفوظة', 'Could not refresh screen data — your local data remains saved');
          if (!outcome.serverReachable) {
            setNetworkStatus('disconnected');
          } else if (isDbUnavailableRef.current) {
            setNetworkStatus('error');
            setLastError(errMsg);
          } else {
            const q = await localDb.listSyncQueue(currentUser.id);
            const hasPending = q.some((item) => item.status !== 'synced');
            setNetworkStatus(hasPending ? 'pending' : 'connected');
          }
          setLastRefreshError(errMsg);
          return { ok: false, error: errMsg };
        }

        const bootRes = await apiRequest<{ ok: boolean; data: any }>('/api/admin/bootstrap');
        if (bootRes?.data) {
          const payload = {
            scope: currentUser.role === 'representative' ? 'representative' : 'staff',
            serverTime: new Date().toISOString(),
            user: currentUser,
            ...bootRes.data,
          };
          await applyServerPullPayload(payload, currentUser);
          setIsServerReachable(true);
          const q = await localDb.listSyncQueue(currentUser.id);
          const hasPending = q.some((item) => item.status !== 'synced');
          setNetworkStatus(hasPending ? 'pending' : 'connected');
          setLastError(null);
          setLastRefreshError(null);
          return { ok: true };
        }
        return { ok: true };
      } catch (err: any) {
        const code = String(err?.code || '');
        if (err?.status === 401 || code === 'SESSION_REVOKED' || code === 'INVALID_TOKEN' || code === 'DEVICE_REVOKED') {
          await handleServerAuthRevoked(err?.message);
          return { ok: false, error: err?.message };
        }
        const networkDown = isNetworkFailure(err);
        const errMsg = err?.message
          ? tr(err.message)
          : tr('تعذر تحديث البيانات حالياً — يرجى إعادة المحاولة', 'Could not refresh data right now — please retry');
        setIsServerReachable(!networkDown);
        const isDbErr = err?.status === 503 || code === 'DATABASE_UNAVAILABLE' || isDbUnavailableRef.current;
        if (networkDown) {
          setNetworkStatus('disconnected');
        } else if (isDbErr) {
          setNetworkStatus('error');
          setLastError(errMsg);
        } else {
          // Do not hijack Send/Receive status with "تعذر المزامنة والإرسال والاستلام" on background screen read errors
          const q = await localDb.listSyncQueue(currentUser.id).catch(() => []);
          const hasPending = q.some((item) => item.status !== 'synced');
          setNetworkStatus(hasPending ? 'pending' : 'connected');
        }
        setLastRefreshError(errMsg);
        return { ok: false, error: errMsg };
      } finally {
        setIsRefreshing(false);
        setIsInitialLoaded(true);
        refreshPromiseRef.current = null;
      }
    })();

    refreshPromiseRef.current = job;
    return job;
  }, [isAuthenticated, currentUser, applyServerPullPayload, refreshQueueAndConflictsFromLocal, handleServerAuthRevoked]);

  const loadRoleScopedData = useCallback(async () => {
    await refreshScreenData();
  }, [refreshScreenData]);

  loadRoleScopedDataRef.current = loadRoleScopedData;

  // Instant Offline-First Hydration from LocalDB whenever user logs in or refreshes.
  // Strictly NEVER triggers automatic Send/Receive syncs on login, open, or page refresh.
  useEffect(() => {
    let cancelled = false;
    const hydrateFromLocalDb = async () => {
      if (!isAuthenticated || !currentUser) {
        if (hydratedUserRef.current === '__unauthenticated__') {
          return;
        }
        hydratedUserRef.current = '__unauthenticated__';
        baselineDbStateRef.current = null;
        snapshotMetaRef.current = {};
        setData(getEmptyClientDatabaseState());
        setCustomerStatement(null);
        setPublishedStorefront(DEFAULT_STOREFRONT_CONFIG);
        setStorefrontDraft(null);
        setStorefrontPublishedAdmin(null);
        setPublishedMarketing(DEFAULT_MARKETING_CATALOG);
        setMarketingAdmin(null);
        setCustomerFavorites([]);
        setStockAvailabilityRequests([]);
        setAvailabilityProductSummaries([]);
        setAvailabilityRequestsOpenCount(0);
        setAdminNotifications([]);
        setAdminNotificationsUnreadCount(0);
        setMobileNotifications([]);
        setSyncQueue([]);
        setSyncConflicts([]);
        setSyncDispatchBatches([]);
        setDispatchRecipients([]);
        setServerSyncState({ ...EMPTY_USER_SYNC_STATE });
        setLastCloudSyncResult(null);
        setLastRefreshError(null);
        setLastServerSyncAt(null);
        setLastSuccessfulSyncAt(null);
        setLastAutoSyncError(null);
        setIsAutoSyncing(false);
        lastAutoSyncSuccessMsRef.current = 0;
        autoSyncAuthStoppedRef.current = false;
        setIsUsingOfflineCache(false);
        setLastCacheTimestamp(null);
        setHasServerUpdatesAvailable(false);
        setIsInitialLoaded(true);
        return;
      }

      if (hydratedUserRef.current === currentUser.id) return;
      hydratedUserRef.current = currentUser.id;

      const [snap, queue, conflicts, dispatchBatches, lastSyncMeta, storedSyncState, history] = await Promise.all([
        localDb.getSnapshot(currentUser.id),
        localDb.listSyncQueue(currentUser.id),
        localDb.listConflicts(currentUser.id),
        localDb.listDispatchBatches(currentUser.id),
        localDb.getMeta<string>(`last_sync_at:${currentUser.id}`),
        getStoredUserSyncState(currentUser.id),
        getSendReceiveHistory(currentUser.id),
      ]);
      if (cancelled) return;

      setSyncQueue(queue);
      setSyncConflicts(conflicts);
      setSyncDispatchBatches(dispatchBatches);
      setLastServerSyncAt(lastSyncMeta || null);
      setServerSyncState(storedSyncState);
      setSendReceiveHistory(history);

      const expectedOrigin = normalizeServerOrigin(getConfiguredApiBaseUrl());
      const expectedInstallationId = getStoredInstallationId();
      const snapshotMatchesServer =
        snap?.data?.dbState &&
        (!snap.serverOrigin || snap.serverOrigin === expectedOrigin) &&
        (!expectedInstallationId || !snap.installationId || snap.installationId === expectedInstallationId);

      if (snapshotMatchesServer && snap?.data?.dbState) {
        baselineDbStateRef.current = snap.data.dbState;
        snapshotMetaRef.current = {
          installationId: snap.installationId || expectedInstallationId || undefined,
          serverTime: snap.serverTime,
          customerProfile: snap.customerProfile ?? null,
          representativeProfile: snap.representativeProfile ?? null,
          mobileConfig: snap.mobileConfig,
          publishedStorefront: snap.data.publishedStorefront,
          publishedMarketing: snap.data.publishedMarketing,
          customerFavorites: snap.data.customerFavorites,
        };
        const effective = overlayPendingQueueOnState(snap.data.dbState, queue);
        setData(effective);
        if (Array.isArray(snap.data.dbState.dispatchRecipients)) {
          setDispatchRecipients(snap.data.dbState.dispatchRecipients);
        }
        if ((!dispatchBatches || dispatchBatches.length === 0) && Array.isArray(snap.data.dbState.syncDispatchBatches)) {
          setSyncDispatchBatches(snap.data.dbState.syncDispatchBatches);
        }
        if (snap.data.customerStatement) {
          setCustomerStatement(snap.data.customerStatement);
        }
        if (snap.data.publishedStorefront) {
          setPublishedStorefront(snap.data.publishedStorefront);
        } else if (snap.data.dbState.settings?.extraSettings?.storefrontPublished) {
          setPublishedStorefront(snap.data.dbState.settings.extraSettings.storefrontPublished);
        }
        if (snap.data.publishedMarketing) {
          setPublishedMarketing(snap.data.publishedMarketing);
        }
        if (Array.isArray(snap.data.customerFavorites)) {
          setCustomerFavorites(snap.data.customerFavorites.map(String));
        }
        const mergedSnapAvailReqs = mergeAvailabilityRequestsWithQueue(
          Array.isArray(snap.data.stockAvailabilityRequests) ? snap.data.stockAvailabilityRequests : [],
          queue,
          effective.products || [],
          currentUser
        );
        setStockAvailabilityRequests(mergedSnapAvailReqs);
        setAvailabilityRequestsOpenCount(
          mergedSnapAvailReqs.filter((r) =>
            ['new', 'waiting_restock', 'back_in_stock', 'reviewed'].includes(r.status)
          ).length
        );
        if (Array.isArray(snap.data.adminNotifications)) {
          setAdminNotifications(snap.data.adminNotifications);
          setAdminNotificationsUnreadCount(snap.data.adminNotifications.filter((n) => !n.isRead).length);
        }
        const onlineNow = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
        const hasPendingOps = queue.some((q) => q.status !== 'synced');
        const hasUnresolvedConflicts = conflicts.some((c) => c.status === 'needs_review');
        setIsServerReachable(onlineNow);
        setNetworkStatus(!onlineNow ? 'disconnected' : (hasPendingOps || hasUnresolvedConflicts) ? 'pending' : 'connected');
        setIsUsingOfflineCache(!onlineNow);
        setLastCacheTimestamp(snap.cachedAt);
        setLastSuccessfulSyncAt(snap.serverTime || lastSyncMeta || snap.cachedAt || null);
        autoSyncAuthStoppedRef.current = false;
        setIsInitialLoaded(true);
        // Cached data is displayed immediately. A fresh server snapshot is fetched only after
        // the user explicitly presses Receive in the Send & Receive workspace.
      } else {
        // A new device starts with an empty local baseline until the user explicitly receives data.
        autoSyncAuthStoppedRef.current = false;
        setIsInitialLoaded(true);
        setNetworkStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'disconnected' : 'pending');
      }
    };

    hydrateFromLocalDb();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, currentUser?.id, loadRoleScopedData]);

  // Explicit workspace refresh ONLY when invoked directly (never auto-runs Sync Send or Receive)
  const triggerSync = useCallback(
    async (_forceAll = false) => {
      await loadRoleScopedData();
    },
    [loadRoleScopedData]
  );

  const triggerManualSync = useCallback(() => triggerSync(true), [triggerSync]);

  const syncSendOnly = useCallback(async (options?: { includeHeldBatches?: boolean }) => {
    if (!isAuthenticated || !currentUser) {
      return { ok: false, count: 0, failedCount: 0, conflictCount: 0, error: tr('المستخدم غير مسجل', 'User is not logged in') };
    }
    if (isSyncingRef.current) {
      return { ok: false, count: 0, failedCount: 0, conflictCount: 0, error: tr('توجد عملية مزامنة قيد التنفيذ حالياً', 'A sync operation is already in progress') };
    }
    setNetworkStatus('synchronizing');
    isSyncingRef.current = true;
    setIsSyncing(true);
    setSendProgressPercent(10);
    setSendProgressStage(tr('جاري تجهيز العمليات للإرسال...', 'Preparing operations to send...'));
    try {
      const preQueue = await localDb.listSyncQueue(currentUser.id);
      const outcome = await runSyncCycle({
        userId: currentUser.id,
        forceAll: true,
        mode: 'send_only',
        includeHeldBatches: Boolean(options?.includeHeldBatches),
        onProgress: (p: SyncProgressUpdate) => {
          setSendProgressPercent(p.percent);
          setSendProgressStage(p.stage);
        },
      });
      if (outcome.syncedCount > 0) {
        await commitSyncedOpsToLocalSnapshot(currentUser.id, preQueue.filter((q) => q.status !== 'synced'));
      }
      await refreshQueueAndConflictsFromLocal(currentUser.id);
      await refreshSyncStatsFromLocal();
      if (outcome.authRevoked) {
        await handleServerAuthRevoked(outcome.revokeReason);
        return { ok: false, count: 0, failedCount: outcome.failedCount, conflictCount: outcome.conflictCount, error: outcome.revokeReason };
      }
      setIsServerReachable(outcome.serverReachable);
      setNetworkStatus(
        !outcome.serverReachable ? 'disconnected' : outcome.ok ? (outcome.failedCount > 0 || outcome.conflictCount > 0 ? 'pending' : 'connected') : 'error'
      );
      if (outcome.error) setLastError(outcome.error);
      else setLastError(null);
      return {
        ok: outcome.ok,
        count: outcome.syncedCount,
        failedCount: outcome.failedCount,
        conflictCount: outcome.conflictCount,
        error: outcome.error,
      };
    } catch (err: any) {
      return { ok: false, count: 0, failedCount: 0, conflictCount: 0, error: err?.message ? tr(err.message) : tr('فشل الإرسال', 'Send failed') };
    } finally {
      isSyncingRef.current = false;
      setIsSyncing(false);
      window.setTimeout(() => {
        setSendProgressPercent(0);
        setSendProgressStage('');
      }, 600);
    }
  }, [isAuthenticated, currentUser, refreshQueueAndConflictsFromLocal, refreshSyncStatsFromLocal, handleServerAuthRevoked, resetMandatoryCountdown]);

  const syncReceiveOnly = useCallback(async () => {
    if (!isAuthenticated || !currentUser) {
      return { ok: false, count: 0, error: tr('المستخدم غير مسجل', 'User is not logged in') };
    }
    if (isSyncingRef.current) {
      return { ok: false, count: 0, error: tr('توجد عملية مزامنة قيد التنفيذ حالياً', 'A sync operation is already in progress') };
    }
    setNetworkStatus('synchronizing');
    isSyncingRef.current = true;
    setIsSyncing(true);
    setReceiveProgressPercent(10);
    setReceiveProgressStage(tr('جاري الاتصال لجلب التحديثات...', 'Connecting to fetch updates...'));
    try {
      const outcome = await runSyncCycle({
        userId: currentUser.id,
        forceAll: true,
        mode: 'receive_only',
        onProgress: (p: SyncProgressUpdate) => {
          setReceiveProgressPercent(p.percent);
          setReceiveProgressStage(p.stage);
        },
      });
      await refreshQueueAndConflictsFromLocal(currentUser.id);
      await refreshSyncStatsFromLocal();
      if (outcome.authRevoked) {
        await handleServerAuthRevoked(outcome.revokeReason);
        return { ok: false, count: 0, error: outcome.revokeReason };
      }
      setIsServerReachable(outcome.serverReachable);
      if (outcome.ok && outcome.pullData) {
        await applyServerPullPayload(outcome.pullData, currentUser);
        setNetworkStatus(outcome.conflictCount > 0 || outcome.failedCount > 0 ? 'pending' : 'connected');
        setLastError(null);
        return { ok: true, count: outcome.receivedCount || 0 };
      }
      setNetworkStatus(outcome.serverReachable ? 'error' : 'disconnected');
      if (outcome.error) setLastError(outcome.error);
      return { ok: false, count: 0, error: outcome.error ? tr(outcome.error) : tr('تعذر الاستلام حالياً', 'Could not receive updates right now') };
    } catch (err: any) {
      return { ok: false, count: 0, error: err?.message ? tr(err.message) : tr('تعذر الاستلام حالياً', 'Could not receive updates right now') };
    } finally {
      isSyncingRef.current = false;
      setIsSyncing(false);
      window.setTimeout(() => {
        setReceiveProgressPercent(0);
        setReceiveProgressStage('');
      }, 600);
    }
  }, [isAuthenticated, currentUser, refreshQueueAndConflictsFromLocal, refreshSyncStatsFromLocal, handleServerAuthRevoked, applyServerPullPayload]);

  const commitSyncedOpsToLocalSnapshot = useCallback(
    async (userId: string, syncedOpsBefore: SyncQueueItem[]) => {
      if (!userId || syncedOpsBefore.length === 0) return;
      const [snap, nextQueue] = await Promise.all([
        localDb.getSnapshot(userId),
        localDb.listSyncQueue(userId),
      ]);
      const baseState = snap?.data?.dbState || baselineDbStateRef.current;
      if (!baseState) return;
      const syncedNow = syncedOpsBefore.filter((oldOp) => {
        const current = nextQueue.find((q) => q.operationId === oldOp.operationId);
        return !current || current.status === 'synced';
      });
      if (syncedNow.length === 0) return;
      const updatedBaseline = overlayPendingQueueOnState(
        baseState,
        syncedNow.map((op) => ({ ...op, status: 'synced' as const })),
        true
      );
      baselineDbStateRef.current = updatedBaseline;
      const meta = snapshotMetaRef.current;
      await localDb.saveSnapshot({
        userId,
        scope: snap?.scope || 'staff',
        serverOrigin: snap?.serverOrigin || normalizeServerOrigin(getConfiguredApiBaseUrl()),
        installationId: snap?.installationId || meta.installationId || getStoredInstallationId() || undefined,
        serverTime: snap?.serverTime || meta.serverTime,
        user: snap?.user || currentUser!,
        customerProfile: snap?.customerProfile ?? meta.customerProfile ?? null,
        representativeProfile: snap?.representativeProfile ?? meta.representativeProfile ?? null,
        mobileConfig: snap?.mobileConfig ?? meta.mobileConfig,
        cachedAt: new Date().toISOString(),
        data: {
          ...(snap?.data || {}),
          customerStatement: snap?.data?.customerStatement ?? customerStatement ?? null,
          publishedStorefront: snap?.data?.publishedStorefront ?? meta.publishedStorefront ?? publishedStorefront,
          publishedMarketing: snap?.data?.publishedMarketing ?? meta.publishedMarketing ?? publishedMarketing,
          customerFavorites: snap?.data?.customerFavorites ?? meta.customerFavorites ?? customerFavorites,
          dbState: updatedBaseline,
        },
      });
      setData((prev) => ({
        ...overlayPendingQueueOnState(updatedBaseline, nextQueue),
        migrationLogs: prev.migrationLogs || [],
      }));
    },
    [currentUser, customerStatement, publishedStorefront, publishedMarketing, customerFavorites]
  );

  const sendSyncOperations = useCallback(
    async (operationIds?: string[]) => {
      if (!isAuthenticated || !currentUser) {
        return {
          ok: false,
          sentCount: 0,
          deduplicatedCount: 0,
          failedCount: 0,
          conflictCount: 0,
          durationMs: 0,
          sentAt: null,
          summary: {},
          syncState: null,
          error: tr('المستخدم غير مسجل', 'User is not logged in'),
        };
      }
      if (isSyncingRef.current) {
        return {
          ok: false,
          sentCount: 0,
          deduplicatedCount: 0,
          failedCount: 0,
          conflictCount: 0,
          durationMs: 0,
          sentAt: null,
          summary: {},
          syncState: serverSyncState,
          error: tr('توجد عملية قيد التنفيذ حالياً', 'An operation is already in progress'),
        };
      }
      setNetworkStatus('synchronizing');
      isSyncingRef.current = true;
      setIsSyncing(true);
      setSendProgressPercent(10);
      setSendProgressStage(tr('جاري تجهيز العمليات للإرسال...', 'Preparing operations to send...'));
      try {
        const preQueue = await localDb.listSyncQueue(currentUser.id);
        const res = await executeManualSendSync({
          userId: currentUser.id,
          operationIds,
          onProgress: (p: SyncProgressUpdate) => {
            setSendProgressPercent(p.percent);
            setSendProgressStage(p.stage);
          },
        });
        if (res.sentCount > 0) {
          await commitSyncedOpsToLocalSnapshot(currentUser.id, preQueue.filter((q) => q.status !== 'synced'));
        }
        await refreshQueueAndConflictsFromLocal(currentUser.id);
        await refreshSyncStatsFromLocal();
        if (res.authRevoked) {
          await handleServerAuthRevoked(res.revokeReason);
          return {
            ok: false,
            sentCount: 0,
            deduplicatedCount: 0,
            failedCount: res.failedCount,
            conflictCount: res.conflictCount,
            durationMs: res.durationMs,
            sentAt: null,
            summary: {},
            syncState: null,
            error: res.revokeReason,
          };
        }
        setIsServerReachable(res.serverReachable);
        if (res.syncState) {
          setServerSyncState({ ...EMPTY_USER_SYNC_STATE, ...res.syncState });
        }
        setNetworkStatus(
          !res.serverReachable ? 'disconnected' : res.ok ? (res.failedCount > 0 || res.conflictCount > 0 ? 'pending' : 'connected') : 'error'
        );
        if (res.error) setLastError(res.error);
        else setLastError(null);

        // Full manual control: Sending NEVER triggers Receive/Pull automatically.
        return {
          ok: res.ok,
          sentCount: res.sentCount,
          deduplicatedCount: res.deduplicatedCount,
          failedCount: res.failedCount,
          conflictCount: res.conflictCount,
          durationMs: res.durationMs,
          sentAt: res.sentAt,
          summary: res.summary,
          syncState: res.syncState,
          error: res.error,
        };
      } catch (err: any) {
        await refreshQueueAndConflictsFromLocal(currentUser.id);
        await refreshSyncStatsFromLocal();
        return {
          ok: false,
          sentCount: 0,
          deduplicatedCount: 0,
          failedCount: 0,
          conflictCount: 0,
          durationMs: 0,
          sentAt: null,
          summary: {},
          syncState: serverSyncState,
          error: err?.message ? tr(err.message) : tr('تعذر الإرسال حالياً', 'Send failed'),
        };
      } finally {
        isSyncingRef.current = false;
        setIsSyncing(false);
        window.setTimeout(() => {
          setSendProgressPercent(0);
          setSendProgressStage('');
        }, 600);
      }
    },
    [
      isAuthenticated,
      currentUser,
      serverSyncState,
      commitSyncedOpsToLocalSnapshot,
      refreshQueueAndConflictsFromLocal,
      refreshSyncStatsFromLocal,
      handleServerAuthRevoked,
    ]
  );

  const previewReceiveUpdates = useCallback(async () => {
    if (!isAuthenticated || !currentUser) {
      return { ok: false, preview: null, durationMs: 0, error: tr('المستخدم غير مسجل', 'User is not logged in') };
    }
    setReceiveProgressPercent(25);
    setReceiveProgressStage(tr('جاري التحقق من التحديثات الواردة...', 'Checking for incoming updates...'));
    try {
      const res = await executeManualReceivePreview({ userId: currentUser.id });
      if (res.authRevoked) {
        await handleServerAuthRevoked(res.revokeReason);
        return { ok: false, preview: null, durationMs: res.durationMs, error: res.revokeReason };
      }
      setIsServerReachable(res.serverReachable);
      if (res.ok && res.preview) {
        if (res.preview.syncState) {
          setServerSyncState({ ...EMPTY_USER_SYNC_STATE, ...res.preview.syncState });
        }
        setReceiveProgressPercent(100);
        setReceiveProgressStage(tr('تم فحص التحديثات', 'Checked updates'));
        return { ok: true, preview: res.preview, durationMs: res.durationMs };
      }
      await refreshSyncStatsFromLocal();
      setNetworkStatus(res.serverReachable ? 'error' : 'disconnected');
      if (res.error) setLastError(res.error);
      return { ok: false, preview: null, durationMs: res.durationMs, error: res.error };
    } catch (err: any) {
      await refreshSyncStatsFromLocal();
      const networkDown = isNetworkFailure(err);
      if (networkDown) setIsServerReachable(false);
      return {
        ok: false,
        preview: null,
        durationMs: 0,
        error: err?.message ? tr(err.message) : tr('تعذر جلب معاينة الاستلام', 'Failed to fetch receive preview'),
      };
    } finally {
      window.setTimeout(() => {
        setReceiveProgressPercent(0);
        setReceiveProgressStage('');
      }, 450);
    }
  }, [isAuthenticated, currentUser, handleServerAuthRevoked, refreshSyncStatsFromLocal]);

  const confirmReceiveUpdates = useCallback(
    async (options?: {
      idempotencyKey?: string;
      confirmCustodyIds?: string[];
      confirmCashTransferIds?: string[];
      confirmBatchIds?: string[];
      previewDurationMs?: number;
    }) => {
      if (!isAuthenticated || !currentUser) {
        return { ok: false, durationMs: 0, response: null, error: tr('المستخدم غير مسجل', 'User is not logged in') };
      }
      if (isSyncingRef.current) {
        return { ok: false, durationMs: 0, response: null, error: tr('توجد عملية قيد التنفيذ حالياً', 'An operation is already in progress') };
      }
      setNetworkStatus('synchronizing');
      isSyncingRef.current = true;
      setIsSyncing(true);
      setReceiveProgressPercent(15);
      setReceiveProgressStage(tr('جاري تأكيد الاستلام...', 'Confirming receipt...'));
      try {
        const res = await executeManualReceiveConfirm({
          userId: currentUser.id,
          idempotencyKey: options?.idempotencyKey,
          confirmCustodyIds: options?.confirmCustodyIds,
          confirmCashTransferIds: options?.confirmCashTransferIds,
          confirmBatchIds: options?.confirmBatchIds,
          previewDurationMs: options?.previewDurationMs,
          onProgress: (p: SyncProgressUpdate) => {
            setReceiveProgressPercent(p.percent);
            setReceiveProgressStage(p.stage);
          },
        });
        if (res.authRevoked) {
          await handleServerAuthRevoked(res.revokeReason);
          return { ok: false, durationMs: res.durationMs, response: null, error: res.revokeReason };
        }
        setIsServerReachable(res.serverReachable);
        if (res.response?.syncState) {
          setServerSyncState({ ...EMPTY_USER_SYNC_STATE, ...res.response.syncState });
        }
        if (res.response?.bootstrap) {
          await applyServerPullPayload(res.response.bootstrap, currentUser);
        }
        await refreshQueueAndConflictsFromLocal(currentUser.id);
        await refreshSyncStatsFromLocal();
        setNetworkStatus(res.serverReachable ? (res.ok ? 'connected' : 'error') : 'disconnected');
        if (res.error) setLastError(res.error);
        else setLastError(null);
        return { ok: res.ok, durationMs: res.durationMs, response: res.response, error: res.error };
      } catch (err: any) {
        await refreshSyncStatsFromLocal();
        return {
          ok: false,
          durationMs: 0,
          response: null,
          error: err?.message ? tr(err.message) : tr('تعذر تأكيد الاستلام', 'Failed to confirm receive'),
        };
      } finally {
        isSyncingRef.current = false;
        setIsSyncing(false);
        window.setTimeout(() => {
          setReceiveProgressPercent(0);
          setReceiveProgressStage('');
        }, 600);
      }
    },
    [
      isAuthenticated,
      currentUser,
      applyServerPullPayload,
      refreshQueueAndConflictsFromLocal,
      refreshSyncStatsFromLocal,
      handleServerAuthRevoked,
    ]
  );

  const previewReceiveFromReps = useCallback(async () => {
    if (!isAuthenticated || !currentUser) {
      return { ok: false, preview: null, error: tr('المستخدم غير مسجل', 'User is not logged in') };
    }
    try {
      const preview = await fetchReceiveFromRepsPreviewApi();
      setIsServerReachable(true);
      if (preview.syncState) {
        setServerSyncState({ ...EMPTY_USER_SYNC_STATE, ...preview.syncState });
      }
      return { ok: true, preview };
    } catch (err: any) {
      if (isNetworkFailure(err)) setIsServerReachable(false);
      return {
        ok: false,
        preview: null,
        error: err?.message ? tr(err.message) : tr('تعذر جلب قائمة الاستلام من المندوبين', 'Failed to load incoming items from reps'),
      };
    }
  }, [isAuthenticated, currentUser]);

  const confirmReceiveFromReps = useCallback(
    async (options?: {
      idempotencyKey?: string;
      confirmBatchIds?: string[];
      confirmPurchaseInvoiceIds?: string[];
      confirmCashTransferIds?: string[];
      confirmPurchaseOnReceive?: boolean;
      allowRetryFailed?: boolean;
      retryFailedOnly?: boolean;
    }) => {
      if (!isAuthenticated || !currentUser) {
        return { ok: false, response: null, error: tr('المستخدم غير مسجل', 'User is not logged in') };
      }
      if (isSyncingRef.current) {
        return { ok: false, response: null, error: tr('توجد عملية مزامنة قيد التنفيذ حالياً', 'An operation is already in progress') };
      }
      isSyncingRef.current = true;
      setIsSyncing(true);
      setNetworkStatus('synchronizing');
      try {
        const res = await confirmReceiveFromRepsApi({
          idempotencyKey:
            options?.idempotencyKey ||
            `RFR-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 7)}`,
          confirmBatchIds: options?.confirmBatchIds,
          confirmPurchaseInvoiceIds: options?.confirmPurchaseInvoiceIds,
          confirmCashTransferIds: options?.confirmCashTransferIds,
          confirmPurchaseOnReceive: Boolean(options?.confirmPurchaseOnReceive),
          allowRetryFailed: Boolean(options?.allowRetryFailed),
          retryFailedOnly: Boolean(options?.retryFailedOnly),
        });
        setIsServerReachable(true);
        if (res.syncState) {
          setServerSyncState({ ...EMPTY_USER_SYNC_STATE, ...res.syncState });
        }
        if (res.bootstrap) {
          await applyServerPullPayload(res.bootstrap, currentUser);
        } else {
          await loadRoleScopedData();
        }
        await refreshQueueAndConflictsFromLocal(currentUser.id);
        await refreshSyncStatsFromLocal();
        setNetworkStatus(res.allSucceeded ? 'connected' : 'error');
        return { ok: res.allSucceeded, response: res, error: res.allSucceeded ? undefined : res.statusMessageAr };
      } catch (err: any) {
        if (isNetworkFailure(err)) setIsServerReachable(false);
        return {
          ok: false,
          response: null,
          error: err?.message ? tr(err.message) : tr('تعذر استلام العمليات من المندوبين حالياً', 'Failed to receive operations from reps'),
        };
      } finally {
        isSyncingRef.current = false;
        setIsSyncing(false);
      }
    },
    [
      isAuthenticated,
      currentUser,
      applyServerPullPayload,
      loadRoleScopedData,
      refreshQueueAndConflictsFromLocal,
      refreshSyncStatsFromLocal,
    ]
  );

  // Authorized Manual Cloud Sync (Single-Flight Mutex + Idempotency Key Push + Non-Auto-Mutating Read Pull + Sync Log)
  // NEVER available to customers or unauthorized accounts. Preserves all local queued data if offline/interrupted.
  const triggerCloudSync = useCallback(async (): Promise<CloudSyncResult> => {
    const nowIso = new Date().toISOString();
    if (!isAuthenticated || !currentUser || !canUserAccessSync(currentUser)) {
      return {
        ok: false,
        status: 'failed',
        unauthorized: true,
        sentCount: 0,
        deduplicatedCount: 0,
        receivedRecordsCount: 0,
        pendingRemainingCount: 0,
        pendingActionableCount: 0,
        failedCount: 0,
        conflictCount: 0,
        durationMs: 0,
        timestamp: nowIso,
        message: tr('غير مصرح لك بتنفيذ المزامنة السحابية', 'You are not authorized to run cloud sync'),
        error: tr('غير مصرح', 'Unauthorized'),
      };
    }

    if (cloudSyncPromiseRef.current) {
      const ongoing = await cloudSyncPromiseRef.current;
      return { ...ongoing, alreadyInProgress: true };
    }
    if (isSyncingRef.current) {
      return {
        ok: false,
        status: 'failed',
        alreadyInProgress: true,
        sentCount: 0,
        deduplicatedCount: 0,
        receivedRecordsCount: 0,
        pendingRemainingCount: syncQueue.filter((q) => q.status !== 'synced').length,
        pendingActionableCount: 0,
        failedCount: 0,
        conflictCount: 0,
        durationMs: 0,
        timestamp: nowIso,
        message: tr('توجد عملية مزامنة قيد التنفيذ حالياً', 'A sync operation is already in progress'),
      };
    }

    const job = (async (): Promise<CloudSyncResult> => {
      const startedPerf = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
      const startedAt = new Date().toISOString();
      isSyncingRef.current = true;
      setIsSyncing(true);
      setIsCloudSyncing(true);
      setNetworkStatus('synchronizing');

      const userId = currentUser.id;
      let sentCount = 0;
      let deduplicatedCount = 0;
      let failedCount = 0;
      let conflictCount = 0;
      let receivedRecordsCount = 0;
      let pendingActionableCount = 0;
      let errorMsg: string | undefined;
      let offlineSaved = false;

      try {
        const preQueue = await localDb.listSyncQueue(userId);
        const unsyncedBefore = preQueue.filter((q) => q.status !== 'synced');

        // Fail fast cleanly if browser/device reports offline — ZERO local data loss
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          offlineSaved = true;
          errorMsg = tr(
            'لا يوجد اتصال بالإنترنت — تم الاحتفاظ بالبيانات والعمليات المحلية لإرسالها عند عودة الاتصال.',
            'Device is offline — local data and queued operations have been safely preserved.'
          );
          const durationMs = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedPerf));
          const finishedAt = new Date().toISOString();
          setIsServerReachable(false);
          setIsUsingOfflineCache(true);
          setNetworkStatus('disconnected');
          setLastError(errorMsg);
          await localDb.appendSendReceiveHistory(userId, {
            id: `CSY-${Date.now().toString(36).toUpperCase()}`,
            userId,
            type: 'cloud_sync',
            status: 'failed',
            startedAt,
            finishedAt,
            durationMs,
            count: 0,
            sentCount: 0,
            receivedCount: 0,
            pendingRemainingCount: unsyncedBefore.length,
            failedCount: unsyncedBefore.length,
            offlineSaved: true,
            error: errorMsg,
            detailsSummary: errorMsg,
          });
          await refreshSyncStatsFromLocal();
          const offlineResult: CloudSyncResult = {
            ok: false,
            status: 'offline',
            sentCount: 0,
            deduplicatedCount: 0,
            receivedRecordsCount: 0,
            pendingRemainingCount: unsyncedBefore.length,
            pendingActionableCount: 0,
            failedCount: unsyncedBefore.length,
            conflictCount: 0,
            durationMs,
            timestamp: finishedAt,
            message: errorMsg,
            error: errorMsg,
          };
          setLastCloudSyncResult(offlineResult);
          return offlineResult;
        }

        // 1. Push any pending non-held offline operations idempotently using their preserved operationId keys.
        // Strictly excludes representative operations held for manual commercial dispatch batches.
        const sendableOps = unsyncedBefore.filter(
          (q) => q.holdForDispatchBatch !== true && !q.dispatchBatchId
        );
        let serverReachable = true;
        if (canUserSendSync(currentUser) && sendableOps.length > 0) {
          const sendRes = await executeManualSendSync({
            userId,
            operationIds: sendableOps.map((op) => op.operationId),
          });
          if (sendRes.authRevoked) {
            await handleServerAuthRevoked(sendRes.revokeReason);
            const revMsg = sendRes.revokeReason || tr('انتهت صلاحية الجلسة', 'Session revoked');
            return {
              ok: false,
              status: 'failed',
              sentCount: 0,
              deduplicatedCount: 0,
              receivedRecordsCount: 0,
              pendingRemainingCount: unsyncedBefore.length,
              pendingActionableCount: 0,
              failedCount: unsyncedBefore.length,
              conflictCount: 0,
              durationMs: sendRes.durationMs,
              timestamp: new Date().toISOString(),
              message: revMsg,
              error: revMsg,
            };
          }
          serverReachable = sendRes.serverReachable;
          sentCount = sendRes.sentCount;
          deduplicatedCount = sendRes.deduplicatedCount;
          failedCount = sendRes.failedCount;
          conflictCount = sendRes.conflictCount;
          if (sendRes.sentCount > 0) {
            await commitSyncedOpsToLocalSnapshot(userId, unsyncedBefore);
          }
          if (!sendRes.ok && sendRes.error) {
            errorMsg = tr(sendRes.error);
          }
          if (!sendRes.serverReachable) {
            offlineSaved = true;
          }
        }

        // 2. Refresh read-only server snapshot + preview count (NEVER auto-confirms custody or cash transfers)
        if (serverReachable && canUserReceiveSync(currentUser)) {
          try {
            const [bootRes, previewRes] = await Promise.all([
              apiRequest<{ ok: boolean; data: any }>('/api/admin/bootstrap'),
              fetchReceivePreviewApi().catch(() => null),
            ]);
            if (bootRes?.data) {
              const payload = {
                scope: currentUser.role === 'representative' ? 'representative' : 'staff',
                serverTime: new Date().toISOString(),
                user: currentUser,
                ...bootRes.data,
              };
              await applyServerPullPayload(payload, currentUser);
              receivedRecordsCount =
                (Array.isArray(bootRes.data.products) ? bootRes.data.products.length : 0) +
                (Array.isArray(bootRes.data.customers) ? bootRes.data.customers.length : 0) +
                (Array.isArray(bootRes.data.invoices) ? bootRes.data.invoices.length : 0);
            }
            if (previewRes) {
              pendingActionableCount = Number(previewRes.actionableCount || 0);
              if (previewRes.syncState) {
                setServerSyncState({ ...EMPTY_USER_SYNC_STATE, ...previewRes.syncState });
                await saveStoredUserSyncState(userId, previewRes.syncState).catch(() => {});
              }
            }
          } catch (pullErr: any) {
            const down = isNetworkFailure(pullErr);
            if (down) {
              serverReachable = false;
              offlineSaved = true;
            }
            if (!errorMsg) {
              errorMsg = pullErr?.message
                ? tr(pullErr.message)
                : tr('تعذر جلب أحدث البيانات — بقيت بياناتك المحلية محفوظة', 'Could not pull latest data — local data preserved');
            }
          }
        }

        await refreshQueueAndConflictsFromLocal(userId);
        const postQueue = await localDb.listSyncQueue(userId);
        const pendingRemainingCount = postQueue.filter((q) => q.status !== 'synced').length;
        const durationMs = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedPerf));
        const finishedAt = new Date().toISOString();

        const isAllOk = serverReachable && failedCount === 0 && conflictCount === 0 && !errorMsg;
        const resultStatus: CloudSyncResult['status'] = !serverReachable
          ? 'offline'
          : isAllOk
          ? 'success'
          : sentCount > 0 || receivedRecordsCount > 0
          ? 'partial'
          : 'failed';

        const summaryMsg =
          resultStatus === 'offline'
            ? errorMsg || tr('انقطع الاتصال — تم حفظ العمليات محلياً دون فقد بيانات', 'Connection unavailable — local operations safely kept')
            : resultStatus === 'success'
            ? pendingActionableCount > 0
              ? tr(
                  `تمت المزامنة (إرسال ${sentCount} · تحديث ${receivedRecordsCount}) — يوجد ${pendingActionableCount} تحويل/عهدة بانتظار تأكيدك اليدوي`,
                  `Synced (sent ${sentCount} · refreshed ${receivedRecordsCount}) — ${pendingActionableCount} transfer(s) awaiting manual confirmation`
                )
              : tr(
                  `تمت المزامنة السحابية بنجاح (إرسال ${sentCount} · تحديث ${receivedRecordsCount})`,
                  `Cloud sync completed (sent ${sentCount} · refreshed ${receivedRecordsCount})`
                )
            : errorMsg || tr('اكتملت المزامنة مع وجود عناصر تتطلب مراجعة', 'Sync completed with items needing review');

        setIsServerReachable(serverReachable);
        if (!serverReachable) {
          setIsUsingOfflineCache(true);
          setNetworkStatus('disconnected');
        } else {
          setNetworkStatus(pendingRemainingCount > 0 || conflictCount > 0 ? 'pending' : isAllOk ? 'connected' : 'error');
        }
        if (!isAllOk && errorMsg) setLastError(errorMsg);
        else setLastError(null);

        await localDb.appendSendReceiveHistory(userId, {
          id: `CSY-${Date.now().toString(36).toUpperCase()}`,
          userId,
          type: 'cloud_sync',
          status: resultStatus === 'success' ? 'success' : resultStatus === 'partial' ? 'partial' : 'failed',
          startedAt,
          finishedAt,
          durationMs,
          count: sentCount + receivedRecordsCount,
          sentCount,
          receivedCount: receivedRecordsCount,
          deduplicatedCount,
          pendingRemainingCount,
          pendingActionableCount,
          failedCount,
          conflictCount,
          offlineSaved,
          error: isAllOk ? undefined : summaryMsg,
          detailsSummary: summaryMsg,
        });
        await refreshSyncStatsFromLocal();

        const finalResult: CloudSyncResult = {
          ok: isAllOk,
          status: resultStatus,
          sentCount,
          deduplicatedCount,
          receivedRecordsCount,
          pendingRemainingCount,
          pendingActionableCount,
          failedCount,
          conflictCount,
          durationMs,
          timestamp: finishedAt,
          message: summaryMsg,
          error: isAllOk ? undefined : summaryMsg,
        };
        setLastCloudSyncResult(finalResult);
        return finalResult;
      } finally {
        isSyncingRef.current = false;
        setIsSyncing(false);
        setIsCloudSyncing(false);
        cloudSyncPromiseRef.current = null;
      }
    })();

    cloudSyncPromiseRef.current = job;
    return job;
  }, [
    isAuthenticated,
    currentUser,
    syncQueue,
    commitSyncedOpsToLocalSnapshot,
    applyServerPullPayload,
    refreshQueueAndConflictsFromLocal,
    refreshSyncStatsFromLocal,
    handleServerAuthRevoked,
  ]);

  // Mobile notifications and read-state are persisted in the platform SQLite store.
  // localStorage is consulted only as a one-way, verified legacy import source.
  useEffect(() => {
    if (!currentUser) {
      setReadNotificationIds([]);
      setMobileNotifications([]);
      return;
    }
    let active = true;
    const userId = currentUser.id;
    void (async () => {
      const readKey = `awlad_selim_read_notifs_${userId}`;
      const cacheKey = `tejarty_cached_notifs_${userId}`;
      let readIds = await localDb.getKV<string[]>('mobile_notification_read', userId);
      if (!Array.isArray(readIds)) {
        const legacyRaw = localStorage.getItem(readKey);
        if (legacyRaw) {
          const legacy = JSON.parse(legacyRaw);
          if (Array.isArray(legacy) && legacy.every((id) => typeof id === 'string')) {
            await localDb.setKV('mobile_notification_read', userId, legacy);
            const verified = await localDb.getKV<string[]>('mobile_notification_read', userId);
            if (!Array.isArray(verified) || JSON.stringify(verified) !== JSON.stringify(legacy)) {
              throw new Error('SQLite notification read-state migration did not verify; legacy data was retained.');
            }
            readIds = verified;
            localStorage.removeItem(readKey);
          }
        }
      }

      let cached = await localDb.getKV<MobileNotificationItem[]>('mobile_notification_cache', userId);
      if (!Array.isArray(cached)) {
        const legacyRaw = localStorage.getItem(cacheKey);
        if (legacyRaw) {
          const legacy = JSON.parse(legacyRaw);
          if (Array.isArray(legacy)) {
            await localDb.setKV('mobile_notification_cache', userId, legacy);
            const verified = await localDb.getKV<MobileNotificationItem[]>('mobile_notification_cache', userId);
            if (!Array.isArray(verified) || JSON.stringify(verified) !== JSON.stringify(legacy)) {
              throw new Error('SQLite notification cache migration did not verify; legacy data was retained.');
            }
            cached = verified;
            localStorage.removeItem(cacheKey);
          }
        }
      }
      if (!active) return;
      setReadNotificationIds(Array.isArray(readIds) ? readIds : []);
      if (Array.isArray(cached)) setMobileNotifications(cached);
    })().catch((error) => {
      logDiagnostic({ category: 'app_event', severity: 'error', source: 'DataContext.notificationsHydration', message: String(error?.message || error) });
    });
    return () => { active = false; };
  }, [currentUser?.id]);

  const refreshMobileNotifications = useCallback(async () => {
    if (!isAuthenticated || !currentUser) return;
    try {
      const res = await apiRequest<{ ok: boolean; notifications: MobileNotificationItem[] }>(
        '/api/mobile/notifications'
      );
      const list = Array.isArray(res.notifications) ? res.notifications : [];
      setMobileNotifications(list);

      const cacheSnapshot = list.slice(0, 60);
      try {
        await localDb.setKV('mobile_notification_cache', currentUser.id, cacheSnapshot);
        const verified = await localDb.getKV<MobileNotificationItem[]>('mobile_notification_cache', currentUser.id);
        if (!Array.isArray(verified) || JSON.stringify(verified) !== JSON.stringify(cacheSnapshot)) {
          throw new Error('SQLite notification cache write verification failed.');
        }
      } catch (storageError) {
        // Keep the fresh server response visible; report the local cache failure separately.
        logDiagnostic({ category: 'app_event', severity: 'error', source: 'DataContext.notificationsCacheWrite', message: String((storageError as Error)?.message || storageError) });
      }
    } catch {
      // Network failure: offline fallback reads only the authoritative local SQLite cache.
      try {
        const cached = await localDb.getKV<MobileNotificationItem[]>('mobile_notification_cache', currentUser.id);
        if (Array.isArray(cached)) setMobileNotifications(cached);
      } catch (storageError) {
        logDiagnostic({ category: 'app_event', severity: 'error', source: 'DataContext.notificationsCache', message: String((storageError as Error)?.message || storageError) });
      }
    }
  }, [isAuthenticated, currentUser]);

  const markNotificationsRead = useCallback(() => {
    if (!currentUser) return;
    const allIds = mobileNotifications.map((n) => n.id);
    const nextNotifications = mobileNotifications.map((n) => ({ ...n, isRead: true }));
    setReadNotificationIds(allIds);
    setMobileNotifications(nextNotifications);
    void Promise.all([
      localDb.setKV('mobile_notification_read', currentUser.id, allIds),
      localDb.setKV('mobile_notification_cache', currentUser.id, nextNotifications.slice(0, 60)),
    ]).catch((error) => logDiagnostic({ category: 'app_event', severity: 'error', source: 'DataContext.markNotificationsRead', message: String(error?.message || error) }));
    void markAllNotificationsReadApi().catch(() => {});
  }, [currentUser, mobileNotifications]);

  const markSingleNotificationRead = useCallback(
    (notificationId: string) => {
      if (!currentUser || !notificationId) return;
      const nextReadIds = readNotificationIds.includes(notificationId)
        ? readNotificationIds
        : [...readNotificationIds, notificationId];
      let shouldPersist = false;
      const nextNotifications = mobileNotifications.map((n) => {
        if (n.id !== notificationId) return n;
        if (n.isPersistent) shouldPersist = true;
        return { ...n, isRead: true };
      });
      setReadNotificationIds(nextReadIds);
      setMobileNotifications(nextNotifications);
      void Promise.all([
        localDb.setKV('mobile_notification_read', currentUser.id, nextReadIds),
        localDb.setKV('mobile_notification_cache', currentUser.id, nextNotifications.slice(0, 60)),
      ]).catch((error) => logDiagnostic({ category: 'app_event', severity: 'error', source: 'DataContext.markSingleNotificationRead', message: String(error?.message || error) }));
      if (shouldPersist || notificationId.startsWith('NTF-')) {
        void markNotificationReadApi(notificationId).catch(() => {});
      }
    },
    [currentUser, mobileNotifications, readNotificationIds]
  );

  const unreadNotificationCount = mobileNotifications.filter((n) => {
    if (n.isPersistent) {
      return !n.isRead && !readNotificationIds.includes(n.id);
    }
    return !readNotificationIds.includes(n.id);
  }).length;

  const refreshPublishedMarketing = useCallback(async () => {
    try {
      const res = await fetchPublishedMarketingApi();
      if (res?.marketing) {
        setPublishedMarketing(res.marketing);
        snapshotMetaRef.current.publishedMarketing = res.marketing;
        if (currentUser?.id) {
          const existingSnap = await localDb.getSnapshot(currentUser.id).catch(() => null);
          if (existingSnap) {
            await localDb
              .saveSnapshot({
                ...existingSnap,
                cachedAt: new Date().toISOString(),
                data: {
                  ...existingSnap.data,
                  publishedMarketing: res.marketing,
                },
              })
              .catch(() => {});
          }
        }
        return { success: true, marketing: res.marketing };
      }
      return { success: false };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message ? tr(err.message) : tr('تعذر تحديث العروض المنشورة', 'Could not refresh published marketing catalog'),
      };
    }
  }, [currentUser?.id]);

  const triggerTechnicalOutboxSync = useCallback(
    async (options?: {
      forceRetryFailed?: boolean;
      pullDelta?: boolean;
      forceFullPull?: boolean;
      silent?: boolean;
      skipFinancialAndManualOps?: boolean;
      syncChannel?: SyncChannel;
      pullOnly?: boolean;
    }) => {
      if (!isAuthenticated || !currentUser?.id || !isInitialLoaded) {
        return { ok: false, syncedCount: 0, failedCount: 0, conflictCount: 0 };
      }
      if (isDbUnavailableRef.current) {
        return { ok: false, syncedCount: 0, failedCount: 0, conflictCount: 0 };
      }
      if (typeof window !== 'undefined' && Boolean((window as any).awladDesktop?.offlineMode)) {
        return { ok: false, syncedCount: 0, failedCount: 0, conflictCount: 0 };
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setIsServerReachable(false);
        setNetworkStatus('disconnected');
        return {
          ok: false,
          syncedCount: 0,
          failedCount: 0,
          conflictCount: 0,
          error: tr('لا يوجد اتصال بالإنترنت حالياً', 'Internet connection is currently offline'),
        };
      }
      if (isSyncingRef.current) {
        return { ok: false, syncedCount: 0, failedCount: 0, conflictCount: 0 };
      }
      if (technicalSyncPromiseRef.current) {
        return technicalSyncPromiseRef.current;
      }

      const job = (async () => {
        const userId = currentUser.id;
        isSyncingRef.current = true;
        if (!options?.silent) {
          setIsSyncing(true);
        }
        setIsAutoSyncing(true);
        try {
          const preQueue = await localDb.listSyncQueue(userId);
          const hasTechDue = preQueue.some(
            (q) =>
              !isManualDispatchOperation(q, currentUser.role) &&
              !(options?.skipFinancialAndManualOps && isAutoDeltaPushBlocked(q, currentUser.role)) &&
              q.status !== 'synced' &&
              q.status !== 'needs_review' &&
              (options?.forceRetryFailed || q.status !== 'failed' || !q.nextRetryAt || Date.now() >= q.nextRetryAt)
          );
          if ((hasTechDue || options?.pullDelta) && !options?.silent) {
            setNetworkStatus('synchronizing');
          }

          const hasBaseline = Boolean(baselineDbStateRef.current);
          const shouldForceFull =
            Boolean(options?.forceFullPull) ||
            (currentUser.role === 'customer' &&
              (!baselineDbStateRef.current?.products || baselineDbStateRef.current.products.length === 0));

          const outcome = await runTechnicalOutboxSync({
            userId,
            userRole: currentUser.role,
            forceRetryFailed: Boolean(options?.forceRetryFailed),
            pullDelta: options?.pullDelta !== false,
            forceFullPull: shouldForceFull,
            marketingVersion: Number(snapshotMetaRef.current.publishedMarketing?.version || 0) || undefined,
            hasBaselineSnapshot: hasBaseline,
            skipFinancialAndManualOps: Boolean(options?.skipFinancialAndManualOps || options?.pullOnly),
            pullOnly: Boolean(options?.pullOnly),
            syncChannel: options?.syncChannel || 'technical_delta',
          });

          if (outcome.authRevoked) {
            autoSyncAuthStoppedRef.current = true;
            setLastAutoSyncError(outcome.revokeReason || tr('انتهت صلاحية الجلسة', 'Session expired'));
            await handleServerAuthRevoked(outcome.revokeReason);
            return {
              ok: false,
              syncedCount: outcome.syncedCount,
              failedCount: outcome.failedCount,
              conflictCount: outcome.conflictCount,
              error: outcome.revokeReason,
            };
          }

          if (outcome.syncedCount > 0) {
            await commitSyncedOpsToLocalSnapshot(
              userId,
              preQueue.filter((q) => q.status !== 'synced')
            );
          }
          if (outcome.serverReachable && outcome.pullData) {
            await applyServerPullPayload(outcome.pullData, currentUser);
          }

          await refreshQueueAndConflictsFromLocal(userId);
          await refreshSyncStatsFromLocal();

          setIsServerReachable(outcome.serverReachable);
          if (!outcome.serverReachable) {
            setNetworkStatus('disconnected');
            setLastAutoSyncError(null);
          } else if (outcome.conflictCount > 0 || outcome.failedCount > 0) {
            setNetworkStatus('error');
            const errTxt = outcome.error || tr('فشلت المزامنة وسيتم إعادة المحاولة', 'Sync failed — will retry');
            setLastAutoSyncError(errTxt);
            if (outcome.error) setLastError(outcome.error);
          } else if (outcome.error && !outcome.ok) {
            setLastAutoSyncError(outcome.error);
          } else if (outcome.pendingRemainingCount > 0) {
            setNetworkStatus('pending');
            setLastAutoSyncError(null);
            setLastError(null);
          } else {
            setNetworkStatus('connected');
            setLastAutoSyncError(null);
            setLastError(null);
          }

          return {
            ok: outcome.ok,
            syncedCount: outcome.syncedCount,
            failedCount: outcome.failedCount,
            conflictCount: outcome.conflictCount,
            blockedSkippedCount: outcome.blockedSkippedCount || 0,
            error: outcome.error,
          };
        } catch (err: any) {
          if (isNetworkFailure(err)) {
            setIsServerReachable(false);
            setNetworkStatus('disconnected');
            setLastAutoSyncError(null);
          } else {
            setLastAutoSyncError(
              err?.message
                ? tr(err.message)
                : tr('فشلت المزامنة وسيتم إعادة المحاولة', 'Sync failed — will retry')
            );
          }
          return {
            ok: false,
            syncedCount: 0,
            failedCount: 0,
            conflictCount: 0,
            error: err?.message ? tr(err.message) : undefined,
          };
        } finally {
          isSyncingRef.current = false;
          if (!options?.silent) {
            setIsSyncing(false);
          }
          setIsAutoSyncing(false);
          technicalSyncPromiseRef.current = null;
        }
      })();

      technicalSyncPromiseRef.current = job;
      return job;
    },
    [
      isAuthenticated,
      currentUser,
      isInitialLoaded,
      commitSyncedOpsToLocalSnapshot,
      applyServerPullPayload,
      refreshQueueAndConflictsFromLocal,
      refreshSyncStatsFromLocal,
      handleServerAuthRevoked,
    ]
  );

  const retryFailedOutboxOps = useCallback(async () => {
    return triggerTechnicalOutboxSync({
      forceRetryFailed: true,
      pullDelta: true,
      skipFinancialAndManualOps: true,
      syncChannel: 'retry_technical',
    });
  }, [triggerTechnicalOutboxSync]);

  // Connectivity is observed for status display. Windows receives server data only in the background;
  // all business writes, representative dispatches, approvals, collections and custody remain manual.
  useEffect(() => {
    if (!isAuthenticated || !currentUser?.id || !isInitialLoaded) return;
    const unsubscribeNet = subscribeNetworkStatus((connected) => {
      isServerReachableRef.current = connected;
      setIsServerReachable(connected);
      if (!connected) {
        setNetworkStatus('disconnected');
      } else {
        setNetworkStatus((prev) => prev === 'disconnected' ? 'connected' : prev);
      }
    });
    return () => unsubscribeNet();
  }, [isAuthenticated, currentUser?.id, isInitialLoaded]);

  // Windows desktop: pull server-side changes only. The sync engine is explicitly
  // placed in pullOnly mode, so no local outbox item can be sent by this timer.
  useEffect(() => {
    if (!isWindowsDesktopApp() || !isAuthenticated || !currentUser?.id || !isInitialLoaded) return;
    let disposed = false;
    const pullServerUpdates = () => {
      if (disposed || document.visibilityState === 'hidden' || navigator.onLine === false) return;
      void triggerTechnicalOutboxSync({
        pullDelta: true,
        pullOnly: true,
        skipFinancialAndManualOps: true,
        silent: true,
      });
    };
    pullServerUpdates();
    const timer = window.setInterval(pullServerUpdates, AUTO_SYNC_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') pullServerUpdates();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isAuthenticated, currentUser?.id, isInitialLoaded, triggerTechnicalOutboxSync]);

  const triggerMandatorySendNow = useCallback(async () => {
    return {
      ok: false,
      count: 0,
      failedCount: 0,
      error: tr('الإرسال التلقائي ملغى — يتم الإرسال يدوياً فقط من شاشة الإرسال والاستلام', 'Auto-send is disabled — use manual Send in Send & Receive'),
    };
  }, []);

  const refreshCustomerStatement = useCallback(async () => {
    if (!isAuthenticated || currentUser?.role !== 'customer') return;
    try {
      const res = await apiRequest<{ ok: boolean } & CustomerStatementResponse>('/api/customers/me/statement');
      setCustomerStatement({
        ...res,
        customer: res.customer || null,
        allowPriceView: res.allowPriceView,
        summary: res.summary,
        entries: res.entries || [],
      });
    } catch {
      // keep cached statement if offline
    }
  }, [isAuthenticated, currentUser?.role]);

  // SSE has been completely removed to avoid persistent open streams and duplicate traffic.
  const getCustomerStatement = useCallback(
    async (customerId: string): Promise<CustomerStatementResponse | null> => {
      if (!customerId) return null;
      try {
        const res = await apiRequest<{ ok: boolean; statement: CustomerStatementResponse }>(
          `/api/customers/${customerId}/statement`
        );
        if (res?.statement) return res.statement;
      } catch {
        // fallback cleanly to local offline computation below
      }
      const cust = data.customers.find((c) => c.id === customerId);
      if (!cust) return null;
      const custInvoices = (data.invoices || [])
        .filter((i) => i.customerId === customerId && i.type === 'sales' && i.status === 'confirmed')
        .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
      const custReturns = (data.invoiceReturns || [])
        .filter((r) => r.partyId === customerId && r.type === 'sales_return');
      const custPayments = (data.financialTransactions || [])
        .filter((tx) => (tx.partyId === customerId || (tx as any).relatedEntityId === customerId) && tx.type === 'customer_payment');
      const confirmedIds = new Set(custInvoices.map((i) => i.id));
      const rawEntries: Array<any> = [];
      const openBal = Number(cust.openingBalance || 0);
      if (openBal !== 0) {
        rawEntries.push({
          id: `OPEN-${cust.id}`,
          docId: cust.id,
          docType: 'opening_balance',
          date: (cust.createdAt || '').split('T')[0] || '-',
          sortKey: `0000-${cust.createdAt || ''}`,
          docNumber: cust.code || '-',
          type: 'opening_balance',
          label: tr('رصيد افتتاحي', 'Opening Balance'),
          description: tr('الرصيد الافتتاحي للحساب', 'Account Opening Balance'),
          debit: openBal > 0 ? openBal : 0,
          credit: openBal < 0 ? Math.abs(openBal) : 0,
          paidAmount: 0,
          remainingAmount: 0,
        });
      }
      for (const inv of custInvoices) {
        const cashAtInv = Math.max(0, Number(inv.paidAmount || 0) - Number(inv.appliedAdvanceAmount || 0));
        rawEntries.push({
          id: `INV-${inv.id}`,
          docId: inv.id,
          docType: 'sales',
          date: inv.date || '',
          sortKey: `${inv.date || ''}-${inv.createdAt || inv.id}`,
          docNumber: inv.invoiceNumber,
          type: 'sales_invoice',
          label: tr(`فاتورة مبيعات (${inv.items?.length || 0} صنف)`, `Sales Invoice (${inv.items?.length || 0} items)`),
          description: tr(`إجمالي الفاتورة ${inv.grandTotal}`, `Invoice Total ${inv.grandTotal}`),
          debit: Number(inv.grandTotal || 0),
          credit: cashAtInv,
          paidAmount: Number(inv.paidAmount || 0),
          remainingAmount: Number(inv.remainingAmount || 0),
        });
      }
      for (const tx of custPayments) {
        if (tx.relatedDocType === 'sales' && tx.relatedDocId && confirmedIds.has(tx.relatedDocId)) continue;
        rawEntries.push({
          id: `PAY-${tx.id}`,
          docId: tx.id,
          docType: tx.relatedDocType === 'order_advance' ? 'order_advance' : 'customer_payment',
          date: tx.date || '',
          sortKey: `${tx.date || ''}-${tx.createdAt || tx.id}`,
          docNumber: tx.transactionNumber || tx.id,
          type: tx.relatedDocType === 'order_advance' ? 'order_advance' : 'customer_payment',
          label: tr('سند تحصيل / دفعة حساب', 'Collection / Payment Voucher'),
          description: tx.description ? tr(tx.description) : tr('سداد نقدي من العميل', 'Cash Payment from Customer'),
          debit: 0,
          credit: Number(tx.amount || 0),
          paidAmount: Number(tx.amount || 0),
          remainingAmount: 0,
        });
      }
      for (const ret of custReturns) {
        rawEntries.push({
          id: `RET-${ret.id}`,
          docId: ret.id,
          docType: 'sales_return',
          date: ret.date || '',
          sortKey: `${ret.date || ''}-${ret.createdAt || ret.id}`,
          docNumber: ret.returnNumber,
          type: 'sales_return',
          label: tr('مرتجع مبيعات', 'Sales Return'),
          description: ret.reason || tr(`مرتجع على فاتورة ${ret.originalInvoiceNumber || '-'}`, `Return on Invoice ${ret.originalInvoiceNumber || '-'}`),
          debit: 0,
          credit: ret.refundType === 'balance' ? Number(ret.grandTotal || 0) : 0,
          paidAmount: ret.refundType === 'cash' ? Number(ret.grandTotal || 0) : 0,
          remainingAmount: 0,
        });
      }
      rawEntries.sort((a, b) => String(a.sortKey).localeCompare(String(b.sortKey)));
      let run = 0;
      let totalDebit = 0;
      let totalCredit = 0;
      const entries = rawEntries.map(({ sortKey: _s, ...entry }) => {
        totalDebit += Number(entry.debit || 0);
        totalCredit += Number(entry.credit || 0);
        run += Number(entry.debit || 0) - Number(entry.credit || 0);
        return { ...entry, runningBalance: Number(run.toFixed(2)) };
      });
      const totalSales = custInvoices.reduce((s, i) => s + Number(i.grandTotal || 0), 0);
      const totalPaid =
        custInvoices.reduce((s, i) => s + Math.max(0, Number(i.paidAmount || 0) - Number(i.appliedAdvanceAmount || 0)), 0) +
        custPayments
          .filter((tx) => !(tx.relatedDocType === 'sales' && tx.relatedDocId && confirmedIds.has(tx.relatedDocId)))
          .reduce((s, tx) => s + Number(tx.amount || 0), 0);
      const curBal = Number(cust.currentBalance || 0);
      const lastInv = [...custInvoices].sort((a, b) => (b.date || '').localeCompare(a.date || ''))[0];
      const lastPay = [...custPayments].sort((a, b) => (b.date || '').localeCompare(a.date || ''))[0];
      return {
        customer: cust,
        allowPriceView: true,
        invoices: custInvoices,
        returns: custReturns,
        summary: {
          openingBalance: openBal,
          totalDebit: Number(totalDebit.toFixed(2)),
          totalCredit: Number(totalCredit.toFixed(2)),
          totalSales: Number(totalSales.toFixed(2)),
          totalPaid: Number(totalPaid.toFixed(2)),
          currentBalance: curBal,
          debtAmount: curBal > 0 ? curBal : 0,
          creditAmount: curBal < 0 ? Math.abs(curBal) : 0,
          balanceDirection: curBal > 0.005 ? 'debt' : curBal < -0.005 ? 'credit' : 'settled',
          invoicesCount: custInvoices.length,
          returnsCount: custReturns.length,
          lastInvoiceDate: lastInv?.date || null,
          lastInvoiceNumber: lastInv?.invoiceNumber || null,
          lastPaymentDate: lastPay?.date || null,
          lastTransactionDate: entries[entries.length - 1]?.date || null,
        },
        entries,
      };
    },
    [data.customers, data.invoices, data.invoiceReturns, data.financialTransactions]
  );

  const getRepresentativeStatement = useCallback(
    async (repId: string): Promise<RepresentativeAccountStatement | null> => {
      if (!repId) return null;
      try {
        const res = await fetchRepresentativeStatementApi(repId);
        if (res?.statement) return res.statement;
      } catch {
        // fallback cleanly to local offline computation below
      }
      const repItem = (data.representatives || []).find((r) => r.id === repId);
      if (!repItem) return null;
      const isRepViewer = currentUser?.role === 'representative';
      const currentBalance = Number(repItem.currentBalance || 0);
      const openingBalance = Number(repItem.openingBalance || 0);
      const owedByRep = currentBalance > 0.009 ? Number(currentBalance.toFixed(2)) : 0;
      const owedToRep = currentBalance < -0.009 ? Number(Math.abs(currentBalance).toFixed(2)) : 0;
      const direction: 'debt' | 'credit' | 'settled' =
        currentBalance > 0.009 ? 'debt' : currentBalance < -0.009 ? 'credit' : 'settled';
      const statusLabel: 'عليه' | 'له' | 'متعادل' =
        direction === 'debt' ? 'عليه' : direction === 'credit' ? 'له' : 'متعادل';

      const movements = (data.repTransfers || [])
        .filter((rt: any) => rt.representativeId === repId || rt.senderId === repId || rt.receiverId === repId)
        .sort((a, b) => String(b.timestamp || b.date || '').localeCompare(String(a.timestamp || a.date || '')))
        .map((rt) => ({
          id: rt.id,
          transferNumber: rt.transferNumber,
          date: rt.date,
          timestamp: rt.timestamp,
          direction: rt.direction,
          senderId: rt.senderId,
          senderName: rt.senderName,
          receiverId: rt.receiverId,
          receiverName: rt.receiverName,
          amount: Number(rt.amount || 0),
          ...(isRepViewer ? {} : { cashboxId: rt.cashboxId || '', cashboxName: rt.cashboxName || '' }),
          notes: rt.notes || '',
          status: rt.status,
          sentAt: rt.sentAt || rt.timestamp,
          confirmedAt: rt.confirmedAt,
          confirmedBy: rt.confirmedBy,
        }));

      const receivedToCompanyTotal = Number(
        movements
          .filter((m) => m.status === 'received' && m.senderId === repId)
          .reduce((s, m) => s + Number(m.amount || 0), 0)
          .toFixed(2)
      );
      const issuedToRepTotal = Number(
        movements
          .filter((m) => m.status === 'received' && m.receiverId === repId)
          .reduce((s, m) => s + Number(m.amount || 0), 0)
          .toFixed(2)
      );

      return {
        representative: isRepViewer
          ? {
              ...repItem,
              commissionRate: undefined,
              notes: undefined,
            }
          : repItem,
        balanceSummary: {
          openingBalance,
          currentBalance,
          owedByRep,
          owedToRep,
          direction,
          statusLabel,
          issuedToRepTotal,
          receivedToCompanyTotal,
          pendingTransfersCount: movements.filter((m) => m.status === 'awaiting_receipt').length,
        },
        movements,
      };
    },
    [data.representatives, data.repTransfers, currentUser?.role]
  );

  const getSupplierStatement = useCallback(
    async (supplierId: string): Promise<SupplierStatementResponse | null> => {
      if (!supplierId) return null;
      try {
        const res = await apiRequest<{ ok: boolean; statement: SupplierStatementResponse }>(
          `/api/admin/suppliers/${supplierId}/statement`
        );
        if (res?.statement) return res.statement;
      } catch {
        // fallback cleanly to local offline computation below
      }
      const supp = data.suppliers.find((s) => s.id === supplierId);
      if (!supp) return null;
      const suppInvoices = (data.invoices || [])
        .filter((i) => i.supplierId === supplierId && i.type === 'purchase' && i.status === 'confirmed')
        .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
      const suppReturns = (data.invoiceReturns || [])
        .filter((r) => r.partyId === supplierId && r.type === 'purchase_return');
      const suppPayments = (data.financialTransactions || [])
        .filter((tx) => (tx.partyId === supplierId || (tx as any).relatedEntityId === supplierId) && tx.type === 'supplier_payment');
      const confirmedIds = new Set(suppInvoices.map((i) => i.id));
      const rawEntries: Array<any> = [];
      const openBal = Number(supp.openingBalance || 0);
      if (openBal !== 0) {
        rawEntries.push({
          id: `OPEN-${supp.id}`,
          docId: supp.id,
          docType: 'opening_balance',
          date: (supp.createdAt || '').split('T')[0] || '-',
          sortKey: `0000-${supp.createdAt || ''}`,
          docNumber: supp.code || '-',
          type: 'opening_balance',
          label: tr('رصيد افتتاحي للمورد', 'Supplier Opening Balance'),
          description: openBal > 0
            ? tr('رصيد افتتاحي مستحق للمورد (علينا)', 'Opening Balance Payable to Supplier')
            : tr('رصيد افتتاحي مقدم عند المورد (لنا)', 'Opening Advance Credit at Supplier'),
          credit: openBal > 0 ? openBal : 0,
          debit: openBal < 0 ? Math.abs(openBal) : 0,
          paidAmount: 0,
          remainingAmount: 0,
        });
      }
      for (const inv of suppInvoices) {
        const nonSettlePaid = Array.isArray(inv.payments) && inv.payments.length > 0
          ? inv.payments.filter((p: any) => p.paymentMethod !== 'advance_settlement').reduce((s, p) => s + Number(p.amount || 0), 0)
          : Number(inv.paidAtInvoice ?? inv.paidAmount ?? 0);
        rawEntries.push({
          id: `PINV-${inv.id}`,
          docId: inv.id,
          docType: 'purchase',
          date: inv.date || '',
          sortKey: `${inv.date || ''}-${inv.createdAt || inv.id}`,
          docNumber: inv.invoiceNumber,
          type: 'purchase_invoice',
          label: tr(`فاتورة مشتريات (${inv.items?.length || 0} صنف)`, `Purchase Invoice (${inv.items?.length || 0} items)`),
          description: tr(`إجمالي المشتريات ${inv.grandTotal}`, `Total Purchases ${inv.grandTotal}`),
          credit: Number(inv.grandTotal || 0),
          debit: nonSettlePaid,
          paidAmount: Number(inv.paidAmount || 0),
          remainingAmount: Number(inv.remainingAmount || 0),
        });
      }
      for (const tx of suppPayments) {
        if (tx.relatedDocType === 'purchase' && tx.relatedDocId && confirmedIds.has(tx.relatedDocId)) continue;
        rawEntries.push({
          id: `SPAY-${tx.id}`,
          docId: tx.id,
          docType: 'supplier_payment',
          date: tx.date || '',
          sortKey: `${tx.date || ''}-${tx.createdAt || tx.id}`,
          docNumber: tx.transactionNumber || tx.id,
          type: 'supplier_payment',
          label: tr('سند صرف / سداد للمورد', 'Supplier Payment Voucher'),
          description: tx.description ? tr(tx.description) : tr('دفعة مسددة للمورد', 'Payment Made to Supplier'),
          credit: 0,
          debit: Number(tx.amount || 0),
          paidAmount: Number(tx.amount || 0),
          remainingAmount: 0,
        });
      }
      for (const ret of suppReturns) {
        rawEntries.push({
          id: `PRET-${ret.id}`,
          docId: ret.id,
          docType: 'purchase_return',
          date: ret.date || '',
          sortKey: `${ret.date || ''}-${ret.createdAt || ret.id}`,
          docNumber: ret.returnNumber,
          type: 'purchase_return',
          label: tr('مرتجع مشتريات', 'Purchase Return'),
          description: ret.reason || tr(`مرتجع على فاتورة ${ret.originalInvoiceNumber || '-'}`, `Return on Invoice ${ret.originalInvoiceNumber || '-'}`),
          credit: 0,
          debit: ret.refundType === 'balance' ? Number(ret.grandTotal || 0) : 0,
          paidAmount: ret.refundType === 'cash' ? Number(ret.grandTotal || 0) : 0,
          remainingAmount: 0,
        });
      }
      rawEntries.sort((a, b) => String(a.sortKey).localeCompare(String(b.sortKey)));
      let run = 0;
      let totalCredit = 0;
      let totalDebit = 0;
      const entries = rawEntries.map(({ sortKey: _s, ...entry }) => {
        totalCredit += Number(entry.credit || 0);
        totalDebit += Number(entry.debit || 0);
        run += Number(entry.credit || 0) - Number(entry.debit || 0);
        return { ...entry, runningBalance: Number(run.toFixed(2)) };
      });
      const totalPurchases = suppInvoices.reduce((s, i) => s + Number(i.grandTotal || 0), 0);
      const totalPaid =
        suppInvoices.reduce((s, i) => {
          const cashPart = Array.isArray(i.payments) && i.payments.length > 0
            ? i.payments.filter((p: any) => p.paymentMethod !== 'advance_settlement').reduce((ps, p) => ps + Number(p.amount || 0), 0)
            : Number(i.paidAtInvoice ?? i.paidAmount ?? 0);
          return s + cashPart;
        }, 0) +
        suppPayments
          .filter((tx) => !(tx.relatedDocType === 'purchase' && tx.relatedDocId && confirmedIds.has(tx.relatedDocId)))
          .reduce((s, tx) => s + Number(tx.amount || 0), 0);
      const curBal = Number(supp.currentBalance || 0);
      const lastInv = [...suppInvoices].sort((a, b) => (b.date || '').localeCompare(a.date || ''))[0];
      return {
        supplier: supp,
        invoices: suppInvoices,
        returns: suppReturns,
        summary: {
          openingBalance: openBal,
          totalPurchases: Number(totalPurchases.toFixed(2)),
          totalCredit: Number(totalCredit.toFixed(2)),
          totalDebit: Number(totalDebit.toFixed(2)),
          totalPaid: Number(totalPaid.toFixed(2)),
          currentBalance: curBal,
          payableAmount: curBal > 0 ? curBal : 0,
          advanceCreditAmount: curBal < 0 ? Math.abs(curBal) : 0,
          balanceDirection: curBal > 0.005 ? 'payable' : curBal < -0.005 ? 'advance' : 'settled',
          invoicesCount: suppInvoices.length,
          returnsCount: suppReturns.length,
          lastInvoiceDate: lastInv?.date || null,
          lastInvoiceNumber: lastInv?.invoiceNumber || null,
          lastTransactionDate: entries[entries.length - 1]?.date || null,
        },
        entries,
      };
    },
    [data.suppliers, data.invoices, data.invoiceReturns, data.financialTransactions]
  );

  const getCustomerPriceHistory = useCallback(
    async (customerId: string, productId?: string): Promise<Record<string, CustomerPriceHistoryEntry[]>> => {
      if (!customerId) return {};
      if (currentUser?.role !== 'admin' && currentUser?.permissions?.canViewCustomerPriceHistory === false) return {};
      const cust = data.customers.find((c) => c.id === customerId) || null;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return deriveCustomerPriceHistoryFromLocalData({
          customerId,
          productId,
          invoices: data.invoices,
          invoiceReturns: data.invoiceReturns,
          customer: cust,
        });
      }
      try {
        const qs = productId ? `?productId=${encodeURIComponent(productId)}` : '';
        const res = await apiRequest<{ ok: boolean; priceHistory: Record<string, CustomerPriceHistoryEntry[]> }>(
          `/api/customers/${customerId}/price-history${qs}`,
          { timeoutMs: 4000 }
        );
        return mergeServerAndLocalPendingPriceHistory({
          serverMap: res.priceHistory || {},
          customerId,
          productId,
          invoices: data.invoices,
          invoiceReturns: data.invoiceReturns,
          customer: cust,
        });
      } catch (error) {
        // Never turn an authorization/not-found/rate-limit denial into a local-cache disclosure.
        if (
          error instanceof ApiError &&
          ([401, 403, 404, 429].includes(error.status) || error.code === 'FORBIDDEN_PRICE_HISTORY')
        ) {
          return {};
        }
        return deriveCustomerPriceHistoryFromLocalData({
          customerId,
          productId,
          invoices: data.invoices,
          invoiceReturns: data.invoiceReturns,
          customer: cust,
        });
      }
    },
    [currentUser?.role, currentUser?.permissions?.canViewCustomerPriceHistory, data.customers, data.invoices, data.invoiceReturns]
  );

  const getSupplierPriceHistory = useCallback(
    async (supplierId: string, productId?: string): Promise<Record<string, SupplierPriceHistoryEntry[]>> => {
      if (!supplierId) return {};
      try {
        const res = await fetchSupplierPriceHistoryApi(supplierId, productId);
        return res.priceHistory || (res as any).history || {};
      } catch {
        // Fallback strictly from local confirmed purchase invoices, newest first
        const map: Record<string, SupplierPriceHistoryEntry[]> = {};
        const confirmed = (data.invoices || [])
          .filter((inv) => inv.type === 'purchase' && inv.status === 'confirmed' && inv.supplierId === supplierId)
          .slice()
          .sort((a, b) => new Date(b.createdAt || b.date).getTime() - new Date(a.createdAt || a.date).getTime());
        for (const inv of confirmed) {
          for (const it of inv.items || []) {
            if (productId && it.productId !== productId) continue;
            if (!map[it.productId]) map[it.productId] = [];
            if (map[it.productId].length >= 3) continue;
            map[it.productId].push({
              price: Number(it.unitPrice || 0),
              unit: it.unit || '',
              unitFactor: Number(it.unitFactor || 1),
              date: inv.date || String(inv.createdAt || '').slice(0, 10),
              invoiceId: inv.id,
              invoiceNumber: inv.invoiceNumber,
            });
          }
        }
        return map;
      }
    },
    [data.invoices]
  );

  const getSendReceiveActivityLog = useCallback(
    async (params?: { dateFrom?: string; dateTo?: string; repId?: string; operationType?: string; status?: string; docNumber?: string }): Promise<SendReceiveActivityLogResponse | null> => {
      try {
        return await fetchSendReceiveActivityLogApi(params);
      } catch {
        return null;
      }
    },
    []
  );

  const getSyncSourceDocument = useCallback(async (docType: string, docId: string) => {
    try {
      return await fetchSyncSourceDocumentApi(docType, docId);
    } catch {
      return null;
    }
  }, []);

  // Offline Queue Helper
  // Branch <-> Representative explicit manual handoff operations (manual for ALL roles)
  const MANUAL_HANDOFF_OPS = new Set<SyncQueueItem['operationType']>([
    'create_rep_transfer',
    'confirm_rep_transfer',
    'reject_rep_transfer' as SyncQueueItem['operationType'],
    'create_rep_item_transfer',
    'confirm_custody_receipt',
    'record_custody_delivery',
    'record_custody_return',
    'execute_cash_operation',
  ]);

  // Representative commercial operations are held until explicit manual Send; other roles perform direct user-initiated saves
  const REP_BATCH_HOLD_OPS = new Set<SyncQueueItem['operationType']>([
    'create_order',
    'create_sales_invoice',
    'create_sales_quote',
    'edit_sales_invoice',
    'create_purchase_invoice',
    'send_purchase_invoice',
    'edit_purchase_invoice',
    'delete_purchase_draft',
    'create_invoice_return',
    'create_purchase_return',
    'create_purchase_return_request',
    'create_sales_return_request',
    'convert_quote_to_invoice',
    'confirm_draft_invoice',
    'cancel_invoice',
    'add_invoice_payment',
    'record_customer_payment',
    'record_order_advance',
    'update_order_delivery',
    'advance_order_stage',
    'create_customer',
    'update_customer',
    'update_supplier',
    'update_product',
    'adjust_stock',
    'record_damaged_stock',
    'transfer_stock',
    'create_rep_transfer',
    'confirm_rep_transfer',
    'create_rep_item_transfer',
    'confirm_custody_receipt',
    'record_custody_delivery',
    'record_custody_return',
  ]);

  const shouldHoldForManualDispatch = (
    userRole: User['role'],
    operationType: SyncQueueItem['operationType'],
    payload?: Record<string, any>
  ): boolean => {
    if (MANUAL_HANDOFF_OPS.has(operationType)) return true;
    if (
      (operationType === 'stock_transfer_create' || operationType === 'stock_transfer_execute') &&
      (Boolean(payload?.sourceRepId) || Boolean(payload?.targetRepId))
    ) {
      return true;
    }
    if (operationType === 'send_purchase_invoice' && (userRole === 'representative' || payload?.dispatchStatus === 'sent')) {
      return true;
    }
    if (isAutoDeltaPushBlocked({ operationType, payload }, userRole)) {
      return true;
    }
    return userRole === 'representative' && REP_BATCH_HOLD_OPS.has(operationType);
  };

  const queueOfflineOp = useCallback(
    async (params: {
      operationId?: string;
      operationType: SyncQueueItem['operationType'];
      entityType: string;
      entityId?: string;
      localId?: string;
      summaryAr: string;
      payload: Record<string, any>;
    }) => {
      if (!currentUser) throw new Error(tr('المستخدم غير مسجل', 'User is not logged in'));
      const sqliteReady = isRealSqliteAvailable();
      if (!sqliteReady) {
        throw new Error(tr('قاعدة SQLite المحلية غير متاحة؛ تم إيقاف العملية دون حفظ جزئي أو استخدام بديل.', 'Local SQLite is unavailable; the operation was stopped without partial persistence or fallback.'));
      }
      const existingSnap = await localDb.getSnapshot(currentUser.id);
      const holdForDispatchBatch = shouldHoldForManualDispatch(
        currentUser.role,
        params.operationType,
        params.payload
      );
      const existingQueue = await localDb.listSyncQueue(currentUser.id);
      const queued = await enqueueSyncOperation({
        userId: currentUser.id,
        ...params,
        holdForDispatchBatch,
        dispatchStage: holdForDispatchBatch ? 'محفوظة محليًا' : undefined,
        skipPersist: sqliteReady,
      });
      const updatedQueue = [
        ...existingQueue.filter((q) => q.operationId !== queued.operationId),
        queued,
      ].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));

      const cleanBaseline =
        existingSnap?.data?.dbState || baselineDbStateRef.current || data;
      if (!baselineDbStateRef.current) {
        baselineDbStateRef.current = cleanBaseline;
      }
      const nextEffective = overlayPendingQueueOnState(cleanBaseline, updatedQueue);

      // Collect mutated entities and commit BOTH outbox operation + entity state updates in ONE atomic SQLite transaction
      const diffProducts = (nextEffective.products || []).filter((p) => {
        const prev = (data.products || []).find((op) => op.id === p.id);
        return !prev || JSON.stringify(prev) !== JSON.stringify(p);
      });
      const deletedProductIds =
        params.operationType === 'delete_product' && (params.entityId || params.payload?.productId)
          ? [String(params.entityId || params.payload.productId)]
          : [];
      const diffCustomers = (nextEffective.customers || []).filter((c) => {
        const prev = (data.customers || []).find((oc) => oc.id === c.id);
        return !prev || JSON.stringify(prev) !== JSON.stringify(c);
      });
      const diffSuppliers = (nextEffective.suppliers || []).filter((s) => {
        const prev = (data.suppliers || []).find((os) => os.id === s.id);
        return !prev || JSON.stringify(prev) !== JSON.stringify(s);
      });
      const diffCashboxes = (nextEffective.cashboxes || []).filter((cb) => {
        const prev = (data.cashboxes || []).find((ocb) => ocb.id === cb.id);
        return !prev || JSON.stringify(prev) !== JSON.stringify(cb);
      });
      const diffWarehouses = (nextEffective.warehouses || []).filter((w) => {
        const prev = (data.warehouses || []).find((ow) => ow.id === w.id);
        return !prev || JSON.stringify(prev) !== JSON.stringify(w);
      });
      const diffInvoices = (nextEffective.invoices || []).filter((inv) => {
        const prev = (data.invoices || []).find((oi) => oi.id === inv.id);
        return !prev || JSON.stringify(prev) !== JSON.stringify(inv);
      });
      const deletedInvoiceIds =
        params.operationType === 'delete_purchase_draft' && (params.entityId || params.payload?.invoiceId)
          ? [String(params.entityId || params.payload.invoiceId)]
          : [];
      const diffReturns = (nextEffective.invoiceReturns || []).filter((r) => {
        const prev = (data.invoiceReturns || []).find((or) => or.id === r.id);
        return !prev || JSON.stringify(prev) !== JSON.stringify(r);
      });
      const diffFinTxs = (nextEffective.financialTransactions || []).filter(
        (tx) => !(data.financialTransactions || []).some((otx) => otx.id === tx.id)
      );
      const diffExp = (nextEffective.expenseIncomes || []).filter(
        (ex) => !(data.expenseIncomes || []).some((oex) => oex.id === ex.id)
      );
      const diffStockMv = (nextEffective.stockMovements || []).filter(
        (mv) => !(data.stockMovements || []).some((omv) => omv.id === mv.id)
      );

      try {
        await localDb.commitOfflineAtomic({
          operation: queued,
          products: diffProducts,
          deletedProductIds,
          customers: diffCustomers,
          suppliers: diffSuppliers,
          cashboxes: diffCashboxes,
          warehouses: diffWarehouses,
          invoices: diffInvoices,
          deletedInvoiceIds,
          returns: diffReturns,
          financialTransactions: diffFinTxs,
          expenseIncomes: diffExp,
          stockMovements: diffStockMv,
        });
      } catch (atomicErr: any) {
        logDiagnostic({
          category: 'sync_issue',
          severity: 'error',
          source: 'DataContext.queueOfflineOp',
          message:
            atomicErr?.message ||
            tr('فشل الحفظ المحلي في قاعدة بيانات SQLite', 'Failed to commit offline transaction in SQLite'),
          details: {
            operationType: params.operationType,
            entityType: params.entityType,
            operationId: queued.operationId,
          },
        });
        throw atomicErr;
      }

      setSyncQueue(updatedQueue);
      setData((prev) => ({
        ...nextEffective,
        migrationLogs: prev.migrationLogs || [],
      }));

      const meta = snapshotMetaRef.current;
      const currentInstallationId =
        existingSnap?.installationId || meta.installationId || getStoredInstallationId() || undefined;
      await localDb
        .saveSnapshot({
          userId: currentUser.id,
          scope:
            existingSnap?.scope ||
            (currentUser.role === 'customer'
              ? 'customer'
              : currentUser.role === 'representative'
              ? 'representative'
              : 'staff'),
          serverOrigin: existingSnap?.serverOrigin || normalizeServerOrigin(getConfiguredApiBaseUrl()),
          installationId: currentInstallationId,
          cachedAt: new Date().toISOString(),
          serverTime: existingSnap?.serverTime || meta.serverTime,
          user: existingSnap?.user || currentUser,
          customerProfile: existingSnap?.customerProfile ?? meta.customerProfile ?? null,
          representativeProfile: existingSnap?.representativeProfile ?? meta.representativeProfile ?? null,
          mobileConfig: existingSnap?.mobileConfig ?? meta.mobileConfig,
          data: {
            ...(existingSnap?.data || {}),
            dbState: cleanBaseline,
            customerStatement: customerStatement ?? existingSnap?.data?.customerStatement ?? null,
            publishedStorefront:
              existingSnap?.data?.publishedStorefront ?? meta.publishedStorefront ?? publishedStorefront,
            publishedMarketing:
              existingSnap?.data?.publishedMarketing ?? meta.publishedMarketing ?? publishedMarketing,
            customerFavorites:
              customerFavorites.length > 0
                ? customerFavorites
                : existingSnap?.data?.customerFavorites ?? meta.customerFavorites,
          },
        })
        .catch(() => {});

      setNetworkStatus(isCurrentlyOffline() ? 'disconnected' : 'pending');
      if (isCurrentlyOffline()) {
        setIsServerReachable(false);
      }
      return queued;
    },
    [currentUser, customerStatement, publishedStorefront, publishedMarketing, customerFavorites, data, isCurrentlyOffline]
  );

  const refreshDispatches = useCallback(async () => {
    if (!isAuthenticated || !currentUser || currentUser.role === 'customer') return;
    try {
      const [batchesRes, recipRes] = await Promise.all([
        apiRequest<{ ok: boolean; batches: SyncDispatchBatch[] }>('/api/sync/dispatches'),
        apiRequest<{ ok: boolean; recipients: DispatchRecipientOption[] }>('/api/sync/dispatches/recipients').catch(() => ({
          ok: true,
          recipients: dispatchRecipients,
        })),
      ]);
      const serverBatches = Array.isArray(batchesRes?.batches) ? batchesRes.batches : [];
      const localBatches = await localDb.listDispatchBatches(currentUser.id);
      const merged = [...serverBatches];
      for (const lb of localBatches) {
        if (
          !merged.some((sb) => sb.id === lb.id || (lb.clientBatchUuid && sb.clientBatchUuid === lb.clientBatchUuid)) &&
          (lb.isLocalOnly ||
            lb.isConfirmedSendQueued ||
            lb.sendStatus === 'فشل الإرسال' ||
            lb.sendStatus === 'جاهزة للإرسال' ||
            lb.sendStatus === 'جاري الإرسال')
        ) {
          merged.unshift(lb);
        }
      }
      await localDb.saveDispatchBatches(currentUser.id, merged);
      setSyncDispatchBatches(merged);
      if (Array.isArray(recipRes?.recipients)) {
        setDispatchRecipients(recipRes.recipients);
      }
    } catch {
      // ignore if offline; keep local cached batches
    }
  }, [isAuthenticated, currentUser, dispatchRecipients]);

  const createAndSendDispatchBatch = useCallback(
    async (params: {
      selectedOperations: SyncQueueItem[];
      recipientUserId: string;
      notes?: string;
      existingDraftBatch?: SyncDispatchBatch;
    }) => {
      if (!currentUser) return { success: false, error: tr('المستخدم غير مسجل', 'User is not logged in') };
      const recipient =
        dispatchRecipients.find((r) => r.id === params.recipientUserId) ||
        (params.existingDraftBatch
          ? {
              id: params.existingDraftBatch.recipientUserId,
              fullName: params.existingDraftBatch.recipientName,
              role: params.existingDraftBatch.recipientRole || 'admin',
            }
          : undefined);
      if (!recipient) {
        return { success: false, error: tr('يرجى اختيار الموظف المستلم من القائمة', 'Please select the receiving employee from the list') };
      }
      if (!Array.isArray(params.selectedOperations) || params.selectedOperations.length === 0) {
        return { success: false, error: tr('يرجى تحديد عملية واحدة على الأقل لإرسالها', 'Please select at least one operation to send') };
      }
      const repProfile = (data.representatives || []).find((r) => r.userId === currentUser.id);
      isSyncingRef.current = true;
      setIsSyncing(true);
      setNetworkStatus('synchronizing');
      setSendProgressPercent(10);
      setSendProgressStage(tr('جاري تجهيز الدفعة الرسمية للإرسال...', 'Preparing official batch to send...'));
      try {
        const res = await sendDispatchBatchToServer({
          userId: currentUser.id,
          senderName: currentUser.fullName || currentUser.username,
          representativeId: repProfile?.id,
          representativeName: repProfile?.name,
          selectedOperations: params.selectedOperations,
          recipient,
          notes: params.notes,
          existingDraftBatch: params.existingDraftBatch,
          onProgress: (p: SyncProgressUpdate) => {
            setSendProgressPercent(p.percent);
            setSendProgressStage(p.stage);
          },
        });
        await refreshQueueAndConflictsFromLocal(currentUser.id);
        await refreshSyncStatsFromLocal();
        const updatedBatches = await localDb.listDispatchBatches(currentUser.id);
        setSyncDispatchBatches(updatedBatches);
        if (res.authRevoked) {
          await handleServerAuthRevoked(res.error);
          return { success: false, batch: res.batch, error: res.error };
        }
        if (res.ok) {
          await commitSyncedOpsToLocalSnapshot(currentUser.id, params.selectedOperations);
          await refreshQueueAndConflictsFromLocal(currentUser.id);
          await refreshSyncStatsFromLocal();
          return { success: true, batch: res.batch };
        }
        setNetworkStatus(res.queuedOfflineConfirmed ? 'disconnected' : 'pending');
        return {
          success: false,
          queuedOfflineConfirmed: Boolean(res.queuedOfflineConfirmed),
          batch: res.batch,
          error: res.error,
        };
      } finally {
        isSyncingRef.current = false;
        setIsSyncing(false);
        window.setTimeout(() => {
          setSendProgressPercent(0);
          setSendProgressStage('');
        }, 600);
      }
    },
    [currentUser, dispatchRecipients, data.representatives, commitSyncedOpsToLocalSnapshot, refreshQueueAndConflictsFromLocal, refreshSyncStatsFromLocal, handleServerAuthRevoked]
  );

  const retryDispatchBatch = useCallback(
    async (batch: SyncDispatchBatch) => {
      // The server snapshot contains accepted operations only. Failed operations
      // are deliberately retained in the local queue and linked to the authoritative
      // batch id; always source retries from that queue, never from the success snapshot.
      const failedLocalOps = syncQueue.filter(
        (q) => q.dispatchBatchId === batch.id && q.status === 'failed'
      );
      const ops = failedLocalOps;
      return createAndSendDispatchBatch({
        selectedOperations: ops,
        recipientUserId: batch.recipientUserId,
        notes: batch.notes,
        existingDraftBatch: batch,
      });
    },
    [createAndSendDispatchBatch, syncQueue]
  );

  const markDispatchReceiving = useCallback(
    async (batchId: string) => {
      try {
        const res = await apiRequest<{ ok: boolean; batch: SyncDispatchBatch }>(
          `/api/sync/dispatches/${batchId}/mark-receiving`,
          { method: 'POST' }
        );
        await refreshDispatches();
        return { success: true, batch: res.batch };
      } catch (err: any) {
        return { success: false, error: err?.message || tr('تعذر تحديث حالة قيد الاستلام', 'Could not update receiving status') };
      }
    },
    [refreshDispatches]
  );

  const confirmDispatchReceipt = useCallback(
    async (
      batchId: string,
      receiptNotesOrOptions:
        | string
        | {
            receiptNotes?: string;
            hasDiscrepancy?: boolean;
            discrepancyNote?: string;
          } = ''
    ) => {
      try {
        const opts =
          typeof receiptNotesOrOptions === 'string'
            ? { receiptNotes: receiptNotesOrOptions }
            : receiptNotesOrOptions || {};
        const res = await apiRequest<{ ok: boolean; batch: SyncDispatchBatch }>(
          `/api/sync/dispatches/${batchId}/confirm-receipt`,
          {
            method: 'POST',
            body: {
              receiptNotes: opts.receiptNotes || '',
              hasDiscrepancy: Boolean(opts.hasDiscrepancy),
              discrepancyNote: opts.discrepancyNote || '',
              deviceId: getOrCreatePersistentDeviceId(),
            },
            idempotencyKey: generateId('CONF-DSP'),
          }
        );
        await refreshDispatches();
        await loadRoleScopedData();
        return { success: true, batch: res.batch };
      } catch (err: any) {
        return { success: false, error: err?.message || tr('تعذر تأكيد استلام الدفعة', 'Could not confirm batch receipt') };
      }
    },
    [refreshDispatches, loadRoleScopedData]
  );

  const failDispatchReceipt = useCallback(
    async (batchId: string, reason: string) => {
      try {
        const res = await apiRequest<{ ok: boolean; batch: SyncDispatchBatch }>(
          `/api/sync/dispatches/${batchId}/fail-receipt`,
          {
            method: 'POST',
            body: {
              reason,
              deviceId: getOrCreatePersistentDeviceId(),
            },
          }
        );
        await refreshDispatches();
        return { success: true, batch: res.batch };
      } catch (err: any) {
        return { success: false, error: err?.message || tr('تعذر تسجيل تعذر الاستلام', 'Could not record receipt failure') };
      }
    },
    [refreshDispatches]
  );

  const resolveSyncConflict = async (
    conflictId: string,
    action: 'keep_server' | 'apply_local' | 'dismiss',
    resolutionNotes?: string
  ) => {
    try {
      await apiRequest(`/api/sync/conflicts/${conflictId}/resolve`, {
        method: 'POST',
        body: { action, resolutionNotes },
      });
      // Resolving a conflict record is not proof that the original business
      // operation was applied on the server. Keep the local queue outcome intact;
      // only an authoritative operation result may transition it to "synced".
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || tr('تعذر معالجة تعارض المزامنة', 'Could not resolve sync conflict') };
    }
  };

  // Backup Export & Restore
  const exportBackup = async () => {
    const res = await apiRequest<{ ok: boolean; backup: any }>('/api/admin/backup/export');
    const json = JSON.stringify(res.backup, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `TEJARTY_STORE_BACKUP_${new Date().toISOString().split('T')[0]}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importBackup = async (fileContent: string): Promise<{ success: boolean; error?: string }> => {
    try {
      const parsed = JSON.parse(fileContent);
      await apiRequest('/api/admin/backup/restore', {
        method: 'POST',
        body: { backup: parsed },
      });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || tr('ملف النسخة الاحتياطية غير صالح أو فشل الاستعادة', 'Invalid backup file or restore failed') };
    }
  };

  const resetSystemToFresh = async () => {
    // Intentionally disabled in production for safety
  };

  // Products & Categories
  const addProduct = async (
    product: Omit<Product, 'id' | 'createdAt'> & { codeAutoGenerated?: boolean; idempotencyKey?: string }
  ): Promise<Product> => {
    const { idempotencyKey: providedIdemKey, ...productPayload } = product;
    const idempotencyKey = String(providedIdemKey || '').trim() || generateId('PRD');
    const queueLocalCreateProduct = async (): Promise<Product> => {
      const localProdId = generateId('PRD-LOC');
      const deviceId = getOrCreatePersistentDeviceId();
      const codeAutoGenerated = Boolean(productPayload.codeAutoGenerated || !String(productPayload.code || '').trim());
      const offlineCode =
        String(productPayload.code || '').trim() ||
        generateClientUniqueProductCode(data.products, { offlineDeviceId: deviceId });
      const finalCode = data.products.some(
        (p) => String(p.code || '').trim().toLowerCase() === offlineCode.toLowerCase()
      )
        ? generateClientUniqueProductCode(data.products, { offlineDeviceId: deviceId })
        : offlineCode;
      const createdAt = new Date().toISOString();
      const baseSell = Number(productPayload.sellingPrice || 0);
      const wholesaleSell =
        productPayload.wholesaleSellingPrice !== undefined
          ? Number(productPayload.wholesaleSellingPrice || 0)
          : baseSell;
      const retailSell =
        productPayload.retailSellingPrice !== undefined
          ? Number(productPayload.retailSellingPrice || 0)
          : baseSell;
      const localProd: Product = {
        ...(productPayload as Product),
        id: localProdId,
        code: finalCode,
        barcode: String(productPayload.barcode || ''),
        name: String(productPayload.name || '').trim(),
        category: String(productPayload.category || 'عام').trim() || 'عام',
        baseUnit: String(productPayload.baseUnit || 'قطعة').trim() || 'قطعة',
        units: Array.isArray(productPayload.units) ? productPayload.units : [],
        purchasePrice: Number(productPayload.purchasePrice || 0),
        sellingPrice: baseSell,
        wholesaleSellingPrice: wholesaleSell,
        retailSellingPrice: retailSell,
        wholesaleVisible: productPayload.wholesaleVisible !== false,
        retailVisible: productPayload.retailVisible !== false,
        minStockLevel: Number(productPayload.minStockLevel || 0),
        stockPerWarehouse: { ...(productPayload.stockPerWarehouse || {}) },
        status: productPayload.status === 'archived' ? 'archived' : 'active',
        notes: String(productPayload.notes || ''),
        createdAt,
        syncStatus: 'pending',
      };
      await queueOfflineOp({
        operationId: idempotencyKey,
        operationType: 'create_product',
        entityType: 'product',
        entityId: localProdId,
        localId: localProdId,
        summaryAr: `إضافة صنف محليًا: ${localProd.name} (${localProd.code})`,
        payload: {
          ...localProd,
          codeAutoGenerated,
        },
      });
      return localProd;
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalCreateProduct();
    }
    try {
      const res = await apiRequest<{ ok: boolean; product: Product }>('/api/products', {
        method: 'POST',
        body: productPayload,
        idempotencyKey,
      });
      await loadRoleScopedData();
      return res.product;
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCreateProduct();
      }
      throw err;
    }
  };

  const updateProduct = async (id: string, updates: Partial<Product>) => {
    const existing = data.products.find((pr) => pr.id === id);
    const body = { ...updates, baseVersion: updates.version ?? existing?.version ?? 1 };
    const queueLocalUpdateProduct = async () => {
      await queueOfflineOp({
        operationType: 'update_product',
        entityType: 'product',
        entityId: id,
        summaryAr: `تحديث بيانات الصنف محليًا: ${updates.name || existing?.name || id}`,
        payload: { productId: id, ...body },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalUpdateProduct();
    }
    try {
      const res = await apiRequest<{ ok?: boolean; product?: Product }>(`/api/products/${id}`, { method: 'PUT', body });
      await loadRoleScopedData();
      return { success: true, product: res?.product };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalUpdateProduct();
      }
      throw err;
    }
  };

  const deleteProduct = async (id: string) => {
    const existing = data.products.find((pr) => pr.id === id);
    const queueLocalDeleteProduct = async () => {
      await queueOfflineOp({
        operationType: 'delete_product',
        entityType: 'product',
        entityId: id,
        summaryAr: `حذف صنف محليًا: ${existing?.name || id}`,
        payload: { productId: id },
      });
      return { success: true, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalDeleteProduct();
    }
    try {
      await apiRequest(`/api/products/${id}`, { method: 'DELETE' });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalDeleteProduct();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر حذف الصنف', 'Could not delete item') };
    }
  };

  const deleteImportedProducts = async (payload: { batchId?: string; deleteAllImported?: boolean } = {}) => {
    try {
      const res = await apiRequest<{
        ok: boolean;
        deletedCount: number;
        skippedCount: number;
        skippedItems: Array<{ id: string; name: string; code: string }>;
      }>('/api/products/delete-imported', {
        method: 'POST',
        body: payload,
      });
      await loadRoleScopedData();
      return {
        success: true,
        deletedCount: res.deletedCount,
        skippedCount: res.skippedCount,
        skippedItems: res.skippedItems || [],
      };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر حذف الأصناف المستوردة', 'Could not delete imported items') };
    }
  };

  const toggleProductStatus = async (id: string) => {
    const prod = data.products.find((p) => p.id === id);
    if (!prod) return { success: false, error: tr('الصنف غير موجود', 'Item not found') };
    try {
      await updateProduct(id, { status: prod.status === 'active' ? 'archived' : 'active' });
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : undefined };
    }
  };

  const transferStock = async (productId: string, fromWarehouseId: string, toWarehouseId: string, quantity: number, notes: string) => {
    const idempotencyKey = generateId('STKTR');
    const queueLocalTransfer = async () => {
      const prod = data.products.find((pr) => pr.id === productId);
      await queueOfflineOp({
        operationId: idempotencyKey,
        operationType: 'transfer_stock',
        entityType: 'stock_transfer',
        entityId: productId,
        localId: idempotencyKey,
        summaryAr: `تحويل مخزني محلي (${prod?.name || productId})`,
        payload: { productId, fromWarehouseId, toWarehouseId, quantity, notes, idempotencyKey },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalTransfer();
    }
    try {
      await apiRequest('/api/inventory/transfer', {
        method: 'POST',
        body: { productId, fromWarehouseId, toWarehouseId, quantity, notes },
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalTransfer();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر التحويل المخزني', 'Stock transfer failed') };
    }
  };

  const adjustStock = async (productId: string, warehouseId: string, newQuantity: number, reason: string) => {
    const prod = data.products.find((pr) => pr.id === productId);
    const queueLocalAdjust = async () => {
      await queueOfflineOp({
        operationType: 'adjust_stock',
        entityType: 'stock_adjustment',
        entityId: productId,
        summaryAr: `تسوية جرد محلية (${prod?.name || productId}): ${newQuantity}`,
        payload: { productId, warehouseId, newQuantity, reason },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalAdjust();
    }
    try {
      await apiRequest('/api/inventory/adjust', {
        method: 'POST',
        body: { productId, warehouseId, newQuantity, reason },
      });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalAdjust();
      }
      throw err;
    }
  };

  const recordDamagedStock = async (productId: string, warehouseId: string, quantity: number, reason: string) => {
    const queueLocalDamage = async () => {
      const prod = data.products.find((pr) => pr.id === productId);
      await queueOfflineOp({
        operationType: 'record_damaged_stock',
        entityType: 'damaged_stock',
        entityId: productId,
        summaryAr: `تسجيل تالف مخزني محلي (${prod?.name || productId})`,
        payload: { productId, warehouseId, quantity, reason },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalDamage();
    }
    try {
      await apiRequest('/api/inventory/damaged', {
        method: 'POST',
        body: { productId, warehouseId, quantity, reason },
      });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalDamage();
      }
      throw err;
    }
  };

  const addProductGroup = async (name: string, description = '', image = '') => {
    const queueLocalGroup = async () => {
      const localId = generateId('GRP-LOC');
      const createdAt = new Date().toISOString();
      const productGroup: ProductGroup = {
        id: localId,
        name: String(name || '').trim(),
        description: String(description || '').trim(),
        ...(image ? { image } : {}),
        sortOrder: (data.productGroups || []).length,
        status: 'active',
        createdAt,
        updatedAt: createdAt,
      };
      await queueOfflineOp({
        operationType: 'create_product_group',
        entityType: 'product_group',
        entityId: localId,
        localId,
        summaryAr: `إضافة قسم رئيسي محليًا: ${productGroup.name}`,
        payload: productGroup,
      });
      return { success: true, productGroup, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalGroup();
    }
    try {
      const res = await apiRequest<{ ok: boolean; productGroup: ProductGroup }>('/api/products/groups', {
        method: 'POST',
        body: { name, description, ...(image ? { image } : {}) },
      });
      if (res?.productGroup) {
        setData((prev) => ({
          ...prev,
          productGroups: [...(prev.productGroups || []).filter((g) => g.id !== res.productGroup.id), res.productGroup],
        }));
      }
      await loadRoleScopedData();
      return { success: true, productGroup: res.productGroup };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalGroup();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إضافة القسم الرئيسي', 'Could not add department') };
    }
  };

  const updateProductGroup = async (id: string, updates: Partial<ProductGroup>) => {
    const existing = (data.productGroups || []).find((g) => g.id === id);
    const queueLocalUpdateGroup = async () => {
      await queueOfflineOp({
        operationType: 'update_product_group',
        entityType: 'product_group',
        entityId: id,
        summaryAr: `تحديث قسم رئيسي محليًا: ${updates.name || existing?.name || id}`,
        payload: { groupId: id, ...updates },
      });
      return {
        success: true,
        productGroup: existing ? { ...existing, ...updates } : undefined,
        queuedOffline: true,
      };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalUpdateGroup();
    }
    try {
      const res = await apiRequest<{ ok: boolean; productGroup: ProductGroup }>(`/api/products/groups/${id}`, {
        method: 'PUT',
        body: updates,
      });
      if (res?.productGroup) {
        setData((prev) => ({
          ...prev,
          productGroups: (prev.productGroups || []).map((g) => (g.id === id ? res.productGroup : g)),
        }));
      }
      await loadRoleScopedData();
      return { success: true, productGroup: res.productGroup };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalUpdateGroup();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحديث القسم الرئيسي', 'Could not update department') };
    }
  };

  const reorderProductGroups = async (orderedIds: string[]) => {
    try {
      await apiRequest('/api/products/groups/reorder', { method: 'POST', body: { orderedIds } });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إعادة ترتيب الأقسام الرئيسية', 'Could not reorder departments') };
    }
  };

  const deleteProductGroup = async (id: string) => {
    try {
      await apiRequest(`/api/products/groups/${id}`, { method: 'DELETE' });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر حذف القسم الرئيسي', 'Could not delete department') };
    }
  };

  const toggleProductGroupStatus = async (id: string) => {
    const grp = (data.productGroups || []).find((g) => g.id === id);
    if (!grp) return { success: false, error: tr('القسم الرئيسي غير موجود', 'Department not found') };
    return updateProductGroup(id, { status: grp.status === 'active' ? 'suspended' : 'active' });
  };

  const addCategory = async (name: string, description = '', groupId = '', image = '') => {
    const queueLocalCategory = async () => {
      const localId = generateId('CAT-LOC');
      const createdAt = new Date().toISOString();
      const grp = groupId ? (data.productGroups || []).find((g) => g.id === groupId) : undefined;
      const category: ProductCategory = {
        id: localId,
        name: String(name || '').trim(),
        groupId: groupId || undefined,
        groupName: grp?.name || '',
        description: String(description || '').trim(),
        ...(image ? { image } : {}),
        sortOrder: (data.categories || []).filter((c) => (c.groupId || '') === (groupId || '')).length,
        status: 'active',
        createdAt,
        updatedAt: createdAt,
      };
      await queueOfflineOp({
        operationType: 'create_category',
        entityType: 'category',
        entityId: localId,
        localId,
        summaryAr: `إضافة مجموعة محليًا: ${category.name}`,
        payload: category,
      });
      return { success: true, category, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalCategory();
    }
    try {
      const res = await apiRequest<{ ok: boolean; category: ProductCategory }>('/api/products/categories', {
        method: 'POST',
        body: { name, description, ...(groupId ? { groupId } : {}), ...(image ? { image } : {}) },
      });
      if (res?.category) {
        setData((prev) => ({
          ...prev,
          categories: [...(prev.categories || []).filter((c) => c.id !== res.category.id), res.category],
        }));
      }
      await loadRoleScopedData();
      return { success: true, category: res.category };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCategory();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إضافة المجموعة', 'Could not add group') };
    }
  };

  const updateCategory = async (id: string, updates: Partial<ProductCategory>) => {
    const existing = (data.categories || []).find((c) => c.id === id);
    const queueLocalUpdateCategory = async () => {
      await queueOfflineOp({
        operationType: 'update_category',
        entityType: 'category',
        entityId: id,
        summaryAr: `تحديث مجموعة محليًا: ${updates.name || existing?.name || id}`,
        payload: { categoryId: id, ...updates },
      });
      return { success: true, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalUpdateCategory();
    }
    try {
      const res = await apiRequest<{ ok: boolean; category?: ProductCategory }>(`/api/products/categories/${id}`, { method: 'PUT', body: updates });
      if (res?.category) {
        setData((prev) => ({
          ...prev,
          categories: (prev.categories || []).map((c) => (c.id === id ? res.category! : c)),
        }));
      }
      await loadRoleScopedData();
      return { success: true, category: res?.category };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalUpdateCategory();
      }
      throw err;
    }
  };

  const reorderProductCategories = async (orderedIds: string[]) => {
    try {
      await apiRequest('/api/products/categories/reorder', { method: 'POST', body: { orderedIds } });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إعادة ترتيب المجموعات', 'Could not reorder groups') };
    }
  };

  const deleteCategory = async (id: string) => {
    try {
      await apiRequest(`/api/products/categories/${id}`, { method: 'DELETE' });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر حذف المجموعة', 'Could not delete group') };
    }
  };

  const toggleCategoryStatus = async (id: string) => {
    const cat = (data.categories || []).find((c) => c.id === id);
    if (!cat) return;
    await updateCategory(id, { status: cat.status === 'active' ? 'suspended' : 'active' });
  };

  const addProductUnit = async (name: string, shortCode = '', notes = '') => {
    const queueLocalUnit = async () => {
      const localId = generateId('UNT-LOC');
      const createdAt = new Date().toISOString();
      const productUnit: UnitCatalogItem = {
        id: localId,
        name: String(name || '').trim(),
        shortCode: String(shortCode || '').trim(),
        notes: String(notes || '').trim(),
        status: 'active',
        createdAt,
        updatedAt: createdAt,
      };
      await queueOfflineOp({
        operationType: 'create_product_unit',
        entityType: 'product_unit',
        entityId: localId,
        localId,
        summaryAr: `إضافة وحدة محليًا: ${productUnit.name}`,
        payload: productUnit,
      });
      return { success: true, productUnit, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalUnit();
    }
    try {
      const res = await apiRequest<{ ok: boolean; productUnit: UnitCatalogItem }>('/api/products/units', {
        method: 'POST',
        body: { name, shortCode, notes },
      });
      await loadRoleScopedData();
      return { success: true, productUnit: res.productUnit };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalUnit();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إضافة الوحدة', 'Could not add unit') };
    }
  };

  const updateProductUnit = async (id: string, updates: Partial<UnitCatalogItem>) => {
    const existing = (data.productUnits || []).find((u) => u.id === id);
    const queueLocalUpdateUnit = async () => {
      await queueOfflineOp({
        operationType: 'update_product_unit',
        entityType: 'product_unit',
        entityId: id,
        summaryAr: `تحديث وحدة محليًا: ${updates.name || existing?.name || id}`,
        payload: { unitId: id, ...updates },
      });
      return {
        success: true,
        productUnit: existing ? { ...existing, ...updates } : undefined,
        queuedOffline: true,
      };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalUpdateUnit();
    }
    try {
      const res = await apiRequest<{ ok: boolean; productUnit: UnitCatalogItem }>(`/api/products/units/${id}`, {
        method: 'PUT',
        body: updates,
      });
      await loadRoleScopedData();
      return { success: true, productUnit: res.productUnit };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalUpdateUnit();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحديث الوحدة', 'Could not update unit') };
    }
  };

  const deleteProductUnit = async (id: string) => {
    try {
      await apiRequest(`/api/products/units/${id}`, { method: 'DELETE' });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر حذف الوحدة', 'Could not delete unit') };
    }
  };

  const toggleProductUnitStatus = async (id: string) => {
    const unt = (data.productUnits || []).find((u) => u.id === id);
    if (!unt) return { success: false, error: tr('الوحدة غير موجودة', 'Unit not found') };
    return updateProductUnit(id, { status: unt.status === 'suspended' ? 'active' : 'suspended' });
  };

  // Warehouses
  const addWarehouse = async (wh: Omit<Warehouse, 'id'>) => {
    const queueLocalWh = async () => {
      const localId = generateId('WH-LOC');
      const warehouse: Warehouse = {
        id: localId,
        code: wh.code || localId.slice(-6),
        name: String(wh.name || '').trim(),
        location: wh.location || '',
        managerName: wh.managerName || wh.manager || '',
        phone: wh.phone || '',
        isDefault: Boolean(wh.isDefault),
        isRepWarehouse: Boolean(wh.isRepWarehouse),
        status: wh.status === 'suspended' ? 'suspended' : 'active',
      };
      await queueOfflineOp({
        operationType: 'create_warehouse',
        entityType: 'warehouse',
        entityId: localId,
        localId,
        summaryAr: `إضافة مستودع محليًا: ${warehouse.name}`,
        payload: warehouse,
      });
      return { success: true, warehouse, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalWh();
    }
    try {
      const res = await apiRequest<{ ok: boolean; warehouse: Warehouse }>('/api/inventory/warehouses', {
        method: 'POST',
        body: wh,
      });
      await loadRoleScopedData();
      return { success: true, warehouse: res.warehouse };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalWh();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إضافة المستودع', 'Could not add warehouse') };
    }
  };

  const updateWarehouse = async (id: string, updates: Partial<Warehouse>) => {
    const existing = data.warehouses.find((w) => w.id === id);
    const queueLocalUpdateWh = async () => {
      await queueOfflineOp({
        operationType: 'update_warehouse',
        entityType: 'warehouse',
        entityId: id,
        summaryAr: `تحديث مستودع محليًا: ${updates.name || existing?.name || id}`,
        payload: { warehouseId: id, ...updates },
      });
      return { success: true, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalUpdateWh();
    }
    try {
      await apiRequest(`/api/inventory/warehouses/${id}`, { method: 'PUT', body: updates });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalUpdateWh();
      }
      throw err;
    }
  };

  const toggleWarehouseStatus = async (id: string) => {
    const wh = data.warehouses.find((w) => w.id === id);
    if (!wh) return { success: false, error: tr('المستودع غير موجود', 'Warehouse not found') };
    try {
      await updateWarehouse(id, { status: wh.status === 'suspended' ? 'active' : 'suspended' });
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message };
    }
  };

  const ensureRepVanWarehouse = async (repName: string) => {
    try {
      const res = await apiRequest<{ ok: boolean; warehouse: Warehouse }>('/api/inventory/rep-van-warehouse', {
        method: 'POST',
        body: { repName },
      });
      await loadRoleScopedData();
      return { success: true, warehouse: res.warehouse };
    } catch (err: any) {
      return { success: false, error: err?.message };
    }
  };

  // Customers & Suppliers
  const addCustomer = async (custData: Omit<Customer, 'id' | 'createdAt' | 'currentBalance' | 'priceHistory'>): Promise<Customer> => {
    const queueLocalCreateCustomer = async (): Promise<Customer> => {
      const localId = generateId('CUS-LOC');
      const op = await queueOfflineOp({
        operationType: 'create_customer',
        entityType: 'customer',
        localId,
        summaryAr: `إضافة عميل محليًا: ${custData.shopName || custData.name}`,
        payload: { ...custData, localId },
      });
      return {
        id: localId,
        code: custData.code || `LOC-${op.operationId.slice(-4)}`,
        name: custData.name,
        shopName: custData.shopName,
        shopPhoto: custData.shopPhoto || custData.photo,
        photo: custData.shopPhoto || custData.photo,
        phone: custData.phone,
        secondaryPhone: custData.secondaryPhone,
        phones: custData.phones,
        governorate: custData.governorate,
        area: custData.area,
        geoCoordinates: custData.geoCoordinates,
        address: custData.address,
        assignedRepId: custData.assignedRepId,
        allowedRepIds: custData.allowedRepIds,
        status: custData.status || 'active',
        openingBalance: custData.openingBalance,
        currentBalance: custData.openingBalance,
        priceHistory: {},
        notes: custData.notes,
        createdAt: op.createdAt,
        syncStatus: op.status,
      };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalCreateCustomer();
    }
    try {
      const res = await apiRequest<{ ok: boolean; customer: Customer }>('/api/customers', {
        method: 'POST',
        body: custData,
      });
      await loadRoleScopedData();
      return res.customer;
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCreateCustomer();
      }
      throw err;
    }
  };

  const updateCustomer = async (id: string, updates: Partial<Customer>) => {
    const current = data.customers.find((c) => c.id === id);
    const body = { ...updates, baseVersion: current?.version ?? updates.version };
    const queueLocalUpdateCustomer = async () => {
      await queueOfflineOp({
        operationType: 'update_customer',
        entityType: 'customer',
        entityId: id,
        summaryAr: `تحديث بيانات العميل: ${current?.shopName || current?.name || id}`,
        payload: { customerId: id, ...body },
      });
      setData((prev) => ({
        ...prev,
        customers: prev.customers.map((c) => {
          if (c.id !== id) return c;
          const nextPhoto = updates.clearShopPhoto ? '' : (updates.shopPhoto || updates.photo || c.shopPhoto || c.photo);
          return {
            ...c,
            ...updates,
            shopPhoto: nextPhoto,
            photo: nextPhoto,
            syncStatus: 'pending',
          };
        }),
      }));
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalUpdateCustomer();
    }
    try {
      await apiRequest(`/api/customers/${id}`, { method: 'PUT', body });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalUpdateCustomer();
      }
      throw err;
    }
  };

  const updateOwnCustomerProfile = async (updates: Partial<Customer>) => {
    const queueLocalOwnProfileUpdate = async () => {
      const myCustomer = data.customers[0];
      await queueOfflineOp({
        operationType: 'update_own_profile',
        entityType: 'customer',
        entityId: myCustomer?.id,
        summaryAr: `تحديث الملف الشخصي والموقع محلياً: ${updates.shopName || updates.name || myCustomer?.name || ''}`,
        payload: {
          customerId: myCustomer?.id,
          ...updates,
        },
      });
      const mergedCustomer = myCustomer ? { ...myCustomer, ...updates, syncStatus: 'pending' as const } : undefined;
      return { success: true, customer: mergedCustomer, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalOwnProfileUpdate();
    }
    try {
      const res = await apiRequest<{ ok: boolean; customer: Customer }>('/api/customers/me', {
        method: 'PUT',
        body: updates,
      });
      await Promise.all([loadRoleScopedData(), refreshAuthContext()]);
      return { success: true, customer: res.customer };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalOwnProfileUpdate();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحديث بيانات الملف الشخصي والمحل', 'Could not update profile & shop details') };
    }
  };

  const deleteCustomer = async (id: string) => {
    try {
      await apiRequest(`/api/customers/${id}`, { method: 'DELETE' });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر حذف العميل', 'Could not delete customer') };
    }
  };

  const linkCustomerUser = async (
    customerId: string,
    payload: { existingUserId?: string; createUser?: { fullName?: string; username: string; password: string; phone?: string; mustChangePassword?: boolean } }
  ) => {
    try {
      const res = await apiRequest<{ ok: boolean; customer: Customer; user?: User }>(`/api/customers/${customerId}/link-user`, {
        method: 'POST',
        body: payload,
      });
      await loadRoleScopedData();
      return { success: true, customer: res.customer, user: res.user };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('فشل ربط حساب العميل', 'Failed to link customer account') };
    }
  };

  const repairUnlinkedCustomerUsers = async () => {
    try {
      const res = await apiRequest<{ ok: boolean; repairedCount: number }>('/api/customers/conflicts/fix-unlinked', {
        method: 'POST',
      });
      await loadRoleScopedData();
      return { success: true, repairedCount: res.repairedCount || 0 };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إصلاح حسابات العملاء غير المربوطة', 'Could not repair unlinked customer accounts') };
    }
  };

  const toggleCustomerUserStatus = async (customerId: string, isActive: boolean) => {
    try {
      const res = await apiRequest<{ ok: boolean; isActive: boolean }>(`/api/customers/${customerId}/toggle-user-status`, {
        method: 'POST',
        body: { isActive },
      });
      await loadRoleScopedData();
      return { success: true, isActive: res.isActive };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحديث حالة حساب العميل', 'Could not update customer account status') };
    }
  };

  const recordCustomerPayment = async (
    customerId: string,
    amount: number,
    cashboxId: string,
    notes: string,
    paymentMethod: 'cash' | 'bank' | 'cheque' = 'cash',
    invoiceId?: string
  ) => {
    const idempotencyKey = generateId('IDEMP');
    const queueLocalCustomerPay = async () => {
      const cust = data.customers.find((c) => c.id === customerId);
      await queueOfflineOp({
        operationId: idempotencyKey,
        operationType: 'record_customer_payment',
        entityType: 'payment',
        entityId: customerId,
        summaryAr: `تحصيل عميل (${cust?.name || customerId}): ${amount} ج.م`,
        payload: { customerId, amount, cashboxId, notes, paymentMethod, ...(invoiceId ? { invoiceId } : {}) },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalCustomerPay();
    }
    try {
      const res = await apiRequest<{ ok?: boolean; collectionLocation?: string }>(`/api/customers/${customerId}/payment`, {
        method: 'POST',
        body: { amount, cashboxId, notes, paymentMethod, ...(invoiceId ? { invoiceId } : {}) },
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true, collectionLocation: res?.collectionLocation };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCustomerPay();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('فشل تسجيل التحصيل', 'Failed to record collection') };
    }
  };

  const addSupplier = async (suppData: Omit<Supplier, 'id' | 'createdAt' | 'currentBalance'>): Promise<Supplier> => {
    const queueLocalCreateSupplier = async (): Promise<Supplier> => {
      const localId = generateId('SUP-LOC');
      const op = await queueOfflineOp({
        operationType: 'create_supplier',
        entityType: 'supplier',
        localId,
        summaryAr: `إضافة مورد محليًا: ${suppData.name}`,
        payload: { ...suppData, localId },
      });
      return {
        id: localId,
        code: suppData.code || `SUP-LOC-${op.operationId.slice(-4)}`,
        name: suppData.name,
        phone: suppData.phone,
        address: suppData.address,
        status: suppData.status || 'active',
        openingBalance: suppData.openingBalance,
        currentBalance: suppData.openingBalance,
        notes: suppData.notes,
        createdAt: op.createdAt,
      };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalCreateSupplier();
    }
    try {
      const res = await apiRequest<{ ok: boolean; supplier: Supplier }>('/api/admin/suppliers', {
        method: 'POST',
        body: suppData,
      });
      await loadRoleScopedData();
      return res.supplier;
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCreateSupplier();
      }
      throw err;
    }
  };

  const updateSupplier = async (id: string, updates: Partial<Supplier>) => {
    const existing = data.suppliers.find((s) => s.id === id);
    const body = { ...updates, baseVersion: updates.version ?? existing?.version ?? 1 };
    const queueLocalUpdateSupplier = async () => {
      await queueOfflineOp({
        operationType: 'update_supplier',
        entityType: 'supplier',
        entityId: id,
        summaryAr: `تحديث بيانات المورد محليًا: ${updates.name || existing?.name || id}`,
        payload: { supplierId: id, ...body },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalUpdateSupplier();
    }
    try {
      await apiRequest(`/api/admin/suppliers/${id}`, { method: 'PUT', body });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalUpdateSupplier();
      }
      throw err;
    }
  };

  const deleteSupplier = async (id: string) => {
    await apiRequest(`/api/admin/suppliers/${id}`, { method: 'DELETE' });
    await loadRoleScopedData();
  };

  const recordSupplierPayment = async (supplierId: string, amount: number, cashboxId: string, notes: string) => {
    const idempotencyKey = generateId('SPAY');
    const queueLocalSupplierPay = async () => {
      const supp = data.suppliers.find((s) => s.id === supplierId);
      await queueOfflineOp({
        operationId: idempotencyKey,
        operationType: 'record_supplier_payment',
        entityType: 'supplier_payment',
        entityId: supplierId,
        summaryAr: `سداد للمورد محليًا (${supp?.name || supplierId}): ${amount} ج.م`,
        payload: { supplierId, amount, cashboxId, notes, date: new Date().toISOString().slice(0, 10) },
      });
      return { success: true, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalSupplierPay();
    }
    try {
      const res = await apiRequest<{ ok: boolean; isAdvancePayment?: boolean; advanceCreditBalance?: number }>('/api/admin/suppliers/payment', {
        method: 'POST',
        body: { supplierId, amount, cashboxId, notes },
        idempotencyKey,
      });
      await loadRoleScopedData();
      return {
        success: true,
        isAdvancePayment: res.isAdvancePayment,
        advanceCreditBalance: res.advanceCreditBalance,
      };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalSupplierPay();
      }
      return { success: false, code: err?.code, error: err?.message ? tr(err.message) : tr('فشل سداد المورد', 'Failed to record supplier payment') };
    }
  };

  const settleSupplierAdvance = async (
    supplierId: string,
    payload: { invoiceId: string; amount: number; notes?: string; date?: string }
  ) => {
    const idempotencyKey = generateId('SADV');
    const queueLocalSettle = async () => {
      const supp = data.suppliers.find((s) => s.id === supplierId);
      await queueOfflineOp({
        operationId: idempotencyKey,
        operationType: 'settle_supplier_advance',
        entityType: 'supplier_advance_settlement',
        entityId: supplierId,
        summaryAr: `تسوية دفعة مقدمة للمورد محليًا (${supp?.name || supplierId}): ${payload.amount} ج.م`,
        payload: { supplierId, ...payload },
      });
      return { success: true, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalSettle();
    }
    try {
      const res = await apiRequest<{ ok: boolean; availableAdvanceAfter?: number; settledAmount?: number }>(
        `/api/admin/suppliers/${supplierId}/settle-advance`,
        {
          method: 'POST',
          body: payload,
          idempotencyKey,
        }
      );
      await loadRoleScopedData();
      return {
        success: true,
        availableAdvanceAfter: res.availableAdvanceAfter,
        settledAmount: res.settledAmount,
      };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalSettle();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تسوية الدفعة المقدمة للمورد', 'Could not settle supplier advance payment') };
    }
  };

  // Invoices
  const createSalesInvoice = async (invoiceData: Omit<Invoice, 'id' | 'invoiceNumber' | 'createdAt' | 'createdBy' | 'type'>) => {
    const idempotencyKey = (invoiceData as any)?.idempotencyKey || generateId('IDEMP');
    const queueLocalCreateSalesInvoice = async () => {
      if (!data.settings?.allowNegativeStock && invoiceData.status !== 'draft' && invoiceData.warehouseId) {
        for (const item of invoiceData.items || []) {
          const prod = data.products.find((p) => p.id === item.productId);
          const avail = Number(prod?.stockPerWarehouse?.[invoiceData.warehouseId] || 0);
          const needed = Number(item.quantity || 0) * Number(item.unitFactor || 1);
          if (needed > avail) {
            return {
              success: false,
              error: tr(
                `الرصيد المحلي المتاح للصنف (${item.productName}) في المخزن المحدد هو (${avail}) فقط ولا يكفي للكمية المطلوبة (${needed}).`,
                `Available local stock for (${item.productName}) in selected warehouse is only (${avail}), insufficient for requested (${needed}).`
              ),
            };
          }
        }
      }
      const localId = generateId('INV-LOC');
      const op = await queueOfflineOp({
        operationId: idempotencyKey,
        operationType: 'create_sales_invoice',
        entityType: 'invoice',
        localId,
        summaryAr: `فاتورة مبيعات محلية (${invoiceData.customerName || 'عميل'}) بمبلغ ${invoiceData.grandTotal || 0} ج.م`,
        payload: { ...invoiceData, localId },
      });
      const cust = data.customers.find((c) => c.id === invoiceData.customerId);
      const optimisticInvoice: Invoice = {
        id: localId,
        invoiceNumber: `LOC-INV-${op.operationId.slice(-5)}`,
        type: 'sales',
        status: invoiceData.status === 'draft' ? 'draft' : 'confirmed',
        date: invoiceData.date || op.createdAt.slice(0, 10),
        customerId: invoiceData.customerId,
        customerName: invoiceData.customerName || cust?.name,
        customerPhone: invoiceData.customerPhone || cust?.phone,
        representativeId: invoiceData.representativeId,
        representativeName: invoiceData.representativeName,
        warehouseId: invoiceData.warehouseId,
        warehouseName: invoiceData.warehouseName || '',
        items: invoiceData.items || [],
        subtotal: invoiceData.subtotal || 0,
        discountTotal: invoiceData.discountTotal || 0,
        taxTotal: invoiceData.taxTotal || 0,
        grandTotal: invoiceData.grandTotal || 0,
        paidAmount: invoiceData.paidAmount || 0,
        paidAtInvoice: invoiceData.paidAtInvoice,
        appliedAdvanceAmount: invoiceData.appliedAdvanceAmount,
        remainingAmount: invoiceData.remainingAmount || 0,
        paymentType: invoiceData.paymentType || 'cash',
        paymentMethod: invoiceData.paymentMethod || 'cash',
        cashboxId: invoiceData.cashboxId,
        notes: invoiceData.notes,
        linkedRepTransferId: invoiceData.linkedRepTransferId,
        linkedRepTransferNumber: invoiceData.linkedRepTransferNumber,
        createdBy: currentUser!.id,
        createdAt: op.createdAt,
        payments: [],
        localId,
        operationId: op.operationId,
        syncStatus: 'pending',
      };
      return { success: true, invoice: optimisticInvoice, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalCreateSalesInvoice();
    }
    try {
      const res = await apiRequest<{ ok: boolean; invoice: Invoice }>('/api/invoices/sales', {
        method: 'POST',
        body: invoiceData,
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true, invoice: res.invoice };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCreateSalesInvoice();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إنشاء فاتورة المبيعات', 'Could not create sales invoice') };
    }
  };

  const createPurchaseInvoice = async (
    invoiceData: Omit<Invoice, 'id' | 'invoiceNumber' | 'createdAt' | 'createdBy' | 'type'> & {
      sendNow?: boolean;
      recipientUserId?: string;
      recipientName?: string;
      isRepPurchase?: boolean;
    }
  ) => {
    const forceRepDraft = currentUser?.role === 'representative' || Boolean(invoiceData.isRepPurchase);
    const bodyPayload = forceRepDraft ? { ...invoiceData, status: 'draft' as const, isRepPurchase: true } : invoiceData;
    const idempotencyKey = (invoiceData as any)?.idempotencyKey || generateId('IDEMP');
    const queueLocalCreatePurchaseInvoice = async () => {
      const localId = generateId('PUR-LOC');
      const op = await queueOfflineOp({
        operationId: idempotencyKey,
        operationType: 'create_purchase_invoice',
        entityType: 'invoice',
        localId,
        summaryAr: `${forceRepDraft ? 'فاتورة شراء مندوب محلية' : 'فاتورة مشتريات محلية'} (${invoiceData.supplierName || 'مورد'})`,
        payload: { ...bodyPayload, localId, sentBy: currentUser!.fullName, sentByUserId: currentUser!.id },
      });
      const supp = data.suppliers.find((s) => s.id === invoiceData.supplierId);
      const isDraft = bodyPayload.status === 'draft' || forceRepDraft;
      const optimisticPurchase: Invoice = {
        id: localId,
        invoiceNumber: `LOC-PUR-${op.operationId.slice(-5)}`,
        type: 'purchase',
        status: isDraft ? 'draft' : 'confirmed',
        dispatchStatus: isDraft ? (invoiceData.sendNow ? 'sent' : 'draft') : 'confirmed',
        sentBy: invoiceData.sendNow ? currentUser!.fullName : undefined,
        sentByUserId: currentUser!.id,
        sentAt: invoiceData.sendNow ? op.createdAt : undefined,
        recipientUserId: invoiceData.recipientUserId,
        recipientName: invoiceData.recipientName,
        date: invoiceData.date || op.createdAt.slice(0, 10),
        supplierId: invoiceData.supplierId,
        supplierName: invoiceData.supplierName || supp?.name,
        representativeId: invoiceData.representativeId,
        representativeName: invoiceData.representativeName,
        warehouseId: invoiceData.warehouseId,
        warehouseName: invoiceData.warehouseName || '',
        items: invoiceData.items || [],
        subtotal: invoiceData.subtotal || 0,
        discountTotal: invoiceData.discountTotal || 0,
        taxTotal: invoiceData.taxTotal || 0,
        grandTotal: invoiceData.grandTotal || 0,
        paidAmount: invoiceData.paidAmount || 0,
        remainingAmount: invoiceData.remainingAmount || 0,
        paymentType: invoiceData.paymentType || 'cash',
        paymentMethod: invoiceData.paymentMethod || 'cash',
        cashboxId: invoiceData.cashboxId,
        notes: invoiceData.notes,
        createdBy: currentUser!.id,
        createdAt: op.createdAt,
        payments: [],
        localId,
        operationId: op.operationId,
        syncStatus: op.status,
      };
      return { success: true, invoice: optimisticPurchase, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalCreatePurchaseInvoice();
    }
    try {
      const res = await apiRequest<{ ok: boolean; invoice: Invoice }>('/api/invoices/purchase', {
        method: 'POST',
        body: bodyPayload,
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true, invoice: res.invoice };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCreatePurchaseInvoice();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إنشاء فاتورة المشتريات', 'Could not create purchase invoice') };
    }
  };

  const sendPurchaseInvoice = async (
    invoiceId: string,
    payload: { recipientUserId?: string; recipientName?: string; notes?: string } = {}
  ) => {
    const queueLocalSendPurchase = async () => {
      const existing = data.invoices.find((i) => i.id === invoiceId);
      await queueOfflineOp({
        operationType: 'send_purchase_invoice',
        entityType: 'invoice',
        entityId: invoiceId,
        summaryAr: `إرسال فاتورة شراء للإدارة (${existing?.invoiceNumber || invoiceId})`,
        payload: { invoiceId, ...payload },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalSendPurchase();
    }
    try {
      const res = await apiRequest<{ ok: boolean; invoice: Invoice }>(`/api/invoices/purchase/${invoiceId}/send`, {
        method: 'POST',
        body: payload,
      });
      await loadRoleScopedData();
      return { success: true, invoice: res.invoice };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalSendPurchase();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إرسال فاتورة الشراء', 'Could not send purchase invoice') };
    }
  };

  const receivePurchaseInvoice = async (invoiceId: string, notes = '') => {
    try {
      const res = await apiRequest<{ ok: boolean; invoice: Invoice }>(`/api/invoices/purchase/${invoiceId}/receive`, {
        method: 'POST',
        body: { notes },
      });
      await loadRoleScopedData();
      return { success: true, invoice: res.invoice };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تسجيل استلام فاتورة الشراء', 'Could not mark purchase invoice as received') };
    }
  };

  const rejectPurchaseInvoice = async (invoiceId: string, reason: string) => {
    try {
      const res = await apiRequest<{ ok: boolean; invoice: Invoice }>(`/api/invoices/purchase/${invoiceId}/reject`, {
        method: 'POST',
        body: { reason },
      });
      await loadRoleScopedData();
      return { success: true, invoice: res.invoice };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر رفض فاتورة الشراء', 'Could not reject purchase invoice') };
    }
  };

  const deleteDraftPurchaseInvoice = async (invoiceId: string) => {
    const queueLocalDeleteDraftPurchase = async () => {
      const existing = data.invoices.find((i) => i.id === invoiceId);
      await queueOfflineOp({
        operationType: 'delete_purchase_draft',
        entityType: 'invoice',
        entityId: invoiceId,
        summaryAr: `حذف مسودة فاتورة شراء (${existing?.invoiceNumber || invoiceId})`,
        payload: { invoiceId },
      });
      return { success: true, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalDeleteDraftPurchase();
    }
    try {
      await apiRequest(`/api/invoices/purchase/${invoiceId}`, { method: 'DELETE' });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalDeleteDraftPurchase();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر حذف مسودة فاتورة الشراء', 'Could not delete draft purchase invoice') };
    }
  };

  const createSalesQuote = async (quoteData: Omit<Invoice, 'id' | 'invoiceNumber' | 'createdAt' | 'createdBy' | 'type'>) => {
    const idempotencyKey = (quoteData as any)?.idempotencyKey || generateId('QUO');
    const queueLocalCreateQuote = async () => {
      const localId = generateId('QUO-LOC');
      const op = await queueOfflineOp({
        operationId: idempotencyKey,
        operationType: 'create_sales_quote',
        entityType: 'quote',
        localId,
        summaryAr: `عرض سعر محلي (${quoteData.customerName || 'عميل'}) بمبلغ ${quoteData.grandTotal || 0} ج.م`,
        payload: { ...quoteData, localId },
      });
      const cust = data.customers.find((c) => c.id === quoteData.customerId);
      const optimisticQuote: Invoice = {
        id: localId,
        invoiceNumber: `LOC-QUO-${op.operationId.slice(-5)}`,
        type: 'quote',
        status: 'draft',
        date: quoteData.date || op.createdAt.slice(0, 10),
        customerId: quoteData.customerId,
        customerName: quoteData.customerName || cust?.name,
        warehouseId: quoteData.warehouseId,
        warehouseName: quoteData.warehouseName || '',
        items: quoteData.items || [],
        subtotal: quoteData.subtotal || 0,
        discountTotal: quoteData.discountTotal || 0,
        taxTotal: quoteData.taxTotal || 0,
        grandTotal: quoteData.grandTotal || 0,
        paidAmount: 0,
        remainingAmount: quoteData.grandTotal || 0,
        paymentType: 'credit',
        paymentMethod: 'cash',
        cashboxId: quoteData.cashboxId || '',
        notes: quoteData.notes,
        createdBy: currentUser!.id,
        createdAt: op.createdAt,
        payments: [],
        localId,
        operationId: op.operationId,
        syncStatus: op.status,
      };
      return { success: true, invoice: optimisticQuote, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalCreateQuote();
    }
    try {
      const res = await apiRequest<{ ok: boolean; invoice: Invoice }>('/api/invoices/quotes', {
        method: 'POST',
        body: quoteData,
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true, invoice: res.invoice };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCreateQuote();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إنشاء عرض السعر', 'Could not create price quote') };
    }
  };

  const convertQuoteToInvoice = async (quoteId: string, payload: Partial<Invoice> & { paidAtInvoice?: number } = {}) => {
    const idempotencyKey = generateId('QCV');
    const queueLocalConvert = async () => {
      const quote = data.invoices.find((i) => i.id === quoteId);
      const localId = generateId('INV-LOC');
      const itemsList = Array.isArray(payload.items) ? payload.items : (quote?.items || []);
      const whId = payload.warehouseId || quote?.warehouseId || '';
      const nextStatus = payload.status === 'draft' ? 'draft' : 'confirmed';
      if (!data.settings?.allowNegativeStock && nextStatus !== 'draft' && whId) {
        for (const it of itemsList) {
          const prod = data.products.find((p) => p.id === it.productId);
          const avail = Number(prod?.stockPerWarehouse?.[whId] || 0);
          const needed = Number(it.quantity || 0) * Number(it.unitFactor || 1);
          if (needed > avail) {
            return {
              success: false,
              error: tr(
                `الرصيد المحلي المتاح للصنف (${it.productName}) في المخزن المحدد هو (${avail}) فقط ولا يكفي للكمية المطلوبة (${needed}).`,
                `Available local stock for (${it.productName}) in selected warehouse is only (${avail}), insufficient for requested (${needed}).`
              ),
            };
          }
        }
      }
      const op = await queueOfflineOp({
        operationId: idempotencyKey,
        operationType: 'convert_quote_to_invoice',
        entityType: 'invoice',
        entityId: quoteId,
        localId,
        summaryAr: `تحويل عرض سعر لفاتورة بيع محليًا (${quote?.invoiceNumber || quoteId})`,
        payload: { ...payload, quoteId, localId },
      });
      const subtotal = itemsList.reduce((s: number, it: any) => s + Number(it.total || 0), 0);
      const discountTotal = payload.discountTotal !== undefined ? Number(payload.discountTotal) : Number(quote?.discountTotal || 0);
      const grandTotal = Math.max(0, subtotal - discountTotal);
      const paidAmt = Math.min(grandTotal, Number(payload.paidAtInvoice ?? payload.paidAmount ?? 0));
      const optimisticInvoice: Invoice = {
        id: localId,
        invoiceNumber: `LOC-INV-${op.operationId.slice(-5)}`,
        type: 'sales',
        status: nextStatus,
        date: payload.date || op.createdAt.slice(0, 10),
        customerId: payload.customerId || quote?.customerId,
        customerName: payload.customerName || quote?.customerName || 'عميل',
        warehouseId: whId,
        warehouseName: payload.warehouseName || quote?.warehouseName || '',
        items: itemsList,
        subtotal,
        discountTotal,
        taxTotal: 0,
        grandTotal,
        paidAmount: paidAmt,
        remainingAmount: Math.max(0, grandTotal - paidAmt),
        paymentType: payload.paymentType || 'cash',
        paymentMethod: payload.paymentMethod || 'cash',
        cashboxId: payload.cashboxId || '',
        notes: payload.notes ?? quote?.notes ?? '',
        createdBy: currentUser!.id,
        createdAt: op.createdAt,
        payments: [],
        localId,
        operationId: op.operationId,
        syncStatus: 'pending',
      };
      return { success: true, invoice: optimisticInvoice, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalConvert();
    }
    try {
      const res = await apiRequest<{ ok: boolean; invoice: Invoice }>(`/api/invoices/quotes/${quoteId}/convert`, {
        method: 'POST',
        body: payload,
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true, invoice: res.invoice };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalConvert();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحويل عرض السعر إلى فاتورة بيع', 'Could not convert price quote to sales invoice') };
    }
  };

  const markInvoiceReviewed = async (invoiceId: string, reviewNotes = '') => {
    try {
      const res = await apiRequest<{ ok: boolean; invoice: Invoice }>(`/api/invoices/${invoiceId}/mark-reviewed`, {
        method: 'POST',
        body: { reviewNotes },
      });
      await loadRoleScopedData();
      return { success: true, invoice: res.invoice };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تأكيد مراجعة الفاتورة', 'Could not confirm invoice review') };
    }
  };

  const confirmDraftInvoice = async (invoiceId: string) => {
    const queueLocalConfirm = async () => {
      const existing = data.invoices.find((i) => i.id === invoiceId || i.localId === invoiceId);
      if (!existing) {
        return { success: false, error: tr('الفاتورة غير موجودة محليًا', 'Invoice not found locally') };
      }
      if (existing.type === 'purchase' && existing.dispatchStatus === 'sent' && !currentUser?.permissions?.canApprove) {
        return {
          success: false,
          error: tr('استلام واعتماد فواتير المشتريات المرسلة يتطلب صلاحية الإدارة والاتصال.', 'Receiving and approving dispatched purchase invoices requires management authorization and connectivity.'),
        };
      }
      if (existing.type === 'sales' && !data.settings?.allowNegativeStock && existing.warehouseId) {
        for (const item of existing.items || []) {
          const prod = data.products.find((p) => p.id === item.productId);
          const avail = Number(prod?.stockPerWarehouse?.[existing.warehouseId] || 0);
          const needed = Number(item.quantity || 0) * Number(item.unitFactor || 1);
          if (needed > avail) {
            return {
              success: false,
              error: tr(
                `الرصيد المحلي المتاح للصنف (${item.productName}) في المخزن المحدد هو (${avail}) فقط ولا يكفي للاعتماد (${needed}).`,
                `Available local stock for (${item.productName}) in selected warehouse is only (${avail}), insufficient for confirmation (${needed}).`
              ),
            };
          }
        }
      }
      await queueOfflineOp({
        operationType: 'confirm_draft_invoice',
        entityType: 'invoice',
        entityId: existing.id,
        summaryAr: `اعتماد فاتورة محليًا (${existing.invoiceNumber})`,
        payload: { invoiceId: existing.id },
      });
      return {
        success: true,
        invoice: { ...existing, status: 'confirmed' as const, syncStatus: 'pending' as const },
        queuedOffline: true,
      };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalConfirm();
    }
    try {
      const res = await apiRequest<{ ok: boolean; invoice: Invoice }>(`/api/invoices/${invoiceId}/confirm`, {
        method: 'POST',
      });
      await loadRoleScopedData();
      return { success: true, invoice: res.invoice };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalConfirm();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر اعتماد الفاتورة', 'Could not confirm invoice') };
    }
  };

  const cancelInvoice = async (invoiceId: string, reason: string) => {
    const queueLocalCancel = async () => {
      const existing = data.invoices.find((i) => i.id === invoiceId || i.localId === invoiceId);
      await queueOfflineOp({
        operationType: 'cancel_invoice',
        entityType: 'invoice',
        entityId: existing?.id || invoiceId,
        summaryAr: `إلغاء فاتورة محليًا (${existing?.invoiceNumber || invoiceId})`,
        payload: { invoiceId: existing?.id || invoiceId, reason },
      });
      return { success: true, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalCancel();
    }
    try {
      await apiRequest(`/api/invoices/${invoiceId}/cancel`, {
        method: 'POST',
        body: { reason },
      });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCancel();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إلغاء الفاتورة', 'Could not cancel invoice') };
    }
  };

  const addInvoicePayment = async (
    invoiceId: string,
    paymentData: { amount: number; date?: string; paymentMethod: 'cash' | 'bank' | 'cheque'; cashboxId: string; notes?: string }
  ) => {
    const idempotencyKey = (paymentData as any)?.idempotencyKey || generateId('IDEMP');
    const queueLocalInvoicePay = async () => {
      await queueOfflineOp({
        operationId: idempotencyKey,
        operationType: 'add_invoice_payment',
        entityType: 'payment',
        entityId: invoiceId,
        summaryAr: `سداد فاتورة (${invoiceId}): ${paymentData.amount} ج.م`,
        payload: { invoiceId, ...paymentData },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalInvoicePay();
    }
    try {
      const res = await apiRequest<{ ok?: boolean; invoice?: Invoice }>(`/api/invoices/${invoiceId}/payments`, {
        method: 'POST',
        body: paymentData,
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true, invoice: res?.invoice };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalInvoicePay();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تسجيل الدفعة', 'Could not record payment') };
    }
  };

  const editSalesInvoice = async (invoiceId: string, updates: { date?: string; items?: Invoice['items']; discountTotal?: number; notes?: string; reason?: string }) => {
    const existing = data.invoices.find((i) => i.id === invoiceId);
    const body = { ...updates, baseVersion: existing?.version ?? 1 };
    const queueLocalEditSales = async () => {
      await queueOfflineOp({
        operationType: 'edit_sales_invoice',
        entityType: 'invoice',
        entityId: invoiceId,
        summaryAr: `تعديل فاتورة (${existing?.invoiceNumber || invoiceId})`,
        payload: { invoiceId, ...body },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalEditSales();
    }
    try {
      const res = await apiRequest<{ ok?: boolean; invoice?: Invoice }>(`/api/invoices/${invoiceId}`, {
        method: 'PUT',
        body,
      });
      await loadRoleScopedData();
      return { success: true, invoice: res?.invoice };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalEditSales();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تعديل الفاتورة', 'Could not edit invoice') };
    }
  };

  const editPurchaseInvoice = async (
    invoiceId: string,
    updates: {
      date?: string;
      supplierId?: string;
      supplierName?: string;
      warehouseId?: string;
      warehouseName?: string;
      items?: Invoice['items'];
      discountTotal?: number;
      paidAmount?: number;
      paymentType?: Invoice['paymentType'];
      notes?: string;
      reason?: string;
    }
  ) => {
    const existing = data.invoices.find((i) => i.id === invoiceId);
    const body = { ...updates, baseVersion: existing?.version ?? 1 };
    const queueLocalEditPurchase = async () => {
      await queueOfflineOp({
        operationType: 'edit_purchase_invoice',
        entityType: 'invoice',
        entityId: invoiceId,
        summaryAr: `تعديل فاتورة مشتريات (${existing?.invoiceNumber || invoiceId})`,
        payload: { invoiceId, ...body },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalEditPurchase();
    }
    try {
      const res = await apiRequest<{ ok: boolean; invoice: Invoice }>(`/api/invoices/purchase/${invoiceId}`, {
        method: 'PUT',
        body,
      });
      await loadRoleScopedData();
      return { success: true, invoice: res.invoice };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalEditPurchase();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تعديل فاتورة المشتريات', 'Could not edit purchase invoice') };
    }
  };

  const createReturn = async (returnData: Omit<InvoiceReturn, 'id' | 'returnNumber' | 'createdAt' | 'createdBy'>) => {
    const queueLocalCreateReturn = async () => {
      const localId = generateId('RET-LOC');
      const opType = returnData.type === 'purchase_return' ? 'create_purchase_return' : 'create_invoice_return';
      await queueOfflineOp({
        operationType: opType,
        entityType: 'invoice_return',
        localId,
        summaryAr: `${returnData.type === 'purchase_return' ? 'مرتجع شراء محلي' : 'مرتجع بيع محلي'} (${returnData.originalInvoiceNumber || returnData.partyName || returnData.originalInvoiceId || ''})`,
        payload: { ...returnData, localId },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalCreateReturn();
    }
    try {
      const res = await apiRequest<{ ok?: boolean; invoiceReturn?: InvoiceReturn }>('/api/invoices/returns', {
        method: 'POST',
        body: returnData,
        idempotencyKey: generateId('IDEMP'),
      });
      await loadRoleScopedData();
      return { success: true, invoiceReturn: res?.invoiceReturn };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCreateReturn();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إنشاء المرتجع', 'Could not create return') };
    }
  };

  const createPurchaseReturnRequest: DataContextType['createPurchaseReturnRequest'] = async (payload) => {
    const queueLocalPurchaseReturnReq = async () => {
      const localId = generateId('PRR-LOC');
      const origInv = (data.invoices || []).find((i) => i.id === payload.originalInvoiceId);
      await queueOfflineOp({
        operationType: 'create_purchase_return_request',
        entityType: 'purchase_return_request',
        localId,
        summaryAr: `طلب مرتجع مشتريات (${origInv?.invoiceNumber || payload.originalInvoiceId})`,
        payload: {
          ...payload,
          localId,
          originalInvoiceNumber: origInv?.invoiceNumber || '',
          supplierId: origInv?.supplierId || '',
          supplierName: origInv?.supplierName || '',
          warehouseId: origInv?.warehouseId || '',
          warehouseName: origInv?.warehouseName || '',
          requestedByName: currentUser?.fullName || '',
        },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalPurchaseReturnReq();
    }
    try {
      const res = await apiRequest<{ ok: boolean; request: PurchaseReturnRequest }>(
        '/api/invoices/purchase-return-requests',
        {
          method: 'POST',
          body: payload,
          idempotencyKey: generateId('IDEMP'),
        }
      );
      await loadRoleScopedData();
      return { success: true, request: res.request };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalPurchaseReturnReq();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تقديم طلب مرتجع المشتريات', 'Could not submit purchase return request') };
    }
  };

  const approvePurchaseReturnRequest: DataContextType['approvePurchaseReturnRequest'] = async (requestId, payload = {}) => {
    try {
      const res = await apiRequest<{ ok: boolean; request: PurchaseReturnRequest; invoiceReturn: InvoiceReturn }>(
        `/api/invoices/purchase-return-requests/${requestId}/approve`,
        {
          method: 'POST',
          body: payload,
          idempotencyKey: generateId('IDEMP'),
        }
      );
      await loadRoleScopedData();
      return { success: true, request: res.request, invoiceReturn: res.invoiceReturn };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر اعتماد طلب مرتجع المشتريات', 'Could not approve purchase return request') };
    }
  };

  const rejectPurchaseReturnRequest: DataContextType['rejectPurchaseReturnRequest'] = async (requestId, reason) => {
    try {
      const res = await apiRequest<{ ok: boolean; request: PurchaseReturnRequest }>(
        `/api/invoices/purchase-return-requests/${requestId}/reject`,
        {
          method: 'POST',
          body: { reason },
        }
      );
      await loadRoleScopedData();
      return { success: true, request: res.request };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر رفض طلب مرتجع المشتريات', 'Could not reject purchase return request') };
    }
  };

  const createSalesReturnRequest: DataContextType['createSalesReturnRequest'] = async (payload) => {
    const queueLocalSalesReturnReq = async () => {
      const localId = generateId('SRR-LOC');
      const origInv = (data.invoices || []).find((i) => i.id === payload.originalInvoiceId);
      await queueOfflineOp({
        operationType: 'create_sales_return_request',
        entityType: 'sales_return_request',
        localId,
        summaryAr: `طلب مرتجع مبيعات نقدي (${origInv?.invoiceNumber || payload.originalInvoiceId})`,
        payload: {
          ...payload,
          cashboxId: undefined,
          localId,
          originalInvoiceNumber: origInv?.invoiceNumber || '',
          customerId: origInv?.customerId || '',
          customerName: origInv?.customerName || '',
          warehouseId: origInv?.warehouseId || '',
          warehouseName: origInv?.warehouseName || '',
          requestedByName: currentUser?.fullName || '',
        },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalSalesReturnReq();
    }
    try {
      const res = await apiRequest<{ ok: boolean; request: SalesReturnRequest }>(
        '/api/invoices/sales-return-requests',
        {
          method: 'POST',
          body: payload,
          idempotencyKey: generateId('IDEMP'),
        }
      );
      await loadRoleScopedData();
      return { success: true, request: res.request };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalSalesReturnReq();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تقديم طلب مرتجع المبيعات النقدي', 'Could not submit cash sales return request') };
    }
  };

  const approveSalesReturnRequest: DataContextType['approveSalesReturnRequest'] = async (requestId, payload = {}) => {
    try {
      const res = await apiRequest<{ ok: boolean; request: SalesReturnRequest; invoiceReturn: InvoiceReturn }>(
        `/api/invoices/sales-return-requests/${requestId}/approve`,
        {
          method: 'POST',
          body: payload,
          idempotencyKey: generateId('IDEMP'),
        }
      );
      await loadRoleScopedData();
      return { success: true, request: res.request, invoiceReturn: res.invoiceReturn };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر اعتماد طلب مرتجع المبيعات', 'Could not approve sales return request') };
    }
  };

  const rejectSalesReturnRequest: DataContextType['rejectSalesReturnRequest'] = async (requestId, reason) => {
    try {
      const res = await apiRequest<{ ok: boolean; request: SalesReturnRequest }>(
        `/api/invoices/sales-return-requests/${requestId}/reject`,
        {
          method: 'POST',
          body: { reason },
        }
      );
      await loadRoleScopedData();
      return { success: true, request: res.request };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر رفض طلب مرتجع المبيعات', 'Could not reject sales return request') };
    }
  };

  // Cashboxes & Expenses
  const addCashbox = async (cb: Omit<Cashbox, 'id' | 'currentBalance'>) => {
    const queueLocalCashbox = async () => {
      const localId = generateId('CB-LOC');
      await queueOfflineOp({
        operationType: 'create_cashbox',
        entityType: 'cashbox',
        entityId: localId,
        localId,
        summaryAr: `إضافة خزينة محليًا: ${cb.name}`,
        payload: { ...cb, id: localId },
      });
      return { success: true, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalCashbox();
    }
    try {
      await apiRequest('/api/admin/cashboxes', { method: 'POST', body: cb });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCashbox();
      }
      throw err;
    }
  };

  const updateCashbox = async (id: string, updates: Partial<Cashbox>) => {
    const existing = data.cashboxes.find((c) => c.id === id);
    const queueLocalUpdateCb = async () => {
      await queueOfflineOp({
        operationType: 'update_cashbox',
        entityType: 'cashbox',
        entityId: id,
        summaryAr: `تحديث خزينة محليًا: ${updates.name || existing?.name || id}`,
        payload: { cashboxId: id, ...updates },
      });
      return { success: true, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalUpdateCb();
    }
    try {
      await apiRequest(`/api/admin/cashboxes/${id}`, { method: 'PUT', body: updates });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalUpdateCb();
      }
      throw err;
    }
  };

  const transferBetweenCashboxes = async (fromId: string, toId: string, amount: number, notes: string) => {
    const idempotencyKey = generateId('CBTR');
    const queueLocalCbTransfer = async () => {
      const fromCb = data.cashboxes.find((c) => c.id === fromId);
      const toCb = data.cashboxes.find((c) => c.id === toId);
      await queueOfflineOp({
        operationId: idempotencyKey,
        operationType: 'execute_cash_operation',
        entityType: 'cash_operation',
        summaryAr: `تحويل بين الخزائن محليًا (${fromCb?.name || fromId} -> ${toCb?.name || toId}): ${amount} ج.م`,
        payload: {
          type: 'cashbox_transfer',
          cashboxId: fromId,
          targetCashboxId: toId,
          amount,
          date: new Date().toISOString().slice(0, 10),
          notes,
          idempotencyKey,
        },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalCbTransfer();
    }
    try {
      await apiRequest('/api/admin/cashboxes/transfer', {
        method: 'POST',
        body: { fromId, toId, amount, notes },
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCbTransfer();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر التحويل بين الخزائن', 'Could not transfer between cashboxes') };
    }
  };

  const addExpenseIncome = async (record: Omit<ExpenseIncomeRecord, 'id' | 'recordNumber' | 'createdAt' | 'createdBy'>) => {
    const queueLocalExp = async () => {
      const opType = record.type === 'income' ? 'profit_deposit' : 'expense';
      await queueOfflineOp({
        operationType: 'execute_cash_operation',
        entityType: 'cash_operation',
        summaryAr: `${record.type === 'expense' ? 'سند صرف محلي' : 'سند قبض محلي'} (${record.category}): ${record.amount} ج.م`,
        payload: {
          type: opType,
          cashboxId: record.cashboxId,
          amount: record.amount,
          date: record.date,
          category: record.category,
          recipientOrPayer: record.recipientOrPayer,
          notes: record.notes,
        },
      });
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      await queueLocalExp();
      return;
    }
    try {
      await apiRequest('/api/admin/expenses', { method: 'POST', body: record });
      await loadRoleScopedData();
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        await queueLocalExp();
        return;
      }
      throw err;
    }
  };

  // Cheques & Installments
  const addCheque = async (cheque: Omit<Cheque, 'id' | 'createdAt'>) => {
    await apiRequest('/api/admin/cheques', { method: 'POST', body: cheque });
    await loadRoleScopedData();
  };

  const updateChequeStatus = async (id: string, newStatus: Cheque['status'], cashboxId?: string) => {
    await apiRequest(`/api/admin/cheques/${id}/status`, { method: 'POST', body: { status: newStatus, cashboxId } });
    await loadRoleScopedData();
  };

  const addInstallmentSchedule = async (schedule: Omit<InstallmentSchedule, 'id' | 'createdAt' | 'scheduleNumber' | 'paidAmount' | 'remainingAmount'>) => {
    await apiRequest('/api/admin/installments', { method: 'POST', body: schedule });
    await loadRoleScopedData();
  };

  const payInstallment = async (scheduleId: string, installmentItemId: string, amount: number, cashboxId: string, notes?: string) => {
    await apiRequest(`/api/admin/installments/${scheduleId}/pay`, {
      method: 'POST',
      body: { installmentItemId, amount, cashboxId, notes },
    });
    await loadRoleScopedData();
  };

  // Representatives & Transfers
  const addRepresentative = async (rep: Omit<Representative, 'id' | 'currentBalance'>) => {
    await apiRequest('/api/admin/representatives', { method: 'POST', body: rep });
    await loadRoleScopedData();
  };

  const updateRepresentative = async (id: string, updates: Partial<Representative>) => {
    await apiRequest(`/api/admin/representatives/${id}`, { method: 'PUT', body: updates });
    await loadRoleScopedData();
  };

  const createRepTransfer = async (transferData: {
    direction: 'owner_to_rep' | 'rep_to_owner' | 'rep_to_rep';
    senderId: string;
    senderName: string;
    receiverId: string;
    receiverName: string;
    amount: number;
    cashboxId?: string;
    notes?: string;
  }) => {
    const idempotencyKey = generateId('RTRF');
    const dirLabel =
      transferData.direction === 'rep_to_owner'
        ? 'توريد للفرع'
        : transferData.direction === 'rep_to_rep'
        ? 'تحويل بين مناديب'
        : 'صرف عهدة لمندوب';
    if (isCurrentlyOffline() && currentUser) {
      const localId = generateId('TRF-LOC');
      await queueOfflineOp({
        operationType: 'create_rep_transfer',
        entityType: 'rep_transfer',
        localId,
        summaryAr: `طلب تحويل مالي محلي (${dirLabel}): ${Number(transferData.amount || 0).toFixed(2)} ج.م`,
        payload: { ...transferData },
      });
      return { success: true, queuedOffline: true };
    }
    try {
      const res = await apiRequest<{ ok: boolean; transfer: RepTransfer }>('/api/inventory/rep-transfers', {
        method: 'POST',
        body: transferData,
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true, transfer: res.transfer };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        const localId = generateId('TRF-LOC');
        await queueOfflineOp({
          operationType: 'create_rep_transfer',
          entityType: 'rep_transfer',
          localId,
          summaryAr: `طلب تحويل مالي محلي (${dirLabel}): ${Number(transferData.amount || 0).toFixed(2)} ج.م`,
          payload: { ...transferData },
        });
        return { success: true, queuedOffline: true };
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إرسال طلب التحويل', 'Could not send transfer request') };
    }
  };

  const confirmRepTransferReceipt = async (transferId: string, note?: string) => {
    const idempotencyKey = generateId('CTRF');
    const trObj = (data.repTransfers || []).find((t) => t.id === transferId);
    if (isCurrentlyOffline() && currentUser) {
      await queueOfflineOp({
        operationType: 'confirm_rep_transfer',
        entityType: 'rep_transfer',
        entityId: transferId,
        summaryAr: `تأكيد استلام تحويل مالي محليًا (${trObj?.transferNumber || transferId})`,
        payload: { transferId, note },
      });
      return { success: true, queuedOffline: true };
    }
    try {
      await apiRequest(`/api/inventory/rep-transfers/${transferId}/confirm`, {
        method: 'POST',
        body: { note },
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        await queueOfflineOp({
          operationType: 'confirm_rep_transfer',
          entityType: 'rep_transfer',
          entityId: transferId,
          summaryAr: `تأكيد استلام تحويل مالي محليًا (${trObj?.transferNumber || transferId})`,
          payload: { transferId, note },
        });
        return { success: true, queuedOffline: true };
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر اعتماد التحويل', 'Could not approve transfer') };
    }
  };

  const rejectRepTransfer = async (transferId: string, reason: string) => {
    try {
      await apiRequest(`/api/inventory/rep-transfers/${transferId}/reject`, {
        method: 'POST',
        body: { reason },
        idempotencyKey: generateId('JTRF'),
      });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر رفض التحويل', 'Could not reject transfer') };
    }
  };

  const createRepItemTransfer = async (transferData: Omit<RepItemTransferRequest, 'id' | 'requestNumber' | 'createdAt' | 'status' | 'createdBy'> & { autoDispatch?: boolean }) => {
    const idempotencyKey = generateId('RITF');
    const queueLocalRepItemTransfer = async () => {
      const localId = generateId('RIT-LOC');
      await queueOfflineOp({
        operationType: 'create_rep_item_transfer',
        entityType: 'rep_item_transfer',
        localId,
        summaryAr: `طلب تحويل أصناف محلي (${transferData.representativeName || transferData.representativeId})`,
        payload: { ...transferData, localId, idempotencyKey },
      });
      return { success: true, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalRepItemTransfer();
    }
    try {
      const res = await apiRequest<{ ok: boolean; request: RepItemTransferRequest }>('/api/inventory/rep-item-transfers', {
        method: 'POST',
        body: transferData,
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true, request: res.request };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalRepItemTransfer();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إرسال طلب تحويل الأصناف', 'Could not send item transfer request') };
    }
  };

  const updateRepItemTransferStatus = async (
    requestId: string,
    newStatus: RepItemTransferStatus,
    approvedItems?: RepTransferItem[],
    notes?: string,
    receivedItems?: Array<{ productId: string; actualReceivedQty?: number; receivedQty?: number }>
  ) => {
    const idempotencyKey = generateId('RITS');
    const queueLocalCustodyReceipt = async () => {
      const req = (data.repItemTransfers || []).find((r) => r.id === requestId);
      await queueOfflineOp({
        operationType: 'confirm_custody_receipt',
        entityType: 'rep_item_transfer',
        entityId: requestId,
        localId: idempotencyKey,
        summaryAr: `تأكيد استلام عهدة محلياً (${req?.requestNumber || requestId})`,
        payload: { requestId, notes, receivedItems, idempotencyKey },
      });
      return { success: true, queuedOffline: true };
    };
    if (newStatus === 'received' && isCurrentlyOffline() && currentUser) {
      return queueLocalCustodyReceipt();
    }
    try {
      const res = await apiRequest<{ ok: boolean; discrepancies?: any[] }>(`/api/inventory/rep-item-transfers/${requestId}/status`, {
        method: 'POST',
        body: { status: newStatus, approvedItems, receivedItems, notes },
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true, discrepancies: res?.discrepancies };
    } catch (err: any) {
      if (newStatus === 'received' && shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCustodyReceipt();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحديث طلب التحويل', 'Could not update transfer request') };
    }
  };

  const recordRepCustodyDelivery = async (payload: {
    representativeId?: string;
    customerId?: string;
    customerName?: string;
    productId: string;
    quantity: number;
    unit?: string;
    unitFactor?: number;
    date?: string;
    notes?: string;
    idempotencyKey?: string;
  }) => {
    const idempotencyKey = payload.idempotencyKey || generateId('CDLV');
    const queueLocalCustodyDelivery = async () => {
      const localId = generateId('CDL-LOC');
      const prod = data.products.find((p) => p.id === payload.productId);
      const rep = (data.representatives || []).find((r) => r.id === payload.representativeId || r.userId === currentUser?.id);
      await queueOfflineOp({
        operationType: 'record_custody_delivery',
        entityType: 'rep_custody_operation',
        localId,
        summaryAr: `تسليم من العهدة (${prod?.name || payload.productId}): ${payload.quantity}`,
        payload: {
          ...payload,
          representativeId: rep?.id || payload.representativeId,
          representativeName: rep?.name || currentUser?.fullName,
          warehouseId: rep?.warehouseId,
          productName: prod?.name,
        },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalCustodyDelivery();
    }
    try {
      const res = await apiRequest<{ ok: boolean; operation?: RepCustodyOperation; operations?: RepCustodyOperation[] }>('/api/inventory/rep-custody/deliver', {
        method: 'POST',
        body: payload,
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true, operation: res.operation || res.operations?.[0] };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCustodyDelivery();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تسجيل التسليم من العهدة', 'Could not record custody delivery') };
    }
  };

  const recordRepCustodyReturn = async (payload: {
    representativeId?: string;
    targetWarehouseId?: string;
    productId: string;
    quantity: number;
    unit?: string;
    unitFactor?: number;
    date?: string;
    notes?: string;
    idempotencyKey?: string;
  }) => {
    const idempotencyKey = payload.idempotencyKey || generateId('CRET');
    const queueLocalCustodyReturn = async () => {
      const localId = generateId('CRET-LOC');
      const prod = data.products.find((p) => p.id === payload.productId);
      const rep = (data.representatives || []).find(
        (r) => r.id === payload.representativeId || r.userId === currentUser?.id
      );
      const targetWh = (data.warehouses || []).find((w) => w.id === payload.targetWarehouseId) || data.warehouses[0];
      await queueOfflineOp({
        operationType: 'record_custody_return',
        entityType: 'rep_custody_operation',
        localId,
        summaryAr: `إرجاع عهدة للمخزن (${prod?.name || payload.productId}): ${payload.quantity}`,
        payload: {
          ...payload,
          representativeId: rep?.id || payload.representativeId,
          representativeName: rep?.name || currentUser?.fullName,
          warehouseId: rep?.warehouseId,
          targetWarehouseId: targetWh?.id || payload.targetWarehouseId,
          targetWarehouseName: targetWh?.name,
          productName: prod?.name,
        },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalCustodyReturn();
    }
    try {
      const res = await apiRequest<{ ok: boolean; operation?: RepCustodyOperation; operations?: RepCustodyOperation[] }>('/api/inventory/rep-custody/return', {
        method: 'POST',
        body: payload,
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true, operation: res.operation || res.operations?.[0] };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCustodyReturn();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إرجاع الصنف للمخزن', 'Could not return item to warehouse') };
    }
  };

  const recordRepCustodyAdjustment = async (payload: {
    representativeId: string;
    productId: string;
    operationType: 'custody_damaged' | 'custody_shortage' | 'custody_adjustment';
    quantity: number;
    unit?: string;
    unitFactor?: number;
    date?: string;
    notes?: string;
  }) => {
    try {
      const res = await apiRequest<{ ok: boolean; operation: RepCustodyOperation }>('/api/inventory/rep-custody/adjust', {
        method: 'POST',
        body: payload,
      });
      await loadRoleScopedData();
      return { success: true, operation: res.operation };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تسجيل تسوية العهدة', 'Could not record custody adjustment') };
    }
  };

  const getRepCustodyStatement = async (repId?: string, filters?: { dateFrom?: string; dateTo?: string }) => {
    try {
      const qs = new URLSearchParams();
      if (repId) qs.set('repId', repId);
      if (filters?.dateFrom) qs.set('dateFrom', filters.dateFrom);
      if (filters?.dateTo) qs.set('dateTo', filters.dateTo);
      const res = await apiRequest<{ ok: boolean; statement: RepCustodyStatementResponse }>(
        `/api/inventory/rep-custody/statement${qs.toString() ? `?${qs.toString()}` : ''}`
      );
      return { success: true, statement: res.statement };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحميل كشف عهدة المندوب', 'Could not load representative custody statement') };
    }
  };

  const createRepCustodyReturnRequest = async (payload: {
    representativeId?: string;
    targetWarehouseId?: string;
    date?: string;
    notes?: string;
    idempotencyKey?: string;
    items: Array<{ productId: string; unit?: string; unitFactor?: number; requestedQty: number; notes?: string }>;
  }) => {
    try {
      const idempotencyKey = payload.idempotencyKey || generateId('RCRQ');
      const res = await createRepCustodyReturnRequestApi({ ...payload, idempotencyKey });
      // A representative's explicit request submission must not trigger an implicit receive/pull.
      setData((prev) => ({
        ...prev,
        repCustodyReturnRequests: [
          res.request,
          ...(prev.repCustodyReturnRequests || []).filter((item) => item.id !== res.request.id),
        ],
      }));
      return { success: true, request: res.request };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إرسال طلب إرجاع البضاعة', 'Could not submit custody return request') };
    }
  };

  const approveRepCustodyReturnRequest = async (
    requestId: string,
    payload: {
      items?: Array<{ productId: string; unit?: string; actualReceivedQty: number; approvedQty: number; rejectionReason?: string }>;
      reviewNotes?: string;
    }
  ) => {
    try {
      const res = await approveRepCustodyReturnRequestApi(requestId, payload);
      await loadRoleScopedData();
      return { success: true, request: res.request };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر اعتماد طلب إرجاع البضاعة', 'Could not approve custody return request') };
    }
  };

  const rejectRepCustodyReturnRequest = async (requestId: string, reason: string) => {
    try {
      const res = await rejectRepCustodyReturnRequestApi(requestId, reason);
      await loadRoleScopedData();
      return { success: true, request: res.request };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر رفض طلب إرجاع البضاعة', 'Could not reject custody return request') };
    }
  };

  const getItemMovementReport = async (filters: {
    productId?: string;
    warehouseId?: string;
    movementType?: string;
    representativeId?: string;
    dateFrom?: string;
    dateTo?: string;
    search?: string;
    class1?: string;
    class2?: string;
  } = {}) => {
    try {
      const qs = new URLSearchParams();
      if (filters.productId) qs.set('productId', filters.productId);
      if (filters.warehouseId) qs.set('warehouseId', filters.warehouseId);
      if (filters.movementType) qs.set('movementType', filters.movementType);
      if (filters.representativeId) qs.set('representativeId', filters.representativeId);
      if (filters.dateFrom) qs.set('dateFrom', filters.dateFrom);
      if (filters.dateTo) qs.set('dateTo', filters.dateTo);
      if (filters.search) qs.set('search', filters.search);
      if (filters.class1 && filters.class1 !== 'all') qs.set('class1', filters.class1);
      if (filters.class2 && filters.class2 !== 'all') qs.set('class2', filters.class2);
      const res = await apiRequest<{ ok: boolean; report: ItemMovementReportResponse }>(
        `/api/inventory/item-movement-report${qs.toString() ? `?${qs.toString()}` : ''}`
      );
      return { success: true, report: res.report };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحميل تقرير حركة الصنف', 'Could not load item movement report') };
    }
  };

  // Customer & Representative Orders Lifecycle (Online + Persistent Sync Queue Offline)
  const createCustomerItemOrder = async (
    payload: Omit<CustomerItemOrderRequest, 'id' | 'requestNumber' | 'status' | 'createdAt'> & { idempotencyKey?: string }
  ) => {
    const idempotencyKey = payload.idempotencyKey || generateId('IDEMP');
    const queueLocalCreateOrder = async () => {
      const localId = generateId('ORD-LOC');
      const op = await queueOfflineOp({
        operationType: 'create_order',
        entityType: 'order',
        localId,
        summaryAr: `طلب أصناف محلي (${payload.customerName || 'عميل'})`,
        payload: {
          ...payload,
          localId,
          items: payload.items.map((it) => ({
            productId: it.productId,
            productName: it.productName,
            unit: it.unit,
            unitFactor: it.unitFactor,
            unitPrice: it.unitPrice,
            quantity: it.quantity,
          })),
        },
      });
      const estTotal = payload.items.reduce((s, it) => s + Number(it.quantity || 0) * Number(it.unitPrice || 0), 0);
      const localOrder: CustomerItemOrderRequest = {
        id: localId,
        requestNumber: `LOC-${op.operationId.slice(-5)}`,
        customerId: payload.customerId,
        customerName: payload.customerName,
        requesterType: payload.requesterType,
        items: payload.items,
        totalEstimatedAmount: estTotal,
        notes: payload.notes,
        deliveryAddress: payload.deliveryAddress,
        geoCoordinates: payload.geoCoordinates,
        shopName: payload.shopName,
        customerPhone: payload.customerPhone,
        status: 'pending',
        createdAt: op.createdAt,
        localId,
        operationId: op.operationId,
        syncStatus: op.status,
      };
      return {
        success: true,
        order: localOrder,
        queuedOffline: true,
      };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalCreateOrder();
    }
    try {
      const res = await apiRequest<{ ok: boolean; order: CustomerItemOrderRequest }>('/api/orders', {
        method: 'POST',
        body: payload,
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true, order: res.order };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCreateOrder();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إرسال الطلب حالياً', 'Could not send order right now') };
    }
  };

  const reviewCustomerItemOrder = async (id: string, notes?: string) => {
    try {
      const res = await apiRequest<{ ok: boolean; order: CustomerItemOrderRequest }>(`/api/orders/${id}/review`, {
        method: 'POST',
        body: { notes },
      });
      await loadRoleScopedData();
      return { success: true, order: res.order };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر بدء مراجعة الطلب', 'Could not start order review') };
    }
  };

  const approveCustomerItemOrder = async (id: string, notes?: string) => {
    try {
      const res = await apiRequest<{ ok: boolean; order: CustomerItemOrderRequest }>(`/api/orders/${id}/approve`, {
        method: 'POST',
        body: { notes },
      });
      await loadRoleScopedData();
      return { success: true, order: res.order };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر قبول الطلب', 'Could not approve order') };
    }
  };

  const rejectCustomerItemOrder = async (id: string, reason: string) => {
    try {
      const res = await apiRequest<{ ok: boolean; order: CustomerItemOrderRequest }>(`/api/orders/${id}/reject`, {
        method: 'POST',
        body: { reason },
      });
      await loadRoleScopedData();
      return { success: true, order: res.order };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر رفض الطلب', 'Could not reject order') };
    }
  };

  const assignOrderDeliveryRep = async (
    orderId: string,
    repId: string,
    notes?: string,
    options?: { linkedRepTransferId?: string; linkedRepTransferNumber?: string }
  ) => {
    try {
      const res = await apiRequest<{ ok: boolean; order: CustomerItemOrderRequest }>(`/api/orders/${orderId}/assign-rep`, {
        method: 'POST',
        body: {
          repId,
          notes,
          ...(options?.linkedRepTransferId ? { linkedRepTransferId: options.linkedRepTransferId } : {}),
          ...(options?.linkedRepTransferNumber ? { linkedRepTransferNumber: options.linkedRepTransferNumber } : {}),
        },
      });
      await loadRoleScopedData();
      return { success: true, order: res.order };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تعيين مندوب التوصيل', 'Could not assign delivery representative') };
    }
  };

  const updateOrderDeliveryStatus = async (
    orderId: string,
    payload: {
      status: 'out_for_delivery' | 'delivered' | 'delivery_failed';
      collectedAmount?: number;
      cashboxId?: string;
      paymentMethod?: 'cash' | 'bank' | 'cheque';
      deliveryNotes?: string;
      deliveryProof?: string;
      deliveryRecipientName?: string;
    }
  ) => {
    const idempotencyKey = generateId('DELIV');
    const queueLocalDeliveryUpdate = async () => {
      const ord = data.customerItemOrders?.find((o) => o.id === orderId);
      await queueOfflineOp({
        operationType: 'update_order_delivery',
        entityType: 'order',
        entityId: orderId,
        summaryAr: `${payload.status === 'delivered' ? 'تسليم طلب' : payload.status === 'delivery_failed' ? 'تعذر تسليم طلب' : 'بدء توصيل طلب'} (${ord?.requestNumber || orderId})`,
        payload: { orderId, ...payload },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalDeliveryUpdate();
    }
    try {
      const res = await apiRequest<{ ok: boolean; order: CustomerItemOrderRequest }>(
        `/api/orders/${orderId}/delivery-status`,
        {
          method: 'POST',
          body: payload,
          idempotencyKey,
        }
      );
      await loadRoleScopedData();
      return { success: true, order: res.order };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalDeliveryUpdate();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحديث حالة التوصيل', 'Could not update delivery status') };
    }
  };

  const advanceOrderStage = async (
    orderId: string,
    payload: {
      status: 'preparing' | 'rep_assigned' | 'out_for_delivery' | 'delivered' | 'collected' | 'closed' | 'cancelled';
      deliveryRepId?: string;
      collectedAmount?: number;
      cashboxId?: string;
      paymentMethod?: 'cash' | 'bank' | 'cheque';
      deliveryNotes?: string;
      notes?: string;
      idempotencyKey?: string;
    }
  ) => {
    const idempotencyKey = payload.idempotencyKey || generateId('ORDSTG');
    const queueLocalAdvanceStage = async () => {
      const ord = data.customerItemOrders?.find((o) => o.id === orderId);
      await queueOfflineOp({
        operationType: 'advance_order_stage',
        entityType: 'order',
        entityId: orderId,
        localId: idempotencyKey,
        summaryAr: `تحديث مرحلة طلب (${ord?.requestNumber || orderId}) -> ${payload.status}`,
        payload: { orderId, ...payload, idempotencyKey },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalAdvanceStage();
    }
    try {
      const res = await apiRequest<{
        ok: boolean;
        order: CustomerItemOrderRequest;
        overpaymentSurplus?: number;
        customerCreditAdded?: number;
      }>(`/api/orders/${orderId}/stage`, {
        method: 'POST',
        body: { ...payload, idempotencyKey },
        idempotencyKey,
      });
      await loadRoleScopedData();
      return {
        success: true,
        order: res.order,
        overpaymentSurplus: Number(res.overpaymentSurplus || 0),
        customerCreditAdded: Number(res.customerCreditAdded || 0),
      };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalAdvanceStage();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحديث مرحلة الطلب', 'Could not update order stage') };
    }
  };

  const recordOrderAdvancePayment = async (
    orderId: string,
    payload: {
      amount: number;
      cashboxId?: string;
      paymentMethod?: 'cash' | 'bank' | 'cheque';
      date?: string;
      notes?: string;
    }
  ) => {
    const idempotencyKey = generateId('ADV');
    const queueLocalAdvancePayment = async () => {
      const ord = data.customerItemOrders?.find((o) => o.id === orderId);
      const localId = generateId('ADV-LOC');
      await queueOfflineOp({
        operationType: 'record_order_advance',
        entityType: 'order_advance',
        entityId: orderId,
        localId,
        summaryAr: `دفعة مقدمة على طلب (${ord?.requestNumber || orderId}): ${payload.amount} ج.م`,
        payload: { orderId, ...payload },
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalAdvancePayment();
    }
    try {
      const res = await apiRequest<{
        ok: boolean;
        order: CustomerItemOrderRequest;
        advancePayment: OrderAdvancePayment;
      }>(`/api/orders/${orderId}/advance-payment`, {
        method: 'POST',
        body: payload,
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true, order: res.order, advancePayment: res.advancePayment };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalAdvancePayment();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تسجيل الدفعة المقدمة للطلب', 'Could not record order advance payment') };
    }
  };

  const convertOrderToInvoice = async (orderId: string, invoicePayload: Partial<Invoice> & { paidAtInvoice?: number }) => {
    try {
      const res = await apiRequest<{ ok: boolean; order: CustomerItemOrderRequest; invoice: Invoice }>(
        `/api/orders/${orderId}/convert-to-invoice`,
        {
          method: 'POST',
          body: invoicePayload,
          idempotencyKey: generateId('CNV'),
        }
      );
      await loadRoleScopedData();
      return { success: true, order: res.order, invoice: res.invoice };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحويل الطلب إلى فاتورة مبيعات', 'Could not convert order to sales invoice') };
    }
  };

  const updateCustomerItemOrder = async (id: string, status: CustomerItemOrderRequest['status'], reason?: string) => {
    if (status === 'under_review') return reviewCustomerItemOrder(id, reason);
    if (status === 'approved') return approveCustomerItemOrder(id, reason);
    if (status === 'rejected') return rejectCustomerItemOrder(id, reason || tr('لم يتم تحديد سبب', 'No reason specified'));
    return { success: false, error: tr('استخدم تحويل الطلب إلى فاتورة لإكمال دورة الاعتماد', 'Use Convert Order to Invoice to complete the approval cycle') };
  };

  const updateCustomerItemOrderContent = async (
    orderId: string,
    payload: {
      items: Array<{ productId: string; unit?: string; unitFactor?: number; quantity: number }>;
      notes?: string;
      deliveryAddress?: string;
      geoCoordinates?: string;
    }
  ) => {
    try {
      const res = await apiRequest<{ ok: boolean; order: CustomerItemOrderRequest }>(`/api/orders/${orderId}`, {
        method: 'PUT',
        body: payload,
      });
      await loadRoleScopedData();
      return { success: true, order: res.order };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تعديل الطلب', 'Could not edit order') };
    }
  };

  const cancelCustomerItemOrder = async (orderId: string, reason = '') => {
    try {
      const res = await apiRequest<{ ok: boolean; order: CustomerItemOrderRequest }>(`/api/orders/${orderId}/cancel`, {
        method: 'POST',
        body: { reason },
        idempotencyKey: generateId('ORDCXL'),
      });
      await loadRoleScopedData();
      return { success: true, order: res.order };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إلغاء الطلب', 'Could not cancel order') };
    }
  };

  // Employees & HR
  const addEmployee = async (emp: Omit<Employee, 'id'>) => {
    try {
      await apiRequest('/api/admin/employees', { method: 'POST', body: emp });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إضافة الموظف', 'Could not add employee') };
    }
  };

  const updateEmployee = async (id: string, updates: Omit<Partial<Employee>, 'userId'> & { userId?: string | null }) => {
    try {
      await apiRequest(`/api/admin/employees/${id}`, { method: 'PUT', body: updates });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحديث بيانات الموظف', 'Could not update employee') };
    }
  };

  const permissionPresets: RoleDefaultPermissionPresets | null =
    data.settings?.extraSettings?.roleDefaultPermissions || null;

  const loadPermissionPresets = async () => {
    try {
      const res = await apiRequest<{ ok: boolean; presets: RoleDefaultPermissionPresets }>(
        '/api/admin/permission-presets'
      );
      if (res.presets) {
        setData((prev) => ({
          ...prev,
          settings: {
            ...prev.settings,
            extraSettings: {
              ...(prev.settings?.extraSettings || {}),
              roleDefaultPermissions: res.presets,
            },
          },
        }));
      }
      return res.presets || null;
    } catch {
      return permissionPresets;
    }
  };

  const updatePermissionPresets = async (presets: Partial<RoleDefaultPermissionPresets>) => {
    try {
      const res = await apiRequest<{ ok: boolean; presets: RoleDefaultPermissionPresets }>(
        '/api/admin/permission-presets',
        { method: 'PUT', body: presets }
      );
      await loadRoleScopedData();
      return { success: true, presets: res.presets };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر حفظ قوالب الصلاحيات الافتراضية', 'Could not save default permission templates') };
    }
  };

  const applyIdentityOverviewToState = (overview: {
    identities?: UnifiedIdentity[];
    identityRoles?: IdentityRoleLink[];
    conflicts?: IdentityConflict[];
  }) => {
    setData((prev) => ({
      ...prev,
      identities: overview.identities || prev.identities || [],
      identityRoles: overview.identityRoles || prev.identityRoles || [],
      identityConflicts: overview.conflicts || prev.identityConflicts || [],
    }));
  };

  const refreshIdentitiesOverview = async () => {
    try {
      const res = await fetchIdentitiesOverview();
      applyIdentityOverviewToState(res);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحميل سجل الهويات الموحدة', 'Could not load unified identities log') };
    }
  };

  const runIdentityAudit = async (createBackup = true) => {
    try {
      const res = await runIdentityAuditApi(createBackup);
      applyIdentityOverviewToState(res);
      await loadRoleScopedData();
      return { success: true, result: res.result };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تنفيذ تدقيق الهويات الموحدة', 'Could not run unified identities audit') };
    }
  };

  const linkEntityToIdentity = async (payload: {
    targetType: IdentityEntityType;
    targetId: string;
    identityId?: string | null;
    linkEmployeeId?: string | null;
    linkUserId?: string | null;
  }) => {
    try {
      const res = await linkEntityToIdentityApi(payload);
      applyIdentityOverviewToState(res);
      await loadRoleScopedData();
      return { success: true, identityId: res.result?.identityId };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر ربط السجل بالهوية الموحدة', 'Could not link record to unified identity') };
    }
  };

  const resolveIdentityConflict = async (
    conflictId: string,
    payload: { status: 'resolved' | 'dismissed' | 'pending_review'; resolutionNotes?: string }
  ) => {
    try {
      const res = await resolveIdentityConflictApi(conflictId, payload);
      applyIdentityOverviewToState(res);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحديث حالة التعارض', 'Could not update conflict status') };
    }
  };

  // Users & Settings
  const addUser = async (
    userData: Omit<User, 'id' | 'createdAt'> & {
      password?: string;
      linkedCustomerId?: string;
      linkedRepId?: string;
      linkedEmployeeId?: string | null;
      autoCreateCustomerProfile?: boolean;
      autoCreateRepProfile?: boolean;
      applyRolePreset?: boolean;
    }
  ) => {
    try {
      const res = await apiRequest<{ ok: boolean; user: User; linkedCustomerId?: string; linkedRepresentativeId?: string }>(
        '/api/admin/users',
        {
          method: 'POST',
          body: userData,
        }
      );
      await loadRoleScopedData();
      return {
        success: true,
        user: res.user,
        linkedCustomerId: res.linkedCustomerId,
        linkedRepresentativeId: res.linkedRepresentativeId,
      };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إنشاء المستخدم', 'Could not create user') };
    }
  };

  const updateUser = async (
    id: string,
    updates: Partial<User> & {
      newPassword?: string;
      linkedCustomerId?: string;
      linkedRepId?: string;
      linkedEmployeeId?: string | null;
      autoCreateCustomerProfile?: boolean;
      autoCreateRepProfile?: boolean;
      applyRolePreset?: boolean;
    }
  ) => {
    try {
      const res = await apiRequest<{ ok: boolean; user: User; linkedCustomerId?: string; linkedRepresentativeId?: string }>(
        `/api/admin/users/${id}`,
        { method: 'PUT', body: updates }
      );
      await loadRoleScopedData();
      return {
        success: true,
        user: res.user,
        linkedCustomerId: res.linkedCustomerId,
        linkedRepresentativeId: res.linkedRepresentativeId,
      };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحديث المستخدم', 'Could not update user') };
    }
  };

  const deleteUser = async (id: string) => {
    try {
      await apiRequest(`/api/admin/users/${id}`, { method: 'DELETE' });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر حذف المستخدم', 'Could not delete user') };
    }
  };

  const updateSettings = async (newSettings: Partial<SystemSettings>) => {
    await apiRequest('/api/admin/settings', { method: 'PUT', body: newSettings });
    await loadRoleScopedData();
  };

  const saveSalesIndicatorsSettings = async (payload: {
    retailMode: import('../types').SalesIndicatorVisibilityMode;
    combinedMode: import('../types').SalesIndicatorVisibilityMode;
  }): Promise<{ success: boolean; salesIndicators?: import('../types').SalesIndicatorsSettings; error?: string }> => {
    try {
      const res = await apiRequest<{
        ok: boolean;
        salesIndicators?: import('../types').SalesIndicatorsSettings;
        settings?: SystemSettings;
      }>('/api/admin/settings/sales-indicators', {
        method: 'PUT',
        body: payload,
      });
      if (res.salesIndicators) {
        setData((prev) => ({
          ...prev,
          settings: {
            ...prev.settings,
            extraSettings: {
              ...(prev.settings?.extraSettings || {}),
              ...(res.settings?.extraSettings || {}),
              salesIndicators: res.salesIndicators,
            },
          },
        }));
      }
      return { success: true, salesIndicators: res.salesIndicators };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message
          ? tr(err.message)
          : tr('تعذر حفظ إعدادات مؤشرات المبيعات', 'Could not save sales indicators settings'),
      };
    }
  };

  const updateServerSettings = async (
    newSettings: Partial<ServerConnectionSettings>,
    options: {
      persistToServer?: boolean;
      applyToCurrentDevice?: boolean;
      targetDeviceUrl?: string;
    } = {}
  ): Promise<{ success: boolean; error?: string }> => {
    const prevServer = (data.serverSettings || getEmptyClientDatabaseState().serverSettings!) as ServerConnectionSettings;
    const prevProfiles = prevServer.profiles || getStoredConnectionProfiles();
    const nextProfiles: ConnectionProfilesConfig = newSettings.profiles
      ? {
          ...prevProfiles,
          ...newSettings.profiles,
          localNetwork: {
            ...prevProfiles.localNetwork,
            ...(newSettings.profiles.localNetwork || {}),
          },
          freeRemote: {
            ...prevProfiles.freeRemote,
            ...(newSettings.profiles.freeRemote || {}),
          },
          proRemote: {
            ...prevProfiles.proRemote,
            ...(newSettings.profiles.proRemote || {}),
          },
          cloudVps: {
            ...prevProfiles.cloudVps,
            ...(newSettings.profiles.cloudVps || {}),
          },
        }
      : prevProfiles;

    const canPersistServer =
      options.persistToServer !== false &&
      isAuthenticated &&
      Boolean(currentUser && (currentUser.role === 'admin' || currentUser.permissions?.canManageSettings));

    let persistedConnectionConfig = nextProfiles;

    if (canPersistServer) {
      try {
        const res = await apiRequest<{ ok: boolean; settings?: SystemSettings }>('/api/admin/settings', {
          method: 'PUT',
          body: {
            extraSettings: {
              ...(data.settings?.extraSettings || {}),
              connectionConfig: nextProfiles,
            },
          },
        });
        if (res.settings?.extraSettings?.connectionConfig) {
          persistedConnectionConfig = res.settings.extraSettings.connectionConfig;
        }
      } catch (err: any) {
        return {
          success: false,
          error: err?.message ? tr(err.message) : tr('تعذر حفظ إعدادات الاتصال في السيرفر المركزي', 'Could not save connection settings on central server'),
        };
      }
    }

    saveStoredConnectionProfiles(persistedConnectionConfig);

    if (options.applyToCurrentDevice === true) {
      const targetUrl =
        options.targetDeviceUrl !== undefined
          ? options.targetDeviceUrl
          : newSettings.apiBaseUrl ?? '';
      setConfiguredApiBaseUrl(targetUrl);
    } else if (options.applyToCurrentDevice === undefined && newSettings.apiBaseUrl !== undefined) {
      setConfiguredApiBaseUrl(newSettings.apiBaseUrl);
    }

    setData((prev) => {
      const mergedExtra = {
        ...(prev.settings?.extraSettings || {}),
        connectionConfig: persistedConnectionConfig,
      };
      return {
        ...prev,
        settings: {
          ...prev.settings,
          extraSettings: mergedExtra,
        },
        serverSettings: {
          ...(prev.serverSettings as ServerConnectionSettings),
          ...newSettings,
          profiles: persistedConnectionConfig,
        },
      };
    });

    return { success: true };
  };

  const testServerConnection = async (customUrl?: string) => {
    const target = customUrl !== undefined ? customUrl : getConfiguredApiBaseUrl();
    const res = await testServerHealth(target);
    setIsServerReachable(res.ok);
    if (res.ok) {
      setNetworkStatus('connected');
    }
    return {
      success: res.ok,
      latencyMs: res.latencyMs,
      mode: res.mode,
      protocol: res.protocol,
      httpsActive: res.httpsActive,
      lanUrls: res.lanUrls,
      version: res.version,
      error: res.error,
    };
  };

  const runMigration = async (executedBy?: string, isTestRun = false) => {
    try {
      const res = await apiRequest<{ ok: boolean; log: MigrationLogEntry }>('/api/admin/migration/run', {
        method: 'POST',
        body: { executedBy, isTestRun },
      });
      await loadRoleScopedData();
      return { success: true, log: res.log };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تنفيذ الترحيل', 'Could not execute migration') };
    }
  };

  const rollbackMigration = async (backupFile?: string) => {
    try {
      await apiRequest('/api/admin/migration/rollback', { method: 'POST', body: { backupFile } });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر التراجع عن الترحيل', 'Could not roll back migration') };
    }
  };

  // v4 Cash Operations
  const executeCashOperation = async (payload: CashOperationPayload) => {
    const idempotencyKey = payload.idempotencyKey || generateId('CASH');
    const queueLocalCashOp = async () => {
      await queueOfflineOp({
        operationId: idempotencyKey,
        operationType: 'execute_cash_operation',
        entityType: 'cash_operation',
        summaryAr: `حركة خزينة محلية: ${payload.notes || payload.category || ''} (${payload.amount} ج.م)`,
        payload,
      });
      return { success: true, queuedOffline: true };
    };
    if (currentUser?.role === 'representative' || (isCurrentlyOffline() && currentUser)) {
      return queueLocalCashOp();
    }
    try {
      const res = await apiRequest<{
        ok: boolean;
        transaction?: FinancialTransaction;
        expenseIncomeRecord?: ExpenseIncomeRecord;
      }>('/api/admin/cash-operations', {
        method: 'POST',
        body: payload,
        idempotencyKey,
      });
      await loadRoleScopedData();
      return {
        success: true,
        transaction: res.transaction,
        expenseIncomeRecord: res.expenseIncomeRecord,
      };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCashOp();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تنفيذ العملية النقدية', 'Could not execute cash operation') };
    }
  };

  const renameCategoryGlobal = async (categoryId: string, name: string) => {
    try {
      await apiRequest(`/api/inventory/categories/${categoryId}/rename`, {
        method: 'POST',
        body: { name },
      });
      await loadRoleScopedData();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تعديل اسم التصنيف', 'Could not rename category') };
    }
  };

  // v4 Owner Personal Accounts
  const createOwnerAccount = async (payload: { ownerName: string; accountName: string; description?: string; openingBalance?: number; notes?: string }) => {
    try {
      const res = await apiRequest<{ ok: boolean; account: OwnerPersonalAccount }>('/api/personal-accounts', {
        method: 'POST',
        body: payload,
      });
      await loadRoleScopedData();
      return { success: true, account: res.account };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إنشاء الحساب الشخصي', 'Could not create personal account') };
    }
  };

  const updateOwnerAccount = async (id: string, updates: Partial<OwnerPersonalAccount>) => {
    try {
      const res = await apiRequest<{ ok: boolean; account: OwnerPersonalAccount }>(`/api/personal-accounts/${id}`, {
        method: 'PUT',
        body: updates,
      });
      await loadRoleScopedData();
      return { success: true, account: res.account };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحديث الحساب الشخصي', 'Could not update personal account') };
    }
  };

  const createOwnerTransaction = async (
    accountId: string,
    payload: { type: OwnerPersonalTransaction['type']; amount: number; date?: string; cashboxId?: string; reason?: string; notes?: string; idempotencyKey?: string }
  ) => {
    const idempotencyKey = payload.idempotencyKey || generateId('OTX');
    try {
      const res = await apiRequest<{ ok: boolean; transaction: OwnerPersonalTransaction; account: OwnerPersonalAccount }>(
        `/api/personal-accounts/${accountId}/transactions`,
        { method: 'POST', body: payload, idempotencyKey }
      );
      await loadRoleScopedData();
      return { success: true, transaction: res.transaction, account: res.account };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تسجيل الحركة الشخصية', 'Could not record personal transaction') };
    }
  };

  const editOwnerTransaction = async (
    txId: string,
    updates: { amount?: number; date?: string; notes?: string; reason: string }
  ) => {
    try {
      const res = await apiRequest<{ ok: boolean; transaction: OwnerPersonalTransaction }>(`/api/personal-accounts/transactions/${txId}`, {
        method: 'PUT',
        body: updates,
      });
      await loadRoleScopedData();
      return { success: true, transaction: res.transaction };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تعديل الحركة الشخصية', 'Could not edit personal transaction') };
    }
  };

  // v4 Stock Counts
  const createStockCount = async (payload: { warehouseId: string; date?: string; notes?: string; items: Array<{ productId: string; actualQty: number; reason?: string }> }) => {
    try {
      const res = await apiRequest<{ ok: boolean; count: StockCountSession }>('/api/stock-counts', {
        method: 'POST',
        body: payload,
      });
      await loadRoleScopedData();
      return { success: true, count: res.count };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إنشاء جلسة الجرد', 'Could not create stock count session') };
    }
  };

  const updateStockCount = async (id: string, payload: { date?: string; notes?: string; items: Array<{ productId: string; actualQty: number; reason?: string }> }) => {
    try {
      const res = await apiRequest<{ ok: boolean; count: StockCountSession }>(`/api/stock-counts/${id}`, {
        method: 'PUT',
        body: payload,
      });
      await loadRoleScopedData();
      return { success: true, count: res.count };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر حفظ تعديلات الجرد', 'Could not save stock count updates') };
    }
  };

  const submitStockCount = async (id: string) => {
    try {
      const res = await apiRequest<{ ok: boolean; count: StockCountSession }>(`/api/stock-counts/${id}/submit`, {
        method: 'POST',
      });
      await loadRoleScopedData();
      return { success: true, count: res.count };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إرسال الجرد للاعتماد', 'Could not submit stock count for approval') };
    }
  };

  const approveStockCount = async (id: string, payload: { reconcileMode?: 'apply_delta' | 'set_actual' | null; notes?: string } = {}) => {
    try {
      const res = await apiRequest<{ ok: boolean; count: StockCountSession }>(`/api/stock-counts/${id}/approve`, {
        method: 'POST',
        body: payload,
      });
      await loadRoleScopedData();
      return { success: true, count: res.count };
    } catch (err: any) {
      return {
        success: false,
        code: err?.code,
        diverged: err?.details?.diverged,
        error: err?.message ? tr(err.message) : tr('تعذر اعتماد الجرد', 'Could not approve stock count'),
      };
    }
  };

  const rejectStockCount = async (id: string, reason: string) => {
    try {
      const res = await apiRequest<{ ok: boolean; count: StockCountSession }>(`/api/stock-counts/${id}/reject`, {
        method: 'POST',
        body: { reason },
      });
      await loadRoleScopedData();
      return { success: true, count: res.count };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر رفض الجرد', 'Could not reject stock count') };
    }
  };

  // v4 Multi-Item Stock Transfers
  const createStockTransferRequest = async (payload: {
    sourceWarehouseId?: string;
    targetWarehouseId?: string;
    sourceRepId?: string;
    sourceRepName?: string;
    targetRepId?: string;
    targetRepName?: string;
    date?: string;
    reason?: string;
    notes?: string;
    transferType?: string;
    items: Array<{ productId: string; unit?: string; unitFactor?: number; requestedQty: number; notes?: string }>;
  }) => {
    const idempotencyKey = generateId('STRC');
    const queueLocalCreateStockTransfer = async () => {
      const localId = generateId('STR-LOC');
      await queueOfflineOp({
        operationType: 'stock_transfer_create',
        entityType: 'stock_transfer_request',
        localId,
        summaryAr: `طلب تحويل مخزني محلي (${payload.items.length} صنف)`,
        payload: { ...payload, localId, idempotencyKey },
      });
      return { success: true, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalCreateStockTransfer();
    }
    try {
      const res = await apiRequest<{ ok: boolean; transfer: StockTransferRequest }>('/api/stock-transfers', {
        method: 'POST',
        body: payload,
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true, transfer: res.transfer };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalCreateStockTransfer();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إنشاء طلب التحويل', 'Could not create transfer request') };
    }
  };

  const submitStockTransferRequest = async (id: string) => {
    try {
      const res = await apiRequest<{ ok: boolean; transfer: StockTransferRequest }>(`/api/stock-transfers/${id}/submit`, {
        method: 'POST',
        idempotencyKey: generateId('STRS'),
      });
      await loadRoleScopedData();
      return { success: true, transfer: res.transfer };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر إرسال طلب التحويل للاعتماد', 'Could not submit transfer request for approval') };
    }
  };

  const approveStockTransferRequest = async (id: string, notes?: string) => {
    try {
      const res = await apiRequest<{ ok: boolean; transfer: StockTransferRequest }>(`/api/stock-transfers/${id}/approve`, {
        method: 'POST',
        body: { notes },
        idempotencyKey: generateId('STRA'),
      });
      await loadRoleScopedData();
      return { success: true, transfer: res.transfer };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر اعتماد طلب التحويل', 'Could not approve transfer request') };
    }
  };

  const rejectStockTransferRequest = async (id: string, reason: string) => {
    try {
      const res = await apiRequest<{ ok: boolean; transfer: StockTransferRequest }>(`/api/stock-transfers/${id}/reject`, {
        method: 'POST',
        body: { reason },
        idempotencyKey: generateId('STRR'),
      });
      await loadRoleScopedData();
      return { success: true, transfer: res.transfer };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر رفض طلب التحويل', 'Could not reject transfer request') };
    }
  };

  const executeStockTransferRequest = async (id: string) => {
    const idempotencyKey = generateId('STRE');
    const queueLocalExecuteStockTransfer = async () => {
      const trReq = (data.stockTransferRequests || []).find((r) => r.id === id);
      await queueOfflineOp({
        operationType: 'stock_transfer_execute',
        entityType: 'stock_transfer_request',
        entityId: id,
        localId: idempotencyKey,
        summaryAr: `تنفيذ أمر تحويل مخزني محلي (${trReq?.transferNumber || id})`,
        payload: { transferId: id, idempotencyKey },
      });
      return { success: true, queuedOffline: true };
    };
    if (isCurrentlyOffline() && currentUser) {
      return queueLocalExecuteStockTransfer();
    }
    try {
      const res = await apiRequest<{ ok: boolean; transfer: StockTransferRequest }>(`/api/stock-transfers/${id}/execute`, {
        method: 'POST',
        idempotencyKey,
      });
      await loadRoleScopedData();
      return { success: true, transfer: res.transfer };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalExecuteStockTransfer();
      }
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تنفيذ التحويل المخزني', 'Could not execute stock transfer') };
    }
  };

  // Storefront CMS & Customer Favorites
  const refreshStorefrontAdmin = useCallback(async () => {
    try {
      const res = await fetchAdminStorefrontApi();
      setStorefrontDraft(res.draft);
      setStorefrontPublishedAdmin(res.published);
      setPublishedStorefront(res.published);
      return { success: true, draft: res.draft, published: res.published };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر تحميل إعدادات واجهة المتجر', 'Could not load storefront settings') };
    }
  }, []);

  const refreshMarketingAdmin = useCallback(async () => {
    try {
      const res = await fetchAdminMarketingApi();
      const snapshot: MarketingAdminSnapshot = {
        collections: res.collections || [],
        collectionTree: res.collectionTree || [],
        collectionProducts: res.collectionProducts || [],
        brands: res.brands || [],
        sectionBrands: res.sectionBrands || [],
        offers: res.offers || [],
        banners: res.banners || [],
        updatedAt: res.updatedAt,
      };
      setMarketingAdmin(snapshot);
      return { success: true, snapshot };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message ? tr(err.message) : tr('تعذر تحميل بيانات العروض والتسويق', 'Could not load marketing admin data'),
      };
    }
  }, []);

  const saveStorefrontDraft = async (config: Partial<StorefrontConfig>) => {
    try {
      const res = await saveStorefrontDraftApi(config);
      setStorefrontDraft(res.draft);
      setStorefrontPublishedAdmin(res.published);
      return { success: true, draft: res.draft };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر حفظ مسودة المتجر', 'Could not save storefront draft') };
    }
  };

  const publishStorefront = async (config?: Partial<StorefrontConfig>) => {
    try {
      const res = await publishStorefrontApi(config);
      setStorefrontDraft(res.draft);
      setStorefrontPublishedAdmin(res.published);
      setPublishedStorefront(res.published);
      await loadRoleScopedData();
      return { success: true, draft: res.draft, published: res.published };
    } catch (err: any) {
      return { success: false, error: err?.message ? tr(err.message) : tr('تعذر نشر تحديثات المتجر', 'Could not publish storefront updates') };
    }
  };

  const toggleCustomerFavorite = async (productId: string) => {
    const cleanId = String(productId || '').trim();
    if (!cleanId) {
      return { success: false, favoriteProductIds: customerFavorites, isFavorite: false, error: tr('معرف الصنف غير صالح', 'Invalid product ID') };
    }
    const prevList = customerFavorites;
    const exists = prevList.includes(cleanId);
    const optimisticList = exists ? prevList.filter((id) => id !== cleanId) : [...prevList, cleanId];
    setCustomerFavorites(optimisticList);

    const queueLocalToggleFavorite = async () => {
      await queueOfflineOp({
        operationType: 'update_customer_favorites',
        entityType: 'customer',
        entityId: data.customers[0]?.id,
        summaryAr: `${exists ? 'إزالة من' : 'إضافة إلى'} المفضلة محلياً`,
        payload: { favoriteProductIds: optimisticList },
      });
      return {
        success: true,
        favoriteProductIds: optimisticList,
        isFavorite: !exists,
        queuedOffline: true,
      };
    };

    if (isCurrentlyOffline() && currentUser) {
      return queueLocalToggleFavorite();
    }

    try {
      const res = await toggleCustomerFavoriteApi(cleanId);
      setCustomerFavorites(res.favoriteProductIds || []);
      return {
        success: true,
        favoriteProductIds: res.favoriteProductIds || [],
        isFavorite: Boolean(res.isFavorite),
      };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalToggleFavorite();
      }
      setCustomerFavorites(prevList);
      return {
        success: false,
        favoriteProductIds: prevList,
        isFavorite: exists,
        error: err?.message ? tr(err.message) : tr('تعذر تحديث قائمة المفضلة', 'Could not update favorites list'),
      };
    }
  };

  const resolveActiveOfferForProduct = useCallback(
    (product: Product, unitName?: string): ResolvedProductPromo => {
      if (currentUser?.role === 'customer' && publishedMarketing?.allowPriceView === false) {
        return { hasPromo: false, regularPrice: 0, effectivePrice: 0, discountPercent: 0 };
      }
      const cleanUnit = String(unitName || product.baseUnit || '').trim();
      const serverProdPricing = publishedMarketing?.productPricingById?.[product.id];
      const serverUnitPromo =
        serverProdPricing?.units?.[cleanUnit] ||
        (cleanUnit === product.baseUnit ? serverProdPricing : undefined);
      const legacyPromo = resolveActiveStorefrontOffer(product, unitName, publishedStorefront);

      if (serverUnitPromo && serverUnitPromo.hasPromo) {
        if (!legacyPromo.hasPromo || serverUnitPromo.effectivePrice <= legacyPromo.effectivePrice) {
          const regularPrice = Number(serverUnitPromo.regularPrice || 0);
          const effectivePrice = Number(serverUnitPromo.effectivePrice || 0);
          const discountPercent =
            regularPrice > 0 && effectivePrice < regularPrice
              ? Math.max(1, Math.round(((regularPrice - effectivePrice) / regularPrice) * 100))
              : 0;
          return {
            hasPromo: true,
            regularPrice,
            effectivePrice,
            offerId: serverUnitPromo.offerId,
            badgeText: serverUnitPromo.badgeText || 'عرض خاص',
            discountPercent,
            discountAmount: serverUnitPromo.discountAmount || Math.max(0, regularPrice - effectivePrice),
          };
        }
      }

      if (!legacyPromo.hasPromo && serverUnitPromo && Number(serverUnitPromo.effectivePrice || 0) > 0) {
        const reg = Number(serverUnitPromo.regularPrice || serverUnitPromo.effectivePrice);
        return {
          hasPromo: false,
          regularPrice: reg,
          effectivePrice: Number(serverUnitPromo.effectivePrice),
          discountPercent: 0,
        };
      }

      // Offline/fallback check for customer custom wholesale priceHistory
      if (!legacyPromo.hasPromo && currentUser?.role === 'customer') {
        const cust = data.customers[0];
        const hist = cust?.priceHistory?.[product.id];
        if (Array.isArray(hist) && hist.length > 0) {
          const latest = hist[hist.length - 1] as any;
          const val = typeof latest === 'number' ? Number(latest) : Number(latest?.price || 0);
          const entryUnit = typeof latest === 'number' ? undefined : latest?.unit;
          if (val > 0 && (!entryUnit || entryUnit === cleanUnit)) {
            return {
              hasPromo: false,
              regularPrice: val,
              effectivePrice: val,
              discountPercent: 0,
            };
          }
        }
      }

      return legacyPromo;
    },
    [publishedStorefront, publishedMarketing, currentUser?.role, data.customers]
  );

  const refreshAvailabilityRequests = useCallback(async () => {
    if (!isAuthenticated || !currentUser) {
      return { success: false, error: tr('المستخدم غير مسجل', 'User is not logged in') };
    }
    try {
      const res =
        currentUser.role === 'customer'
          ? await fetchAvailabilityRequestsApi()
          : await fetchAdminAvailabilityRequestsApi();
      setStockAvailabilityRequests(res.requests || []);
      setAvailabilityProductSummaries(res.productSummaries || []);
      setAvailabilityRequestsOpenCount(Number(res.openCount || 0));
      return { success: true, requests: res.requests || [] };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message ? tr(err.message) : tr('تعذر تحميل طلبات توفير الأصناف', 'Could not load availability requests'),
      };
    }
  }, [isAuthenticated, currentUser]);

  const flushCustomerAvailabilityRequests = useCallback(
    async (options?: { ignoreBackoff?: boolean }) => {
      if (!isAuthenticated || !currentUser?.id) return;
      const outcome = await flushAvailabilitySyncQueue({
        userId: currentUser.id,
        ignoreBackoff: Boolean(options?.ignoreBackoff),
      });

      if (outcome.authRevoked) {
        await handleServerAuthRevoked(outcome.revokeReason);
        return;
      }

      const nextQueue = await localDb.listSyncQueue(currentUser.id);
      setSyncQueue(nextQueue);
      setIsServerReachable(outcome.serverReachable);

      if (outcome.syncedCount > 0 || outcome.failedCount > 0) {
        const syncedMap = new Map(
          outcome.syncedResults
            .filter((r) => r.request && r.request.id)
            .map((r) => [r.operationId, r.request as StockAvailabilityRequest])
        );

        const baseList = stockAvailabilityRequestsRef.current || [];
        const rawMerged = mergeAvailabilityRequestsWithQueue(
          baseList.map((item) => {
            const itemOpKey = item.operationId || item.idempotencyKey || '';
            const confirmed = itemOpKey ? syncedMap.get(itemOpKey) : undefined;
            if (confirmed) {
              return { ...confirmed, syncStatus: 'synced' as const, isLocalPending: false };
            }
            return item;
          }),
          nextQueue,
          data.products || [],
          currentUser
        );
        const seenIds = new Set<string>();
        const updatedList = rawMerged.filter((item) => {
          if (!item?.id || seenIds.has(item.id)) return false;
          seenIds.add(item.id);
          return true;
        });
        setStockAvailabilityRequests(updatedList);

        const existingSnap = await localDb.getSnapshot(currentUser.id).catch(() => null);
        if (existingSnap) {
          await localDb
            .saveSnapshot({
              ...existingSnap,
              cachedAt: new Date().toISOString(),
              data: {
                ...existingSnap.data,
                stockAvailabilityRequests: updatedList,
              },
            })
            .catch(() => {});
        }

        if (outcome.syncedCount > 0) {
          await refreshAvailabilityRequests().catch(() => {});
        }
      }

      const stillPending = nextQueue.some((q) => q.status !== 'synced');
      if (outcome.serverReachable) {
        setNetworkStatus(stillPending ? 'pending' : 'connected');
      } else {
        setNetworkStatus('disconnected');
      }
    },
    [isAuthenticated, currentUser, data.products, handleServerAuthRevoked, refreshAvailabilityRequests]
  );

  flushCustomerAvailabilityRequestsRef.current = flushCustomerAvailabilityRequests;

  const createAvailabilityRequest = useCallback(
    async (payload: { productId: string; customerId?: string; requestedQty?: number; notes?: string }) => {
      if (!isAuthenticated || !currentUser) {
        return { success: false, error: tr('يرجى تسجيل الدخول أولاً', 'Please sign in first') };
      }
      const cleanProductId = String(payload.productId || '').trim();
      if (!cleanProductId) {
        return { success: false, error: tr('يرجى تحديد الصنف المطلوب', 'Product is required') };
      }
      const custObj =
        (payload.customerId && (data.customers || []).find((c) => c.id === payload.customerId)) ||
        data.customers[0];
      const resolvedCustomerId = custObj?.id || payload.customerId || '';
      const prodObj = (data.products || []).find((pr) => pr.id === cleanProductId);
      const requestedQty = Math.max(1, Number(payload.requestedQty || 1));
      const operationId = `OP-AVR-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;

      const enqueueLocalPendingRequest = async (): Promise<{
        success: true;
        request: StockAvailabilityRequest;
        queuedOffline: true;
        deduplicated?: boolean;
      }> => {
        const currentQueue = await localDb.listSyncQueue(currentUser.id).catch(() => []);
        const existingPendingOp = currentQueue.find(
          (q) =>
            q.operationType === 'create_availability_request' &&
            q.status !== 'synced' &&
            String(q.payload?.productId || '') === cleanProductId &&
            String(q.payload?.customerId || '') === resolvedCustomerId
        );

        const queued =
          existingPendingOp ||
          (await queueOfflineOp({
            operationId,
            operationType: 'create_availability_request',
            entityType: 'availability_request',
            entityId: cleanProductId,
            localId: `LOC-AVR-${Date.now().toString(36).toUpperCase()}`,
            summaryAr: `طلب توفير الصنف: ${prodObj?.name || cleanProductId}`,
            payload: {
              productId: cleanProductId,
              productName: prodObj?.name || '',
              customerId: resolvedCustomerId,
              customerName: custObj?.name || currentUser.fullName,
              customerPhone: custObj?.phone || currentUser.phone || '',
              requestedQty,
              notes: payload.notes || '',
            },
          }));

        const localId = queued.localId || `LOC-AVR-${queued.operationId.slice(-6)}`;
        const localReq: StockAvailabilityRequest = {
          id: localId,
          requestNumber: `LOC-${queued.operationId.slice(-5).toUpperCase()}`,
          customerId: resolvedCustomerId,
          customerName: custObj?.name || currentUser.fullName,
          customerPhone: custObj?.phone || currentUser.phone || '',
          userId: currentUser.id,
          productId: cleanProductId,
          productCode: prodObj?.code || '',
          productName: prodObj?.name || 'صنف',
          productUnit: prodObj?.baseUnit || '',
          requestedQty: Number(queued.payload?.requestedQty || requestedQty),
          notes: String(queued.payload?.notes || payload.notes || ''),
          stockAtRequest: 0,
          minStockAtRequest: 0,
          status: 'new',
          statusHistory: [
            { status: 'new', byUserId: currentUser.id, byName: currentUser.fullName, at: queued.createdAt },
          ],
          idempotencyKey: queued.operationId,
          originDeviceId: queued.deviceId,
          syncStatus: queued.status === 'failed' ? 'failed' : 'pending',
          isLocalPending: true,
          operationId: queued.operationId,
          lastSyncError: queued.lastError,
          createdAt: queued.createdAt,
          updatedAt: queued.updatedAt || queued.createdAt,
        };

        const latestQueue = await localDb.listSyncQueue(currentUser.id).catch(() => [queued]);
        const currentList = stockAvailabilityRequestsRef.current || [];
        const withoutDup = currentList.filter(
          (r) =>
            r.id !== localReq.id &&
            r.operationId !== queued.operationId &&
            r.idempotencyKey !== queued.operationId
        );
        const nextList = mergeAvailabilityRequestsWithQueue(
          [localReq, ...withoutDup],
          latestQueue,
          data.products || [],
          currentUser
        );
        setStockAvailabilityRequests(nextList);
        if (!existingPendingOp) {
          setAvailabilityRequestsOpenCount((prev) => prev + 1);
        }

        const snap = await localDb.getSnapshot(currentUser.id).catch(() => null);
        if (snap) {
          await localDb
            .saveSnapshot({
              ...snap,
              cachedAt: new Date().toISOString(),
              data: {
                ...snap.data,
                stockAvailabilityRequests: nextList.length > 0 ? nextList : [localReq],
              },
            })
            .catch(() => {});
        }

        return {
          success: true,
          request: localReq,
          queuedOffline: true,
          deduplicated: Boolean(existingPendingOp),
        };
      };

      if (isCurrentlyOffline()) {
        return enqueueLocalPendingRequest();
      }

      try {
        const res = await createAvailabilityRequestApi({ ...payload, requestedQty, idempotencyKey: operationId });
        if (res?.request) {
          const confirmedReq: StockAvailabilityRequest = {
            ...res.request,
            syncStatus: 'synced',
            isLocalPending: false,
          };
          setStockAvailabilityRequests((prev) => {
            const existsIdx = prev.findIndex((r) => r.id === confirmedReq.id);
            if (existsIdx >= 0) {
              const next = [...prev];
              next[existsIdx] = confirmedReq;
              return next;
            }
            return [confirmedReq, ...prev];
          });
          setAvailabilityRequestsOpenCount((prev) => (res.deduplicated ? prev : prev + 1));
        }
        return {
          success: true,
          request: res.request,
          deduplicated: Boolean(res.deduplicated),
        };
      } catch (err: any) {
        if (shouldAllowOfflineFallback(err) && currentUser) {
          return enqueueLocalPendingRequest();
        }
        return {
          success: false,
          error: err?.message ? tr(err.message) : tr('تعذر إرسال طلب توفير الصنف', 'Could not submit availability request'),
        };
      }
    },
    [isAuthenticated, currentUser, data.products, data.customers, queueOfflineOp]
  );

  const updateAvailabilityRequestStatus = useCallback(
    async (id: string, payload: { status: StockAvailabilityRequestStatus; notes?: string }) => {
      try {
        const res = await updateAvailabilityRequestStatusApi(id, payload);
        if (res?.request) {
          setStockAvailabilityRequests((prev) => prev.map((r) => (r.id === id ? res.request : r)));
        }
        await refreshAvailabilityRequests().catch(() => {});
        return { success: true, request: res.request };
      } catch (err: any) {
        return {
          success: false,
          error: err?.message ? tr(err.message) : tr('تعذر تحديث حالة الطلب', 'Could not update request status'),
        };
      }
    },
    [refreshAvailabilityRequests]
  );

  const refreshAdminNotifications = useCallback(async () => {
    if (!isAuthenticated || !currentUser || currentUser.role === 'customer' || currentUser.role === 'representative') {
      return;
    }
    try {
      const res = await fetchAdminNotificationsApi();
      setAdminNotifications(res.notifications || []);
      setAdminNotificationsUnreadCount(Number(res.unreadCount || 0));
    } catch {
      // ignore transient offline notification fetch errors
    }
  }, [isAuthenticated, currentUser]);

  const markAdminNotificationRead = useCallback(async (id: string) => {
    if (!id) return;
    setAdminNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
    setAdminNotificationsUnreadCount((prev) => Math.max(0, prev - 1));
    try {
      await markAdminNotificationReadApi(id);
    } catch {
      // ignore transient error
    }
  }, []);

  const markAllAdminNotificationsRead = useCallback(async () => {
    setAdminNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    setAdminNotificationsUnreadCount(0);
    try {
      await markAllAdminNotificationsReadApi();
    } catch {
      // ignore transient error
    }
  }, []);

  const listExcelImportBatches = useCallback(async (entityType?: ExcelImportEntityType) => {
    try {
      const res = await fetchImportBatchesApi({ entityType, limit: 60 });
      return { success: true, batches: res.batches || [] };
    } catch (err: any) {
      return {
        success: false,
        batches: [] as ExcelImportBatch[],
        error: err?.message ? tr(err.message) : tr('تعذر تحميل سجل دفعات الاستيراد', 'Could not load import batch history'),
      };
    }
  }, []);

  const listExcelImportPresets = useCallback(async (entityType?: ExcelImportEntityType) => {
    try {
      const res = await fetchImportPresetsApi(entityType);
      return { success: true, presets: res.presets || [] };
    } catch (err: any) {
      return {
        success: false,
        presets: [] as ExcelImportMappingPreset[],
        error: err?.message ? tr(err.message) : tr('تعذر تحميل قوالب الربط', 'Could not load mapping presets'),
      };
    }
  }, []);

  const saveExcelImportPreset = useCallback(
    async (payload: { name: string; entityType: ExcelImportEntityType; sourceProgram?: string; mapping: Record<string, string> }) => {
      try {
        const res = await saveImportPresetApi(payload);
        return { success: true, preset: res.preset };
      } catch (err: any) {
        return {
          success: false,
          error: err?.message ? tr(err.message) : tr('تعذر حفظ قالب الربط', 'Could not save mapping preset'),
        };
      }
    },
    []
  );

  const deleteExcelImportPreset = useCallback(async (id: string) => {
    try {
      await deleteImportPresetApi(id);
      return { success: true };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message ? tr(err.message) : tr('تعذر حذف قالب الربط', 'Could not delete mapping preset'),
      };
    }
  }, []);

  const executeExcelImport = async (payload: ExcelImportExecutePayload) => {
    const idempotencyKey = payload.idempotencyKey || generateId('IMP-OP');
    const entityLabel =
      payload.entityType === 'customers'
        ? 'العملاء'
        : payload.entityType === 'suppliers'
        ? 'الموردين'
        : 'الأصناف والمنتجات';

    const queueLocalImport = async () => {
      const localId = generateId('IMPB-LOC');
      await queueOfflineOp({
        operationId: idempotencyKey,
        operationType: 'bulk_excel_import',
        entityType: 'excel_import',
        entityId: localId,
        localId,
        summaryAr: `استيراد ${entityLabel} من Excel محليًا (${(payload.rows || []).length} صف — ${payload.fileName || 'Excel'})`,
        payload: { ...payload, idempotencyKey },
      });
      return {
        success: true,
        queuedOffline: true,
      };
    };

    if (isCurrentlyOffline() && currentUser) {
      return queueLocalImport();
    }

    try {
      const res = await executeExcelImportApi({ ...payload, idempotencyKey });
      await loadRoleScopedData();
      return { success: true, response: res };
    } catch (err: any) {
      if (shouldAllowOfflineFallback(err) && currentUser) {
        return queueLocalImport();
      }
      return {
        success: false,
        error: err?.message ? tr(err.message) : tr('تعذر تنفيذ عملية الاستيراد من Excel', 'Could not execute Excel import'),
      };
    }
  };

  const rollbackExcelImportBatch = async (batchId: string) => {
    try {
      const res = await rollbackImportBatchApi(batchId);
      await loadRoleScopedData();
      return {
        success: true,
        batch: res.batch,
        revertedCreatedCount: res.revertedCreatedCount,
        restoredUpdatedCount: res.restoredUpdatedCount,
        retainedReferencedCount: res.retainedReferencedCount,
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message ? tr(err.message) : tr('تعذر التراجع عن دفعة الاستيراد', 'Could not roll back import batch'),
      };
    }
  };

  const pendingSyncCount = syncQueue.filter((q) =>
    q.status === 'local' || q.status === 'pending' || q.status === 'syncing' || q.status === 'failed'
  ).length;
  const failedSyncCount = syncQueue.filter((q) => q.status === 'failed').length;
  const conflictsCount = syncConflicts.filter((c) => c.status === 'needs_review').length;
  const hasTentativeLocalBalances = pendingSyncCount > 0;

  const incomingDispatchCount = syncDispatchBatches.filter((b) => {
    if (b.receiptStatus !== 'في انتظار الاستلام' && b.receiptStatus !== 'جاري الاستلام') return false;
    if (!currentUser || currentUser.role === 'customer') return false;
    if (b.senderUserId === currentUser.id) return false;
    if (currentUser.role === 'representative') {
      return b.recipientUserId === currentUser.id;
    }
    const p = currentUser.permissions || {};
    return (
      currentUser.role === 'admin' ||
      currentUser.role === 'manager' ||
      b.recipientUserId === currentUser.id ||
      Boolean(p.canApprove || p.canReceive || p.canManageReps || p.canManageTransfers)
    );
  }).length;

  const myRepProfileForCount =
    currentUser?.role === 'representative'
      ? (data.representatives || []).find((r) => r.userId && r.userId === currentUser.id)
      : undefined;

  const actionableCashCount = (data.repTransfers || []).filter((t) => {
    if (t.status !== 'awaiting_receipt' || !currentUser || currentUser.role === 'customer') return false;
    if (currentUser.role === 'representative') {
      if (!myRepProfileForCount) return false;
      return (t.direction === 'owner_to_rep' || t.direction === 'rep_to_rep') && t.receiverId === myRepProfileForCount.id && t.senderId !== myRepProfileForCount.id;
    }
    const p = currentUser.permissions || {};
    return currentUser.role === 'admin' || currentUser.role === 'manager' || Boolean(p.canManageTransfers || p.canManageReps || p.canManageCashboxes || p.canApprove);
  }).length;

  const actionableItemTransferCount = (data.repItemTransfers || []).filter((r) => {
    if (!currentUser || currentUser.role === 'customer') return false;
    if (currentUser.role === 'representative') {
      if (!myRepProfileForCount) return false;
      return r.status === 'executed' && r.representativeId === myRepProfileForCount.id && r.senderRepresentativeId !== myRepProfileForCount.id;
    }
    const p = currentUser.permissions || {};
    if (currentUser.role !== 'admin' && currentUser.role !== 'manager' && !p.canManageTransfers && !p.canManageReps && !p.canApprove) {
      return false;
    }
    return r.status === 'pending' || r.status === 'executed';
  }).length;

  const repUserIdsSet = useMemo(() => {
    return new Set(
      (data.representatives || [])
        .map((r) => (r?.userId ? String(r.userId) : ''))
        .filter(Boolean)
    );
  }, [data.representatives]);

  const canBranchReceiveFromReps = Boolean(
    currentUser &&
      currentUser.role !== 'customer' &&
      currentUser.role !== 'representative' &&
      (currentUser.role === 'admin' ||
        currentUser.role === 'manager' ||
        currentUser.permissions?.canReceive ||
        currentUser.permissions?.canApprove ||
        currentUser.permissions?.canManageReps ||
        currentUser.permissions?.canManageTransfers ||
        currentUser.permissions?.canManagePurchases ||
        currentUser.permissions?.canManageAccounts)
  );

  const incomingRepBatchesCount = canBranchReceiveFromReps
    ? syncDispatchBatches.filter((b) => {
        const rs = String(b.receiptStatus || '');
        if (
          rs !== 'في انتظار الاستلام' &&
          rs !== 'جاري الاستلام' &&
          rs !== 'قيد الاستلام'
        ) {
          return false;
        }
        if (b.senderUserId === currentUser?.id) return false;
        return Boolean(b.representativeId || (b.senderUserId && repUserIdsSet.has(String(b.senderUserId))));
      }).length
    : 0;

  const canBranchReceivePurchases = Boolean(
    canBranchReceiveFromReps &&
      (currentUser?.role === 'admin' ||
        currentUser?.role === 'manager' ||
        currentUser?.permissions?.canReceive ||
        currentUser?.permissions?.canApprove ||
        currentUser?.permissions?.canManagePurchases)
  );

  const incomingRepPurchaseInvoicesCount = canBranchReceivePurchases
    ? (data.invoices || []).filter((inv) => {
        if (inv.type !== 'purchase') return false;
        if (inv.status !== 'draft' || inv.dispatchStatus !== 'sent') return false;
        if (inv.sentByUserId && inv.sentByUserId === currentUser?.id) return false;
        if (!inv.sentByUserId && inv.createdByUserId === currentUser?.id) return false;
        return Boolean(
          inv.isRepPurchase ||
            inv.representativeId ||
            (inv.sentByUserId && repUserIdsSet.has(String(inv.sentByUserId))) ||
            (inv.createdByUserId && repUserIdsSet.has(String(inv.createdByUserId)))
        );
      }).length
    : 0;

  const incomingRepCashTransfersCount = canBranchReceiveFromReps
    ? (data.repTransfers || []).filter(
        (t) => t.direction === 'rep_to_owner' && t.status === 'awaiting_receipt'
      ).length
    : 0;

  // Strictly already-sent unreceived rep items awaiting branch receipt (excludes unsent drafts, rejected items, and return requests)
  const windowsIncomingFromRepsCount = canBranchReceiveFromReps
    ? incomingRepBatchesCount + incomingRepPurchaseInvoicesCount + incomingRepCashTransfersCount
    : 0;

  const pendingSendReceiveCount =
    pendingSyncCount + conflictsCount + incomingDispatchCount + actionableCashCount + actionableItemTransferCount;

  if (!isInitialLoaded && isAuthenticated) {
    return (
      <div className="flex items-center justify-center min-h-screen tejarty-brand-gradient text-white font-sans">
        <div className="text-center space-y-4 px-4">
          <div className="inline-flex items-center justify-center bg-white rounded-xl p-2.5 shadow-lg border-2 border-[#FFB800]/70 mx-auto">
            <img
              src="/tejarty-store-logo.png"
              alt={tr('تجارتي ستور', 'TEJARTY STORE')}
              className="h-16 w-auto object-contain"
            />
          </div>
          <div className="w-12 h-12 border-4 border-[#FFC000] border-t-transparent rounded-full animate-spin mx-auto"></div>
          <p className="text-base sm:text-lg font-bold">
            {tr('جاري تحميل ومزامنة بيانات نظام تجارتي ستور...', 'Loading and syncing TEJARTY STORE data...')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <DataContext.Provider
      value={{
        ...data,
        repTransferTargets: data.repTransferTargets || [],
        auditLogs: data.auditLogs || [],
        orderAdvancePayments: data.orderAdvancePayments || [],
        syncConflicts,
        syncQueue,
        syncDispatchBatches,
        dispatchRecipients,
        incomingDispatchCount,
        windowsIncomingFromRepsCount,
        pendingSendReceiveCount,
        previewReceiveFromReps,
        confirmReceiveFromReps,
        isServerReachable,
        isSyncing,
        pendingSyncCount,
        failedSyncCount,
        conflictsCount,
        hasTentativeLocalBalances,
        lastServerSyncAt,
        networkStatus,
        lastSyncTime,
        pendingChangesCount: pendingSyncCount + conflictsCount,
        offlineOrdersCount: syncQueue.filter((q) => q.operationType === 'create_order' && q.status !== 'synced').length,
        lastError,
        isUsingOfflineCache,
        lastCacheTimestamp,
        customerStatement,
        mobileNotifications,
        unreadNotificationCount,
        markNotificationsRead,
        markSingleNotificationRead,
        refreshMobileNotifications,
        refreshCustomerStatement,
        getCustomerStatement,
        getSupplierStatement,
        getRepresentativeStatement,
        getCustomerPriceHistory,
        getSupplierPriceHistory,
        getSendReceiveActivityLog,
        getSyncSourceDocument,
        triggerSync,
        triggerManualSync,
        serverSyncState,
        lastSendSummary,
        lastReceiveSummary,
        sendReceiveHistory,
        sendProgressPercent,
        sendProgressStage,
        receiveProgressPercent,
        receiveProgressStage,
        mandatorySendEnabled,
        mandatorySendIntervalMinutes,
        mandatorySendRemainingSeconds,
        isMandatorySending,
        isMandatorySendPendingRetry,
        triggerMandatorySendNow,
        syncSendOnly,
        syncReceiveOnly,
        sendSyncOperations,
        previewReceiveUpdates,
        confirmReceiveUpdates,
        createAndSendDispatchBatch,
        retryDispatchBatch,
        confirmDispatchReceipt,
        markDispatchReceiving,
        failDispatchReceipt,
        refreshDispatches,
        resolveSyncConflict,
        exportBackup,
        importBackup,
        resetSystemToFresh,
        refreshData: loadRoleScopedData,
        isRefreshing,
        lastRefreshError,
        refreshScreenData,
        isCloudSyncing,
        lastCloudSyncResult,
        cloudSyncLogs: sendReceiveHistory.filter((h) => h.type === 'cloud_sync'),
        triggerCloudSync,
        addProduct,
        updateProduct,
        deleteProduct,
        deleteImportedProducts,
        toggleProductStatus,
        transferStock,
        adjustStock,
        recordDamagedStock,
        productGroups: data.productGroups || [],
        addProductGroup,
        updateProductGroup,
        reorderProductGroups,
        deleteProductGroup,
        toggleProductGroupStatus,
        categories: data.categories || [],
        addCategory,
        updateCategory,
        reorderProductCategories,
        deleteCategory,
        toggleCategoryStatus,
        productUnits: data.productUnits || [],
        addProductUnit,
        updateProductUnit,
        deleteProductUnit,
        toggleProductUnitStatus,
        addWarehouse,
        updateWarehouse,
        toggleWarehouseStatus,
        ensureRepVanWarehouse,
        addCustomer,
        updateCustomer,
        updateOwnCustomerProfile,
        deleteCustomer,
        linkCustomerUser,
        repairUnlinkedCustomerUsers,
        toggleCustomerUserStatus,
        recordCustomerPayment,
        addSupplier,
        updateSupplier,
        deleteSupplier,
        recordSupplierPayment,
        settleSupplierAdvance,
        createSalesInvoice,
        createPurchaseInvoice,
        sendPurchaseInvoice,
        receivePurchaseInvoice,
        rejectPurchaseInvoice,
        deleteDraftPurchaseInvoice,
        createSalesQuote,
        convertQuoteToInvoice,
        markInvoiceReviewed,
        confirmDraftInvoice,
        cancelInvoice,
        addInvoicePayment,
        editSalesInvoice,
        editPurchaseInvoice,
        createReturn,
        purchaseReturnRequests: data.purchaseReturnRequests || [],
        createPurchaseReturnRequest,
        approvePurchaseReturnRequest,
        rejectPurchaseReturnRequest,
        salesReturnRequests: data.salesReturnRequests || [],
        createSalesReturnRequest,
        approveSalesReturnRequest,
        rejectSalesReturnRequest,
        addCashbox,
        updateCashbox,
        transferBetweenCashboxes,
        addExpenseIncome,
        addCheque,
        updateChequeStatus,
        addInstallmentSchedule,
        payInstallment,
        addRepresentative,
        updateRepresentative,
        createRepTransfer,
        confirmRepTransferReceipt,
        rejectRepTransfer,
        createRepItemTransfer,
        updateRepItemTransferStatus,
        repCustodyOperations: data.repCustodyOperations || [],
        repCustodyReturnRequests: data.repCustodyReturnRequests || [],
        recordRepCustodyDelivery,
        recordRepCustodyReturn,
        createRepCustodyReturnRequest,
        approveRepCustodyReturnRequest,
        rejectRepCustodyReturnRequest,
        recordRepCustodyAdjustment,
        getRepCustodyStatement,
        getItemMovementReport,
        createCustomerItemOrder,
        reviewCustomerItemOrder,
        approveCustomerItemOrder,
        rejectCustomerItemOrder,
        assignOrderDeliveryRep,
        updateOrderDeliveryStatus,
        advanceOrderStage,
        recordOrderAdvancePayment,
        convertOrderToInvoice,
        updateCustomerItemOrder,
        updateCustomerItemOrderContent,
        cancelCustomerItemOrder,
        addEmployee,
        updateEmployee,
        identities: data.identities || [],
        identityRoles: data.identityRoles || [],
        identityConflicts: data.identityConflicts || [],
        refreshIdentitiesOverview,
        runIdentityAudit,
        linkEntityToIdentity,
        resolveIdentityConflict,
        permissionPresets,
        loadPermissionPresets,
        updatePermissionPresets,
        addUser,
        updateUser,
        deleteUser,
        updateSettings,
        saveSalesIndicatorsSettings,
        updateServerSettings,
        testServerConnection,
        migrationLogs: data.migrationLogs || [],
        runMigration,
        rollbackMigration,
        executeCashOperation,
        renameCategoryGlobal,
        ownerAccounts: data.ownerAccounts || [],
        ownerTransactions: data.ownerTransactions || [],
        createOwnerAccount,
        updateOwnerAccount,
        createOwnerTransaction,
        editOwnerTransaction,
        stockCounts: data.stockCounts || [],
        createStockCount,
        updateStockCount,
        submitStockCount,
        approveStockCount,
        rejectStockCount,
        stockTransferRequests: data.stockTransferRequests || [],
        purchaseReceivers: data.purchaseReceivers || [],
        createStockTransferRequest,
        submitStockTransferRequest,
        approveStockTransferRequest,
        rejectStockTransferRequest,
        executeStockTransferRequest,
        publishedStorefront,
        storefrontDraft,
        storefrontPublishedAdmin,
        publishedMarketing,
        marketingAdmin,
        customerFavorites,
        stockAvailabilityRequests,
        availabilityProductSummaries,
        availabilityRequestsOpenCount,
        adminNotifications,
        adminNotificationsUnreadCount,
        refreshStorefrontAdmin,
        refreshMarketingAdmin,
        refreshPublishedMarketing,
        saveStorefrontDraft,
        publishStorefront,
        toggleCustomerFavorite,
        resolveActiveOfferForProduct,
        refreshAvailabilityRequests,
        createAvailabilityRequest,
        updateAvailabilityRequestStatus,
        refreshAdminNotifications,
        markAdminNotificationRead,
        markAllAdminNotificationsRead,
        retryFailedOutboxOps,
        hasServerUpdatesAvailable,
        autoSyncState: resolveAutoSyncDisplayState({
          isSyncing: isAutoSyncing || networkStatus === 'synchronizing',
          isOnline:
            isServerReachable &&
            networkStatus !== 'disconnected' &&
            !(typeof navigator !== 'undefined' && navigator.onLine === false),
          hasError: Boolean(lastAutoSyncError) || failedSyncCount > 0 || networkStatus === 'error',
          pendingCount: syncQueue.filter(
            (q) => !isManualDispatchOperation(q, currentUser?.role) && q.status !== 'synced'
          ).length,
        }),
        isAutoSyncing,
        lastAutoSyncError,
        lastSuccessfulSyncAt: lastSuccessfulSyncAt || lastServerSyncAt,
        pendingGeneralSyncCount: syncQueue.filter(
          (q) => !isManualDispatchOperation(q, currentUser?.role) && q.status !== 'synced'
        ).length,
        listExcelImportBatches,
        listExcelImportPresets,
        saveExcelImportPreset,
        deleteExcelImportPreset,
        executeExcelImport,
        rollbackExcelImportBatch,
      }}
    >
      {children}
    </DataContext.Provider>
  );
};

export const useData = () => {
  const context = useContext(DataContext);
  if (!context) {
    throw new Error('useData must be used within a DataProvider');
  }
  return context;
};
