/**
 * Shared automatic delta-sync policy & manual dispatch exclusion rules.
 *
 * CRITICAL ARCHITECTURAL RULE:
 * Automatic 10-second delta synchronization MUST NEVER touch, send, receive,
 * approve, or transition manual dispatch/transfer/custody/order handoff operations,
 * nor push financial/invoice/collection/treasury/custody-adjustment operations.
 * This module mirrors the server-side `checkAutoPushGuard` in `server/routes/sync.js`
 * so both client and server enforce identical separation.
 */

export const AUTO_SYNC_INTERVAL_MS = 10_000;
export const AUTO_SYNC_FOREGROUND_MIN_GAP_MS = 10_000;

/**
 * Operations belonging exclusively to the manual Branch <-> Representative
 * transfer, custody, and dispatch cycle. Blocked from automatic sync.
 */
export const MANUAL_DISPATCH_HANDOFF_OPS: ReadonlySet<string> = new Set([
  'create_rep_transfer',
  'confirm_rep_transfer',
  'reject_rep_transfer',
  'create_rep_item_transfer',
  'confirm_custody_receipt',
  'record_custody_delivery',
  'record_custody_return',
]);

const REP_STOCK_TRANSFER_OPS: ReadonlySet<string> = new Set([
  'stock_transfer_create',
  'stock_transfer_submit',
  'stock_transfer_approve',
  'stock_transfer_execute',
]);

export interface AutoSyncCandidateOp {
  operationType?: string;
  holdForDispatchBatch?: boolean;
  dispatchBatchId?: string | null;
  dispatchStage?: string | null;
  payload?: Record<string, any> | null;
}

/**
 * Returns `true` if the operation belongs to the manual Send/Receive dispatch cycle
 * and MUST be strictly excluded from automatic 30-second delta synchronization.
 */
export function isManualDispatchOperation(
  op: AutoSyncCandidateOp | null | undefined,
  userRole?: string | null
): boolean {
  if (!op) return false;
  const opType = String(op.operationType || '').trim();
  const payload = op.payload && typeof op.payload === 'object' ? op.payload : {};

  // 1. Explicit hold / batch binding / staged dispatch flags
  if (
    op.holdForDispatchBatch === true ||
    Boolean(op.dispatchBatchId) ||
    Boolean(payload.dispatchBatchId) ||
    Boolean(payload.clientBatchUuid) ||
    op.dispatchStage === 'محفوظة محليًا' ||
    op.dispatchStage === 'جاهزة للإرسال'
  ) {
    return true;
  }

  // 2. Manual transfer & custody handoff operations
  if (MANUAL_DISPATCH_HANDOFF_OPS.has(opType)) {
    return true;
  }

  // 3. Stock transfers involving any sales representative
  if (
    REP_STOCK_TRANSFER_OPS.has(opType) &&
    (Boolean(payload.sourceRepId) || Boolean(payload.targetRepId))
  ) {
    return true;
  }

  // 4. Sending purchase invoices to branch by a rep or marked dispatched
  if (
    opType === 'send_purchase_invoice' &&
    (userRole === 'representative' || payload.dispatchStatus === 'sent')
  ) {
    return true;
  }

  return false;
}

/**
 * Financial, invoice, collection, treasury, custody, and stock-mutation operations
 * that MUST NEVER be executed automatically by the 10-second delta polling tick.
 */
export const AUTO_DELTA_BLOCKED_FINANCIAL_AND_STOCK_OPS: ReadonlySet<string> = new Set([
  // Invoices & returns
  'create_sales_invoice',
  'create_purchase_invoice',
  'send_purchase_invoice',
  'edit_sales_invoice',
  'edit_purchase_invoice',
  'delete_purchase_draft',
  'create_invoice_return',
  'create_purchase_return',
  'create_purchase_return_request',
  'create_sales_return_request',
  'convert_quote_to_invoice',
  'confirm_draft_invoice',
  'cancel_invoice',
  'create_sales_quote',
  // Collections & payments
  'add_invoice_payment',
  'record_customer_payment',
  'record_order_advance',
  'record_supplier_payment',
  'settle_supplier_advance',
  // Treasury & cashboxes
  'execute_cash_operation',
  'create_cashbox',
  'update_cashbox',
  'treasury_transfer',
  'create_treasury_transfer',
  // Custody & settlements
  'rep_custody_expense',
  'custody_expense',
  'rep_custody_settlement',
  'custody_settlement',
  'custody_damaged',
  'custody_shortage',
  'custody_adjustment',
  // Stock mutations & approvals
  'adjust_stock',
  'record_damaged_stock',
  'transfer_stock',
  'stock_transfer_create',
  'stock_transfer_submit',
  'stock_transfer_approve',
  'stock_transfer_execute',
  // Bulk imports
  'bulk_excel_import',
]);

