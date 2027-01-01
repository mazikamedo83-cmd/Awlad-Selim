import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { verifyJwt } from '../utils/crypto.js';
import { validateActiveSession, recordAuditLog, checkDeviceAuthGuard } from '../db/stores/authStore.js';
import { AppError } from '../utils/errors.js';
import { isPgConnectionError, isStrictPostgresMode, sanitizePgErrorMessage } from '../db/postgres.js';
import { getDataPaths } from '../config/dataPaths.js';
import {
  DATABASE_UNAVAILABLE_CODE,
  DATABASE_UNAVAILABLE_MESSAGE,
  markPgUnavailable,
  ADMIN_ONLY_PERMISSION_KEYS,
  sanitizeEffectivePermissionsForRole,
} from '../db/stores/mode.js';
import { GRANULAR_LEGACY_FALLBACKS, hasGranularPermission } from '../utils/permissions.js';

const RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 10;
const MAX_RATE_LIMIT_ENTRIES = 10_000;
const RATE_MAP_PRUNE_INTERVAL_MS = 60 * 1000;
const rateMapLastPruneAt = new WeakMap();
const failedLoginMap = new Map();
const PAIRING_RATE_WINDOW_MS = 5 * 60 * 1000;
const MAX_PAIRING_REQUESTS = 90;
const pairingRateMap = new Map();
let rateLimitsHydrated = false;

function pruneExpiredRateEntries(map, windowMs, now) {
  const lastPrunedAt = rateMapLastPruneAt.get(map) || 0;
  if (now - lastPrunedAt < RATE_MAP_PRUNE_INTERVAL_MS) return;
  rateMapLastPruneAt.set(map, now);
  for (const [key, entry] of map.entries()) {
    const windowStart = Number(entry?.windowStart ?? entry?.firstAttemptAt);
    if (!Number.isFinite(windowStart) || now - windowStart >= windowMs) map.delete(key);
  }
}

function canTrackRateLimitKey(map, windowMs, now, key) {
  if (map.has(key)) return true;
  pruneExpiredRateEntries(map, windowMs, now);
  return map.size < MAX_RATE_LIMIT_ENTRIES;
}

function rateLimitCapacityResponse(res) {
  return res.status(503).json({
    ok: false,
    code: 'RATE_LIMIT_CAPACITY',
    error: 'تعذر استقبال طلب جديد مؤقتًا بسبب بلوغ سعة الحماية؛ حاول مرة أخرى بعد انتهاء نافذة المحاولات.',
  });
}

function getRateLimitFilePath() {
  try {
    const { dataDir } = getDataPaths();
    return path.join(dataDir, 'login_rate_limits.json');
  } catch {
    return null;
  }
}

function hydrateRateLimitsFromDisk() {
  if (rateLimitsHydrated) return;
  rateLimitsHydrated = true;
  const filePath = getRateLimitFilePath();
  if (!filePath) return;
  try {
    if (!fs.existsSync(filePath)) return;
    const fileStat = fs.lstatSync(filePath);
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) return;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    const now = Date.now();
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (failedLoginMap.size >= MAX_RATE_LIMIT_ENTRIES) break;
        if (
          v &&
          Number.isFinite(v.count) &&
          v.count >= 0 &&
          Number.isFinite(v.firstAttemptAt) &&
          now - v.firstAttemptAt >= 0 &&
          now - v.firstAttemptAt < RATE_WINDOW_MS
        ) {
          failedLoginMap.set(k, { count: v.count, firstAttemptAt: v.firstAttemptAt });
        }
      }
    }
    rateMapLastPruneAt.set(failedLoginMap, now);
  } catch {
    // Ignore corrupt or unavailable rate limit cache
  }
}

function persistRateLimitsToDisk() {
  const filePath = getRateLimitFilePath();
  if (!filePath) return;
  try {
    const now = Date.now();
    const obj = {};
    for (const [k, v] of failedLoginMap.entries()) {
      if (v && now - v.firstAttemptAt < RATE_WINDOW_MS) {
        obj[k] = v;
      }
    }
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) return;
    const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try {
      fs.chmodSync(tmp, 0o600);
    } catch {
      // Best-effort permission hardening on filesystems without POSIX modes.
    }
    fs.renameSync(tmp, filePath);
  } catch {
    // Non-fatal in read-only or ephemeral test environments
  }
}

export function getClientIp(req) {
  const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').trim();
  return (ip || 'unknown').slice(0, 64);
}

