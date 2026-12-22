/**
 * Shared automatic delta-sync policy & manual dispatch exclusion rules.
 *
 * CRITICAL ARCHITECTURAL RULE:
 * Automatic 30-second delta synchronization MUST NEVER touch, send, receive,
 * approve, or transition manual dispatch/transfer/custody/order handoff operations.
 * This module mirrors the server-side `checkAutoPushGuard` in `server/routes/sync.js`
 * so both client and server enforce identical separation.
 */

export const AUTO_SYNC_INTERVAL_MS = 30_000;
export const AUTO_SYNC_FOREGROUND_MIN_GAP_MS = 15_000;
export const AUTO_SYNC_SSE_DEBOUNCE_MS = 1_200;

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