/**
 * Returns `true` when an operation must be skipped by the automatic 10-second delta tick
 * (manual dispatch/handoff batches, cash/custody/treasury, invoices, collections, stock transfers).
 */
export function isAutoDeltaPushBlocked(
  op: AutoSyncCandidateOp | null | undefined,
  userRole?: string | null
): boolean {
  if (!op) return false;
  if (isManualDispatchOperation(op, userRole)) return true;
  const opType = String(op.operationType || '').trim();
  return AUTO_DELTA_BLOCKED_FINANCIAL_AND_STOCK_OPS.has(opType);
}

/**
 * Returns `true` when an incoming delta record should be skipped because
 * the existing local record is strictly newer (by numeric `version`, or
 * by `updatedAt` timestamp when versions match/are absent).
 */
export function isIncomingRecordStale<T extends Record<string, any>>(
  existing: T | null | undefined,
  incoming: T | null | undefined
): boolean {
  if (!existing || !incoming) return false;

  const exVer = existing.version !== undefined && existing.version !== null ? Number(existing.version) : NaN;
  const inVer = incoming.version !== undefined && incoming.version !== null ? Number(incoming.version) : NaN;

  if (Number.isFinite(exVer) && Number.isFinite(inVer)) {
    if (inVer < exVer) return true;
    if (inVer > exVer) return false;
  }

  const exTs = existing.updatedAt ? Date.parse(String(existing.updatedAt)) : NaN;
  const inTs = incoming.updatedAt ? Date.parse(String(incoming.updatedAt)) : NaN;

  if (Number.isFinite(exTs) && Number.isFinite(inTs) && inTs < exTs) {
    return true;
  }

  return false;
}

export type SyncChannel = 'technical_delta' | 'retry_technical';

export const SETTINGS_MUTATION_OPS: ReadonlySet<string> = new Set([
  'update_settings',
  'save_settings',
  'update_company_settings',
  'update_print_settings',
  'update_storefront_settings',
]);

export const CASHBOX_DIRECT_EDIT_OPS: ReadonlySet<string> = new Set([
  'create_cashbox',
  'update_cashbox',
]);

export const WAREHOUSE_DIRECT_EDIT_OPS: ReadonlySet<string> = new Set([
  'create_warehouse',
  'update_warehouse',
]);

export const REPRESENTATIVE_DIRECT_EDIT_OPS: ReadonlySet<string> = new Set([
  'create_representative',
  'update_representative',
]);

export interface PendingQueueLookupItem {
  operationType?: string;
  entityId?: string;
  localId?: string;
  status?: string;
  payload?: Record<string, any> | null;
}

/**
 * Collects entity IDs touched by unsynced direct-edit/create operations in the local outbox
 * so incoming delta/full pulls do not overwrite pending local edits before they are saved.
 */
export function collectPendingProtectedEntityIds(
  queue: PendingQueueLookupItem[] | undefined | null,
  opTypes: ReadonlySet<string>
): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(queue)) return ids;
  for (const op of queue) {
    if (!op || op.status === 'synced') continue;
    const opType = String(op.operationType || '').trim();
    if (!opTypes.has(opType)) continue;
    const payload = op.payload && typeof op.payload === 'object' ? op.payload : {};
    const candidates = [
      op.entityId,
      op.localId,
      payload.id,
      payload.cashboxId,
      payload.warehouseId,
      payload.representativeId,
      payload.repId,
    ];
    for (const c of candidates) {
      if (c) ids.add(String(c));
    }
  }
  return ids;
}