export function checkLoginRateLimit(req, res, next) {
  hydrateRateLimitsFromDisk();
  const ip = getClientIp(req);
  const username = String(req.body?.username || '').trim().toLowerCase().slice(0, 128);
  const key = `${ip}::${username}`;
  const now = Date.now();
  let entry = failedLoginMap.get(key);

  if (entry && now - entry.firstAttemptAt >= RATE_WINDOW_MS) {
    failedLoginMap.delete(key);
    entry = null;
    persistRateLimitsToDisk();
  }
  if (entry && entry.count >= MAX_FAILED_ATTEMPTS) {
    const waitMin = Math.ceil((RATE_WINDOW_MS - (now - entry.firstAttemptAt)) / 60000);
    return res.status(429).json({
      ok: false,
      code: 'RATE_LIMITED',
      error: `تم تجاوز الحد الأقصى لمحاولات تسجيل الدخول الفاشلة. يرجى المحاولة بعد ${waitMin} دقيقة.`,
    });
  }
  if (!entry) {
    if (!canTrackRateLimitKey(failedLoginMap, RATE_WINDOW_MS, now, key)) return rateLimitCapacityResponse(res);
    failedLoginMap.set(key, { count: 0, firstAttemptAt: now });
  }
  req._rateLimitKey = key;
  return next();
}

export async function recordLoginFailure(req, username) {
  hydrateRateLimitsFromDisk();
  const key = req._rateLimitKey || `${getClientIp(req)}::${String(username || '').trim().toLowerCase().slice(0, 128)}`;
  const now = Date.now();
  let entry = failedLoginMap.get(key);
  if (!entry || now - entry.firstAttemptAt >= RATE_WINDOW_MS) {
    if (!canTrackRateLimitKey(failedLoginMap, RATE_WINDOW_MS, now, key)) {
      throw new AppError(503, 'تعذر تسجيل محاولة الدخول ضمن سعة الحماية الحالية.', 'RATE_LIMIT_CAPACITY');
    }
    entry = { count: 1, firstAttemptAt: now };
  } else {
    entry.count += 1;
  }
  failedLoginMap.set(key, entry);
  persistRateLimitsToDisk();
  if (entry.count >= MAX_FAILED_ATTEMPTS) {
    await recordAuditLog({
      userName: String(username || 'مجهول'),
      action: 'حظر مؤقت لمحاولات دخول متكررة فاشلة',
      module: 'الأمان والمصادقة',
      ipAddress: getClientIp(req),
      deviceInfo: req.get('user-agent') || '',
    });
  }
}

export function clearLoginFailure(req) {
  if (req._rateLimitKey && failedLoginMap.has(req._rateLimitKey)) {
    failedLoginMap.delete(req._rateLimitKey);
    persistRateLimitsToDisk();
  }
}

const REGISTER_RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_REGISTER_REQUESTS = 25;
const registerRateMap = new Map();
const BOOTSTRAP_RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_BOOTSTRAP_REQUESTS = 15;
const bootstrapRateMap = new Map();
const REFRESH_RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_REFRESH_REQUESTS = 90;
const refreshRateMap = new Map();

function checkWindowedIpLimit(map, windowMs, maxReq, code, errorMsg) {
  return (req, res, next) => {
    const ip = getClientIp(req);
    const now = Date.now();
    let entry = map.get(ip);
    if (!entry || now - entry.windowStart >= windowMs) {
      if (!canTrackRateLimitKey(map, windowMs, now, ip)) return rateLimitCapacityResponse(res);
      map.set(ip, { count: 1, windowStart: now });
      return next();
    }
    entry.count += 1;
    map.set(ip, entry);
    if (entry.count > maxReq) {
      return res.status(429).json({ ok: false, code, error: errorMsg });
    }
    return next();
  };
}

export const checkRegisterRateLimit = checkWindowedIpLimit(
  registerRateMap,
  REGISTER_RATE_WINDOW_MS,
  MAX_REGISTER_REQUESTS,
  'REGISTER_RATE_LIMITED',
  'تم تجاوز الحد المسموح به لطلبات التسجيل من هذا العنوان. يرجى المحاولة لاحقًا.'
);

export const checkBootstrapRateLimit = checkWindowedIpLimit(
  bootstrapRateMap,
  BOOTSTRAP_RATE_WINDOW_MS,
  MAX_BOOTSTRAP_REQUESTS,
  'BOOTSTRAP_RATE_LIMITED',
  'تم تجاوز الحد المسموح به لمحاولات التهيئة من هذا العنوان. يرجى المحاولة لاحقًا.'
);

