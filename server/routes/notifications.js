import { Router } from 'express';
import {
  listUserNotifications,
  markUserNotificationRead,
  markAllUserNotificationsRead,
  registerPushDevice,
  deactivatePushDevice,
  listPushDevices,
  getNotificationDeliveries,
} from '../utils/notificationService.js';
import { requireAuth, asyncHandler } from '../middleware/auth.js';
import { getPool } from '../db/postgres.js';
import { isPgMode } from '../db/stores/mode.js';
import { readJsonDatabase, withJsonTransaction } from '../db/jsonLedger.js';

const router = Router();

router.use(requireAuth);
router.get('/preferences', asyncHandler(async (req, res) => {
  const userId = String(req.auth?.user?.id || '').trim();
  let preferences = {};
  if (await isPgMode()) {
    const result = await getPool().query('SELECT notification_preferences FROM users WHERE id = $1::varchar LIMIT 1', [userId]);
    preferences = result.rows[0]?.notification_preferences || {};
  } else {
    const db = await readJsonDatabase();
    const user = (db.users || []).find((item) => String(item.id) === userId);
    preferences = user?.notificationPreferences || {};
  }
  res.json({ ok: true, preferences });
}));

router.put('/preferences', asyncHandler(async (req, res) => {
  const userId = String(req.auth?.user?.id || '').trim();
  const input = req.body?.preferences && typeof req.body.preferences === 'object' ? req.body.preferences : {};
  const allowed = ['marketingAlerts', 'orderAlerts', 'soundEnabled', 'vibrationEnabled', 'quietHoursEnabled'];
  const clean = {};
  for (const key of allowed) if (typeof input[key] === 'boolean') clean[key] = input[key];
  let preferences = {};
  if (await isPgMode()) {
    const result = await getPool().query(
      `UPDATE users SET notification_preferences = COALESCE(notification_preferences, '{}'::jsonb) || $2::jsonb, updated_at = NOW()
       WHERE id = $1::varchar RETURNING notification_preferences`,
      [userId, JSON.stringify(clean)]
    );
    preferences = result.rows[0]?.notification_preferences || {};
  } else {
    await withJsonTransaction((db) => {
      const user = (db.users || []).find((item) => String(item.id) === userId);
      if (!user) return;
      user.notificationPreferences = { ...(user.notificationPreferences || {}), ...clean };
      preferences = user.notificationPreferences;
    });
  }
  res.json({ ok: true, preferences });
}));


router.get(
  '/',
  asyncHandler(async (req, res) => {
    const unreadOnly = req.query.unreadOnly === 'true' || req.query.unreadOnly === '1';
    const limit = Number(req.query.limit || 100);
    const result = await listUserNotifications(req.auth, { unreadOnly, limit });
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/read-all',
  asyncHandler(async (req, res) => {
    await markAllUserNotificationsRead(req.auth);
    res.json({ ok: true });
  })
);

router.post(
  '/:id/read',
  asyncHandler(async (req, res) => {
    const notification = await markUserNotificationRead(req.params.id, req.auth);
    res.json({ ok: true, notification });
  })
);

router.post(
  '/devices',
  asyncHandler(async (req, res) => {
    const device = await registerPushDevice(req.body || {}, req.auth.user);
    res.status(201).json({ ok: true, device });
  })
);

router.get(
  '/devices',
  asyncHandler(async (req, res) => {
    const devices = await listPushDevices(req.auth.user);
    res.json({ ok: true, devices });
  })
);

router.delete(
  '/devices/:deviceId',
  asyncHandler(async (req, res) => {
    await deactivatePushDevice(req.params.deviceId, req.auth.user);
    res.json({ ok: true });
  })
);

router.get(
  '/deliveries/:notificationId',
  asyncHandler(async (req, res) => {
    const deliveries = await getNotificationDeliveries(req.params.notificationId, req.auth.user);
    res.json({ ok: true, deliveries });
  })
);

export default router;
