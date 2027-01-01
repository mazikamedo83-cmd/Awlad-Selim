import type {
  DispatchRecipientOption,
  ReceiveConfirmResponse,
  ReceivePreviewResponse,
  SendReceiveHistoryEntry,
  ServerSendSyncResponse,
  ServerUserSyncState,
  SyncConflictRecord,
  SyncDispatchBatch,
  SyncDispatchBatchStatus,
  SyncOperationType,
  SyncQueueItem,
} from '../types';
import {
  apiRequest,
  confirmManualReceiveApi,
  fetchReceivePreviewApi,
  fetchUserSyncStateApi,
  sendManualSyncApi,
} from './api';
import { localDb } from './localDb';
import { getOrCreatePersistentDeviceId } from './native';
import { logDiagnostic } from './diagnostics';
import { getActiveLanguage, tr } from '../i18n/translator';
import { isAutoDeltaPushBlocked, isManualDispatchOperation } from './autoSyncPolicy';

export type SyncCycleMode = 'full' | 'send_only' | 'receive_only';

export interface SyncRefreshSummary {
  at: string;
  lastAttemptAt?: string;
  count: number;
  failedCount?: number;
  conflictCount?: number;
  durationMs?: number;
  lastSuccessDurationMs?: number;
  ok: boolean;
  isMandatory?: boolean;
  error?: string;
}

export interface SyncProgressUpdate {
  percent: number;
  stage: string;
  completed?: number;
  total?: number;
}

function nowPerfMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function formatDurationAr(durationMs?: number | null): string {
  if (durationMs === undefined || durationMs === null || !Number.isFinite(Number(durationMs))) {
    return tr('—', '—');
  }
  const safeMs = Math.max(0, Number(durationMs));
  const totalSeconds = safeMs / 1000;
  const isEn = getActiveLanguage() === 'en';
  if (totalSeconds < 10) {
    const val = Math.max(0.1, Number(totalSeconds.toFixed(1)));
    return isEn ? `${val}s` : `${val} ث`;
  }
  if (totalSeconds < 60) {
    const val = Math.round(totalSeconds);
    return isEn ? `${val}s` : `${val} ث`;
  }
  const mins = Math.floor(totalSeconds / 60);
  const secs = Math.round(totalSeconds % 60);
  if (secs === 0) {
    return isEn ? `${mins}m` : `${mins} د`;
  }
  return isEn ? `${mins}m ${secs}s` : `${mins} د و ${secs} ث`;
}

export const DEFAULT_MANDATORY_SEND_INTERVAL_MINUTES = 15;

export function normalizeMandatorySendIntervalMinutes(value?: number | null): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_MANDATORY_SEND_INTERVAL_MINUTES;
  return Math.max(1, Math.min(1440, Math.round(num)));
}

export function formatCountdownMmSs(remainingSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number(remainingSeconds) || 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

const ARABIC_WEEKDAYS = [
  'الأحد',
  'الإثنين',
  'الثلاثاء',
  'الأربعاء',
  'الخميس',
  'الجمعة',
  'السبت',
];

const ENGLISH_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export interface FormattedMobileSyncTimestamp {
  dateStr: string;
  weekdayStr: string;
  timeStr: string;
  periodStr: string;
  fullText: string;
}

export function formatMobileSyncTimestamp(iso?: string | null): FormattedMobileSyncTimestamp | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const isEn = getActiveLanguage() === 'en';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const weekdayStr = (isEn ? ENGLISH_WEEKDAYS : ARABIC_WEEKDAYS)[d.getDay()] || '';
  const hours24 = d.getHours();
  const periodStr = isEn ? (hours24 < 12 ? 'AM' : 'PM') : (hours24 < 12 ? 'ص' : 'م');
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  const mins = String(d.getMinutes()).padStart(2, '0');
  const dateStr = `${dd}-${mm}-${yyyy}`;
  const timeStr = `${String(hours12).padStart(2, '0')}:${mins}`;
  return {
    dateStr,
    weekdayStr,
    timeStr,
    periodStr,
    fullText: `${dateStr} ${weekdayStr} ${timeStr} ${periodStr}`,
  };
}

export interface SyncCycleOutcome {
  ok: boolean;
  serverReachable: boolean;
  mode: SyncCycleMode;
  authRevoked?: boolean;
  revokeReason?: string;
  pushedCount: number;
  syncedCount: number;
  failedCount: number;
  conflictCount: number;
  pullData?: any;
  receivedCount?: number;
  error?: string;
}

// A single per-account mutex protects every writer of the shared local sync queue.
const accountSyncLocks = new Map<string, Promise<void>>();
const accountSyncCycleJobs = new Map<string, Promise<SyncCycleOutcome>>();
const availabilitySyncJobs = new Map<string, Promise<AvailabilitySyncOutcome>>();

async function withAccountSyncLock<T>(userId: string, task: () => Promise<T>): Promise<T> {
  const key = String(userId);
  const previous = accountSyncLocks.get(key) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.catch(() => undefined).then(() => current);
  accountSyncLocks.set(key, tail);

  await previous.catch(() => undefined);
  try {
    return await task();
  } finally {
    release();
    if (accountSyncLocks.get(key) === tail) {
      accountSyncLocks.delete(key);
    }
  }
}

function buildOperationId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8).toUpperCase()
      : Math.random().toString(36).slice(2, 10).toUpperCase();
  return `OP-${Date.now().toString(36).toUpperCase()}-${rand}`;
}



export interface AvailabilitySyncOutcome {
  ok: boolean;
  serverReachable: boolean;
  authRevoked?: boolean;
  revokeReason?: string;
  syncedCount: number;
  deduplicatedCount: number;
  failedCount: number;
  remainingCount: number;
  syncedResults: Array<{
    operationId: string;
    deduplicated?: boolean;
    request?: any;
  }>;
  error?: string;
}

