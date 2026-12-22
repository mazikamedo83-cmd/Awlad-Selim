import { Router } from 'express';
import {
  listStockTransferRequests,
  createStockTransferRequest,
  submitStockTransferRequest,
  approveStockTransferRequest,
  rejectStockTransferRequest,
  executeStockTransferRequest,
} from '../db/stores/stockTransfersStore.js';
import {
  requireAuth,
  requireStaff,
  requirePermission,
  asyncHandler,
} from '../middleware/auth.js';

const router = Router();
router.use(requireAuth, requireStaff);

router.get(
  '/',
  requirePermission('canManageInventory'),
  asyncHandler(async (_req, res) => {
    const transfers = await listStockTransferRequests();
    res.json({ ok: true, transfers });
  })
);

const extractIdemKey = (req) => {
  const headerVal = req.get('Idempotency-Key');
  if (typeof headerVal === 'string' && headerVal.trim()) return headerVal.trim();
  const bodyVal = req.body?.idempotencyKey;
  return typeof bodyVal === 'string' ? bodyVal.trim() : '';
};

router.post(
  '/',
  requirePermission('canCreateStockTransfer'),
  asyncHandler(async (req, res) => {
    const idemKey = extractIdemKey(req);
    const out = await createStockTransferRequest(req.body || {}, req.auth.user, idemKey);
    const transfer = out?.transfer || out;
    const deduplicated = Boolean(out?.deduplicated);
    res.status(deduplicated ? 200 : 201).json({ ok: true, transfer, deduplicated });
  })
);

router.post(
  '/:id/submit',
  requirePermission('canCreateStockTransfer'),
  asyncHandler(async (req, res) => {
    const idemKey = extractIdemKey(req);
    const out = await submitStockTransferRequest(req.params.id, req.auth.user, idemKey);
    const transfer = out?.transfer || out;
    const deduplicated = Boolean(out?.deduplicated);
    res.json({ ok: true, transfer, deduplicated });
  })
);

router.post(
  '/:id/approve',
  requirePermission('canApproveStockTransfer'),
  asyncHandler(async (req, res) => {
    const idemKey = extractIdemKey(req);
    const out = await approveStockTransferRequest(req.params.id, req.body || {}, req.auth.user, idemKey);
    const transfer = out?.transfer || out;
    const deduplicated = Boolean(out?.deduplicated);
    res.json({ ok: true, transfer, deduplicated });
  })
);

router.post(
  '/:id/reject',
  requirePermission('canApproveStockTransfer'),
  asyncHandler(async (req, res) => {
    const idemKey = extractIdemKey(req);
    const out = await rejectStockTransferRequest(req.params.id, req.body || {}, req.auth.user, idemKey);
    const transfer = out?.transfer || out;
    const deduplicated = Boolean(out?.deduplicated);
    res.json({ ok: true, transfer, deduplicated });
  })
);

router.post(
  '/:id/execute',
  requirePermission('canExecuteStockTransfer'),
  asyncHandler(async (req, res) => {
    const idemKey = extractIdemKey(req);
    const out = await executeStockTransferRequest(req.params.id, req.auth.user, idemKey);
    const transfer = out?.transfer || out;
    const deduplicated = Boolean(out?.deduplicated);
    res.json({ ok: true, transfer, deduplicated });
  })
);

export default router;