export const checkRefreshRateLimit = checkWindowedIpLimit(
  refreshRateMap,
  REFRESH_RATE_WINDOW_MS,
  MAX_REFRESH_REQUESTS,
  'REFRESH_RATE_LIMITED',
  'تم تجاوز الحد المسموح به لطلبات تجديد الجلسة. يرجى المحاولة لاحقًا.'
);

export function resetAllRateLimitsForTests() {
  failedLoginMap.clear();
  pairingRateMap.clear();
  registerRateMap.clear();
  bootstrapRateMap.clear();
  refreshRateMap.clear();
  for (const map of [failedLoginMap, pairingRateMap, registerRateMap, bootstrapRateMap, refreshRateMap]) {
    rateMapLastPruneAt.set(map, 0);
  }
  rateLimitsHydrated = true;
  const filePath = getRateLimitFilePath();
  if (filePath) {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore
    }
  }
}

export function checkPairingRateLimit(req, res, next) {
  const ip = getClientIp(req);
  const now = Date.now();
  let entry = pairingRateMap.get(ip);
  if (!entry || now - entry.windowStart >= PAIRING_RATE_WINDOW_MS) {
    if (!canTrackRateLimitKey(pairingRateMap, PAIRING_RATE_WINDOW_MS, now, ip)) return rateLimitCapacityResponse(res);
    pairingRateMap.set(ip, { count: 1, windowStart: now });
    return next();
  }
  entry.count += 1;
  pairingRateMap.set(ip, entry);
  if (entry.count > MAX_PAIRING_REQUESTS) {
    return res.status(429).json({
      ok: false,
      code: 'PAIRING_RATE_LIMITED',
      error: 'تم تجاوز الحد المسموح به لطلبات الربط من هذا العنوان. يرجى الانتظار بضع دقائق.',
    });
  }
  return next();
}

export function parseCookieHeader(cookieHeader) {
  const out = {};
  const raw = String(cookieHeader || '');
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(val);
    } catch {
      out[name] = val;
    }
  }
  return out;
}

export function resolveCookieTokenWithFallback(cookies = {}, names = []) {
  for (const name of names) {
    const raw = cookies?.[name];
    if (typeof raw !== 'string') continue;
    const cleaned = raw.trim();
    if (cleaned.length > 0) {
      return { name, value: cleaned };
    }
  }
  return { name: '', value: '' };
}

export function pickFirstNonEmptyCookie(cookies = {}, names = []) {
  return resolveCookieTokenWithFallback(cookies, names).value;
}

export function verifyCookieCsrfRequest(req) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }
  // Custom header required on cookie-authenticated browser state changes (CORS preflight protects cross-origin)
  const xRequestedWith = String(req.get('x-requested-with') || '').trim();
  if (!xRequestedWith) {
    return false;
  }
  const origin = req.get('origin');
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const host = String(req.get('host') || '').trim().toLowerCase();
      const allowedRaw = String(process.env.ALLOWED_ORIGINS || '').trim();
      const allowedList = allowedRaw ? allowedRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
      const isCapacitor = origin === 'capacitor://localhost' || origin === 'ionic://localhost';
      const isAllowedList = allowedList.includes(origin);
      const isSameHost = Boolean(host) && originHost === host;
      if (!isSameHost && !isAllowedList && !isCapacitor) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

export function extractBearerOrCookieToken(req, { allowQueryToken = false } = {}) {
  const authHeader = req.get('authorization') || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (bearerToken) {
    return { token: bearerToken, usingCookieAuth: false };
  }
  const cookies = parseCookieHeader(req.get('cookie'));
  const cookieAccess = pickFirstNonEmptyCookie(cookies, ['awlad_access_token', 'tejarty_access_token']);
  if (cookieAccess) {
    return { token: cookieAccess, usingCookieAuth: true };
  }
  if (allowQueryToken && String(req.method || 'GET').toUpperCase() === 'GET') {
    const qToken = String(req.query?.token || req.query?.access_token || '').trim();
    if (qToken) {
      return { token: qToken, usingCookieAuth: false };
    }
  }
  return { token: '', usingCookieAuth: false };
}

export function requireAuthWithQueryToken(req, res, next) {
  req._allowQueryTokenAuth = true;
  return requireAuth(req, res, next);
}