export async function enqueueSyncOperation(params: {
  operationId?: string;
  userId: string;
  operationType: SyncOperationType;
  entityType: string;
  entityId?: string;
  localId?: string;
  summaryAr: string;
  payload: Record<string, any>;
  holdForDispatchBatch?: boolean;
  dispatchStage?: SyncDispatchBatchStatus;
  skipPersist?: boolean;
}): Promise<SyncQueueItem> {
  return withAccountSyncLock(params.userId, async () => {
  // Keep a strictly increasing local enqueue timestamp. Several operations can be
  // created within the same millisecond; a timestamp-only sort would then leave
  // their dependency order to storage iteration order (or reverse it after a
  // legacy queue merge). A customer must exist before its invoice, and the
  // invoice must exist before its collection is projected or dispatched.
  const previousQueue = await localDb.listSyncQueue(params.userId).catch(() => [] as SyncQueueItem[]);
  const latestQueuedMs = previousQueue.reduce((latest, queued) => {
    const parsed = Date.parse(String(queued.createdAt || ''));
    return Number.isFinite(parsed) ? Math.max(latest, parsed) : latest;
  }, 0);
  const createdAt = new Date(Math.max(Date.now(), latestQueuedMs + 1)).toISOString();
  const nowIso = createdAt;
  const item: SyncQueueItem = {
    operationId: params.operationId || buildOperationId(),
    userId: params.userId,
    deviceId: getOrCreatePersistentDeviceId(),
    operationType: params.operationType,
    entityType: params.entityType,
    entityId: params.entityId,
    localId: params.localId,
    summaryAr: params.summaryAr,
    payload: params.payload || {},
    status: 'pending',
    holdForDispatchBatch: Boolean(params.holdForDispatchBatch),
    dispatchStage: params.dispatchStage || (params.holdForDispatchBatch ? 'محفوظة محليًا' : undefined),
    attempts: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  if (!params.skipPersist) {
    await localDb.putSyncOperation(item);
  }
  return item;
  });
}
function isAuthRevokedError(err: any): boolean {
  const code = String(err?.code || '');
  return (
    err?.status === 401 ||
    code === 'DEVICE_REVOKED' ||
    code === 'ACCOUNT_DEACTIVATED' ||
    code === 'ACCOUNT_SUSPENDED' ||
    code === 'SESSION_REVOKED' ||
    code === 'INVALID_TOKEN' ||
    code === 'UNAUTHORIZED'
  );
}

function isUnreachableError(err: any): boolean {
  if (err?.status === 503 || String(err?.code || '') === 'DATABASE_UNAVAILABLE') {
    return false;
  }
  return err?.status === 0 || (typeof navigator !== 'undefined' && navigator.onLine === false);
}

function syncMetaKey(
  base: 'last_send_summary' | 'last_receive_summary' | 'last_sync_at' | 'server_sync_state',
  userId?: string
): string {
  const uid = String(userId || '').trim();
  return uid ? `${base}:${uid}` : base;
}

export const EMPTY_USER_SYNC_STATE: ServerUserSyncState = {
  lastSendAt: null,
  lastSendStatus: 'never',
  lastSendCount: 0,
  lastSendSummary: {},
  lastReceiveAt: null,
  lastReceiveStatus: 'never',
  lastReceiveCount: 0,
  lastReceiveSummary: {},
};

export async function getStoredUserSyncState(userId?: string): Promise<ServerUserSyncState> {
  if (!userId) return { ...EMPTY_USER_SYNC_STATE };
  const stored = await localDb.getMeta<ServerUserSyncState>(syncMetaKey('server_sync_state', userId));
  return stored ? { ...EMPTY_USER_SYNC_STATE, ...stored } : { ...EMPTY_USER_SYNC_STATE };
}

export async function saveStoredUserSyncState(userId: string, state: ServerUserSyncState): Promise<void> {
  if (!userId) return;
  await localDb.setMeta<ServerUserSyncState>(syncMetaKey('server_sync_state', userId), {
    ...EMPTY_USER_SYNC_STATE,
    ...state,
  });
}

export async function getSendReceiveHistory(userId?: string): Promise<SendReceiveHistoryEntry[]> {
  if (!userId) return [];
  return localDb.listSendReceiveHistory(userId);
}

export async function getSyncRefreshStats(userId?: string): Promise<{
  lastSendSummary: SyncRefreshSummary | null;
  lastReceiveSummary: SyncRefreshSummary | null;
}> {
  const [lastSendSummary, lastReceiveSummary] = await Promise.all([
    localDb.getMeta<SyncRefreshSummary>(syncMetaKey('last_send_summary', userId)),
    localDb.getMeta<SyncRefreshSummary>(syncMetaKey('last_receive_summary', userId)),
  ]);
  return {
    lastSendSummary: lastSendSummary || null,
    lastReceiveSummary: lastReceiveSummary || null,
  };
}

function buildHistoryId(prefix: 'SND' | 'RCV'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 6).toUpperCase()
      : Math.random().toString(36).slice(2, 8).toUpperCase();
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${rand}`;
}

async function recordSyncRefreshSummary(
  base: 'last_send_summary' | 'last_receive_summary',
  userId: string,
  next: {
    at: string;
    count: number;
    failedCount?: number;
    conflictCount?: number;
    durationMs?: number;
    ok: boolean;
    isMandatory?: boolean;
    error?: string;
  }
): Promise<void> {
  const key = syncMetaKey(base, userId);
  const prev = await localDb.getMeta<SyncRefreshSummary>(key);
  if (next.ok) {
    await localDb.setMeta<SyncRefreshSummary>(key, {
      at: next.at,
      lastAttemptAt: next.at,
      count: next.count,
      failedCount: next.failedCount,
      conflictCount: next.conflictCount,
      durationMs: next.durationMs,
      lastSuccessDurationMs: next.durationMs,
      ok: true,
      isMandatory: next.isMandatory,
    });
    return;
  }
  const preservedSuccessAt = prev?.at ? prev.at : '';
  const preservedSuccessCount = prev?.at ? prev.count : 0;
  const preservedSuccessDurationMs =
    prev?.at ? (prev.lastSuccessDurationMs ?? (prev.ok ? prev.durationMs : undefined)) : undefined;
  await localDb.setMeta<SyncRefreshSummary>(key, {
    at: preservedSuccessAt,
    lastAttemptAt: next.at,
    count: preservedSuccessCount,
    failedCount: next.failedCount,
    conflictCount: next.conflictCount,
    durationMs: next.durationMs,
    lastSuccessDurationMs: preservedSuccessDurationMs,
    ok: false,
    isMandatory: next.isMandatory,
    error: next.error,
  });
}

async function executeSyncCycle(params: {
  userId: string;
  forceAll?: boolean;
  mode?: SyncCycleMode;
  includeHeldBatches?: boolean;
  isMandatory?: boolean;
  silent?: boolean;
  onProgress?: (progress: SyncProgressUpdate) => void;
}): Promise<SyncCycleOutcome> {
  const {
    userId,
    forceAll = false,
    mode = 'full',
    includeHeldBatches = false,
    isMandatory = false,
    silent = false,
    onProgress,
  } = params;
  const nowMs = Date.now();
  const queue = await localDb.listSyncQueue(userId);
  const report = (percent: number, stage: string, completed?: number, total?: number) => {
    try {
      onProgress?.({ percent: Math.max(0, Math.min(100, Math.round(percent))), stage, completed, total });
    } catch {
      // ignore listener errors
    }
  };

  const dueOperations =
    mode === 'receive_only'
      ? []
      : queue.filter((item) => {
          if (!includeHeldBatches && item.holdForDispatchBatch === true && !item.dispatchBatchId) {
            return false;
          }
          if (item.status === 'pending' || item.status === 'local') {
            if (forceAll) return true;
            return !item.nextRetryAt || nowMs >= item.nextRetryAt;
          }
          if (item.status === 'syncing') return true;
          if (item.status === 'failed') {
            if (forceAll) return true;
            return !item.nextRetryAt || nowMs >= item.nextRetryAt;
          }
          return false;
        });

  let pushedCount = 0;
  let syncedCount = 0;
  let failedCount = queue.filter((q) => q.status === 'failed').length;
  let conflictCount = queue.filter((q) => q.status === 'needs_review').length;

  // 1. Push pending local operations first (FIFO order) — NEVER deleted before explicit server ACK
  if (mode !== 'receive_only') {
    if (dueOperations.length > 0) {
      const orderedOps = [...dueOperations].sort((a, b) =>
        String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.operationId).localeCompare(String(b.operationId))
      );
      report(
        15,
        tr(`جاري تجهيز ${orderedOps.length} عملية للإرسال...`, `Preparing ${orderedOps.length} operations to send...`),
        0,
        orderedOps.length
      );

      try {
        const chunkSize = 50;
        const resultMap = new Map<
          string,
          {
            operationId: string;
            status: 'synced' | 'failed' | 'needs_review';
            error?: string;
            conflict?: SyncConflictRecord;
            conflictId?: string;
          }
        >();

        const storedCycleIdMapObj = (await localDb.getMeta<Record<string, string>>(`local_id_map:${userId}`)) || {};
        const cycleIdMap = new Map<string, string>(Object.entries(storedCycleIdMapObj));

        for (let offset = 0; offset < orderedOps.length; offset += chunkSize) {
          const chunk = orderedOps.slice(offset, offset + chunkSize);
          const resolvedChunk = chunk.map((op) => applyLocalIdMapToOp(op, cycleIdMap));
          const pctStart = 20 + Math.round((offset / orderedOps.length) * 60);
          report(
            pctStart,
            tr(
              `جاري إرسال العمليات (${Math.min(offset + chunk.length, orderedOps.length)} / ${orderedOps.length})...`,
              `Sending operations (${Math.min(offset + chunk.length, orderedOps.length)} / ${orderedOps.length})...`
            ),
            offset,
            orderedOps.length
          );
          const pushEndpoint = includeHeldBatches ? '/api/sync/send' : '/api/sync/push';
          const pushRes = await apiRequest<{
            ok: boolean;
            results: Array<{
              operationId: string;
              status: 'synced' | 'failed' | 'needs_review';
              code?: string;
              error?: string;
              result?: any;
              conflict?: SyncConflictRecord;
              conflictId?: string;
            }>;
          }>(pushEndpoint, {
            method: 'POST',
            body: { operations: resolvedChunk },
          });

          const chunkById = new Map(chunk.map((op) => [op.operationId, op]));
          const responseResults = Array.isArray(pushRes?.results) ? pushRes.results : [];
          const responseIds = new Set<string>();
          for (const result of responseResults) {
            if (
              !result ||
              typeof result.operationId !== 'string' ||
              !chunkById.has(result.operationId) ||
              responseIds.has(result.operationId) ||
              !['synced', 'failed', 'needs_review'].includes(result.status)
            ) {
              throw new Error('SYNC_RESPONSE_INVALID: server returned an unknown, duplicate, or invalid operation result');
            }
            responseIds.add(result.operationId);
          }
          if (responseIds.size !== chunk.length) {
            throw new Error('SYNC_RESPONSE_INCOMPLETE: server did not confirm every submitted operation');
          }
          for (const r of responseResults) {
            resultMap.set(r.operationId, r);
            if (r.status === 'synced') {
              const createdId = extractCreatedServerId(r.result);
              const origOp = chunkById.get(r.operationId);
              if (createdId && origOp) {
                if (origOp.localId && origOp.localId.startsWith('LOC-')) {
                  cycleIdMap.set(origOp.localId, createdId);
                }
                if (origOp.entityId && origOp.entityId.startsWith('LOC-')) {
                  cycleIdMap.set(origOp.entityId, createdId);
                }
              }
            }
          }
        }
        if (cycleIdMap.size > 0) {
          const compactMap = Object.fromEntries(Array.from(cycleIdMap.entries()).slice(-500));
          await localDb.setMeta(`local_id_map:${userId}`, compactMap).catch(() => {});
        }

        report(85, tr('جاري تأكيد الاستلام وتحديث السجل المحلي...', 'Confirming receipt and updating local log...'), orderedOps.length, orderedOps.length);

        const updatedQueue = [...queue];
        const newConflicts: SyncConflictRecord[] = [];
        const updateTimestamp = new Date().toISOString();

        for (let i = 0; i < updatedQueue.length; i += 1) {
          const item = updatedQueue[i];
          const res = resultMap.get(item.operationId);
          if (!res) continue;

          pushedCount += 1;
          if (res.status === 'synced') {
            syncedCount += 1;
            updatedQueue[i] = {
              ...item,
              status: 'synced',
              holdForDispatchBatch: false,
              lastError: undefined,
              nextRetryAt: undefined,
              updatedAt: updateTimestamp,
            };
          } else if (res.status === 'needs_review') {
            if (res.conflict) newConflicts.push(res.conflict);
            updatedQueue[i] = {
              ...item,
              status: 'needs_review',
              attempts: (item.attempts || 0) + 1,
              lastError: res.error || res.conflict?.conflictReason || tr('تعارض يحتاج مراجعة يدوية', 'Conflict requires manual review'),
              conflictId: res.conflictId || res.conflict?.id || item.conflictId,
              nextRetryAt: undefined,
              updatedAt: updateTimestamp,
            };
          } else if ((res as typeof res & { code?: string }).code === 'SYNC_OPERATION_IN_PROGRESS') {
            // The server has a durable processing/uncertain claim. Retrying this
            // operation automatically can never safely resolve it and only loops.
            updatedQueue[i] = {
              ...item,
              status: 'needs_review',
              lastError: res.error || tr('العملية لها حجز معالجة على السيرفر وتحتاج مراجعة قبل إعادة المحاولة', 'The server has a processing claim; review is required before retrying.'),
              nextRetryAt: undefined,
              updatedAt: updateTimestamp,
            };
          } else {
            const attempts = (item.attempts || 0) + 1;
            const backoffMs = Math.min(300000, Math.pow(2, Math.min(attempts, 6)) * 5000);
            updatedQueue[i] = {
              ...item,
              status: 'failed',
              attempts,
              lastError: res.error || tr('تعذر تنفيذ العملية على السيرفر', 'Could not execute operation on the server'),
              nextRetryAt: Date.now() + backoffMs,
              updatedAt: updateTimestamp,
            };
          }
        }

        await localDb.saveSyncQueue(userId, updatedQueue);
        if (newConflicts.length > 0) {
          const existingConflicts = await localDb.listConflicts(userId);
          const merged = [...newConflicts];
          for (const oldCf of existingConflicts) {
            if (!merged.some((c) => c.id === oldCf.id)) merged.push(oldCf);
          }
          await localDb.saveConflicts(userId, merged);
        }

        failedCount = updatedQueue.filter((q) => q.status === 'failed').length;
        conflictCount = updatedQueue.filter((q) => q.status === 'needs_review').length;

        if (!silent) {
          await recordSyncRefreshSummary('last_send_summary', userId, {
            at: updateTimestamp,
            count: syncedCount,
            failedCount,
            conflictCount,
            ok: failedCount === 0 && conflictCount === 0 && syncedCount > 0,
            isMandatory,
            error: failedCount > 0 ? tr('تعذر إرسال بعض العمليات وبقيت محفوظة لإعادة المحاولة.', 'Some operations could not be sent and were kept for retry.') : undefined,
          });
        }
        report(100, tr('اكتمل الإرسال', 'Sending completed'), orderedOps.length, orderedOps.length);
        if (failedCount > 0 || newConflicts.length > 0) {
          logDiagnostic({
            category: 'sync_issue',
            severity: failedCount > 0 ? 'error' : 'warning',
            source: 'syncEngine.push',
            message:
              failedCount > 0
                ? tr(`فشل إرسال (${failedCount}) عملية من طابور المزامنة وبقيت محفوظة لإعادة المحاولة`, `Failed to send (${failedCount}) sync queue operation(s); kept for retry`)
                : tr(`تم رصد (${newConflicts.length}) تعارض مزامنة يحتاج مراجعة`, `Detected (${newConflicts.length}) sync conflict(s) needing review`),
            details: { pushedCount, syncedCount, failedCount, conflictCount, mode, isMandatory },
          });
        }
      } catch (err: any) {
        const errMsg = err?.message ? tr(err.message) : tr('تعذر مزامنة العمليات مع قاعدة البيانات المركزية', 'Could not sync operations with the central database');
        logDiagnostic({
          category: isAuthRevokedError(err) ? 'auth' : 'sync_issue',
          severity: 'error',
          source: 'syncEngine.push',
          message: errMsg,
          details: { status: err?.status, code: err?.code, pendingCount: dueOperations.length, mode, isMandatory },
        });
        if (isAuthRevokedError(err)) {
          return {
            ok: false,
            serverReachable: true,
            mode,
            authRevoked: true,
            revokeReason: err?.message,
            pushedCount: 0,
            syncedCount: 0,
            failedCount,
            conflictCount,
            error: err?.message,
          };
        }
        await recordSyncRefreshSummary('last_send_summary', userId, {
          at: new Date().toISOString(),
          count: 0,
          failedCount: dueOperations.length,
          conflictCount,
          ok: false,
          isMandatory,
          error: errMsg,
        });
        if (isUnreachableError(err)) {
          return {
            ok: false,
            serverReachable: false,
            mode,
            pushedCount: 0,
            syncedCount: 0,
            failedCount,
            conflictCount,
            error: err?.message ? tr(err.message) : tr('الاتصال غير متاح حالياً — تم الاحتفاظ بالعمليات محلياً', 'Connection is currently unavailable — operations kept locally'),
          };
        }
        return {
          ok: false,
          serverReachable: true,
          mode,
          pushedCount: 0,
          syncedCount: 0,
          failedCount,
          conflictCount,
          error: errMsg,
        };
      }
    } else if (mode === 'send_only') {
      // Explicit send with 0 pending ops still verifies reachability cleanly
      report(35, tr('جاري التحقق من عدم وجود عمليات معلقة...', 'Checking for any pending operations...'));
      try {
        await apiRequest('/api/sync/push', {
          method: 'POST',
          body: { operations: [] },
        });
        await recordSyncRefreshSummary('last_send_summary', userId, {
          at: new Date().toISOString(),
          count: 0,
          failedCount: 0,
          conflictCount,
          ok: true,
          isMandatory,
        });
        report(100, tr('اكتمل الإرسال', 'Sending completed'));
      } catch (err: any) {
        if (isAuthRevokedError(err)) {
          return {
            ok: false,
            serverReachable: true,
            mode,
            authRevoked: true,
            revokeReason: err?.message,
            pushedCount: 0,
            syncedCount: 0,
            failedCount,
            conflictCount,
            error: err?.message,
          };
        }
        return {
          ok: false,
          serverReachable: !isUnreachableError(err),
          mode,
          pushedCount: 0,
          syncedCount: 0,
          failedCount,
          conflictCount,
          error: err?.message ? tr(err.message) : tr('تعذر الاتصال بالنظام المركزي', 'Unable to connect to the central system'),
        };
      }
    }

    if (mode === 'send_only') {
      return {
        ok: true,
        serverReachable: true,
        mode,
        pushedCount,
        syncedCount,
        failedCount,
        conflictCount,
      };
    }
  }

  // 2. Pull fresh authoritative state from server
  try {
    if (mode === 'receive_only') {
      report(20, tr('جاري جلب التحديثات والفواتير والأرصدة...', 'Fetching updates, invoices, and balances...'));
    }
    const pullData = await apiRequest<any>('/api/sync/pull');
    const nowTime = pullData?.serverTime || new Date().toISOString();
    if (mode === 'receive_only') {
      report(70, tr('جاري تحديث قاعدة البيانات المحلية دون تكرار...', 'Updating local database without duplicates...'));
    }
    await localDb.setMeta(syncMetaKey('last_sync_at', userId), nowTime);

    const serverConflicts: SyncConflictRecord[] = Array.isArray(pullData?.syncConflicts)
      ? pullData.syncConflicts
      : [];
    await localDb.saveConflicts(userId, serverConflicts);

    const unresolvedConflicts = serverConflicts.filter((c) => c.status === 'needs_review').length;
    const receivedCount =
      (Array.isArray(pullData?.products) ? pullData.products.length : 0) +
      (Array.isArray(pullData?.customers) ? pullData.customers.length : 0) +
      (Array.isArray(pullData?.invoices) ? pullData.invoices.length : 0) +
      (Array.isArray(pullData?.repItemTransfers) ? pullData.repItemTransfers.length : 0) +
      (Array.isArray(pullData?.repTransfers) ? pullData.repTransfers.length : 0) +
      (Array.isArray(pullData?.repCustodyOperations) ? pullData.repCustodyOperations.length : 0) +
      (Array.isArray(pullData?.syncDispatchBatches) ? pullData.syncDispatchBatches.length : 0) +
      (Array.isArray(pullData?.customerItemOrders) ? pullData.customerItemOrders.length : 0);

    if (pullData?.syncState) {
      await saveStoredUserSyncState(userId, pullData.syncState);
    }

    if (!silent) {
      await recordSyncRefreshSummary('last_receive_summary', userId, {
        at: nowTime,
        count: receivedCount,
        ok: true,
      });
    }
    if (mode === 'receive_only' && !silent) {
      report(100, tr(`تم استلام وتحديث ${receivedCount} سجل`, `Received and updated ${receivedCount} record(s)`), receivedCount, receivedCount);
    }

    return {
      ok: true,
      serverReachable: true,
      mode,
      pushedCount,
      syncedCount,
      failedCount,
      conflictCount: Math.max(conflictCount, unresolvedConflicts),
      pullData,
      receivedCount,
    };
  } catch (err: any) {
    const pullErr = err?.message ? tr(err.message) : tr('تعذر استلام أحدث البيانات', 'Failed to receive latest data');
    logDiagnostic({
      category: isAuthRevokedError(err) ? 'auth' : 'sync_issue',
      severity: 'error',
      source: 'syncEngine.pull',
      message: pullErr,
      details: { status: err?.status, code: err?.code, mode },
    });
    if (isAuthRevokedError(err)) {
      return {
        ok: false,
        serverReachable: true,
        mode,
        authRevoked: true,
        revokeReason: err?.message,
        pushedCount,
        syncedCount,
        failedCount,
        conflictCount,
        error: err?.message,
      };
    }
    await recordSyncRefreshSummary('last_receive_summary', userId, {
      at: new Date().toISOString(),
      count: 0,
      ok: false,
      error: pullErr,
    });
    return {
      ok: false,
      serverReachable: !isUnreachableError(err),
      mode,
      pushedCount,
      syncedCount,
      failedCount,
      conflictCount,
      error: pullErr,
    };
  }
}

export function runSyncCycle(params: {
  userId: string;
  forceAll?: boolean;
  mode?: SyncCycleMode;
  includeHeldBatches?: boolean;
  isMandatory?: boolean;
  silent?: boolean;
  onProgress?: (progress: SyncProgressUpdate) => void;
}): Promise<SyncCycleOutcome> {
  const key = String(params.userId);
  const existing = accountSyncCycleJobs.get(key);
  if (existing) return existing;

  const job = withAccountSyncLock(key, () => executeSyncCycle(params)).finally(() => {
    if (accountSyncCycleJobs.get(key) === job) accountSyncCycleJobs.delete(key);
  });
  accountSyncCycleJobs.set(key, job);
  return job;
}

const PERMANENT_AVAILABILITY_ERROR_CODES = new Set([
  'PRODUCT_NOT_FOUND',
  'PRODUCT_ALREADY_IN_STOCK',
  'CUSTOMER_PROFILE_REQUIRED',
  'CUSTOMER_NOT_FOUND',
  'FORBIDDEN',
  'INVALID_SYNC_PAYLOAD',
]);

async function executeAvailabilitySyncFlush(params: {
  userId: string;
  ignoreBackoff?: boolean;
}): Promise<AvailabilitySyncOutcome> {
  const { userId, ignoreBackoff = false } = params;
  const nowMs = Date.now();
  const queue = await localDb.listSyncQueue(userId);
  const allAvailPending = queue.filter(
    (item) => item.operationType === 'create_availability_request' && item.status !== 'synced'
  );

  if (allAvailPending.length === 0) {
    return {
      ok: true,
      serverReachable: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
      syncedCount: 0,
      deduplicatedCount: 0,
      failedCount: 0,
      remainingCount: 0,
      syncedResults: [],
    };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      serverReachable: false,
      syncedCount: 0,
      deduplicatedCount: 0,
      failedCount: 0,
      remainingCount: allAvailPending.length,
      syncedResults: [],
      error: tr('الاتصال بالإنترنت غير متاح حالياً', 'Internet connection is currently offline'),
    };
  }

  const dueOps = allAvailPending
    .filter((item) => {
      if (item.status === 'needs_review') return false;
      if (item.status === 'failed' && PERMANENT_AVAILABILITY_ERROR_CODES.has(String(item.lastErrorCode || ''))) {
        return false;
      }
      if (!ignoreBackoff && item.nextRetryAt && nowMs < item.nextRetryAt) {
        return false;
      }
      return item.status === 'pending' || item.status === 'local' || item.status === 'syncing' || item.status === 'failed';
    })
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.operationId).localeCompare(String(b.operationId)));

  if (dueOps.length === 0) {
    return {
      ok: true,
      serverReachable: true,
      syncedCount: 0,
      deduplicatedCount: 0,
      failedCount: allAvailPending.filter((q) => q.status === 'failed').length,
      remainingCount: allAvailPending.length,
      syncedResults: [],
    };
  }

  try {
    const pushRes = await apiRequest<{
      ok: boolean;
      results: Array<{
        operationId: string;
        status: 'synced' | 'failed' | 'needs_review';
        deduplicated?: boolean;
        code?: string;
        error?: string;
        result?: any;
      }>;
    }>('/api/sync/push', {
      method: 'POST',
      body: { operations: dueOps },
    });

    const resultMap = new Map(
      (Array.isArray(pushRes?.results) ? pushRes.results : []).map((r) => [r.operationId, r])
    );

    const latestQueue = await localDb.listSyncQueue(userId);
    const updateTimestamp = new Date().toISOString();
    let syncedCount = 0;
    let deduplicatedCount = 0;
    let failedCount = 0;
    const syncedResults: AvailabilitySyncOutcome['syncedResults'] = [];

    const updatedQueue = latestQueue.map((item) => {
      const r = resultMap.get(item.operationId);
      if (!r) return item;
      if (r.status === 'synced') {
        syncedCount += 1;
        if (r.deduplicated) deduplicatedCount += 1;
        syncedResults.push({
          operationId: item.operationId,
          deduplicated: Boolean(r.deduplicated),
          request: r.result?.request || r.result,
        });
        return {
          ...item,
          status: 'synced' as const,
          holdForDispatchBatch: false,
          lastError: undefined,
          lastErrorCode: undefined,
          nextRetryAt: undefined,
          updatedAt: updateTimestamp,
        };
      }

      failedCount += 1;
      const errCode = String(r.code || '');
      const isPermanent = PERMANENT_AVAILABILITY_ERROR_CODES.has(errCode);
      const attempts = (item.attempts || 0) + 1;
      const backoffMs = Math.min(120000, Math.pow(2, Math.min(attempts, 5)) * 4000);
      return {
        ...item,
        status: 'failed' as const,
        attempts,
        lastError: r.error || tr('تعذر إرسال طلب التوفير للخادم', 'Could not deliver availability request'),
        lastErrorCode: errCode || undefined,
        nextRetryAt: isPermanent ? undefined : Date.now() + backoffMs,
        updatedAt: updateTimestamp,
      };
    });

    await localDb.saveSyncQueue(userId, updatedQueue);
    const remainingCount = updatedQueue.filter(
      (q) => q.operationType === 'create_availability_request' && q.status !== 'synced'
    ).length;

    return {
      ok: failedCount === 0,
      serverReachable: true,
      syncedCount,
      deduplicatedCount,
      failedCount,
      remainingCount,
      syncedResults,
    };
  } catch (err: any) {
    if (isAuthRevokedError(err)) {
      return {
        ok: false,
        serverReachable: true,
        authRevoked: true,
        revokeReason: err?.message,
        syncedCount: 0,
        deduplicatedCount: 0,
        failedCount: dueOps.length,
        remainingCount: allAvailPending.length,
        syncedResults: [],
        error: err?.message,
      };
    }

    const unreachable = isUnreachableError(err);
    const latestQueue = await localDb.listSyncQueue(userId);
    const dueIds = new Set(dueOps.map((d) => d.operationId));
    const updateTimestamp = new Date().toISOString();
    const retryWaitMs = unreachable ? 8000 : 15000;
    const errMsg = err?.message
      ? tr(err.message)
      : tr('تعذر الاتصال بالخادم — محفوظ محليًا للمحاولة التلقائية عند عودة الإنترنت', 'Connection unavailable — saved locally for automatic retry');

    const updatedQueue = latestQueue.map((item) => {
      if (!dueIds.has(item.operationId) || item.status === 'synced') return item;
      return {
        ...item,
        status: 'pending' as const,
        attempts: (item.attempts || 0) + 1,
        lastError: errMsg,
        nextRetryAt: Date.now() + retryWaitMs,
        updatedAt: updateTimestamp,
      };
    });
    await localDb.saveSyncQueue(userId, updatedQueue);

    return {
      ok: false,
      serverReachable: !unreachable,
      syncedCount: 0,
      deduplicatedCount: 0,
      failedCount: dueOps.length,
      remainingCount: allAvailPending.length,
      syncedResults: [],
      error: errMsg,
    };
  }
}

export function flushAvailabilitySyncQueue(params: {
  userId: string;
  ignoreBackoff?: boolean;
}): Promise<AvailabilitySyncOutcome> {
  const key = String(params.userId);
  const existing = availabilitySyncJobs.get(key);
  if (existing) return existing;

  const job = withAccountSyncLock(key, () => executeAvailabilitySyncFlush(params)).finally(() => {
    if (availabilitySyncJobs.get(key) === job) availabilitySyncJobs.delete(key);
  });
  availabilitySyncJobs.set(key, job);
  return job;
}

async function executeManualSendSyncUnlocked(params: {
  userId: string;
  operationIds?: string[];
  onProgress?: (progress: SyncProgressUpdate) => void;
}): Promise<{
  ok: boolean;
  serverReachable: boolean;
  authRevoked?: boolean;
  revokeReason?: string;
  sentCount: number;
  deduplicatedCount: number;
  failedCount: number;
  conflictCount: number;
  durationMs: number;
  sentAt: string | null;
  summary: Record<string, number>;
  syncState: ServerUserSyncState | null;
  error?: string;
}> {
  const { userId, operationIds, onProgress } = params;
  const startedIso = new Date().toISOString();
  const startedPerf = nowPerfMs();

  const queue = await localDb.listSyncQueue(userId);
  const selectedSet = operationIds && operationIds.length > 0 ? new Set(operationIds) : null;
  const targetOps = queue
    .filter((item) => {
      if (item.status === 'synced') return false;
      if (selectedSet && !selectedSet.has(item.operationId)) return false;
      return true;
    })
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.operationId).localeCompare(String(b.operationId)));

  if (targetOps.length === 0) {
    try {
      const res = await sendManualSyncApi([]);
      const durationMs = Math.max(1, Math.round(nowPerfMs() - startedPerf));
      const finishedIso = new Date().toISOString();
      if (res.syncState) {
        await saveStoredUserSyncState(userId, res.syncState);
      }
      await localDb.appendSendReceiveHistory(userId, {
        id: buildHistoryId('SND'),
        userId,
        type: 'send',
        status: 'success',
        startedAt: startedIso,
        finishedAt: finishedIso,
        durationMs,
        count: 0,
        detailsSummary: tr('لا توجد عمليات معلقة للإرسال', 'No pending operations to send'),
      });
      return {
        ok: true,
        serverReachable: true,
        sentCount: 0,
        deduplicatedCount: 0,
        failedCount: 0,
        conflictCount: 0,
        durationMs,
        sentAt: res.syncState?.lastSendAt || null,
        summary: {},
        syncState: res.syncState || null,
      };
    } catch (err: any) {
      const durationMs = Math.max(1, Math.round(nowPerfMs() - startedPerf));
      const finishedIso = new Date().toISOString();
      if (isAuthRevokedError(err)) {
        return {
          ok: false,
          serverReachable: true,
          authRevoked: true,
          revokeReason: err?.message,
          sentCount: 0,
          deduplicatedCount: 0,
          failedCount: 0,
          conflictCount: 0,
          durationMs,
          sentAt: null,
          summary: {},
          syncState: null,
          error: err?.message,
        };
      }
      const errMsg = err?.message
        ? tr(err.message)
        : tr('تعذر الاتصال بالخادم أثناء فحص الإرسال', 'Unable to connect to server during send check');
      await recordSyncRefreshSummary('last_send_summary', userId, {
        at: finishedIso,
        count: 0,
        failedCount: 0,
        conflictCount: 0,
        durationMs,
        ok: false,
        error: errMsg,
      });
      await localDb.appendSendReceiveHistory(userId, {
        id: buildHistoryId('SND'),
        userId,
        type: 'send',
        status: 'failed',
        startedAt: startedIso,
        finishedAt: finishedIso,
        durationMs,
        count: 0,
        error: errMsg,
      });
      return {
        ok: false,
        serverReachable: !isUnreachableError(err),
        sentCount: 0,
        deduplicatedCount: 0,
        failedCount: 0,
        conflictCount: 0,
        durationMs,
        sentAt: null,
        summary: {},
        syncState: null,
        error: errMsg,
      };
    }
  }

  onProgress?.({
    percent: 20,
    stage: tr(`جاري إرسال ${targetOps.length} عملية...`, `Sending ${targetOps.length} operation(s)...`),
    completed: 0,
    total: targetOps.length,
  });

  try {
    const localIdsCreatedInBatch = new Set(
      targetOps.flatMap((item) => [item.localId, item.entityId].filter((id): id is string => Boolean(id && id.startsWith('LOC-'))))
    );
    const hasInBatchDependencies = targetOps.some((item) =>
      extractOpLocalReferences(item).some((ref) => localIdsCreatedInBatch.has(ref))
    );
    // A manual batch with local-ID dependencies acknowledges each creator before
    // sending its dependants, so references are rewritten from confirmed server IDs.
    const chunkSize = hasInBatchDependencies ? 1 : 100;
    const allResults: ServerSendSyncResponse['results'] = [];
    let latestRes: ServerSendSyncResponse | null = null;

    const storedIdMapObj = (await localDb.getMeta<Record<string, string>>(`local_id_map:${userId}`)) || {};
    const localIdMap = new Map<string, string>(Object.entries(storedIdMapObj));

    for (let offset = 0; offset < targetOps.length; offset += chunkSize) {
      const chunk = targetOps.slice(offset, offset + chunkSize);
      const resolvedChunk = chunk.map((op) => applyLocalIdMapToOp(op, localIdMap));
      const pct = 25 + Math.round((offset / targetOps.length) * 55);
      onProgress?.({
        percent: pct,
        stage: tr(
          `جاري إرسال (${Math.min(offset + chunk.length, targetOps.length)} / ${targetOps.length})...`,
          `Sending (${Math.min(offset + chunk.length, targetOps.length)} / ${targetOps.length})...`
        ),
        completed: offset,
        total: targetOps.length,
      });
      const res = await sendManualSyncApi(resolvedChunk);
      latestRes = res;
      if (Array.isArray(res.results)) {
        const chunkById = new Map(chunk.map((op) => [op.operationId, op]));
        for (const r of res.results) {
          allResults.push(r);
          if (r.status === 'synced') {
            const createdId = extractCreatedServerId((r as any).result);
            const origOp = chunkById.get(r.operationId);
            if (createdId && origOp) {
              if (origOp.localId && origOp.localId.startsWith('LOC-')) {
                localIdMap.set(origOp.localId, createdId);
              }
              if (origOp.entityId && origOp.entityId.startsWith('LOC-')) {
                localIdMap.set(origOp.entityId, createdId);
              }
            }
          }
        }
      }
    }
    if (localIdMap.size > 0) {
      const compactMap = Object.fromEntries(Array.from(localIdMap.entries()).slice(-500));
      await localDb.setMeta(`local_id_map:${userId}`, compactMap).catch(() => {});
    }

    const resultMap = new Map(allResults.map((r) => [r.operationId, r]));
    const nowIso = new Date().toISOString();
    const newConflicts: SyncConflictRecord[] = [];
    const updatedQueue = queue.map((item) => {
      const r = resultMap.get(item.operationId);
      if (!r) return item;
      if (r.status === 'synced') {
        return {
          ...item,
          status: 'synced' as const,
          holdForDispatchBatch: false,
          lastError: undefined,
          nextRetryAt: undefined,
          updatedAt: nowIso,
        };
      }
      if (r.status === 'needs_review') {
        if (r.conflict) newConflicts.push(r.conflict);
        return {
          ...item,
          status: 'needs_review' as const,
          attempts: (item.attempts || 0) + 1,
          conflictId: r.conflictId || r.conflict?.id || item.conflictId,
          lastError: r.error || resErrorFallback(r) || tr('تعارض يحتاج مراجعة', 'Conflict requires review'),
          nextRetryAt: undefined,
          updatedAt: nowIso,
        };
      }
      return {
        ...item,
        status: 'failed' as const,
        attempts: (item.attempts || 0) + 1,
        lastError: r.error || tr('تعذر تنفيذ العملية على السيرفر', 'Could not execute operation on server'),
        nextRetryAt: Date.now() + 15000,
        updatedAt: nowIso,
      };
    });

    function resErrorFallback(r: any): string | undefined {
      return r?.conflict?.conflictReason;
    }

    await localDb.saveSyncQueue(userId, updatedQueue);
    if (newConflicts.length > 0) {
      const existingConflicts = await localDb.listConflicts(userId);
      const merged = [...newConflicts];
      for (const oldCf of existingConflicts) {
        if (!merged.some((c) => c.id === oldCf.id)) merged.push(oldCf);
      }
      await localDb.saveConflicts(userId, merged);
    }

    const durationMs = Math.max(1, Math.round(nowPerfMs() - startedPerf));
    const syncedResults = allResults.filter((r) => r.status === 'synced');
    const deduplicatedCount = syncedResults.filter((r) => r.deduplicated).length;
    const failedCount = allResults.filter((r) => r.status === 'failed').length;
    const conflictCount = allResults.filter((r) => r.status === 'needs_review').length;
    const allSucceeded = failedCount === 0 && conflictCount === 0;
    const failReason = !allSucceeded
      ? allResults.find((r) => r.status === 'failed' || r.status === 'needs_review')?.error ||
        tr('تعذر إرسال بعض العمليات وبقيت محفوظة لإعادة المحاولة يدوياً.', 'Some operations could not be sent and were kept for manual retry.')
      : undefined;

    if (latestRes?.syncState) {
      await saveStoredUserSyncState(userId, latestRes.syncState);
    }
    if (allSucceeded && syncedResults.length > 0) {
      await recordSyncRefreshSummary('last_send_summary', userId, {
        at: latestRes?.sentAt || latestRes?.syncState?.lastSendAt || nowIso,
        count: syncedResults.length,
        failedCount: 0,
        conflictCount: 0,
        durationMs,
        ok: true,
      });
    } else if (failedCount > 0 || conflictCount > 0) {
      await recordSyncRefreshSummary('last_send_summary', userId, {
        at: nowIso,
        count: 0,
        failedCount,
        conflictCount,
        durationMs,
        ok: false,
        error: failReason,
      });
    }

    await localDb.appendSendReceiveHistory(userId, {
      id: buildHistoryId('SND'),
      userId,
      type: 'send',
      status: allSucceeded ? 'success' : syncedResults.length > 0 ? 'partial' : 'failed',
      startedAt: startedIso,
      finishedAt: nowIso,
      durationMs,
      count: syncedResults.length,
      failedCount,
      conflictCount,
      error: failReason,
      detailsSummary:
        syncedResults.length > 0
          ? tr(`تم إرسال ${syncedResults.length} عملية`, `Sent ${syncedResults.length} operation(s)`)
          : undefined,
    });

    onProgress?.({ percent: 100, stage: tr('اكتمل الإرسال', 'Sending completed'), completed: targetOps.length, total: targetOps.length });

    return {
      ok: allSucceeded,
      serverReachable: true,
      sentCount: syncedResults.length,
      deduplicatedCount,
      failedCount,
      conflictCount,
      durationMs,
      sentAt: latestRes?.sentAt || latestRes?.syncState?.lastSendAt || null,
      summary: latestRes?.summary || {},
      syncState: latestRes?.syncState || null,
      error: failReason,
    };
  } catch (err: any) {
    const durationMs = Math.max(1, Math.round(nowPerfMs() - startedPerf));
    const finishedIso = new Date().toISOString();
    if (isAuthRevokedError(err)) {
      return {
        ok: false,
        serverReachable: true,
        authRevoked: true,
        revokeReason: err?.message,
        sentCount: 0,
        deduplicatedCount: 0,
        failedCount: targetOps.length,
        conflictCount: 0,
        durationMs,
        sentAt: null,
        summary: {},
        syncState: null,
        error: err?.message,
      };
    }
    const errMsg = err?.message
      ? tr(err.message)
      : tr('تعذر الاتصال بالخادم — بقيت العمليات محفوظة محلياً لإعادة المحاولة يدوياً', 'Unable to connect — operations preserved locally for manual retry');
    const updatedOnFail = queue.map((item) => {
      if (item.status === 'synced') return item;
      if (selectedSet && !selectedSet.has(item.operationId)) return item;
      return {
        ...item,
        status: 'failed' as const,
        attempts: (item.attempts || 0) + 1,
        lastError: errMsg,
        updatedAt: finishedIso,
      };
    });
    await localDb.saveSyncQueue(userId, updatedOnFail);
    await recordSyncRefreshSummary('last_send_summary', userId, {
      at: finishedIso,
      count: 0,
      failedCount: targetOps.length,
      conflictCount: 0,
      durationMs,
      ok: false,
      error: errMsg,
    });
    await localDb.appendSendReceiveHistory(userId, {
      id: buildHistoryId('SND'),
      userId,
      type: 'send',
      status: 'failed',
      startedAt: startedIso,
      finishedAt: finishedIso,
      durationMs,
      count: 0,
      failedCount: targetOps.length,
      error: errMsg,
    });
    return {
      ok: false,
      serverReachable: !isUnreachableError(err),
      sentCount: 0,
      deduplicatedCount: 0,
      failedCount: targetOps.length,
      conflictCount: 0,
      durationMs,
      sentAt: null,
      summary: {},
      syncState: null,
      error: errMsg,
    };
  }
}

export function executeManualSendSync(params: Parameters<typeof executeManualSendSyncUnlocked>[0]): Promise<Awaited<ReturnType<typeof executeManualSendSyncUnlocked>>> {
  const key = String(params.userId);
  return withAccountSyncLock(key, () => executeManualSendSyncUnlocked(params));
}

export async function executeManualReceivePreview(params: {
  userId: string;
}): Promise<{
  ok: boolean;
  serverReachable: boolean;
  authRevoked?: boolean;
  revokeReason?: string;
  preview: ReceivePreviewResponse | null;
  durationMs: number;
  error?: string;
}> {
  const { userId } = params;
  const startedIso = new Date().toISOString();
  const startedPerf = nowPerfMs();
  try {
    const preview = await fetchReceivePreviewApi();
    const durationMs = Math.max(1, Math.round(nowPerfMs() - startedPerf));
    if (preview.syncState) {
      await saveStoredUserSyncState(userId, preview.syncState);
    }
    return {
      ok: true,
      serverReachable: true,
      preview,
      durationMs,
    };
  } catch (err: any) {
    const durationMs = Math.max(1, Math.round(nowPerfMs() - startedPerf));
    const finishedIso = new Date().toISOString();
    if (isAuthRevokedError(err)) {
      return {
        ok: false,
        serverReachable: true,
        authRevoked: true,
        revokeReason: err?.message,
        preview: null,
        durationMs,
        error: err?.message,
      };
    }
    const errMsg = err?.message
      ? tr(err.message)
      : tr('تعذر جلب التحديثات الواردة من الخادم', 'Failed to fetch incoming updates from server');
    await recordSyncRefreshSummary('last_receive_summary', userId, {
      at: finishedIso,
      count: 0,
      durationMs,
      ok: false,
      error: errMsg,
    });
    await localDb.appendSendReceiveHistory(userId, {
      id: buildHistoryId('RCV'),
      userId,
      type: 'receive',
      status: 'failed',
      startedAt: startedIso,
      finishedAt: finishedIso,
      durationMs,
      count: 0,
      error: errMsg,
    });
    return {
      ok: false,
      serverReachable: !isUnreachableError(err),
      preview: null,
      durationMs,
      error: errMsg,
    };
  }
}

async function executeManualReceiveConfirmUnlocked(params: {
  userId: string;
  idempotencyKey?: string;
  confirmCustodyIds?: string[];
  confirmCashTransferIds?: string[];
  confirmBatchIds?: string[];
  previewDurationMs?: number;
  onProgress?: (progress: SyncProgressUpdate) => void;
}): Promise<{
  ok: boolean;
  serverReachable: boolean;
  authRevoked?: boolean;
  revokeReason?: string;
  durationMs: number;
  response: ReceiveConfirmResponse | null;
  error?: string;
}> {
  const { userId, onProgress, previewDurationMs = 0, ...body } = params;
  const startedIso = new Date().toISOString();
  const startedPerf = nowPerfMs();
  onProgress?.({ percent: 25, stage: tr('جاري تأكيد الاستلام وتحديث البيانات...', 'Confirming receipt and updating data...') });
  try {
    const res = await confirmManualReceiveApi(body);
    const confirmDurationMs = Math.max(1, Math.round(nowPerfMs() - startedPerf));
    const totalDurationMs = Math.max(1, Math.round(previewDurationMs + confirmDurationMs));
    const finishedIso = res.receivedAt || res.syncState?.lastReceiveAt || new Date().toISOString();
    if (res.syncState) {
      await saveStoredUserSyncState(userId, res.syncState);
    }
    const errorMsg = res.allSucceeded
      ? undefined
      : (res.errors || []).map((e) => e.error).join(' · ') || tr('تعذر تأكيد استلام بعض العناصر', 'Could not confirm some items');

    if (res.allSucceeded) {
      await recordSyncRefreshSummary('last_receive_summary', userId, {
        at: finishedIso,
        count: res.receivedCount,
        durationMs: totalDurationMs,
        ok: true,
      });
    } else {
      await recordSyncRefreshSummary('last_receive_summary', userId, {
        at: new Date().toISOString(),
        count: 0,
        durationMs: totalDurationMs,
        ok: false,
        error: errorMsg,
      });
    }

    await localDb.appendSendReceiveHistory(userId, {
      id: buildHistoryId('RCV'),
      userId,
      type: 'receive',
      status: res.allSucceeded ? 'success' : res.receivedCount > 0 ? 'partial' : 'failed',
      startedAt: startedIso,
      finishedAt: finishedIso,
      durationMs: totalDurationMs,
      count: res.receivedCount,
      error: errorMsg,
      detailsSummary: res.allSucceeded
        ? tr(`تم استلام ${res.receivedCount} عنصر`, `Received ${res.receivedCount} item(s)`)
        : undefined,
    });

    onProgress?.({ percent: 100, stage: tr('تم تأكيد الاستلام', 'Receipt confirmed') });
    return {
      ok: res.allSucceeded,
      serverReachable: true,
      durationMs: totalDurationMs,
      response: res,
      error: errorMsg,
    };
  } catch (err: any) {
    const confirmDurationMs = Math.max(1, Math.round(nowPerfMs() - startedPerf));
    const totalDurationMs = Math.max(1, Math.round(previewDurationMs + confirmDurationMs));
    const finishedIso = new Date().toISOString();
    if (isAuthRevokedError(err)) {
      return {
        ok: false,
        serverReachable: true,
        authRevoked: true,
        revokeReason: err?.message,
        durationMs: totalDurationMs,
        response: null,
        error: err?.message,
      };
    }
    const errMsg = err?.message ? tr(err.message) : tr('تعذر إتمام الاستلام حالياً', 'Could not complete receive right now');
    await recordSyncRefreshSummary('last_receive_summary', userId, {
      at: finishedIso,
      count: 0,
      durationMs: totalDurationMs,
      ok: false,
      error: errMsg,
    });
    await localDb.appendSendReceiveHistory(userId, {
      id: buildHistoryId('RCV'),
      userId,
      type: 'receive',
      status: 'failed',
      startedAt: startedIso,
      finishedAt: finishedIso,
      durationMs: totalDurationMs,
      count: 0,
      error: errMsg,
    });
    return {
      ok: false,
      serverReachable: !isUnreachableError(err),
      durationMs: totalDurationMs,
      response: null,
      error: errMsg,
    };
  }
}

export { fetchReceivePreviewApi };

export function executeManualReceiveConfirm(params: Parameters<typeof executeManualReceiveConfirmUnlocked>[0]): Promise<Awaited<ReturnType<typeof executeManualReceiveConfirmUnlocked>>> {
  const key = String(params.userId);
  return withAccountSyncLock(key, () => executeManualReceiveConfirmUnlocked(params));
}

async function sendDispatchBatchToServerUnlocked(params: {
  userId: string;
  senderName: string;
  representativeId?: string;
  representativeName?: string;
  selectedOperations: SyncQueueItem[];
  recipient: DispatchRecipientOption;
  notes?: string;
  existingDraftBatch?: SyncDispatchBatch;
  onProgress?: (progress: SyncProgressUpdate) => void;
}): Promise<{
  ok: boolean;
  batch: SyncDispatchBatch;
  queuedOfflineConfirmed?: boolean;
  authRevoked?: boolean;
  error?: string;
}> {
  const {
    userId,
    senderName,
    representativeId,
    representativeName,
    selectedOperations,
    recipient,
    notes = '',
    existingDraftBatch,
    onProgress,
  } = params;
  onProgress?.({
    percent: 15,
    stage: tr(`جاري تجهيز ${selectedOperations.length} عملية للإرسال...`, `Preparing ${selectedOperations.length} operations to send...`),
  });
  const deviceId = getOrCreatePersistentDeviceId();
  const now = new Date().toISOString();
  const randSuffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8).toUpperCase()
      : Math.random().toString(36).slice(2, 10).toUpperCase();

  // A local-only draft may reuse its keys after a transport/server failure because
  // no authoritative dispatch batch was persisted. Once the server has created a
  // batch, retry only its failed operations under a NEW batch identity. Reusing the
  // old key would return the old batch's operation list and could strand failures.
  const retryingPersistedBatch = Boolean(existingDraftBatch && !existingDraftBatch.isLocalOnly);
  const retryOperations = retryingPersistedBatch
    ? selectedOperations.filter((op) => op.status === 'failed')
    : selectedOperations;
  if (retryingPersistedBatch && retryOperations.length === 0) {
    throw new Error(tr(
      'لا توجد عمليات فاشلة قابلة لإعادة الإرسال في الدفعة السابقة؛ العمليات التي تحتاج مراجعة يجب حسمها أولاً',
      'The previous batch has no failed operations eligible for resend; operations requiring review must be resolved first'
    ));
  }
  const clientBatchUuid =
    !retryingPersistedBatch && existingDraftBatch?.clientBatchUuid
      ? existingDraftBatch.clientBatchUuid
      : `CBU-${Date.now().toString(36).toUpperCase()}-${randSuffix}`;
  const idempotencyKey =
    !retryingPersistedBatch && existingDraftBatch?.idempotencyKey
      ? existingDraftBatch.idempotencyKey
      : clientBatchUuid;
  const draftId =
    !retryingPersistedBatch && existingDraftBatch?.id
      ? existingDraftBatch.id
      : `LOC-DSP-${Date.now().toString(36).toUpperCase()}-${randSuffix}`;
  const orderedOps = [...retryOperations].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.operationId).localeCompare(String(b.operationId)));
  // Preserve retry lineage on each operation so the server can reconcile the original
  // batch from authoritative retry outcomes without rewriting its audit snapshot.
  const dispatchOperations = retryingPersistedBatch
    ? orderedOps.map((op) => ({ ...op, retryOfBatchId: existingDraftBatch!.id }))
    : orderedOps;

  let salesCount = 0;
  let purchasesCount = 0;
  let returnsCount = 0;
  let collectionsCount = 0;
  let ordersCount = 0;
  let customersCount = 0;
  let custodyOpsCount = 0;
  let totalSalesAmount = 0;
  let totalCashAmount = 0;

  for (const op of orderedOps) {
    const p = op.payload || {};
    if (op.operationType === 'create_sales_invoice') {
      salesCount += 1;
      totalSalesAmount += Number(p.grandTotal || 0);
      totalCashAmount += Number(p.paidAmount || 0);
    } else if (op.operationType === 'create_purchase_invoice' || op.operationType === 'send_purchase_invoice') {
      purchasesCount += 1;
    } else if (
      op.operationType === 'record_customer_payment' ||
      op.operationType === 'add_invoice_payment' ||
      op.operationType === 'record_order_advance' ||
      op.operationType === 'create_rep_transfer' ||
      op.operationType === 'confirm_rep_transfer'
    ) {
      collectionsCount += 1;
      totalCashAmount += Number(p.amount || 0);
    } else if (op.operationType.includes('return')) {
      returnsCount += 1;
    } else if (op.operationType === 'create_order') {
      ordersCount += 1;
    } else if (op.operationType === 'create_customer' || op.operationType === 'update_customer') {
      customersCount += 1;
    } else if (
      op.operationType.includes('custody') ||
      op.operationType === 'create_rep_item_transfer' ||
      op.operationType === 'transfer_stock' ||
      op.operationType === 'record_damaged_stock'
    ) {
      custodyOpsCount += 1;
    }
  }

  const sendingDraft: SyncDispatchBatch = {
    id: draftId,
    batchNumber: existingDraftBatch?.batchNumber || `LOC-${clientBatchUuid.slice(-6)}`,
    clientBatchUuid,
    idempotencyKey,
    deviceId,
    senderUserId: userId,
    senderName,
    representativeId,
    representativeName,
    recipientUserId: recipient.id,
    recipientName: recipient.fullName,
    recipientRole: recipient.role,
    sendStatus: 'جاري الإرسال',
    receiptStatus: 'في انتظار الاستلام',
    salesCount,
    purchasesCount,
    returnsCount,
    collectionsCount,
    ordersCount,
    customersCount,
    custodyOpsCount,
    totalSalesAmount: Number(totalSalesAmount.toFixed(2)),
    totalCashAmount: Number(totalCashAmount.toFixed(2)),
    operationIds: orderedOps.map((o) => o.operationId),
    operationsSnapshot: orderedOps,
    notes,
    sentAt: existingDraftBatch?.sentAt || now,
    createdAt: existingDraftBatch?.createdAt || now,
    updatedAt: now,
    isLocalOnly: true,
    isConfirmedSendQueued: true,
  };

  const persistConfirmedOfflineQueue = async (reasonText: string) => {
    const queuedDraft: SyncDispatchBatch = {
      ...sendingDraft,
      sendStatus: 'جاهزة للإرسال',
      errorMessage: reasonText,
      updatedAt: new Date().toISOString(),
      isLocalOnly: true,
      isConfirmedSendQueued: true,
    };
    await localDb.putDispatchBatch(userId, queuedDraft);
    const queue = await localDb.listSyncQueue(userId);
    const updatedQueue = queue.map((q) => {
      if (!orderedOps.some((o) => o.operationId === q.operationId)) return q;
      return {
        ...q,
        dispatchBatchId: queuedDraft.id,
        dispatchStage: 'جاهزة للإرسال' as SyncDispatchBatchStatus,
        lastError: reasonText,
        updatedAt: new Date().toISOString(),
      };
    });
    await localDb.saveSyncQueue(userId, updatedQueue);
    return queuedDraft;
  };

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const queuedMsg = tr('طلب الإرسال محفوظ محلياً — يمكنك إعادة الإرسال يدوياً عند توفر الاتصال.', 'Send request saved locally — you can retry manually when connected.');
    const queuedDraft = await persistConfirmedOfflineQueue(queuedMsg);
    return {
      ok: false,
      queuedOfflineConfirmed: true,
      batch: queuedDraft,
      error: queuedMsg,
    };
  }

  // Persist sending draft locally FIRST so disconnects or crashes can resume idempotently
  await localDb.putDispatchBatch(userId, sendingDraft);
  onProgress?.({ percent: 45, stage: tr('جاري إرسال العمليات...', 'Sending operations...') });

  try {
    const res = await apiRequest<{
      ok: boolean;
      deduplicated?: boolean;
      batch: SyncDispatchBatch;
      opResults?: Array<{
        operationId: string;
        status: 'synced' | 'failed' | 'needs_review';
        error?: string;
        conflictId?: string;
        conflict?: SyncConflictRecord;
      }>;
    }>('/api/sync/dispatches', {
      method: 'POST',
      body: {
        clientBatchUuid,
        idempotencyKey,
        deviceId,
        recipientUserId: recipient.id,
        notes,
        operations: dispatchOperations,
      },
      idempotencyKey,
    });
    onProgress?.({ percent: 85, stage: tr('جاري تأكيد الوصول وتحديث السجل المحلي...', 'Confirming delivery and updating local log...') });

    const serverBatch: SyncDispatchBatch = {
      ...res.batch,
      isLocalOnly: false,
      isConfirmedSendQueued: false,
    };
    const resultMap = new Map((res.opResults || []).map((r) => [r.operationId, r]));
    const queue = await localDb.listSyncQueue(userId);
    const updatedQueue = queue.map((q) => {
      if (!orderedOps.some((o) => o.operationId === q.operationId)) return q;
      const r = resultMap.get(q.operationId);
      if (!r) {
        // A dispatch response must explicitly acknowledge every selected operation.
        // Missing results are uncertain, never success: keep the operation locally
        // retryable/reviewable instead of silently clearing its pending work.
        return {
          ...q,
          status: 'failed' as const,
          attempts: (q.attempts || 0) + 1,
          dispatchStage: 'فشل الإرسال' as SyncDispatchBatchStatus,
          lastError: tr(
            'لم يؤكد الخادم نتيجة هذه العملية؛ بقيت محفوظة محليًا ولم تُعتبر مرسلة',
            'The server did not confirm this operation; it remains local and is not treated as sent'
          ),
          lastErrorCode: 'DISPATCH_RESULT_MISSING',
          nextRetryAt: undefined,
          updatedAt: new Date().toISOString(),
        };
      }
      if (r.status === 'synced') {
        return {
          ...q,
          status: 'synced' as const,
          holdForDispatchBatch: false,
          dispatchBatchId: serverBatch.id,
          dispatchStage: 'تم الإرسال' as SyncDispatchBatchStatus,
          lastError: undefined,
          lastErrorCode: undefined,
          nextRetryAt: undefined,
          updatedAt: new Date().toISOString(),
        };
      }
      if (r.status === 'needs_review') {
        return {
          ...q,
          status: 'needs_review' as const,
          conflictId: r.conflictId || r.conflict?.id || q.conflictId,
          lastError: r.error || tr('تعارض يحتاج مراجعة', 'Conflict requires review'),
          dispatchStage: 'تعذر الاستلام' as SyncDispatchBatchStatus,
          updatedAt: new Date().toISOString(),
        };
      }
      return {
        ...q,
        status: 'failed' as const,
        attempts: (q.attempts || 0) + 1,
        lastError: r.error || tr('تعذر تنفيذ العملية ضمن الدفعة', 'Could not execute operation in the batch'),
        lastErrorCode: r.code || 'DISPATCH_OP_FAILED',
        dispatchBatchId: serverBatch.id,
        dispatchStage: 'فشل الإرسال' as SyncDispatchBatchStatus,
        holdForDispatchBatch: true,
        updatedAt: new Date().toISOString(),
      };
    });

    await localDb.saveSyncQueue(userId, updatedQueue);

    // Replace local draft with authoritative server batch (matching by id or clientBatchUuid)
    const currentBatches = await localDb.listDispatchBatches(userId);
    const filtered = currentBatches.filter(
      (b) => b.id !== draftId && b.id !== serverBatch.id && b.clientBatchUuid !== clientBatchUuid
    );
    filtered.unshift(serverBatch);
    await localDb.saveDispatchBatches(userId, filtered);

    const opResultsList = Array.isArray(res.opResults) ? res.opResults : [];
    const batchFailedCount = opResultsList.filter((r) => r.status === 'failed').length;
    const batchConflictCount = opResultsList.filter((r) => r.status === 'needs_review').length;
    const batchSyncedCount = Math.max(0, orderedOps.length - batchFailedCount - batchConflictCount);
    const batchAllClean = batchFailedCount === 0 && batchConflictCount === 0;

    await recordSyncRefreshSummary('last_send_summary', userId, {
      at: new Date().toISOString(),
      count: batchSyncedCount,
      failedCount: batchFailedCount,
      conflictCount: batchConflictCount,
      ok: batchAllClean,
      error: !batchAllClean
        ? tr(
            'بعض العمليات داخل الدفعة تحتاج مراجعة أو إعادة محاولة',
            'Some operations inside the batch require review or retry'
          )
        : undefined,
    });
    onProgress?.({
      percent: 100,
      stage: batchAllClean
        ? tr('اكتمل الإرسال بنجاح', 'Sent successfully')
        : tr('تم إرسال الدفعة مع وجود عمليات تحتاج مراجعة', 'Batch sent with items needing review'),
    });

    return { ok: true, batch: serverBatch };
  } catch (err: any) {
    const authRevoked = isAuthRevokedError(err);
    const statusCode = Number(err?.status || 0);
    const isNetworkUnreachable = !authRevoked && (!statusCode || statusCode === 502 || statusCode === 503 || statusCode === 504);

    if (isNetworkUnreachable) {
      const queuedMsg = tr('طلب الإرسال محفوظ محلياً — يمكنك إعادة الإرسال يدوياً عند توفر الاتصال.', 'Send request saved locally — you can retry manually when connected.');
      const queuedDraft = await persistConfirmedOfflineQueue(queuedMsg);
      return {
        ok: false,
        queuedOfflineConfirmed: true,
        batch: queuedDraft,
        error: queuedMsg,
      };
    }

    const errMsg = err?.message
      ? tr(err.message)
      : tr('تعذر إرسال الدفعة — بقيت العمليات محفوظة محليًا ويمكن إعادة الإرسال دون فقد أو تكرار.', 'Could not send batch — operations remained saved locally and can be resent without loss or duplication.');
    const failedDraft: SyncDispatchBatch = {
      ...sendingDraft,
      sendStatus: 'فشل الإرسال',
      errorMessage: errMsg,
      updatedAt: new Date().toISOString(),
      isLocalOnly: true,
      isConfirmedSendQueued: false,
    };
    await localDb.putDispatchBatch(userId, failedDraft);

    const queue = await localDb.listSyncQueue(userId);
    const markedQueue = queue.map((q) => {
      if (!orderedOps.some((o) => o.operationId === q.operationId)) return q;
      return {
        ...q,
        dispatchStage: 'فشل الإرسال' as SyncDispatchBatchStatus,
        lastError: errMsg,
        updatedAt: new Date().toISOString(),
      };
    });
    await localDb.saveSyncQueue(userId, markedQueue);

    await recordSyncRefreshSummary('last_send_summary', userId, {
      at: new Date().toISOString(),
      count: 0,
      failedCount: orderedOps.length,
      conflictCount: 0,
      ok: false,
      error: errMsg,
    });

    return {
      ok: false,
      batch: failedDraft,
      authRevoked,
      error: errMsg,
    };
  }
}

// ============================================================================
// AUTOMATIC TECHNICAL OUTBOX SYNC + DELTA PULL (Strict Separation from Commercial Send/Receive)
// ============================================================================

export interface TechnicalOutboxSyncOutcome {
  ok: boolean;
  serverReachable: boolean;
  authRevoked?: boolean;
  revokeReason?: string;
  pushedCount: number;
  syncedCount: number;
  failedCount: number;
  conflictCount: number;
  blockedSkippedCount?: number;
  pendingRemainingCount: number;
  pullData?: any;
  error?: string;
}

const TECHNICAL_RETRY_BACKOFF_MS = [3000, 10000, 30000, 60000, 180000, 300000];
const technicalSyncJobs = new Map<string, Promise<TechnicalOutboxSyncOutcome>>();

const CHAINED_REF_FIELDS = [
  'customerId',
  'supplierId',
  'productId',
  'groupId',
  'categoryId',
  'unitId',
  'warehouseId',
  'sourceWarehouseId',
  'targetWarehouseId',
  'cashboxId',
  'sourceCashboxId',
  'targetCashboxId',
  'invoiceId',
  'quoteId',
  'orderId',
  'transferId',
];

function extractOpLocalReferences(op: SyncQueueItem): string[] {
  const refs = new Set<string>();
  const addIfLocal = (val: any) => {
    if (typeof val === 'string' && val.startsWith('LOC-') && val !== op.localId) {
      refs.add(val);
    }
  };
  addIfLocal(op.entityId);
  const p = op.payload || {};
  for (const field of CHAINED_REF_FIELDS) {
    addIfLocal(p[field]);
  }
  if (Array.isArray(p.items)) {
    for (const item of p.items) {
      addIfLocal(item?.productId);
      addIfLocal(item?.warehouseId);
    }
  }
  return Array.from(refs);
}

function applyLocalIdMapToOp(op: SyncQueueItem, localIdMap: Map<string, string>): SyncQueueItem {
  if (localIdMap.size === 0) return op;
  const mapVal = (v: any, maxHops = 10) => {
    if (typeof v !== 'string' || !localIdMap.has(v)) return v;
    let current = v;
    const visited = new Set<string>();
    let hops = 0;
    while (hops < maxHops && localIdMap.has(current) && !visited.has(current)) {
      visited.add(current);
      const next = localIdMap.get(current);
      if (!next || next === current) break;
      current = next;
      hops += 1;
    }
    return current;
  };
  const nextPayload: Record<string, any> = { ...(op.payload || {}) };
  for (const field of CHAINED_REF_FIELDS) {
    if (nextPayload[field] !== undefined) {
      nextPayload[field] =
        field === 'quoteId' && op.operationType === 'convert_quote_to_invoice'
          ? mapVal(nextPayload[field], 1)
          : mapVal(nextPayload[field]);
    }
  }
  if (Array.isArray(nextPayload.items)) {
    nextPayload.items = nextPayload.items.map((item: any) => ({
      ...item,
      ...(item?.productId !== undefined ? { productId: mapVal(item.productId) } : {}),
      ...(item?.warehouseId !== undefined ? { warehouseId: mapVal(item.warehouseId) } : {}),
    }));
  }
  return {
    ...op,
    entityId: op.entityId ? mapVal(op.entityId) : op.entityId,
    payload: nextPayload,
  };
}

function extractCreatedServerId(result: any): string | null {
  if (!result || typeof result !== 'object') return null;
  const candidate =
    result.id ||
    result.product?.id ||
    result.productGroup?.id ||
    result.customer?.id ||
    result.supplier?.id ||
    result.group?.id ||
    result.category?.id ||
    result.productUnit?.id ||
    result.unit?.id ||
    result.warehouse?.id ||
    result.cashbox?.id ||
    result.invoice?.id ||
    result.quote?.id ||
    result.order?.id ||
    result.returnDoc?.id ||
    result.transfer?.id ||
    result.request?.id ||
    result.operation?.id;
  return candidate ? String(candidate) : null;
}

async function executeTechnicalOutboxSync(params: {
  userId: string;
  userRole?: string;
  forceRetryFailed?: boolean;
  pullDelta?: boolean;
  forceFullPull?: boolean;
  marketingVersion?: number;
  hasBaselineSnapshot?: boolean;
  skipFinancialAndManualOps?: boolean;
  pullOnly?: boolean;
  syncChannel?: 'technical_delta' | 'retry_technical';
  onProgress?: (progress: SyncProgressUpdate) => void;
}): Promise<TechnicalOutboxSyncOutcome> {
  const {
    userId,
    userRole,
    forceRetryFailed = false,
    pullDelta = true,
    forceFullPull = false,
    marketingVersion,
    hasBaselineSnapshot = true,
    skipFinancialAndManualOps = false,
    pullOnly = false,
    syncChannel = 'technical_delta',
    onProgress,
  } = params;

  if (!userId) {
    return {
      ok: true,
      serverReachable: true,
      pushedCount: 0,
      syncedCount: 0,
      failedCount: 0,
      conflictCount: 0,
      blockedSkippedCount: 0,
      pendingRemainingCount: 0,
    };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const queue = await localDb.listSyncQueue(userId);
    return {
      ok: false,
      serverReachable: false,
      pushedCount: 0,
      syncedCount: 0,
      failedCount: queue.filter((q) => q.status === 'failed').length,
      conflictCount: queue.filter((q) => q.status === 'needs_review').length,
      pendingRemainingCount: queue.filter((q) => q.status !== 'synced').length,
      error: tr('لا يوجد اتصال بالإنترنت حالياً', 'Internet connection is currently offline'),
    };
  }

  const nowMs = Date.now();
  const initialQueue = await localDb.listSyncQueue(userId);
  let blockedSkippedCount = 0;
  const technicalDueOps = pullOnly ? [] : initialQueue
    .filter((item) => {
      // Strictly never touch held manual commercial Send/Receive batches or dispatch handoff ops
      if (isManualDispatchOperation(item, userRole)) {
        if (item.status !== 'synced') blockedSkippedCount += 1;
        return false;
      }
      // On automatic 10s delta ticks and technical Retry, never push financial/invoice/collection/treasury/custody/stock-transfer ops
      if (skipFinancialAndManualOps && isAutoDeltaPushBlocked(item, userRole)) {
        if (item.status !== 'synced') blockedSkippedCount += 1;
        return false;
      }
      if (item.status === 'synced' || item.status === 'needs_review') {
        return false;
      }
      if (item.status === 'failed') {
        if (forceRetryFailed) return true;
        return !item.nextRetryAt || nowMs >= item.nextRetryAt;
      }
      return item.status === 'local' || item.status === 'pending' || item.status === 'syncing';
    })
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.operationId).localeCompare(String(b.operationId)));

  const storedIdMapObj = (await localDb.getMeta<Record<string, string>>(`local_id_map:${userId}`)) || {};
  const localIdMap = new Map<string, string>(Object.entries(storedIdMapObj));
  const blockedLocalIds = new Set<string>();

  let pushedCount = 0;
  let syncedCount = 0;
  let serverReachable = true;
  let authRevoked = false;
  let revokeReason: string | undefined;
  let lastErrorMsg: string | undefined;
  const collectedConflicts: SyncConflictRecord[] = [];
  const queueMutations = new Map<string, Partial<SyncQueueItem>>();

  for (let idx = 0; idx < technicalDueOps.length; idx += 1) {
    const op = technicalDueOps[idx];
    const refs = extractOpLocalReferences(op);
    if (refs.some((refId) => blockedLocalIds.has(refId))) {
      queueMutations.set(op.operationId, {
        lastError: tr(
          'تعتمد هذه العملية على سجل محلي لم تكتمل مزامنته بعد',
          'Depends on an earlier local record whose sync has not completed yet'
        ),
        updatedAt: new Date().toISOString(),
      });
      if (op.localId && op.localId.startsWith('LOC-')) {
        blockedLocalIds.add(op.localId);
      }
      continue;
    }

    onProgress?.({
      percent: Math.round(((idx + 0.5) / Math.max(1, technicalDueOps.length)) * 80),
      stage: tr(
        `جاري مزامنة العمليات المعلقة (${idx + 1} / ${technicalDueOps.length})...`,
        `Syncing queued operations (${idx + 1} / ${technicalDueOps.length})...`
      ),
      completed: idx,
      total: technicalDueOps.length,
    });

    const resolvedOp = applyLocalIdMapToOp(op, localIdMap);
    try {
      const pushRes = await apiRequest<{
        ok: boolean;
        results: Array<{
          operationId: string;
          status: 'synced' | 'failed' | 'needs_review';
          deduplicated?: boolean;
          code?: string;
          error?: string;
          result?: any;
          conflict?: SyncConflictRecord;
          conflictId?: string;
        }>;
      }>('/api/sync/push', {
        method: 'POST',
        body: { operations: [resolvedOp], syncChannel },
        idempotencyKey: resolvedOp.operationId,
      });

      pushedCount += 1;
      const r = Array.isArray(pushRes?.results) ? pushRes.results[0] : null;
      const nowIso = new Date().toISOString();

      if (r && r.status === 'synced') {
        syncedCount += 1;
        const createdId = extractCreatedServerId(r.result);
        if (createdId) {
          if (op.localId && op.localId.startsWith('LOC-')) {
            localIdMap.set(op.localId, createdId);
          }
          if (op.entityId && op.entityId.startsWith('LOC-')) {
            localIdMap.set(op.entityId, createdId);
          }
        }
        queueMutations.set(op.operationId, {
          status: 'synced',
          holdForDispatchBatch: false,
          lastError: undefined,
          lastErrorCode: undefined,
          nextRetryAt: undefined,
          updatedAt: nowIso,
        });
      } else if (r && r.status === 'needs_review') {
        if (op.localId && op.localId.startsWith('LOC-')) {
          blockedLocalIds.add(op.localId);
        }
        if (r.conflict) collectedConflicts.push(r.conflict);
        queueMutations.set(op.operationId, {
          status: 'needs_review',
          attempts: (op.attempts || 0) + 1,
          lastError: r.error || r.conflict?.conflictReason || tr('تعارض يحتاج مراجعة', 'Conflict needs review'),
          conflictId: r.conflictId || r.conflict?.id || op.conflictId,
          nextRetryAt: undefined,
          updatedAt: nowIso,
        });
      } else if (
        r &&
        (r.code === 'AUTO_TECHNICAL_SYNC_BLOCKED' ||
          r.code === 'MANUAL_DISPATCH_REQUIRED' ||
          r.code === 'MANUAL_DISPATCH_BATCH_BOUND')
      ) {
        // Server defensive guard: keep locally without deleting or marking synced (do not spin auto-retry)
        if (op.localId && op.localId.startsWith('LOC-')) {
          blockedLocalIds.add(op.localId);
        }
        blockedSkippedCount += 1;
        const preservedStatus =
          op.status === 'failed' ? 'failed' : op.status === 'local' ? 'local' : 'pending';
        queueMutations.set(op.operationId, {
          status: preservedStatus,
          holdForDispatchBatch: true,
          dispatchStage: op.dispatchStage || 'محفوظة محليًا',
          lastError: r.error || tr('تتطلب هذه العملية إرسالاً يدوياً من شاشة الإرسال والاستلام', 'Requires manual Send & Receive'),
          lastErrorCode: r.code,
          nextRetryAt: undefined,
          updatedAt: nowIso,
        });
      } else {
        if (op.localId && op.localId.startsWith('LOC-')) {
          blockedLocalIds.add(op.localId);
        }
        const attempts = (op.attempts || 0) + 1;
        const backoffIdx = Math.min(TECHNICAL_RETRY_BACKOFF_MS.length - 1, Math.max(0, attempts - 1));
        const errMsg = r?.error || tr('تعذر مزامنة العملية على الخادم', 'Could not sync operation on server');
        lastErrorMsg = errMsg;
        queueMutations.set(op.operationId, {
          status: 'failed',
          attempts,
          lastError: errMsg,
          lastErrorCode: r?.code || undefined,
          nextRetryAt: Date.now() + TECHNICAL_RETRY_BACKOFF_MS[backoffIdx],
          updatedAt: nowIso,
        });
      }
    } catch (err: any) {
      if (isAuthRevokedError(err)) {
        authRevoked = true;
        revokeReason = err?.message;
        break;
      }
      if (isUnreachableError(err)) {
        serverReachable = false;
        lastErrorMsg = err?.message
          ? tr(err.message)
          : tr('انقطع الاتصال بالسيرفر — بقيت العمليات محفوظة محلياً', 'Server unreachable — operations kept locally');
        break;
      }
      if (op.localId && op.localId.startsWith('LOC-')) {
        blockedLocalIds.add(op.localId);
      }
      const attempts = (op.attempts || 0) + 1;
      const backoffIdx = Math.min(TECHNICAL_RETRY_BACKOFF_MS.length - 1, Math.max(0, attempts - 1));
      const errMsg = err?.message ? tr(err.message) : tr('تعذر تنفيذ العملية مؤقتاً', 'Temporary sync failure');
      lastErrorMsg = errMsg;
      queueMutations.set(op.operationId, {
        status: 'failed',
        attempts,
        lastError: errMsg,
        lastErrorCode: err?.code ? String(err.code) : undefined,
        nextRetryAt: Date.now() + TECHNICAL_RETRY_BACKOFF_MS[backoffIdx],
        updatedAt: new Date().toISOString(),
      });
    }
  }

  if (localIdMap.size > 0) {
    const compactMap = Object.fromEntries(Array.from(localIdMap.entries()).slice(-500));
    await localDb.setMeta(`local_id_map:${userId}`, compactMap).catch(() => {});
  }

  if (queueMutations.size > 0) {
    const latestQueue = await localDb.listSyncQueue(userId);
    const updatedQueue = latestQueue.map((item) => {
      const patch = queueMutations.get(item.operationId);
      return patch ? { ...item, ...patch } : item;
    });
    await localDb.saveSyncQueue(userId, updatedQueue);
  }

  if (collectedConflicts.length > 0) {
    const existingConflicts = await localDb.listConflicts(userId);
    const merged = [...collectedConflicts];
    for (const oldCf of existingConflicts) {
      if (!merged.some((c) => c.id === oldCf.id)) merged.push(oldCf);
    }
    await localDb.saveConflicts(userId, merged);
  }

  let pullData: any = undefined;
  if (!authRevoked && serverReachable && pullDelta) {
    try {
      onProgress?.({ percent: 88, stage: tr('جاري سحب التحديثات التزايدية...', 'Pulling incremental updates...') });
      const since = !forceFullPull && hasBaselineSnapshot
        ? await localDb.getMeta<string>(`last_delta_sync_at:${userId}`)
        : null;
      const pullParams = new URLSearchParams();
      if (since) pullParams.set('since', since);
      if (!forceFullPull && Number.isFinite(Number(marketingVersion)) && Number(marketingVersion) > 0) {
        pullParams.set('marketingVersion', String(Number(marketingVersion)));
      }
      const qs = pullParams.toString();
      const pullUrl = qs ? `/api/sync/pull?${qs}` : '/api/sync/pull';
      pullData = await apiRequest<any>(pullUrl);
    } catch (err: any) {
      if (isAuthRevokedError(err)) {
        authRevoked = true;
        revokeReason = err?.message;
      } else if (isUnreachableError(err)) {
        serverReachable = false;
        if (!lastErrorMsg) {
          lastErrorMsg = err?.message
            ? tr(err.message)
            : tr('انقطع الاتصال بالسيرفر — بقيت العمليات محفوظة محلياً', 'Server unreachable — operations kept locally');
        }
      } else if (!lastErrorMsg) {
        lastErrorMsg = err?.message
          ? tr(err.message)
          : tr('تعذر سحب التحديثات — بقيت العمليات المحلية محفوظة', 'Could not pull updates — local operations preserved');
      }
    }
  }

  const finalQueue = await localDb.listSyncQueue(userId);
  const finalConflicts = await localDb.listConflicts(userId);
  const failedCount = finalQueue.filter((q) => q.status === 'failed').length;
  const conflictCount = Math.max(
    finalQueue.filter((q) => q.status === 'needs_review').length,
    finalConflicts.filter((c) => c.status === 'needs_review').length
  );
  const pendingRemainingCount = finalQueue.filter((q) => q.status !== 'synced').length;

  onProgress?.({ percent: 100, stage: tr('اكتملت المزامنة', 'Sync complete') });

  return {
    ok: !authRevoked && serverReachable && failedCount === 0 && conflictCount === 0,
    serverReachable,
    authRevoked,
    revokeReason,
    pushedCount,
    syncedCount,
    failedCount,
    conflictCount,
    blockedSkippedCount,
    pendingRemainingCount,
    pullData,
    error: lastErrorMsg,
  };
}

export function sendDispatchBatchToServer(params: Parameters<typeof sendDispatchBatchToServerUnlocked>[0]): Promise<Awaited<ReturnType<typeof sendDispatchBatchToServerUnlocked>>> {
  const key = String(params.userId);
  return withAccountSyncLock(key, () => sendDispatchBatchToServerUnlocked(params));
}

export function runTechnicalOutboxSync(params: {
  userId: string;
  userRole?: string;
  forceRetryFailed?: boolean;
  pullDelta?: boolean;
  forceFullPull?: boolean;
  marketingVersion?: number;
  hasBaselineSnapshot?: boolean;
  skipFinancialAndManualOps?: boolean;
  pullOnly?: boolean;
  syncChannel?: 'technical_delta' | 'retry_technical';
  onProgress?: (progress: SyncProgressUpdate) => void;
}): Promise<TechnicalOutboxSyncOutcome> {
  const key = String(params.userId);
  const existing = technicalSyncJobs.get(key);
  if (existing) return existing;

  // Technical outbox and commercial sync both write the same local queue.
  // Serialize them through the shared account mutex, while retaining a
  // type-safe promise for callers of this technical channel.
  const job = withAccountSyncLock(key, () => executeTechnicalOutboxSync(params)).finally(() => {
    if (technicalSyncJobs.get(key) === job) {
      technicalSyncJobs.delete(key);
    }
  });
  technicalSyncJobs.set(key, job);
  return job;
}