export function hasPendingSettingsMutation(
  queue: PendingQueueLookupItem[] | undefined | null
): boolean {
  if (!Array.isArray(queue)) return false;
  return queue.some(
    (op) => op && op.status !== 'synced' && SETTINGS_MUTATION_OPS.has(String(op.operationType || '').trim())
  );
}

/**
 * Merges incoming server records with existing local records while:
 * 1. Never overwriting a newer local record with an older incoming record (version/updatedAt).
 * 2. Preserving local records that have pending/unsaved direct-edit or create ops in the outbox.
 * 3. Allowing all newer, non-conflicting server updates to flow through normally.
 */
export function mergeRecordsPreservingLocal<T extends Record<string, any>>(
  existingList: T[] | undefined | null,
  incomingList: T[] | undefined | null,
  options?: {
    protectedIds?: ReadonlySet<string>;
    preserveMissing?: boolean;
  }
): T[] {
  const existing = Array.isArray(existingList) ? existingList : [];
  const incoming = Array.isArray(incomingList) ? incomingList : [];
  if (incoming.length === 0) return existing;

  const protectedIds = options?.protectedIds;
  const preserveMissing = options?.preserveMissing !== false;

  const incomingById = new Map<string, T>();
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
  const result: T[] = [];

  for (const item of existing) {
    const id = item && item.id ? String(item.id) : '';
    if (id && incomingById.has(id)) {
      seen.add(id);
      const candidate = incomingById.get(id)!;
      if (protectedIds?.has(id) || isIncomingRecordStale(item, candidate)) {
        result.push(item);
      } else {
        result.push(candidate);
      }
    } else if (preserveMissing || (id && protectedIds?.has(id))) {
      result.push(item);
    }
  }

  const newItems: T[] = [];
  for (const item of incoming) {
    const id = item && item.id ? String(item.id) : '';
    if (!id) {
      newItems.push(item);
    } else if (!seen.has(id)) {
      seen.add(id);
      newItems.push(incomingById.get(id) || item);
    }
  }

  return [...newItems, ...result];
}

/**
 * Merges incoming server settings with existing local settings while protecting:
 * - strictly newer local settings (by version or updatedAt)
 * - pending unsaved local settings mutations in the outbox
 */
export function mergeSettingsPreservingLocal<T extends Record<string, any>>(
  existingSettings: T | undefined | null,
  incomingSettings: Partial<T> | undefined | null,
  queue: PendingQueueLookupItem[] | undefined | null,
  fallbackSettings: T
): T {
  const base = (existingSettings || fallbackSettings) as T;
  if (!incomingSettings || typeof incomingSettings !== 'object' || Object.keys(incomingSettings).length === 0) {
    return base;
  }
  if (hasPendingSettingsMutation(queue)) {
    return base;
  }
  if (isIncomingRecordStale(base, incomingSettings as T)) {
    return base;
  }
  return {
    ...base,
    ...incomingSettings,
  };
}

export type SyncChannel = 'technical_delta' | 'retry_technical';

export const SETTINGS_MUTATION_OPS: ReadonlySet<string> = new Set([
  'update_settings',
  'save_settings',
  'update_company_settings',
  'update_print_settings',
  'update_storefront_settings',
]);

export const CASHBOX_DIRECT_EDIT_OPS: ReadonlySet<string> = new Set([
  'create_cashbox',
  'update_cashbox',
]);

export const WAREHOUSE_DIRECT_EDIT_OPS: ReadonlySet<string> = new Set([
  'create_warehouse',
  'update_warehouse',
]);

export const REPRESENTATIVE_DIRECT_EDIT_OPS: ReadonlySet<string> = new Set([
  'create_representative',
  'update_representative',
]);

export interface PendingQueueLookupItem {
  operationType?: string;
  entityId?: string;
  localId?: string;
  status?: string;
  payload?: Record<string, any> | null;
}

/**
 * Collects entity IDs touched by unsynced direct-edit/create operations in the local outbox
 * so incoming delta/full pulls do not overwrite pending local edits before they are saved.
 */
