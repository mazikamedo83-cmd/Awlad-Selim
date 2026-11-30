// ==============================================================================
// In-Memory Server-Sent Events (SSE) Hub for <1s Multi-Device Live Sync
// ==============================================================================

const subscribers = new Set();

function formatSseMessage(eventName, payload) {
  return `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
}

export function registerRealtimeClient(req, res, authCtx) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const client = {
    id: `${authCtx.user?.id || 'anon'}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    userId: authCtx.user?.id || '',
    role: authCtx.user?.role || '',
    deviceId: authCtx.deviceId || '',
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
    subscribers.delete(client);
    return;
  }

  const keepAliveTimer = setInterval(() => {
    try {
      res.write(`: ping ${Date.now()}\n\n`);
    } catch {
      clearInterval(keepAliveTimer);
      subscribers.delete(client);
    }
  }, 25000);
  if (typeof keepAliveTimer.unref === 'function') {
    keepAliveTimer.unref();
  }

  req.on('close', () => {
    clearInterval(keepAliveTimer);
    subscribers.delete(client);
  });
}

export function broadcastRealtimeEvent(event = {}) {
  if (subscribers.size === 0) return;
  const payload = {
    type: event.type || 'data_changed',
    entity: event.entity || 'system',
    method: event.method || 'POST',
    path: event.path || '',
    originDeviceId: event.originDeviceId || '',
    actorUserId: event.actorUserId || '',
    timestamp: new Date().toISOString(),
  };
  const msg = formatSseMessage('data_changed', payload);
  for (const client of Array.from(subscribers)) {
    try {
      client.res.write(msg);
    } catch {
      subscribers.delete(client);
    }
  }
}

export function getRealtimeSubscriberCount() {
  return subscribers.size;
}
