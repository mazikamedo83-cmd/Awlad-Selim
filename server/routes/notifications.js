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

const router = Router();

router.use(requireAuth);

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
