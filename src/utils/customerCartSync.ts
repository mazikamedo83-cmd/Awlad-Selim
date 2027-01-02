import type { ServerCustomerCart, ServerCustomerCartItem } from '../services/api';

export const PENDING_CART_OPS_STORAGE_KEY = 'tejarty_pending_cart_ops_v1';
export const LEGACY_PENDING_CART_CLEAR_KEY = 'tejarty_pending_cart_clear_v1';

export type PendingCartOp =
  | {
      kind: 'clear';
      customerId: string;
      mutationId: string;
      baseRevision: number;
      createdAt: string;
      attempts: number;
      lastError?: string;
    }
  | {
      kind: 'save';
      customerId: string;
      mutationId: string;
      baseRevision: number;
      items: ServerCustomerCartItem[];
      notes: string;
      createdAt: string;
      attempts: number;
      lastError?: string;
    };

export interface CartStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getDefaultStorage(): CartStorageLike | null {
  // Operational cart queues must use the SQLite outbox in localDb. This
  // legacy adapter remains injectable only for isolated migration tests;
  // browser storage is never an operational fallback.
  return null;
}

export function generateCartMutationId(prefix = 'cart'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`.slice(0, 120);
}

function readOpsMap(storage: CartStorageLike | null): Record<string, PendingCartOp> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(PENDING_CART_OPS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, PendingCartOp>;
  } catch {
    return {};
  }
}

function writeOpsMap(storage: CartStorageLike | null, map: Record<string, PendingCartOp>): void {
  if (!storage) {
    throw new Error('Customer cart operations require the SQLite outbox; browser storage fallback is disabled.');
  }
  try {
    if (Object.keys(map).length === 0) {
      storage.removeItem(PENDING_CART_OPS_STORAGE_KEY);
    } else {
      storage.setItem(PENDING_CART_OPS_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // storage quota or restricted context
  }
}

/**
 * Migrate any legacy single-customer pending clear flag into the strict per-customer queue.
 */
export function migrateLegacyPendingCartClear(
  customerId: string,
  storage: CartStorageLike | null = getDefaultStorage()
): PendingCartOp | null {
  if (!storage || !customerId) return null;
  try {
    const legacyRaw = storage.getItem(LEGACY_PENDING_CART_CLEAR_KEY);
    if (!legacyRaw) return null;
    const legacy = JSON.parse(legacyRaw);
    const legacyCustId = String(legacy?.customerId || '').trim();
    if (!legacyCustId || legacyCustId !== customerId) {
      return null;
    }
    const existing = getPendingCartOp(customerId, storage);
    if (existing?.kind === 'clear') {
      storage.removeItem(LEGACY_PENDING_CART_CLEAR_KEY);
      return existing;
    }
    const migrated = enqueuePendingCartClear(
      customerId,
      Number(legacy?.baseRevision) || 0,
      legacy?.mutationId ? String(legacy.mutationId) : undefined,
      storage
    );
    storage.removeItem(LEGACY_PENDING_CART_CLEAR_KEY);
    return migrated;
  } catch {
    return null;
  }
}

export function getPendingCartOp(
  customerId: string,
  storage: CartStorageLike | null = getDefaultStorage()
): PendingCartOp | null {
  const cid = String(customerId || '').trim();
  if (!cid) return null;
  const map = readOpsMap(storage);
  const op = map[cid];
  if (!op || op.customerId !== cid) return null;
  return op;
}

export function enqueuePendingCartClear(
  customerId: string,
  baseRevision: number,
  mutationId?: string,
  storage: CartStorageLike | null = getDefaultStorage()
): PendingCartOp {
  const cid = String(customerId || '').trim();
  const op: PendingCartOp = {
    kind: 'clear',
    customerId: cid,
    mutationId: mutationId || generateCartMutationId('clear'),
    baseRevision: Math.max(0, Math.floor(Number(baseRevision) || 0)),
    createdAt: new Date().toISOString(),
    attempts: 0,
  };
  const map = readOpsMap(storage);
  // A pending clear strictly supersedes any older pending save for the SAME customer only
  map[cid] = op;
  writeOpsMap(storage, map);
  return op;
}

export function enqueuePendingCartSave(
  customerId: string,
  params: {
    items: ServerCustomerCartItem[];
    notes: string;
    baseRevision: number;
    mutationId?: string;
  },
  storage: CartStorageLike | null = getDefaultStorage()
): PendingCartOp {
  const cid = String(customerId || '').trim();
  const op: PendingCartOp = {
    kind: 'save',
    customerId: cid,
    mutationId: params.mutationId || generateCartMutationId('save'),
    baseRevision: Math.max(0, Math.floor(Number(params.baseRevision) || 0)),
    items: Array.isArray(params.items) ? params.items : [],
    notes: String(params.notes || ''),
    createdAt: new Date().toISOString(),
    attempts: 0,
  };
  const map = readOpsMap(storage);
  map[cid] = op;
  writeOpsMap(storage, map);
  return op;
}

export function recordPendingCartOpFailure(
  customerId: string,
  mutationId: string,
  errorMessage: string,
  storage: CartStorageLike | null = getDefaultStorage()
): PendingCartOp | null {
  const cid = String(customerId || '').trim();
  if (!cid) return null;
  const map = readOpsMap(storage);
  const current = map[cid];
  if (!current || current.mutationId !== mutationId) return current || null;
  const updated: PendingCartOp = {
    ...current,
    attempts: (current.attempts || 0) + 1,
    lastError: String(errorMessage || '').slice(0, 300),
  };
  map[cid] = updated;
  writeOpsMap(storage, map);
  return updated;
}

export function clearPendingCartOp(
  customerId: string,
  mutationId?: string,
  storage: CartStorageLike | null = getDefaultStorage()
): void {
  const cid = String(customerId || '').trim();
  if (!cid) return;
  const map = readOpsMap(storage);
  const current = map[cid];
  if (!current) return;
  if (mutationId && current.mutationId !== mutationId) return;
  delete map[cid];
  writeOpsMap(storage, map);
}

export interface ExecutePendingOpDeps {
  saveCart: (payload: {
    items: ServerCustomerCartItem[];
    notes: string;
    baseRevision: number;
    mutationId: string;
  }) => Promise<{ ok: boolean; cart: ServerCustomerCart }>;
  clearCart: (payload: {
    mutationId: string;
  }) => Promise<{ ok: boolean; cart: ServerCustomerCart }>;
  fetchCart: () => Promise<{ ok: boolean; cart: ServerCustomerCart }>;
  storage?: CartStorageLike | null;
}

export type FlushCartOpResult =
  | { status: 'noop' }
  | { status: 'cleared'; cart: ServerCustomerCart }
  | { status: 'saved'; cart: ServerCustomerCart }
  | { status: 'conflict_synced'; cart: ServerCustomerCart; error: string }
  | { status: 'failed'; op: PendingCartOp; error: string; requiresAuth?: boolean };

/**
 * Executes any queued pending cart operation (clear or save) for a single customer.
 * Never removes the pending op until the server confirms success (or a newer server
 * version supersedes a stale save via 409 STALE_CART_VERSION).
 */
export async function executePendingCartOp(
  customerId: string,
  deps: ExecutePendingOpDeps
): Promise<FlushCartOpResult> {
  const storage = deps.storage !== undefined ? deps.storage : getDefaultStorage();
  const cid = String(customerId || '').trim();
  if (!cid) return { status: 'noop' };

  const op = getPendingCartOp(cid, storage) || migrateLegacyPendingCartClear(cid, storage);
  if (!op) return { status: 'noop' };

  if (op.kind === 'clear') {
    try {
      const res = await deps.clearCart({ mutationId: op.mutationId });
      clearPendingCartOp(cid, op.mutationId, storage);
      return { status: 'cleared', cart: res.cart };
    } catch (err: any) {
      const msg = String(err?.message || 'تعذر مسح السلة على الخادم حالياً');
      const updated = recordPendingCartOpFailure(cid, op.mutationId, msg, storage) || op;
      const status = Number(err?.status || 0);
      return {
        status: 'failed',
        op: updated,
        error: msg,
        requiresAuth: status === 401,
      };
    }
  }

  // kind === 'save'
  try {
    const res = await deps.saveCart({
      items: op.items,
      notes: op.notes,
      baseRevision: op.baseRevision,
      mutationId: op.mutationId,
    });
    clearPendingCartOp(cid, op.mutationId, storage);
    return { status: 'saved', cart: res.cart };
  } catch (err: any) {
    const httpStatus = Number(err?.status || 0);
    const code = String(err?.code || '');
    if (httpStatus === 409 && code === 'STALE_CART_VERSION') {
      // Never resurrect a cleared/newer server cart with a stale save.
      let serverCart: ServerCustomerCart | null = err?.details?.currentCart || null;
      if (!serverCart) {
        try {
          const fresh = await deps.fetchCart();
          serverCart = fresh.cart;
        } catch {
          serverCart = null;
        }
      }
      if (serverCart) {
        clearPendingCartOp(cid, op.mutationId, storage);
        return {
          status: 'conflict_synced',
          cart: serverCart,
          error: String(err?.message || 'تم تحديث السلة من نسخة أحدث على الخادم.'),
        };
      }
    }
    const msg = String(err?.message || 'تعذر حفظ السلة على الخادم حالياً');
    const updated = recordPendingCartOpFailure(cid, op.mutationId, msg, storage) || op;
    return {
      status: 'failed',
      op: updated,
      error: msg,
      requiresAuth: httpStatus === 401,
    };
  }
}

export function shouldHydrateFromServerCart(params: {
  pendingOp: PendingCartOp | null;
  serverCart: ServerCustomerCart;
}): 'execute_pending_clear' | 'execute_pending_save' | 'apply_server' {
  if (params.pendingOp?.kind === 'clear') return 'execute_pending_clear';
  if (params.pendingOp?.kind === 'save') {
    if (params.serverCart.revision > params.pendingOp.baseRevision) {
      // Server already moved ahead (e.g. cleared/tombstoned or updated from another tab)
      return 'apply_server';
    }
    return 'execute_pending_save';
  }
  return 'apply_server';
}
