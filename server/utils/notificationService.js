import crypto from 'node:crypto';
import { getPool, withTransaction } from '../db/postgres.js';
import { readJsonDatabase, withJsonTransaction } from '../db/jsonLedger.js';
import { isPgMode } from '../db/stores/mode.js';
import { generateServerId } from './crypto.js';
import { AppError } from './errors.js';
import { broadcastRealtimeEvent } from '../realtime/hub.js';

function nowIso() {
  return new Date().toISOString();
}

function mapPgUserNotificationRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    recipientUserId: r.recipient_user_id || null,
    recipientCustomerId: r.recipient_customer_id || null,
    recipientRole: r.recipient_role || 'customer',
    type: r.type,
    severity: r.severity || 'info',
    title: r.title,
    body: r.body || '',
    message: r.body || '',
    entityType: r.entity_type || '',
    entityId: r.entity_id || '',
    relatedId: r.entity_id || '',
    actionRoute: r.action_route || '',
    dedupKey: r.dedup_key || null,
    metadata: r.metadata && typeof r.metadata === 'object' ? r.metadata : {},
    isRead: Boolean(r.is_read),
    readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
    pushStatus: r.push_status || 'pending',
    pushSentAt: r.push_sent_at ? new Date(r.push_sent_at).toISOString() : null,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : nowIso(),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : nowIso(),
  };
}

function mapPgPushDeviceRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    userId: r.user_id,
    role: r.role,
    deviceId: r.device_id,
    platform: r.platform,
    pushProvider: r.push_provider,
    pushTokenMasked: r.push_token ? `${String(r.push_token).slice(0, 6)}...${String(r.push_token).slice(-4)}` : '',
    deviceName: r.device_name || '',
    appVersion: r.app_version || '',
    isActive: Boolean(r.is_active),
    lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at).toISOString() : null,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
  };
}

/**
 * Attempt real FCM Push delivery using server-side environment config only.
 * Never fabricates delivery success: if FCM credentials are absent, records
 * `skipped_not_configured` transparently in notification_deliveries.
 */
async function sendPushToDevices(notification, targetDevices = []) {
  const deliveries = [];
  const fcmServerKey = String(process.env.FCM_SERVER_KEY || '').trim();
  const fcmEndpoint = String(process.env.FCM_LEGACY_ENDPOINT || 'https://fcm.googleapis.com/fcm/send').trim();
  const now = nowIso();

  if (!targetDevices || targetDevices.length === 0) {
    deliveries.push({
      id: generateServerId('NDLV'),
      notificationId: notification.id,
      recipientUserId: notification.recipientUserId || null,
      deviceId: '',
      channel: 'push_fcm',
      status: 'skipped_no_devices',
      errorMessage: 'No active registered push devices for recipient',
      createdAt: now,
    });
    return { overallStatus: 'skipped_no_devices', deliveries };
  }

  let anySent = false;
  let anyFailed = false;
  let anySkippedConfig = false;

  for (const dev of targetDevices) {
    const token = String(dev.push_token || dev.pushToken || '').trim();
    const deviceId = String(dev.device_id || dev.deviceId || '').trim();
    const userId = String(dev.user_id || dev.userId || '').trim() || null;

    if (!token) {
      deliveries.push({
        id: generateServerId('NDLV'),
        notificationId: notification.id,
        recipientUserId: userId,
        deviceId,
        channel: 'push_fcm',
        status: 'skipped_no_devices',
        errorMessage: 'Device has empty push token',
        createdAt: now,
      });
      continue;
    }

    if (!fcmServerKey) {
      anySkippedConfig = true;
      deliveries.push({
        id: generateServerId('NDLV'),
        notificationId: notification.id,
        recipientUserId: userId,
        deviceId,
        channel: 'push_fcm',
        status: 'skipped_not_configured',
        errorMessage: 'FCM_SERVER_KEY is not configured on server environment',
        createdAt: now,
      });
      continue;
    }

    try {
      const resp = await fetch(fcmEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `key=${fcmServerKey}`,
        },
        body: JSON.stringify({
          to: token,
          priority: 'high',
          notification: {
            title: notification.title,
            body: notification.body || '',
          },
          data: {
            notificationId: notification.id,
            type: notification.type,
            entityType: notification.entityType || '',
            entityId: notification.entityId || '',
            actionRoute: notification.actionRoute || '',
          },
        }),
      });
      if (resp.ok) {
        const resJson = await resp.json().catch(() => ({}));
        if (Number(resJson?.failure || 0) > 0 && Number(resJson?.success || 0) === 0) {
          anyFailed = true;
          deliveries.push({
            id: generateServerId('NDLV'),
            notificationId: notification.id,
            recipientUserId: userId,
            deviceId,
            channel: 'push_fcm',
            status: 'failed',
            errorMessage: String(resJson?.results?.[0]?.error || 'FCM rejected token'),
            createdAt: now,
          });
        } else {
          anySent = true;
          deliveries.push({
            id: generateServerId('NDLV'),
            notificationId: notification.id,
            recipientUserId: userId,
            deviceId,
            channel: 'push_fcm',
            status: 'sent',
            errorMessage: '',
            createdAt: now,
          });
        }
      } else {
        anyFailed = true;
        deliveries.push({
          id: generateServerId('NDLV'),
          notificationId: notification.id,
          recipientUserId: userId,
          deviceId,
          channel: 'push_fcm',
          status: 'failed',
          errorMessage: `HTTP ${resp.status}`,
          createdAt: now,
        });
      }
    } catch (err) {
      anyFailed = true;
      deliveries.push({
        id: generateServerId('NDLV'),
        notificationId: notification.id,
        recipientUserId: userId,
        deviceId,
        channel: 'push_fcm',
        status: 'failed',
        errorMessage: String(err?.message || 'Push network error').slice(0, 240),
        createdAt: now,
      });
    }
  }

  const overallStatus = anySent
    ? 'sent'
    : anyFailed
    ? 'failed'
    : anySkippedConfig
    ? 'skipped_not_configured'
    : 'skipped_no_devices';

  return { overallStatus, deliveries };
}