export function collectPendingProtectedEntityIds(
  queue: PendingQueueLookupItem[] | undefined | null,
  opTypes: ReadonlySet<string>
): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(queue)) return ids;
  for (const op of queue) {
    if (!op || op.status === 'synced') continue;
    const opType = String(op.operationType || '').trim();
    if (!opTypes.has(opType)) continue;
    const payload = op.payload && typeof op.payload === 'object' ? op.payload : {};
    const candidates = [
      op.entityId,
      op.localId,
      payload.id,
      payload.cashboxId,
      payload.warehouseId,
      payload.representativeId,
      payload.repId,
    ];
    for (const c of candidates) {
      if (c) ids.add(String(c));
    }
  }
  return ids;
}

export function hasPendingSettingsMutation(
  queue: PendingQueueLookupItem[] | undefined | null
): boolean {
  if (!Array.isArray(queue)) return false;
  return queue.some(
    (op) => op && op.status !== 'synced' && SETTINGS_MUTATION_OPS.has(String(op.operationType || '').trim())
  );
}

/**
 * Merges incoming server records with existing local records while:
 * 1. Never overwriting a newer local record with an older incoming record (version/updatedAt).
 * 2. Preserving local records that have pending/unsaved direct-edit or create ops in the outbox.
 * 3. Allowing all newer, non-conflicting server updates to flow through normally.
 */
export function mergeRecordsPreservingLocal<T extends Record<string, any>>(
  existingList: T[] | undefined | null,
  incomingList: T[] | undefined | null,
  options?: {
    protectedIds?: ReadonlySet<string>;
    preserveMissing?: boolean;
  }
): T[] {
  const existing = Array.isArray(existingList) ? existingList : [];
  const incoming = Array.isArray(incomingList) ? incomingList : [];
  if (incoming.length === 0) return existing;

  const protectedIds = options?.protectedIds;
  const preserveMissing = options?.preserveMissing !== false;

  const incomingById = new Map<string, T>();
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
  const result: T[] = [];

  for (const item of existing) {
    const id = item && item.id ? String(item.id) : '';
    if (id && incomingById.has(id)) {
      seen.add(id);
      const candidate = incomingById.get(id)!;
      if (protectedIds?.has(id) || isIncomingRecordStale(item, candidate)) {
        result.push(item);
      } else {
        result.push(candidate);
      }
    } else if (preserveMissing || (id && protectedIds?.has(id))) {
      result.push(item);
    }
  }

  const newItems: T[] = [];
  for (const item of incoming) {
    const id = item && item.id ? String(item.id) : '';
    if (!id) {
      newItems.push(item);
    } else if (!seen.has(id)) {
      seen.add(id);
      newItems.push(incomingById.get(id) || item);
    }
  }

  return [...newItems, ...result];
}

/**
 * Merges incoming server settings with existing local settings while protecting:
 * - strictly newer local settings (by version or updatedAt)
 * - pending unsaved local settings mutations in the outbox
 */
export function mergeSettingsPreservingLocal<T extends Record<string, any>>(
  existingSettings: T | undefined | null,
  incomingSettings: Partial<T> | undefined | null,
  queue: PendingQueueLookupItem[] | undefined | null,
  fallbackSettings: T
): T {
  const base = (existingSettings || fallbackSettings) as T;
  if (!incomingSettings || typeof incomingSettings !== 'object' || Object.keys(incomingSettings).length === 0) {
    return base;
  }
  if (hasPendingSettingsMutation(queue)) {
    return base;
  }
  if (isIncomingRecordStale(base, incomingSettings as T)) {
    return base;
  }
  return {
    ...base,
    ...incomingSettings,
  };
}

export type AutoSyncDisplayState = 'syncing' | 'synced' | 'offline' | 'pending' | 'failed';

export function resolveAutoSyncDisplayState(params: {
  isSyncing: boolean;
  isOnline: boolean;
  hasError: boolean;
  pendingCount: number;
}): AutoSyncDisplayState {
  if (!params.isOnline) return 'offline';
  if (params.isSyncing) return 'syncing';
  if (params.hasError) return 'failed';
  if (params.pendingCount > 0) return 'pending';
  return 'synced';
}
