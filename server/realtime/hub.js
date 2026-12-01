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

const CUSTOMER_ALLOWED_ENTITIES = new Set(['products', 'storefront', 'orders']);
const REP_ALLOWED_ENTITIES = new Set([
  'products',
  'storefront',
  'orders',
  'customers',
  'invoices',
  'inventory',
  'sync',
  'mobile',
  'maps',
]);

function isSensitiveOrAdminEvent(entity, cleanPath) {
  if (
    entity === 'admin' ||
    entity === 'personal-accounts' ||
    entity === 'stock-counts' ||
    entity === 'stock-transfers' ||
    entity === 'reports' ||
    entity === 'database' ||
    entity === 'db' ||
    entity === 'pairing'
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

export function shouldDeliverRealtimeEvent(client, event = {}) {
  const role = String(client?.role || '').trim();
  const entity = String(event?.entity || 'system').trim().toLowerCase();
  const cleanPath = String(event?.path || '').split('?')[0].toLowerCase();

  if (role === 'customer') {
    if (isSensitiveOrAdminEvent(entity, cleanPath)) return false;
    if (!CUSTOMER_ALLOWED_ENTITIES.has(entity)) return false;
    if (entity === 'orders' && event.targetUserId && event.targetUserId !== client.userId) {
      return false;
    }
    return true;
  }

  if (role === 'representative') {
    if (isSensitiveOrAdminEvent(entity, cleanPath)) return false;
    if (!REP_ALLOWED_ENTITIES.has(entity)) return false;
    return true;
  }

  // Staff / admin / accountant / viewer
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

  if (role === 'representative') {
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
  const limitKey = `${userId}::${deviceId || 'default'}`;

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
    deviceId,
    limitKey,
    customerId: String(authCtx?.customerProfile?.id || ''),
    repId: String(authCtx?.representativeProfile?.id || ''),
    createdAt: Date.now(),
    closed: false,
    keepAliveTimer: null,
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

  const keepAliveTimer = setInterval(() => {
    if (client.closed) return;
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
    timestamp: new Date().toISOString(),
  };

  for (const client of Array.from(subscribers)) {
    if (client.closed) {
      subscribers.delete(client);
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