async function persistDeliveries(deliveries, notificationId, overallStatus) {
  if (!Array.isArray(deliveries) || deliveries.length === 0) return;
  const now = nowIso();
  if (await isPgMode()) {
    const pool = getPool();
    for (const d of deliveries) {
      await pool.query(
        `INSERT INTO notification_deliveries (id, notification_id, recipient_user_id, device_id, channel, status, error_message, created_at)
         VALUES ($1::varchar, $2::varchar, $3::varchar, $4::varchar, $5::varchar, $6::varchar, $7::text, $8::timestamptz)`,
        [d.id, d.notificationId, d.recipientUserId, d.deviceId || '', d.channel, d.status, d.errorMessage || '', d.createdAt || now]
      );
    }
    const sentAt = overallStatus === 'sent' ? now : null;
    await pool.query(
      `UPDATE user_notifications
       SET push_status = $1::varchar,
           push_sent_at = COALESCE($2::timestamptz, push_sent_at),
           updated_at = $3::timestamptz
       WHERE id = $4::varchar`,
      [overallStatus, sentAt, now, notificationId]
    );
    return;
  }

  await withJsonTransaction((db) => {
    if (!Array.isArray(db.notificationDeliveries)) db.notificationDeliveries = [];
    for (const d of deliveries) {
      db.notificationDeliveries.unshift(d);
    }
    const notif = (db.userNotifications || []).find((n) => n.id === notificationId);
    if (notif) {
      notif.pushStatus = overallStatus;
      if (overallStatus === 'sent') notif.pushSentAt = now;
      notif.updatedAt = now;
    }
  });
}

/**
 * Create a persistent notification in `admin_notifications` (when targeting admin)
 * and/or `user_notifications` (with strict dedup_key idempotency), broadcast via SSE,
 * and dispatch real Push delivery attempts logged in `notification_deliveries`.
 */
