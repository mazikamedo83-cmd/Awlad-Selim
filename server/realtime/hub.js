// ==============================================================================
// In-Memory Server-Sent Events (SSE) Hub for <1s Multi-Device Live Sync
// Hardened with per-user/device connection caps, RBAC filtering, redaction,
// and immediate session/device revocation teardown.
// ==============================================================================

const MAX_CONCURRENT_CONNECTIONS_PER_DEVICE = 5;
const subscribers = new Set();

function formatSseMessage(eventName, payload) {
  return `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function closeSubscriber(client, reason = 'closed') {
  if (!client || client.closed) return;
  client.closed = true;
  if (client.keepAliveTimer) {
    clearInterval(client.keepAliveTimer);
    client.keepAliveTimer = null;
  }
  if (client.expiryTimer) {
    clearTimeout(client.expiryTimer);
    client.expiryTimer = null;
  }
  subscribers.delete(client);
  try {
    if (client.res && !client.res.writableEnded) {
      if (reason && reason !== 'client_close') {
        try {
          client.res.write(
            formatSseMessage('disconnected', {
              reason,
              timestamp: new Date().toISOString(),
            })
          );
        } catch {
          // ignore write error on closing socket
        }
      }
      client.res.end();
    }
  } catch {
    // ignore socket end errors
  }
}

const CUSTOMER_ALLOWED_ENTITIES = new Set(['products', 'storefront', 'marketing', 'orders', 'notifications', 'account_status', 'min_order_settings']);
const REP_ALLOWED_ENTITIES = new Set([
  'products',
  'storefront',
  'marketing',
  'orders',
  'customers',
  'invoices',
  'inventory',
  'sync',
  'mobile',
  'maps',
  'notifications',
]);

function isSensitiveOrAdminEvent(entity, cleanPath) {
  if (
    entity === 'admin' ||
    entity === 'users' ||
    entity === 'settings' ||
    entity === 'cashboxes' ||
    entity === 'expenses' ||
    entity === 'cheques' ||
    entity === 'employees' ||
    entity === 'salaries' ||
    entity === 'suppliers' ||
    entity === 'personal-accounts' ||
    entity === 'stock-counts' ||
    entity === 'stock-transfers' ||
    entity === 'reports' ||
    entity === 'database' ||
    entity === 'db' ||
    entity === 'pairing' ||
    entity === 'devices'
  ) {
    return true;
  }
  if (
    cleanPath.startsWith('/api/admin') ||
    cleanPath.startsWith('/api/personal-accounts') ||
    cleanPath.startsWith('/api/stock-counts') ||
    cleanPath.startsWith('/api/stock-transfers') ||
    cleanPath.startsWith('/api/reports') ||
    cleanPath.startsWith('/api/database') ||
    cleanPath.startsWith('/api/db') ||
    cleanPath.startsWith('/api/pairing') ||
    cleanPath.startsWith('/api/devices') ||
    cleanPath.startsWith('/api/invoices/purchases')
  ) {
    return true;
  }
  return false;
}

function isClientTokenExpired(client) {
  return Boolean(client && client.tokenExpMs > 0 && Date.now() >= client.tokenExpMs);
}

export function shouldDeliverRealtimeEvent(client, event = {}) {
  if (!client || client.closed || isClientTokenExpired(client)) {
    return false;
  }
  const role = String(client?.role || '').trim();
  const entity = String(event?.entity || 'system').trim().toLowerCase();
  const cleanPath = String(event?.path || '').split('?')[0].toLowerCase();
  const perms = client?.permissions && typeof client.permissions === 'object' ? client.permissions : {};

  if (role === 'customer') {
    if (isSensitiveOrAdminEvent(entity, cleanPath)) return false;
    if (!CUSTOMER_ALLOWED_ENTITIES.has(entity)) return false;
    if (entity === 'orders' || entity === 'notifications' || entity === 'account_status') {
      const targetUserId = String(event.targetUserId || '').trim();
      const targetCustomerId = String(event.targetCustomerId || '').trim();
      if (!targetUserId && !targetCustomerId) {
        return false;
      }
      const matchesUser = Boolean(targetUserId && client.userId && targetUserId === client.userId);
      const matchesCustomer = Boolean(targetCustomerId && client.customerId && targetCustomerId === client.customerId);
      if (!matchesUser && !matchesCustomer) {
        return false;
      }
    }
    if (entity === 'min_order_settings') {
      const targetCustomerId = String(event.targetCustomerId || '').trim();
      if (targetCustomerId && (!client.customerId || targetCustomerId !== client.customerId)) {
        return false;
      }
    }
    return true;
  }

  if (role === 'representative') {
    if (isSensitiveOrAdminEvent(entity, cleanPath)) return false;
    if (!REP_ALLOWED_ENTITIES.has(entity)) return false;
    if (entity === 'notifications') {
      const targetUserId = String(event.targetUserId || '').trim();
      if (!targetUserId || targetUserId !== client.userId) return false;
    }
    return true;
  }

  if (role === 'admin') {
    return true;
  }

  // Non-admin staff (accountant, warehouse, sales, viewer, etc.): filter sensitive entities by permissions
  if (entity === 'database' || entity === 'db' || cleanPath.startsWith('/api/database') || cleanPath.startsWith('/api/db')) {
    return false;
  }
  if (entity === 'personal-accounts' || cleanPath.startsWith('/api/personal-accounts')) {
    return Boolean(perms.canViewPersonalAccounts || perms.canCreatePersonalTx || perms.canEditPersonalTx);
  }
  if (cleanPath.startsWith('/api/admin/users') || cleanPath.startsWith('/api/admin/roles')) {
    return Boolean(perms.canManageUsers);
  }
  if (
    entity === 'pairing' ||
    entity === 'devices' ||
    cleanPath.startsWith('/api/admin/settings') ||
    cleanPath.startsWith('/api/admin/pairing') ||
    cleanPath.startsWith('/api/pairing') ||
    cleanPath.startsWith('/api/devices')
  ) {
    return Boolean(perms.canManageSettings);
  }
  if (
    cleanPath.startsWith('/api/admin/cashboxes') ||
    cleanPath.startsWith('/api/admin/expenses') ||
    cleanPath.startsWith('/api/admin/cheques')
  ) {
    return Boolean(perms.canManageAccounts || perms.canManageCashboxes || perms.canManageExpenses);
  }
  if (cleanPath.startsWith('/api/admin') || entity === 'admin') {
    return Boolean(perms.canManageSettings || perms.canManageUsers || perms.canManageAccounts);
  }
  if (entity === 'reports' || cleanPath.startsWith('/api/reports')) {
    return Boolean(perms.canViewReports);
  }
  if (entity === 'stock-counts' || cleanPath.startsWith('/api/stock-counts')) {
    return Boolean(perms.canCreateStockCount || perms.canApproveStockCount);
  }
  if (entity === 'stock-transfers' || cleanPath.startsWith('/api/stock-transfers')) {
    return Boolean(perms.canCreateStockTransfer || perms.canApproveStockTransfer || perms.canExecuteStockTransfer);
  }
  if (cleanPath.startsWith('/api/invoices/purchases')) {
    return Boolean(perms.canManagePurchases || perms.canManageInventory);
  }

  return true;
}

export function buildScopedRealtimePayload(client, event = {}) {
  const role = String(client?.role || '').trim();
  const baseTimestamp = event.timestamp || new Date().toISOString();
  const entity = event.entity || 'system';

  if (role === 'customer') {
    return {
      type: event.type || 'data_changed',
      entity,
      timestamp: baseTimestamp,
    };
  }

  if (role === 'representative' || role !== 'admin') {
    return {
      type: event.type || 'data_changed',
      entity,
      method: event.method || 'POST',
      timestamp: baseTimestamp,
    };
  }

  return {
    type: event.type || 'data_changed',
    entity,
    method: event.method || 'POST',
    originDeviceId: event.originDeviceId || '',
    timestamp: baseTimestamp,
  };
}

export function registerRealtimeClient(req, res, authCtx) {
  const userId = String(authCtx?.user?.id || '');
  const role = String(authCtx?.user?.role || '');
  const deviceId = String(authCtx?.deviceId || '');
  const sessionId = String(authCtx?.sessionId || '');
  const tokenExpSec = Number(authCtx?.tokenExp || 0);
  const tokenExpMs = Number.isFinite(tokenExpSec) && tokenExpSec > 0 ? tokenExpSec * 1000 : 0;
  const limitKey = `${userId}::${deviceId || 'default'}`;

  if (tokenExpMs > 0 && Date.now() >= tokenExpMs) {
    res.status(401).json({ ok: false, code: 'TOKEN_EXPIRED', error: 'انتهت صلاحية الجلسة' });
    return;
  }

  // Enforce per-user/device concurrent SSE limit (evict oldest)
  const matching = Array.from(subscribers)
    .filter((c) => !c.closed && c.limitKey === limitKey)
    .sort((a, b) => a.createdAt - b.createdAt);
  while (matching.length >= MAX_CONCURRENT_CONNECTIONS_PER_DEVICE) {
    const oldest = matching.shift();
    if (oldest) {
      closeSubscriber(oldest, 'connection_limit_exceeded');
    }
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const client = {
    id: `${userId || 'anon'}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    sessionId,
    userId,
    role,
    permissions: authCtx?.user?.permissions && typeof authCtx.user.permissions === 'object' ? { ...authCtx.user.permissions } : {},
    deviceId,
    limitKey,
    customerId: String(authCtx?.customerProfile?.id || ''),
    repId: String(authCtx?.representativeProfile?.id || ''),
    tokenExpMs,
    createdAt: Date.now(),
    closed: false,
    keepAliveTimer: null,
    expiryTimer: null,
    res,
  };
  subscribers.add(client);

  try {
    res.write(
      formatSseMessage('connected', {
        ok: true,
        serverTime: new Date().toISOString(),
      })
    );
  } catch {
    closeSubscriber(client, 'write_failed');
    return;
  }

  if (tokenExpMs > 0) {
    const scheduleExpiryCheck = () => {
      if (client.closed) return;
      const remainingMs = client.tokenExpMs - Date.now();
      if (remainingMs <= 0) {
        closeSubscriber(client, 'session_expired');
        return;
      }
      const delay = Math.min(2147483647, remainingMs);
      const t = setTimeout(scheduleExpiryCheck, delay);
      if (typeof t.unref === 'function') t.unref();
      client.expiryTimer = t;
    };
    scheduleExpiryCheck();
  }

  const keepAliveTimer = setInterval(() => {
    if (client.closed) return;
    if (isClientTokenExpired(client)) {
      closeSubscriber(client, 'session_expired');
      return;
    }
    try {
      res.write(`: ping ${Date.now()}\n\n`);
    } catch {
      closeSubscriber(client, 'keepalive_failed');
    }
  }, 25000);
  if (typeof keepAliveTimer.unref === 'function') {
    keepAliveTimer.unref();
  }
  client.keepAliveTimer = keepAliveTimer;

  const onClose = () => closeSubscriber(client, 'client_close');
  req.on('close', onClose);
  res.on('close', onClose);
  res.on('error', onClose);
}