function sanitizeCustomerProfileForSession(profile) {
  if (!profile || typeof profile !== 'object') return profile || null;
  const safeProfile = { ...profile };
  for (const key of [
    'salesRouteId', 'salesRouteName', 'sales_route_id', 'sales_route_name',
    'routeId', 'routeName', 'route_id', 'route_name',
    'assignedRepId', 'assignedRepName', 'assignedRepPhone', 'assignedRep',
    'assigned_rep_id', 'assigned_rep_name', 'assigned_rep_phone',
    'proposedRouteId', 'proposed_route_id', 'routeAssignmentStatus', 'route_assignment_status',
    'representativeId', 'representativeName', 'representativePhone',
    'representative_id', 'representative_name', 'representative_phone',
    'deliveryRepId', 'deliveryRepName', 'deliveryRepPhone',
    'delivery_rep_id', 'delivery_rep_name', 'delivery_rep_phone',
    'driverName', 'driverPhone', 'driver_name', 'driver_phone',
  ]) delete safeProfile[key];
  return safeProfile;
}

export async function requireAuth(req, res, next) {
  try {
    const { token, usingCookieAuth } = extractBearerOrCookieToken(req, {
      allowQueryToken: Boolean(req._allowQueryTokenAuth),
    });

    if (!token) {
      return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'مطلوب تسجيل الدخول أولاً' });
    }

    if (usingCookieAuth && !verifyCookieCsrfRequest(req)) {
      return res.status(403).json({
        ok: false,
        code: 'CSRF_FORBIDDEN',
        error: 'تم رفض الطلب لعدم تحقق حماية CSRF للجلسة.',
      });
    }

    const payload = verifyJwt(token);
    if (!payload || !payload.sub || !payload.sid || !payload.iid) {
      return res.status(401).json({ ok: false, code: 'INVALID_TOKEN', error: 'انتهت صلاحية الجلسة أو رمز الدخول غير صالح' });
    }

    const sessionCtx = await validateActiveSession(payload.sid, payload.sub, payload.iid);
    if (!sessionCtx) {
      return res.status(401).json({ ok: false, code: 'SESSION_REVOKED', error: 'الجلسة غير نشطة أو تم تسجيل الخروج منها' });
    }

    const effectiveDeviceId = req.get('x-device-id') || sessionCtx.deviceId || payload.did || '';
    if (effectiveDeviceId) {
      await checkDeviceAuthGuard(effectiveDeviceId);
    }

    const sanitizedSessionUser = {
      ...sessionCtx.user,
      permissions: sanitizeEffectivePermissionsForRole(sessionCtx.user?.role, sessionCtx.user?.permissions || {}),
    };

    const isCustomerSession = sanitizedSessionUser.role === 'customer';
    req.auth = {
      sessionId: payload.sid,
      tokenExp: Number(payload.exp || 0),
      deviceId: effectiveDeviceId,
      installationId: sessionCtx.installationId,
      user: sanitizedSessionUser,
      customerProfile: isCustomerSession
        ? sanitizeCustomerProfileForSession(sessionCtx.customerProfile)
        : sessionCtx.customerProfile,
      representativeProfile: isCustomerSession ? null : sessionCtx.representativeProfile,
      linkWarning: sessionCtx.linkWarning,
      viaCookie: usingCookieAuth,
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireStaff(req, res, next) {
  if (!req.auth?.user) {
    return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'غير مصرح' });
  }
  if (req.auth.user.role === 'customer') {
    return res.status(403).json({
      ok: false,
      code: 'FORBIDDEN_STAFF_ONLY',
      error: 'هذه العملية مخصصة لموظفي وإدارة الشركة فقط',
    });
  }
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.auth?.user) {
    return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'غير مصرح' });
  }
  if (req.auth.user.role !== 'admin') {
    return res.status(403).json({
      ok: false,
      code: 'FORBIDDEN_ADMIN_ONLY',
      error: 'هذه الصلاحية مقصورة على المدير العام فقط',
    });
  }
  next();
}

function isPermissionAllowedForUser(user, permKey) {
  if (!user || user.role === 'customer') return false;
  if (user.role === 'admin') return true;
  if (user.role === 'representative' && ADMIN_ONLY_PERMISSION_KEYS.has(permKey)) {
    return false;
  }
  if (Object.prototype.hasOwnProperty.call(GRANULAR_LEGACY_FALLBACKS, permKey)) {
    return hasGranularPermission(user, permKey);
  }
  return user.permissions?.[permKey] === true;
}