export async function emitCentralNotification({
  recipientRole = 'customer',
  recipientUserId = null,
  recipientCustomerId = null,
  type,
  severity = 'info',
  title,
  body = '',
  entityType = '',
  entityId = '',
  actionRoute = '',
  dedupKey = null,
  metadata = {},
  alsoAdminNotification = false,
} = {}) {
  const cleanTitle = String(title || '').trim();
  const cleanType = String(type || 'system').trim();
  if (!cleanTitle) return null;
  const cleanBody = String(body || '').trim();
  const safeDedup = dedupKey
    ? String(dedupKey).trim().slice(0, 180)
    : `${cleanType}::${recipientRole}::${recipientUserId || recipientCustomerId || 'all'}::${entityId || crypto.randomBytes(6).toString('hex')}`;
  const now = nowIso();
  const notifId = generateServerId('NTF');
  let createdNotif = null;
  let deduplicated = false;
  let targetDevices = [];

  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(
      `INSERT INTO user_notifications
         (id, recipient_user_id, recipient_customer_id, recipient_role, type, severity, title, body, entity_type, entity_id, action_route, dedup_key, metadata, is_read, push_status, created_at, updated_at)
       VALUES ($1::varchar, $2::varchar, $3::varchar, $4::varchar, $5::varchar, $6::varchar, $7::text, $8::text, $9::varchar, $10::varchar, $11::varchar, $12::varchar, $13::jsonb, FALSE, 'pending', $14::timestamptz, $14::timestamptz)
       ON CONFLICT (dedup_key) DO NOTHING
       RETURNING *`,
      [
        notifId,
        recipientUserId || null,
        recipientCustomerId || null,
        recipientRole,
        cleanType,
        severity,
        cleanTitle,
        cleanBody,
        entityType || '',
        entityId || '',
        actionRoute || '',
        safeDedup,
        JSON.stringify(metadata || {}),
        now,
      ]
    );
    if (!res.rows[0]) {
      const existing = await pool.query(`SELECT * FROM user_notifications WHERE dedup_key = $1::varchar LIMIT 1`, [safeDedup]);
      return { notification: mapPgUserNotificationRow(existing.rows[0]), deduplicated: true };
    }
    createdNotif = mapPgUserNotificationRow(res.rows[0]);

    if (alsoAdminNotification) {
      await pool.query(
        `INSERT INTO admin_notifications (id, type, title, message, entity_type, entity_id, dedup_key, metadata, is_read, created_at, updated_at)
         VALUES ($1::varchar, $2::varchar, $3::text, $4::text, $5::varchar, $6::varchar, $7::varchar, $8::jsonb, FALSE, $9::timestamptz, $9::timestamptz)
         ON CONFLICT DO NOTHING`,
        [
          generateServerId('ANF'),
          cleanType,
          cleanTitle,
          cleanBody,
          entityType || '',
          entityId || '',
          safeDedup.slice(0, 160),
          JSON.stringify(metadata || {}),
          now,
        ]
      ).catch(() => {});
    }

    if (recipientRole === 'admin') {
      const dRes = await pool.query(
        `SELECT * FROM push_devices WHERE is_active = TRUE AND role IN ('admin', 'manager')`
      );
      targetDevices = dRes.rows || [];
    } else if (recipientUserId) {
      const dRes = await pool.query(
        `SELECT * FROM push_devices WHERE is_active = TRUE AND user_id = $1`,
        [recipientUserId]
      );
      targetDevices = dRes.rows || [];
    }
  } else {
    const out = await withJsonTransaction((db) => {
      if (!Array.isArray(db.userNotifications)) db.userNotifications = [];
      const existing = db.userNotifications.find((n) => n.dedupKey === safeDedup);
      if (existing) {
        return { notif: { ...existing }, deduplicated: true, devices: [] };
      }
      const nObj = {
        id: notifId,
        recipientUserId: recipientUserId || null,
        recipientCustomerId: recipientCustomerId || null,
        recipientRole,
        type: cleanType,
        severity,
        title: cleanTitle,
        body: cleanBody,
        message: cleanBody,
        entityType: entityType || '',
        entityId: entityId || '',
        relatedId: entityId || '',
        actionRoute: actionRoute || '',
        dedupKey: safeDedup,
        metadata: metadata || {},
        isRead: false,
        readAt: null,
        pushStatus: 'pending',
        pushSentAt: null,
        createdAt: now,
        updatedAt: now,
      };
      db.userNotifications.unshift(nObj);

      if (alsoAdminNotification) {
        if (!Array.isArray(db.adminNotifications)) db.adminNotifications = [];
        const adminDedup = safeDedup.slice(0, 160);
        if (!db.adminNotifications.some((a) => a.dedupKey === adminDedup)) {
          db.adminNotifications.unshift({
            id: generateServerId('ANF'),
            type: cleanType,
            title: cleanTitle,
            message: cleanBody,
            entityType: entityType || '',
            entityId: entityId || '',
            dedupKey: adminDedup,
            metadata: metadata || {},
            isRead: false,
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      const allDevices = Array.isArray(db.pushDevices) ? db.pushDevices : [];
      const matchedDevices =
        recipientRole === 'admin'
          ? allDevices.filter((d) => d.isActive && (d.role === 'admin' || d.role === 'manager'))
          : recipientUserId
          ? allDevices.filter((d) => d.isActive && d.userId === recipientUserId)
          : [];

      return { notif: nObj, deduplicated: false, devices: matchedDevices };
    });

    createdNotif = out.notif;
    deduplicated = out.deduplicated;
    targetDevices = out.devices;
  }

  if (deduplicated) {
    return { notification: createdNotif, deduplicated: true };
  }

  // Broadcast live in-app SSE event strictly scoped to target user/customer (or admin)
  broadcastRealtimeEvent({
    type: 'notification_created',
    entity: 'notifications',
    method: 'POST',
    path: recipientRole === 'admin' ? '/api/admin/notifications' : '/api/notifications',
    targetUserId: recipientUserId || '',
    targetCustomerId: recipientCustomerId || '',
  });

  // Record SSE queue delivery log + attempt real Push delivery
  const sseDelivery = {
    id: generateServerId('NDLV'),
    notificationId: createdNotif.id,
    recipientUserId: recipientUserId || null,
    deviceId: '',
    channel: 'in_app_sse',
    status: 'skipped_not_configured',
    errorMessage: 'SSE transport is disabled; persistent in-app notifications remain available through API refresh',
    createdAt: nowIso(),
  };
  const pushResult = await sendPushToDevices(createdNotif, targetDevices);
  await persistDeliveries([sseDelivery, ...pushResult.deliveries], createdNotif.id, pushResult.overallStatus).catch(() => {});

  return {
    notification: { ...createdNotif, pushStatus: pushResult.overallStatus },
    deduplicated: false,
    pushStatus: pushResult.overallStatus,
  };
}

export async function listUserNotifications(authCtx, { unreadOnly = false, limit = 100 } = {}) {
  const user = authCtx?.user;
  if (!user) throw new AppError(401, 'يجب تسجيل الدخول أولاً', 'UNAUTHORIZED');
  const safeLimit = Math.max(1, Math.min(200, Number(limit || 100)));
  const isAdminStaff = user.role === 'admin' || user.role === 'manager' || user.role === 'accountant' || user.role === 'sales';
  const customerId = authCtx?.customerProfile?.id || '';

  if (await isPgMode()) {
    const pool = getPool();
    let where = '';
    let params = [];
    if (user.role === 'customer') {
      where = `WHERE (recipient_user_id = $1 ${customerId ? 'OR recipient_customer_id = $2' : ''})`;
      params = customerId ? [user.id, customerId] : [user.id];
    } else if (isAdminStaff) {
      where = `WHERE (recipient_role = 'admin' OR recipient_user_id = $1)`;
      params = [user.id];
    } else {
      where = `WHERE recipient_user_id = $1`;
      params = [user.id];
    }
    const readClause = unreadOnly ? ` AND is_read = FALSE` : '';
    const rowsRes = await pool.query(
      `SELECT * FROM user_notifications ${where}${readClause} ORDER BY created_at DESC LIMIT $${params.length + 1}`,
      [...params, safeLimit]
    );
    const cntRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM user_notifications ${where} AND is_read = FALSE`,
      params
    );
    return {
      notifications: rowsRes.rows.map(mapPgUserNotificationRow),
      unreadCount: Number(cntRes.rows[0]?.cnt || 0),
    };
  }

  const db = readJsonDatabase();
  const all = Array.isArray(db.userNotifications) ? db.userNotifications : [];
  const scoped = all.filter((n) => {
    if (user.role === 'customer') {
      return n.recipientUserId === user.id || (customerId && n.recipientCustomerId === customerId);
    }
    if (isAdminStaff) {
      return n.recipientRole === 'admin' || n.recipientUserId === user.id;
    }
    return n.recipientUserId === user.id;
  });
  scoped.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const filtered = unreadOnly ? scoped.filter((n) => !n.isRead) : scoped;
  return {
    notifications: filtered.slice(0, safeLimit),
    unreadCount: scoped.filter((n) => !n.isRead).length,
  };
}

export async function markUserNotificationRead(notificationId, authCtx) {
  const user = authCtx?.user;
  if (!user) throw new AppError(401, 'يجب تسجيل الدخول أولاً', 'UNAUTHORIZED');
  const cleanId = String(notificationId || '').trim();
  const customerId = authCtx?.customerProfile?.id || '';
  const isAdminStaff = user.role === 'admin' || user.role === 'manager' || user.role === 'accountant' || user.role === 'sales';
  const now = nowIso();

  if (await isPgMode()) {
    const pool = getPool();
    const cur = await pool.query(`SELECT * FROM user_notifications WHERE id = $1 LIMIT 1`, [cleanId]);
    const row = cur.rows[0];
    if (!row) throw new AppError(404, 'الإشعار غير موجود', 'NOTIFICATION_NOT_FOUND');
    const allowed =
      row.recipient_user_id === user.id ||
      (customerId && row.recipient_customer_id === customerId) ||
      (isAdminStaff && row.recipient_role === 'admin');
    if (!allowed) throw new AppError(403, 'لا تملك صلاحية تعديل هذا الإشعار', 'FORBIDDEN');
    const upd = await pool.query(
      `UPDATE user_notifications SET is_read = TRUE, read_at = COALESCE(read_at, $1::timestamptz), updated_at = $1::timestamptz WHERE id = $2 RETURNING *`,
      [now, cleanId]
    );
    return mapPgUserNotificationRow(upd.rows[0]);
  }

  return await withJsonTransaction((db) => {
    const item = (db.userNotifications || []).find((n) => n.id === cleanId);
    if (!item) throw new AppError(404, 'الإشعار غير موجود', 'NOTIFICATION_NOT_FOUND');
    const allowed =
      item.recipientUserId === user.id ||
      (customerId && item.recipientCustomerId === customerId) ||
      (isAdminStaff && item.recipientRole === 'admin');
    if (!allowed) throw new AppError(403, 'لا تملك صلاحية تعديل هذا الإشعار', 'FORBIDDEN');
    item.isRead = true;
    item.readAt = item.readAt || now;
    item.updatedAt = now;
    return { ...item };
  });
}

export async function markAllUserNotificationsRead(authCtx) {
  const user = authCtx?.user;
  if (!user) throw new AppError(401, 'يجب تسجيل الدخول أولاً', 'UNAUTHORIZED');
  const customerId = authCtx?.customerProfile?.id || '';
  const isAdminStaff = user.role === 'admin' || user.role === 'manager' || user.role === 'accountant' || user.role === 'sales';
  const now = nowIso();

  if (await isPgMode()) {
    const pool = getPool();
    if (user.role === 'customer') {
      if (customerId) {
        await pool.query(
          `UPDATE user_notifications SET is_read = TRUE, read_at = COALESCE(read_at, $1::timestamptz), updated_at = $1::timestamptz
           WHERE is_read = FALSE AND (recipient_user_id = $2 OR recipient_customer_id = $3)`,
          [now, user.id, customerId]
        );
      } else {
        await pool.query(
          `UPDATE user_notifications SET is_read = TRUE, read_at = COALESCE(read_at, $1::timestamptz), updated_at = $1::timestamptz
           WHERE is_read = FALSE AND recipient_user_id = $2`,
          [now, user.id]
        );
      }
    } else if (isAdminStaff) {
      await pool.query(
        `UPDATE user_notifications SET is_read = TRUE, read_at = COALESCE(read_at, $1::timestamptz), updated_at = $1::timestamptz
         WHERE is_read = FALSE AND (recipient_role = 'admin' OR recipient_user_id = $2)`,
        [now, user.id]
      );
    } else {
      await pool.query(
        `UPDATE user_notifications SET is_read = TRUE, read_at = COALESCE(read_at, $1::timestamptz), updated_at = $1::timestamptz
         WHERE is_read = FALSE AND recipient_user_id = $2`,
        [now, user.id]
      );
    }
    return { ok: true };
  }

  await withJsonTransaction((db) => {
    for (const n of db.userNotifications || []) {
      const match =
        user.role === 'customer'
          ? n.recipientUserId === user.id || (customerId && n.recipientCustomerId === customerId)
          : isAdminStaff
          ? n.recipientRole === 'admin' || n.recipientUserId === user.id
          : n.recipientUserId === user.id;
      if (match && !n.isRead) {
        n.isRead = true;
        n.readAt = n.readAt || now;
        n.updatedAt = now;
      }
    }
  });
  return { ok: true };
}

export async function registerPushDevice(payload = {}, actor = null) {
  if (!actor?.id) throw new AppError(401, 'يجب تسجيل الدخول لتسجيل الجهاز', 'UNAUTHORIZED');
  const deviceId = String(payload.deviceId || '').trim().slice(0, 128);
  const pushToken = String(payload.pushToken || '').trim();
  const platform = ['android', 'ios', 'web', 'windows'].includes(String(payload.platform || '').toLowerCase())
    ? String(payload.platform).toLowerCase()
    : 'web';
  const pushProvider = ['fcm', 'webpush', 'local'].includes(String(payload.pushProvider || '').toLowerCase())
    ? String(payload.pushProvider).toLowerCase()
    : 'fcm';
  const deviceName = String(payload.deviceName || '').trim().slice(0, 120);
  const appVersion = String(payload.appVersion || '').trim().slice(0, 40);

  if (!deviceId || !pushToken) {
    throw new AppError(400, 'معرف الجهاز ورمز الإشعارات (pushToken) مطلوبان', 'INVALID_PUSH_DEVICE');
  }
  const now = nowIso();
  const id = generateServerId('PDV');

  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(
      `INSERT INTO push_devices (id, user_id, role, device_id, platform, push_provider, push_token, device_name, app_version, is_active, last_seen_at, created_at, updated_at)
       VALUES ($1::varchar, $2::varchar, $3::varchar, $4::varchar, $5::varchar, $6::varchar, $7::text, $8::text, $9::varchar, TRUE, $10::timestamptz, $10::timestamptz, $10::timestamptz)
       ON CONFLICT (user_id, device_id, platform)
       DO UPDATE SET role = EXCLUDED.role, push_provider = EXCLUDED.push_provider, push_token = EXCLUDED.push_token, device_name = EXCLUDED.device_name, app_version = EXCLUDED.app_version, is_active = TRUE, last_seen_at = EXCLUDED.last_seen_at, updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [id, actor.id, actor.role, deviceId, platform, pushProvider, pushToken, deviceName, appVersion, now]
    );
    return mapPgPushDeviceRow(res.rows[0]);
  }

  return await withJsonTransaction((db) => {
    if (!Array.isArray(db.pushDevices)) db.pushDevices = [];
    const existing = db.pushDevices.find((d) => d.userId === actor.id && d.deviceId === deviceId && d.platform === platform);
    if (existing) {
      existing.role = actor.role;
      existing.pushProvider = pushProvider;
      existing.pushToken = pushToken;
      existing.deviceName = deviceName;
      existing.appVersion = appVersion;
      existing.isActive = true;
      existing.lastSeenAt = now;
      existing.updatedAt = now;
      return { ...existing, pushToken: undefined, pushTokenMasked: `${pushToken.slice(0, 6)}...${pushToken.slice(-4)}` };
    }
    const row = {
      id,
      userId: actor.id,
      role: actor.role,
      deviceId,
      platform,
      pushProvider,
      pushToken,
      deviceName,
      appVersion,
      isActive: true,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    };
    db.pushDevices.unshift(row);
    return { ...row, pushToken: undefined, pushTokenMasked: `${pushToken.slice(0, 6)}...${pushToken.slice(-4)}` };
  });
}

export async function deactivatePushDevice(deviceId, actor = null) {
  if (!actor?.id) throw new AppError(401, 'يجب تسجيل الدخول أولاً', 'UNAUTHORIZED');
  const cleanDid = String(deviceId || '').trim();
  const now = nowIso();
  if (await isPgMode()) {
    const pool = getPool();
    await pool.query(
      `UPDATE push_devices SET is_active = FALSE, updated_at = $1 WHERE user_id = $2 AND device_id = $3`,
      [now, actor.id, cleanDid]
    );
    return { ok: true };
  }
  await withJsonTransaction((db) => {
    for (const d of db.pushDevices || []) {
      if (d.userId === actor.id && d.deviceId === cleanDid) {
        d.isActive = false;
        d.updatedAt = now;
      }
    }
  });
  return { ok: true };
}

export async function listPushDevices(actor = null) {
  if (!actor?.id) throw new AppError(401, 'يجب تسجيل الدخول أولاً', 'UNAUTHORIZED');
  const isAdmin = actor.role === 'admin' || actor.role === 'manager';
  if (await isPgMode()) {
    const pool = getPool();
    const res = isAdmin
      ? await pool.query(`SELECT * FROM push_devices ORDER BY updated_at DESC LIMIT 200`)
      : await pool.query(`SELECT * FROM push_devices WHERE user_id = $1 ORDER BY updated_at DESC`, [actor.id]);
    return res.rows.map(mapPgPushDeviceRow);
  }
  const db = readJsonDatabase();
  const list = Array.isArray(db.pushDevices) ? db.pushDevices : [];
  return list
    .filter((d) => isAdmin || d.userId === actor.id)
    .map((d) => ({
      ...d,
      pushToken: undefined,
      pushTokenMasked: d.pushToken ? `${String(d.pushToken).slice(0, 6)}...${String(d.pushToken).slice(-4)}` : '',
    }));
}

export async function getNotificationDeliveries(notificationId, actor = null) {
  if (!actor || (actor.role !== 'admin' && actor.role !== 'manager')) {
    throw new AppError(403, 'صلاحية عرض سجل إرسال الإشعارات مقتصرة على الإدارة', 'FORBIDDEN');
  }
  const cleanId = String(notificationId || '').trim();
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(
      `SELECT * FROM notification_deliveries WHERE notification_id = $1 ORDER BY created_at DESC`,
      [cleanId]
    );
    return res.rows.map((r) => ({
      id: r.id,
      notificationId: r.notification_id,
      recipientUserId: r.recipient_user_id,
      deviceId: r.device_id,
      channel: r.channel,
      status: r.status,
      errorMessage: r.error_message || '',
      createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
    }));
  }
  const db = readJsonDatabase();
  return (db.notificationDeliveries || []).filter((d) => d.notificationId === cleanId);
}

export async function recordCustomerActivationLog({
  customerId,
  userId = null,
  action,
  previousStatus = null,
  newStatus = null,
  reason = '',
  actorUserId = null,
  actorName = '',
  metadata = {},
}) {
  const now = nowIso();
  const id = generateServerId('CAL');
  if (await isPgMode()) {
    const pool = getPool();
    await pool.query(
      `INSERT INTO customer_activation_logs (id, customer_id, user_id, action, previous_status, new_status, reason, actor_user_id, actor_name, metadata, created_at)
       VALUES ($1::varchar, $2::varchar, $3::varchar, $4::varchar, $5::varchar, $6::varchar, $7::text, $8::varchar, $9::text, $10::jsonb, $11::timestamptz)`,
      [id, customerId, userId, action, previousStatus, newStatus, reason || '', actorUserId, actorName || '', JSON.stringify(metadata || {}), now]
    );
    return;
  }
  await withJsonTransaction((db) => {
    if (!Array.isArray(db.customerActivationLogs)) db.customerActivationLogs = [];
    db.customerActivationLogs.unshift({
      id,
      customerId,
      userId,
      action,
      previousStatus,
      newStatus,
      reason: reason || '',
      actorUserId,
      actorName: actorName || '',
      metadata: metadata || {},
      createdAt: now,
    });
  });
}