export function disconnectRealtimeClients({ sessionId = '', userId = '', deviceId = '', reason = 'session_revoked' } = {}) {
  const cleanSid = String(sessionId || '').trim();
  const cleanUid = String(userId || '').trim();
  const cleanDid = String(deviceId || '').trim();
  if (!cleanSid && !cleanUid && !cleanDid) return 0;

  let closedCount = 0;
  for (const client of Array.from(subscribers)) {
    const matchSid = cleanSid && client.sessionId === cleanSid;
    const matchUid = cleanUid && client.userId === cleanUid;
    const matchDid = cleanDid && client.deviceId === cleanDid;
    if (matchSid || matchUid || matchDid) {
      closeSubscriber(client, reason);
      closedCount += 1;
    }
  }
  return closedCount;
}

export function broadcastRealtimeEvent(event = {}) {
  if (subscribers.size === 0) return;
  const normalizedEvent = {
    type: event.type || 'data_changed',
    entity: event.entity || 'system',
    method: event.method || 'POST',
    path: event.path || '',
    originDeviceId: event.originDeviceId || '',
    actorUserId: event.actorUserId || '',
    targetUserId: event.targetUserId || '',
    targetCustomerId: event.targetCustomerId || '',
    timestamp: new Date().toISOString(),
  };

  for (const client of Array.from(subscribers)) {
    if (client.closed) {
      subscribers.delete(client);
      continue;
    }
    if (isClientTokenExpired(client)) {
      closeSubscriber(client, 'session_expired');
      continue;
    }
    if (!shouldDeliverRealtimeEvent(client, normalizedEvent)) {
      continue;
    }
    try {
      const scopedPayload = buildScopedRealtimePayload(client, normalizedEvent);
      client.res.write(formatSseMessage('data_changed', scopedPayload));
    } catch {
      closeSubscriber(client, 'broadcast_write_failed');
    }
  }
}

export function getRealtimeSubscriberCount() {
  return subscribers.size;
}

export function clearAllRealtimeClientsForTests() {
  for (const client of Array.from(subscribers)) {
    closeSubscriber(client, 'test_reset');
  }
}