export function requirePermission(permKey) {
  return (req, res, next) => {
    const user = req.auth?.user;
    if (!user) {
      return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'غير مصرح' });
    }
    if (user.role === 'customer') {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'غير مصرح للعملاء بهذه العملية' });
    }
    if (user.role === 'representative' && ADMIN_ONLY_PERMISSION_KEYS.has(permKey)) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_ROLE_PERMISSION',
        error: `هذه الصلاحية (${permKey}) مقصورة على الإدارة ولا يمكن تفعيلها لحسابات المناديب`,
      });
    }
    if (isPermissionAllowedForUser(user, permKey)) {
      return next();
    }
    return res.status(403).json({
      ok: false,
      code: 'FORBIDDEN_PERMISSION',
      error: `ليس لديك الصلاحية المطلوبة (${permKey}) لتنفيذ هذا الإجراء`,
    });
  };
}

export function requireAnyPermission(...permKeys) {
  return (req, res, next) => {
    const user = req.auth?.user;
    if (!user) {
      return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'غير مصرح' });
    }
    if (user.role === 'customer') {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'غير مصرح للعملاء بهذه العملية' });
    }
    if (user.role === 'admin' || permKeys.some((k) => isPermissionAllowedForUser(user, k))) {
      return next();
    }
    return res.status(403).json({
      ok: false,
      code: 'FORBIDDEN_PERMISSION',
      error: `ليس لديك الصلاحيات المطلوبة (${permKeys.join(' أو ')}) لتنفيذ هذا الإجراء`,
    });
  };
}

export function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function errorMiddleware(err, req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.status).json({
      ok: false,
      code: err.code,
      error: err.message,
      details: err.details,
    });
  }
  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err?.status === 400)) {
    return res.status(400).json({
      ok: false,
      code: 'INVALID_JSON',
      error: 'تنسيق بيانات JSON المرسلة غير صالح',
    });
  }
  if (err?.type === 'entity.too.large' || err?.status === 413) {
    return res.status(413).json({
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      error: 'حجم بيانات الطلب يتجاوز الحد المسموح به',
    });
  }
  if (isStrictPostgresMode() && isPgConnectionError(err)) {
    markPgUnavailable(err?.code || 'connection_error');
    const safeMsg = sanitizePgErrorMessage(err?.message);
    console.error('[PostgreSQL Unavailable - Strict Mode]:', safeMsg || err?.code || 'connection_error');
    return res.status(503).json({
      ok: false,
      code: DATABASE_UNAVAILABLE_CODE,
      error: DATABASE_UNAVAILABLE_MESSAGE,
    });
  }
  const pgCode = String(err?.code || '').trim();
  const constraint = String(err?.constraint || '').toLowerCase();
  const detail = String(err?.detail || err?.message || '').toLowerCase();

  if (pgCode === '23505') {
    if (constraint.includes('users_employee_id') || detail.includes('idx_users_employee_id_unique') || detail.includes('(employee_id)')) {
      return res.status(409).json({
        ok: false,
        code: 'EMPLOYEE_ALREADY_LINKED',
        error: 'ملف الموظف المختار مربوط مسبقًا بحساب مستخدم آخر',
      });
    }
    if (constraint.includes('employees_user_id') || detail.includes('idx_employees_user_id_unique') || detail.includes('(user_id)')) {
      return res.status(409).json({
        ok: false,
        code: 'USER_ALREADY_LINKED_TO_EMPLOYEE',
        error: 'حساب المستخدم المختار مربوط مسبقًا بملف موظف آخر',
      });
    }
    return res.status(409).json({
      ok: false,
      code: 'CONFLICT_DUPLICATE',
      error: 'القيمة مدخلة مسبقًا ولا يمكن تكرارها',
    });
  }
  if (pgCode === '23503') {
    if (constraint.includes('fk_users_employee_id') || detail.includes('fk_users_employee_id')) {
      return res.status(404).json({
        ok: false,
        code: 'EMPLOYEE_NOT_FOUND',
        error: 'سجل الموظف المحدد للربط غير موجود',
      });
    }
    if (constraint.includes('fk_employees_user_id') || detail.includes('fk_employees_user_id')) {
      return res.status(404).json({
        ok: false,
        code: 'USER_NOT_FOUND',
        error: 'حساب المستخدم المحدد للربط غير موجود',
      });
    }
    return res.status(409).json({
      ok: false,
      code: 'REFERENCE_CONFLICT',
      error: 'السجل المرجعي المرتبط غير صالح أو مستخدم في عمليات أخرى',
    });
  }
  if (pgCode === '40001' || pgCode === '40P01' || pgCode === '55P03') {
    return res.status(409).json({
      ok: false,
      code: 'CONCURRENT_CONFLICT',
      error: 'يوجد تعارض تزامن على نفس السجل، يرجى إعادة المحاولة',
    });
  }
  if (
    pgCode === '22P02' ||
    pgCode === '22003' ||
    pgCode === '22001' ||
    pgCode === '22007' ||
    pgCode === '22008' ||
    pgCode === '22012' ||
    pgCode === '22023'
  ) {
    console.warn('[API Input Error]:', {
      method: req?.method || '',
      path: req?.originalUrl || req?.url || '',
      userId: req?.auth?.user?.id || null,
      pgCode,
      constraint: err?.constraint || undefined,
      message: sanitizePgErrorMessage(err?.message) || 'Invalid input',
    });
    return res.status(400).json({
      ok: false,
      code: 'INVALID_INPUT',
      error: 'بيانات الإدخال غير صالحة أو تتجاوز الطول أو النطاق المسموح به',
    });
  }
  if (pgCode === '23502' || pgCode === '23514') {
    console.warn('[API Constraint Error]:', {
      method: req?.method || '',
      path: req?.originalUrl || req?.url || '',
      userId: req?.auth?.user?.id || null,
      pgCode,
      constraint: err?.constraint || undefined,
      column: typeof err?.column === 'string' && !/^\d+$/.test(err.column.trim()) ? err.column.trim() : undefined,
      message: sanitizePgErrorMessage(err?.message) || 'Constraint violation',
    });
    return res.status(400).json({
      ok: false,
      code: 'CONSTRAINT_VALIDATION_ERROR',
      error: 'بيانات الطلب غير مكتملة أو تخالف قيود التحقق المعتمدة',
    });
  }

  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err?.status === 400)) {
    return res.status(400).json({
      ok: false,
      code: 'INVALID_JSON',
      error: 'تنسيق بيانات JSON المرسلة غير صالح',
    });
  }

  const errorRef = `ERR-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const safeMsg = sanitizePgErrorMessage(err?.message);
  const reqRecordId =
    req?.params?.id ||
    req?.params?.batchId ||
    (req?.body && typeof req.body === 'object' ? (req.body.orderId || req.body.transferId || req.body.requestId || req.body.clientBatchUuid) : undefined) ||
    undefined;
  const requestedStage =
    req?.body && typeof req.body === 'object' ? (req.body.stage ?? req.body.status ?? undefined) : undefined;
  const schemaPgCodes = new Set(['42703', '42P01', '42883', '42P18', '42804']);
  const errorCategory = schemaPgCodes.has(pgCode)
    ? 'SCHEMA_MISMATCH'
    : pgCode === '25P02'
    ? 'TX_ABORTED'
    : 'INTERNAL_ERROR';
  const safePgIdent = (v) =>
    typeof v === 'string' && v.trim() && !/^\d+$/.test(v.trim()) ? v.trim().slice(0, 128) : undefined;
  const safeDetail = err?.detail ? sanitizePgErrorMessage(String(err.detail)).slice(0, 240) : undefined;
  console.error('[API Error]:', {
    errorRef,
    stage: 'express_global_error_handler',
    errorCategory,
    method: req?.method || '',
    path: req?.originalUrl || req?.url || '',
    operation: `${req?.method || ''} ${req?.baseUrl || ''}${req?.path || ''}`.trim() || req?.originalUrl || '',
    userId: req?.auth?.user?.id || null,
    role: req?.auth?.user?.role || null,
    recordId: reqRecordId || null,
    requestedStage: typeof requestedStage === 'string' ? requestedStage.slice(0, 64) : null,
    code: pgCode || err?.code || err?.name || 'INTERNAL_ERROR',
    schema: safePgIdent(err?.schema),
    table: safePgIdent(err?.table),
    column: safePgIdent(err?.column),
    constraint: safePgIdent(err?.constraint),
    routine: safePgIdent(err?.routine),
    hint: err?.hint ? sanitizePgErrorMessage(String(err.hint)).slice(0, 240) : undefined,
    detail: safeDetail || undefined,
    message: safeMsg || 'Unknown error',
    stack: err?.stack,
  });
  return res.status(500).json({
    ok: false,
    code: 'INTERNAL_ERROR',
    errorRef,
    error: 'حدث خطأ داخلي في الخادم',
  });
}
