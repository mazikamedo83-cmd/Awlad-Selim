import crypto from 'node:crypto';
import {
  getPool,
  withTransaction,
  isPgConnectionError,
  sanitizePgErrorMessage,
  isUsingInjectedPool,
  readMonotonicStrictBoolEnv,
  readPriorityStringEnv,
} from '../postgres.js';
import {
  withJsonTransaction,
  readJsonDatabase,
  readJsonSessions,
  writeJsonSessions,
  readJsonAuditLogs,
  appendJsonAuditLog,
  withJsonMutex,
} from '../jsonLedger.js';
import {
  hashPasswordBcrypt,
  verifyPasswordAndCheckUpgrade,
  signJwt,
  generateRefreshToken,
  sha256Hex,
  generateServerId,
} from '../../utils/crypto.js';
import {
  AppError,
  nowIso,
  sanitizeUser,
  normalizePhoneDigits,
  buildPhoneLookupVariants,
  resolveCustomerGeoInput,
} from '../../utils/errors.js';
import {
  emitCentralNotification,
  recordCustomerActivationLog,
} from '../../utils/notificationService.js';
import {
  isPgMode,
  isStrictPostgresMode,
  markPgUnavailable,
  createDatabaseUnavailableError,
  FULL_ADMIN_PERMISSIONS,
  CUSTOMER_DEFAULT_PERMISSIONS,
  REP_DEFAULT_PERMISSIONS,
  resolveDefaultPermissionsForRole,
  sanitizeEffectivePermissionsForRole,
  normalizeCustomerPhonesList,
  mapPgUserRow,
  mapPgCustomerRow,
  isoTimestamp,
} from './mode.js';
import { disconnectRealtimeClients } from '../../realtime/hub.js';
import { resolveGeoSelectionIds, resolveRouteByGeoIds } from './routesStore.js';

function sanitizeUserForRole(user) {
  const safe = sanitizeUser(user);
  if (!safe) return null;
  return {
    ...safe,
    permissions: sanitizeEffectivePermissionsForRole(safe.role, safe.permissions || {}),
  };
}
import {
  buildScopedIdemKey,
  findPgIdempotency,
  savePgIdempotency,
  findJsonIdempotency,
  saveJsonIdempotency,
} from '../../utils/idempotency.js';
import {
  attachRecordToIdentityPgTx,
  attachRecordToIdentityJsonTx,
  assertCrossRolePhoneUniquePgTx,
  assertCrossRolePhoneUniqueJsonTx,
  resolveIdentityContextForUserPg,
  resolveIdentityContextForUserJson,
} from '../identityManager.js';

const CUSTOMER_PHONE_CONFLICT_MARKER = '[LINK_CONFLICT:CUSTOMER_PHONE]';
const CUSTOMER_PHONE_CONFLICT_WARNING =
  'يوجد تعارض على رقم الهاتف في دليل العملاء (الرقم مسجل مسبقًا لحساب آخر أو متكرر). تم إيقاف التسجيل الذاتي لحين مراجعة الإدارة أو تسجيل الدخول بالحساب القائم.';
const REP_PHONE_CONFLICT_MARKER = '[LINK_CONFLICT:REP_PHONE]';
const REP_PHONE_CONFLICT_WARNING =
  'يوجد تعارض على رقم الهاتف في سجل المناديب (الرقم مسجل مسبقًا لحساب آخر أو متكرر). تم إيقاف التسجيل الذاتي لحين مراجعة الإدارة أو تسجيل الدخول بالحساب القائم.';

const ACCESS_TOKEN_TTL_SEC = 900; // 15 minutes
const REFRESH_TOKEN_TTL_DAYS = 30;

export async function recordAuditLog({
  userId = null,
  userName = 'النظام',
  actorIdentityId = null,
  actorEmployeeId = null,
  actingRole = null,
  action,
  module,
  recordId = null,
  oldValues = null,
  newValues = null,
  ipAddress = '',
  deviceInfo = '',
  notes = '',
  client = null,
}) {
  const id = generateServerId('AUD');
  const timestamp = nowIso();
  const detailsText =
    notes ||
    (newValues && typeof newValues === 'object' ? JSON.stringify(newValues) : String(action || ''));

  if (client || (await isPgMode())) {
    const executor = client || getPool();
    if (executor) {
      try {
        let resolvedIdentityId = actorIdentityId || null;
        let resolvedEmployeeId = actorEmployeeId || null;
        let resolvedActingRole = actingRole || null;
        if (userId && (!resolvedIdentityId || !resolvedEmployeeId || !resolvedActingRole)) {
          const uRes = await executor.query(
            `SELECT role, identity_id, employee_id FROM users WHERE id = $1 LIMIT 1`,
            [userId]
          );
          if (uRes.rows[0]) {
            resolvedIdentityId = resolvedIdentityId || uRes.rows[0].identity_id || null;
            resolvedEmployeeId = resolvedEmployeeId || uRes.rows[0].employee_id || null;
            resolvedActingRole = resolvedActingRole || uRes.rows[0].role || null;
          }
        }
        await executor.query(
          `INSERT INTO audit_logs (id, timestamp, user_id, user_name, actor_identity_id, actor_employee_id, acting_role, action, module, record_id, old_values, new_values, ip_address, device_info, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
          [
            id,
            timestamp,
            userId,
            userName,
            resolvedIdentityId,
            resolvedEmployeeId,
            resolvedActingRole ? String(resolvedActingRole).slice(0, 32) : null,
            action,
            module,
            recordId,
            oldValues ? JSON.stringify(oldValues) : null,
            newValues ? JSON.stringify(newValues) : null,
            ipAddress || '',
            deviceInfo || '',
            detailsText,
          ]
        );
      } catch (err) {
        if (client) throw err;
        if (isStrictPostgresMode() && isPgConnectionError(err)) {
          markPgUnavailable('audit_log_connection_error');
          throw createDatabaseUnavailableError('audit_log_connection_error');
        }
        console.error('[AuditLog PG Error]:', sanitizePgErrorMessage(err?.message));
      }
    }
  } else {
    let resolvedIdentityId = actorIdentityId || undefined;
    let resolvedEmployeeId = actorEmployeeId || undefined;
    let resolvedActingRole = actingRole || undefined;
    if (userId && userId !== 'system' && (!resolvedIdentityId || !resolvedEmployeeId || !resolvedActingRole)) {
      try {
        const db = readJsonDatabase();
        const u = (db.users || []).find((x) => x.id === userId);
        if (u) {
          resolvedIdentityId = resolvedIdentityId || u.identityId || undefined;
          resolvedEmployeeId = resolvedEmployeeId || u.employeeId || undefined;
          resolvedActingRole = resolvedActingRole || u.role || undefined;
        }
      } catch {
        // ignore
      }
    }
    await appendJsonAuditLog({
      id,
      timestamp,
      userId: userId || 'system',
      userName,
      actorIdentityId: resolvedIdentityId,
      actorEmployeeId: resolvedEmployeeId,
      actingRole: resolvedActingRole,
      action,
      module,
      recordId: recordId || undefined,
      oldValues: oldValues ?? undefined,
      newValues: newValues ?? undefined,
      details: detailsText,
      ipAddress: ipAddress || '',
      deviceInfo: deviceInfo || '',
    });
  }

  return {
    id,
    timestamp,
    userId: userId || 'system',
    userName,
    actorIdentityId: actorIdentityId || undefined,
    actorEmployeeId: actorEmployeeId || undefined,
    actingRole: actingRole || undefined,
    action,
    module,
    recordId: recordId || undefined,
    oldValues: oldValues ?? undefined,
    newValues: newValues ?? undefined,
    details: detailsText,
  };
}

export async function listAuditLogs(limit = 300) {
  const safeLimit = Math.min(2000, Math.max(1, Number(limit) || 300));
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(
      `SELECT id, timestamp, user_id, user_name, actor_identity_id, actor_employee_id, acting_role, action, module, record_id, old_values, new_values, notes
       FROM audit_logs ORDER BY timestamp DESC LIMIT $1`,
      [safeLimit]
    );
    return res.rows.map((r) => ({
      id: r.id,
      timestamp: isoTimestamp(r.timestamp),
      userId: r.user_id || 'system',
      userName: r.user_name || 'النظام',
      actorIdentityId: r.actor_identity_id || undefined,
      actorEmployeeId: r.actor_employee_id || undefined,
      actingRole: r.acting_role || undefined,
      action: r.action,
      module: r.module,
      recordId: r.record_id || undefined,
      oldValues: r.old_values ?? undefined,
      newValues: r.new_values ?? undefined,
      details: r.notes || (r.new_values ? JSON.stringify(r.new_values) : r.action),
    }));
  }
  return readJsonAuditLogs().slice(0, safeLimit);
}

function isPrivateLanAddress(rawIpInput) {
  const raw = String(rawIpInput || '').trim().toLowerCase();
  if (!raw) return false;
  const addr = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(addr)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(addr)) return true;
  const m172 = addr.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  if (
    /^f[cd][0-9a-f]{2}:[0-9a-f:]+$/i.test(addr) ||
    /^fe80:(?:[0-9a-f:]+)?(?:%[a-z0-9_.-]+)?$/i.test(addr)
  ) {
    return true;
  }
  return false;
}

function logBootstrapEvent(level, event, details = {}) {
  const payload = {
    event,
    endpoint: '/api/auth/bootstrap-admin',
    ...details,
  };
  if (level === 'error') {
    console.error('[BootstrapAdmin]', payload);
  } else if (level === 'warn') {
    console.warn('[BootstrapAdmin]', payload);
  } else {
    console.info('[BootstrapAdmin]', payload);
  }
}

export async function ensureInstallationId() {
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query('SELECT id, extra_settings FROM system_settings LIMIT 1');
    let row = res.rows[0];
    const existingId = String(row?.extra_settings?.installationId || '').trim();
    if (existingId) return existingId;

    const instId = generateServerId('INST');
    if (!row) {
      await pool.query(
        `INSERT INTO system_settings (id, company_name, company_subtitle, currency, default_print_mode, invoice_notes, allow_negative_stock, extra_settings)
         VALUES ('default', 'تجارتي ستور', 'شركة تجارتي ستور لتجارة الجملة والتوزيع', 'ج.م', 'thermal80', 'شكرًا لتعاملكم معنا', FALSE, $1)
         ON CONFLICT (id) DO NOTHING`,
        [JSON.stringify({ installationId: instId })]
      );
      const refetch = await pool.query('SELECT id, extra_settings FROM system_settings LIMIT 1');
      row = refetch.rows[0];
      const winnerId = String(row?.extra_settings?.installationId || '').trim();
      if (winnerId) return winnerId;
    }

    if (row) {
      const nextExtra = { ...(row.extra_settings || {}), installationId: instId };
      await pool.query('UPDATE system_settings SET extra_settings = $1 WHERE id = $2', [
        JSON.stringify(nextExtra),
        row.id,
      ]);
    }
    return instId;
  }

  const db = readJsonDatabase();
  if (db.installationId && String(db.installationId).trim()) {
    return String(db.installationId).trim();
  }
  return withJsonTransaction((working) => {
    if (!working.installationId || !String(working.installationId).trim()) {
      working.installationId = generateServerId('INST');
    }
    return working.installationId;
  });
}

export async function getAuthStatus() {
  const installationId = await ensureInstallationId();
  const requiresBootstrapSecret = Boolean(String(process.env.BOOTSTRAP_ADMIN_SECRET || '').trim());
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(
      `SELECT COUNT(*)::int AS cnt, COUNT(*) FILTER (WHERE role = 'admin')::int AS admin_cnt FROM users`
    );
    const count = Number(res.rows[0]?.cnt || 0);
    const adminsCount = Number(res.rows[0]?.admin_cnt || 0);
    const managerRes = await pool.query(`SELECT admin_user_id FROM system_bootstrap_lock WHERE id = 'general-manager' LIMIT 1`);
    const generalManagerUserId = String(managerRes.rows[0]?.admin_user_id || '').trim();
    const serverAdminRes = await pool.query(`SELECT admin_user_id FROM system_bootstrap_lock WHERE id = 'singleton' LIMIT 1`);
    const serverAdminInitialized = Boolean(String(serverAdminRes.rows[0]?.admin_user_id || '').trim());
    return {
      serverAdminInitialized,
      needsAdminSetup: !generalManagerUserId,
      requiresBootstrapSecret,
      usersCount: count,
      adminsCount,
      installationId,
      mode: 'postgresql-enterprise',
    };
  }
  const db = readJsonDatabase();
  const count = Array.isArray(db.users) ? db.users.length : 0;
  const adminsCount = Array.isArray(db.users)
    ? db.users.filter((u) => u?.role === 'admin').length
    : 0;
  const generalManagerUserId = String(db.generalManagerUserId || '').trim();
  const hasLegacyAdmin = adminsCount > 0 && !generalManagerUserId;
  const serverAdminInitialized = Boolean(String(db.serverAdminUserId || '').trim()) || hasLegacyAdmin;
  return {
    serverAdminInitialized,
    needsAdminSetup: !generalManagerUserId,
    requiresBootstrapSecret,
    usersCount: count,
    adminsCount,
    installationId,
    mode: 'local-json-ledger',
  };
}

function constantTimeEqualSecret(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected) return false;
  const a = Buffer.from(sha256Hex(provided), 'utf8');
  const b = Buffer.from(sha256Hex(expected), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function toAdvisoryLockInt32(key) {
  const hex = sha256Hex(String(key || '')).slice(0, 8);
  return (Number.parseInt(hex, 16) | 0) || 1;
}

export async function acquirePgTxAdvisoryLock(client, namespaceInt, keyInt) {
  let savepointCreated = false;
  try {
    await client.query('SAVEPOINT sp_adv_lock');
    savepointCreated = true;
    await client.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [namespaceInt, keyInt]);
    await client.query('RELEASE SAVEPOINT sp_adv_lock');
  } catch (err) {
    if (savepointCreated) {
      await client.query('ROLLBACK TO SAVEPOINT sp_adv_lock').catch(() => {});
      await client.query('RELEASE SAVEPOINT sp_adv_lock').catch(() => {});
    }
    const msg = String(err?.message || '').toLowerCase();
    const hasPgSqlState = /^[0-9A-Z]{5}$/i.test(String(err?.code || ''));
    // Strictly tolerate ONLY pg-mem test-harness lack of savepoints / advisory lock; NEVER ignore real PG or SQLSTATE errors!
    const isPgMemMissingFeature =
      isUsingInjectedPool() &&
      !isPgConnectionError(err) &&
      !hasPgSqlState &&
      !err?.severity &&
      (msg.includes('pg-mem') || msg.includes('https://github.com/oguimbal/pg-mem'));
    if (isPgMemMissingFeature) {
      return;
    }
    throw err;
  }
}

export async function bootstrapAdmin(
  { fullName, username, password, phone = '', companyName = '', bootstrapSecret = '', accountType = 'server_admin' },
  meta = {}
) {
  const cleanUser = String(username || '').trim();
  const cleanName = String(fullName || '').trim();
  const cleanPass = String(password || '');
  const cleanPhone = String(phone || '').trim().slice(0, 32);
  const cleanNormalizedPhone = normalizePhoneDigits(cleanPhone).slice(0, 32);
  const cleanCompany = String(companyName || '').trim().slice(0, 200);
  const isProd = process.env.NODE_ENV === 'production';
  const isGeneralManagerSetup = accountType === 'general_manager';
  const isElectronRuntime = readMonotonicStrictBoolEnv(['TEJARTY_ELECTRON', 'AWLAD_ELECTRON']) === true;
  const allowLanHttp = process.env.ALLOW_MOBILE_LAN_HTTP === 'true';
  const expectedSecret = String(process.env.BOOTSTRAP_ADMIN_SECRET || '').trim();
  const internalExpectedToken = readPriorityStringEnv([
    'TEJARTY_INTERNAL_BOOTSTRAP_TOKEN',
    'AWLAD_INTERNAL_BOOTSTRAP_TOKEN',
  ]);
  const internalProvidedToken = String(meta.internalBootstrapToken || '').trim();
  const rawSocketIp = String(meta.socketRemoteAddress || '').trim();
  const rawIp = rawSocketIp || String(meta.ipAddress || '').trim();
  const hasDirectSocket = Boolean(rawSocketIp);
  const hasForwardedFor = Boolean(meta.hasForwardedFor);
  const isLoopbackSocket =
    rawIp === '127.0.0.1' ||
    rawIp === '::1' ||
    rawIp === '::ffff:127.0.0.1';
  const isPrivateLan = isPrivateLanAddress(rawIp);
  const isHttpSource = meta.source === 'http';

  const isAuthenticatedElectronInternal =
    isElectronRuntime &&
    internalExpectedToken.length >= 32 &&
    constantTimeEqualSecret(internalProvidedToken, internalExpectedToken) &&
    hasDirectSocket &&
    isLoopbackSocket &&
    !hasForwardedFor;

  // Trusted LAN first-run bootstrap (e.g. Android connected to Windows Server over local Wi-Fi/LAN)
  const isAuthorizedLanHttp =
    isHttpSource &&
    allowLanHttp &&
    hasDirectSocket &&
    isPrivateLan &&
    !hasForwardedFor &&
    !internalProvidedToken;

  // Non-Electron local HTTP first-run setup when LAN/local HTTP mode is enabled without Electron token gate
  const isAuthorizedLocalStandaloneHttp =
    isHttpSource &&
    !isElectronRuntime &&
    allowLanHttp &&
    hasDirectSocket &&
    isLoopbackSocket &&
    !hasForwardedFor &&
    !internalProvidedToken;

  // The General Manager is created once through the trusted first-run application flow.
  // Do not require the server deployment secret for this account; retain the
  // independent Electron internal-token / explicitly enabled private-LAN gate below.
  if (expectedSecret && !isGeneralManagerSetup) {
    const providedSecret = String(meta.bootstrapSecret || bootstrapSecret || '').trim();
    if (!constantTimeEqualSecret(providedSecret, expectedSecret)) {
      logBootstrapEvent('warn', 'bootstrap_admin_rejected', {
        stage: 'auth_gate',
        reason: 'bootstrap_secret_mismatch',
        status: 403,
        code: 'BOOTSTRAP_FORBIDDEN',
        source: meta.source || 'direct',
        isLoopbackSocket,
        isPrivateLan,
        hasForwardedFor,
      });
      throw new AppError(
        403,
        'مفتاح تهيئة الخادم غير صحيح أو مفقود. يرجى إدخال المفتاح الصحيح ثم إعادة المحاولة.',
        'BOOTSTRAP_FORBIDDEN'
      );
    }
  } else if (isProd && !isAuthenticatedElectronInternal && !isAuthorizedLanHttp && !isAuthorizedLocalStandaloneHttp) {
    logBootstrapEvent('warn', 'bootstrap_admin_rejected', {
      stage: 'auth_gate',
      reason: 'unauthorized_production_bootstrap_context',
      status: 403,
      code: 'BOOTSTRAP_FORBIDDEN',
      source: meta.source || 'direct',
      isElectronRuntime,
      allowLanHttp,
      hasDirectSocket,
      isLoopbackSocket,
      isPrivateLan,
      hasForwardedFor,
      hasInternalTokenHeader: Boolean(internalProvidedToken),
      hasExpectedInternalToken: internalExpectedToken.length >= 32,
    });
    throw new AppError(
      403,
      'تعذر إتمام التهيئة الأولية لأن الطلب غير صادر من تطبيق سطح المكتب المحلي أو من جهاز متصل مباشرة على نفس الشبكة المحلية المصرّح بها.',
      'BOOTSTRAP_FORBIDDEN'
    );
  }

  if (!cleanUser || cleanUser.length < 3 || cleanUser.length > 64) {
    throw new AppError(400, 'اسم المستخدم يجب أن يكون بين 3 و 64 حرفًا', 'INVALID_USERNAME');
  }
  if (!cleanName || cleanName.length < 2 || cleanName.length > 160) {
    throw new AppError(400, 'يرجى إدخال الاسم الكامل للمسؤول (من حرفين إلى 160 حرفًا)', 'INVALID_NAME');
  }
  if (!cleanPass || cleanPass.length < 6 || cleanPass.length > 128) {
    throw new AppError(400, 'كلمة المرور يجب أن تكون بين 6 و 128 حرفًا', 'WEAK_PASSWORD');
  }

  return withRegistrationLocks(['__bootstrap_admin__'], async () => {
    const passwordHash = await hashPasswordBcrypt(cleanPass);
    const adminId = generateServerId('USR');
    const now = nowIso();
    const ensuredInstallationId = await ensureInstallationId();

    if (await isPgMode()) {
      let created;
      let currentStage = 'pg_tx_start';
      try {
        created = await withTransaction(async (client) => {
          currentStage = 'pg_advisory_lock';
          await acquirePgTxAdvisoryLock(client, 849201, 1);

          currentStage = 'pg_check_existing_users';
          const bootstrapLockId = isGeneralManagerSetup ? 'general-manager' : 'singleton';
          const existingUsers = await client.query(`SELECT id, role FROM users`);
          currentStage = 'pg_check_bootstrap_lock';
          const existingLock = await client.query(`SELECT id, admin_user_id FROM system_bootstrap_lock WHERE id = $1 LIMIT 1`, [bootstrapLockId]);
          if (!isGeneralManagerSetup && existingUsers.rows.length > 0) {
            const managerLock = await client.query(`SELECT id FROM system_bootstrap_lock WHERE id = 'general-manager' LIMIT 1`);
            if (!managerLock.rows.length) {
              throw new AppError(403, 'تم تهيئة أدمن السيرفر مسبقًا. استخدم تسجيل الدخول.', 'ALREADY_BOOTSTRAPPED');
            }
          }
          if (existingLock.rows.length > 0) {
            throw new AppError(403, 'تم إنشاء حساب المدير العام مسبقًا. استخدم تسجيل الدخول.', 'ALREADY_BOOTSTRAPPED');
          }
          currentStage = 'pg_insert_bootstrap_lock';
          await client.query(`INSERT INTO system_bootstrap_lock (id, admin_user_id, created_at) VALUES ($1, $2, $3)`, [bootstrapLockId, adminId, now]);

          currentStage = 'pg_insert_admin_user';
          await client.query(
            `INSERT INTO users (id, full_name, username, password_hash, password_algo, phone, normalized_phone, role, job_title, department, is_active, must_change_password, permissions, created_at)
             VALUES ($1, $2, $3, $4, 'bcrypt', $5, $6, 'admin', 'المدير العام', 'الإدارة', TRUE, FALSE, $7, $8)`,
            [adminId, cleanName, cleanUser, passwordHash, cleanPhone, cleanNormalizedPhone, JSON.stringify(FULL_ADMIN_PERMISSIONS), now]
          );

          currentStage = 'pg_ensure_default_warehouse';
          const whCheck = await client.query('SELECT COUNT(*)::int AS cnt FROM warehouses');
          if (Number(whCheck.rows[0]?.cnt || 0) === 0) {
            await client.query(
              `INSERT INTO warehouses (id, name, code, location, is_default, status)
               VALUES ('wh-main', 'المستودع الرئيسي', 'WH-01', 'المقر الرئيسي', TRUE, 'active')
               ON CONFLICT (id) DO NOTHING`
            );
          }

          currentStage = 'pg_ensure_default_cashbox';
          const cbCheck = await client.query(
            `SELECT COUNT(*)::int AS cnt FROM cashboxes WHERE COALESCE(is_system, FALSE) = FALSE AND id <> 'cb-in-transit'`
          );
          if (Number(cbCheck.rows[0]?.cnt || 0) === 0) {
            await client.query(
              `INSERT INTO cashboxes (id, name, type, account_code, subtype, opening_balance, current_balance, is_primary, is_default, is_system, status)
               VALUES ('cb-main', 'الدرج', 'cashbox', 'CASH-0001', 'main_cashbox', 0, 0, TRUE, TRUE, FALSE, 'active')
               ON CONFLICT (id) DO NOTHING`
            );
          }

          currentStage = 'pg_ensure_system_settings';
          const stRes = await client.query('SELECT id, extra_settings FROM system_settings LIMIT 1');
          if (!stRes.rows[0]) {
            await client.query(
              `INSERT INTO system_settings (id, company_name, company_subtitle, currency, default_print_mode, invoice_notes, allow_negative_stock, extra_settings)
               VALUES ('default', $1, 'شركة تجارتي ستور لتجارة الجملة والتوزيع', 'ج.م', 'thermal80', 'شكرًا لتعاملكم معنا', FALSE, $2)
               ON CONFLICT (id) DO NOTHING`,
              [cleanCompany || 'تجارتي ستور', JSON.stringify({ installationId: ensuredInstallationId })]
            );
          } else {
            const curRow = stRes.rows[0];
            const nextExtra = {
              ...(curRow.extra_settings || {}),
              installationId: curRow.extra_settings?.installationId || ensuredInstallationId,
            };
            if (cleanCompany) {
              await client.query(
                `UPDATE system_settings SET company_name = $1, extra_settings = $2 WHERE id = $3`,
                [cleanCompany, JSON.stringify(nextExtra), curRow.id]
              );
            } else if (!curRow.extra_settings?.installationId) {
              await client.query(`UPDATE system_settings SET extra_settings = $1 WHERE id = $2`, [
                JSON.stringify(nextExtra),
                curRow.id,
              ]);
            }
          }

          currentStage = 'pg_attach_identity';
          await attachRecordToIdentityPgTx(client, {
            entityType: 'user',
            entityId: adminId,
            roleKey: 'user',
            fullName: cleanName,
            phone: cleanPhone,
            isPrimary: true,
            now,
          });

          currentStage = 'pg_audit_bootstrap';
          await recordAuditLog({
            userId: adminId,
            userName: cleanName,
            action: 'تهيئة حساب المدير العام لأول مرة',
            module: 'المصادقة',
            recordId: adminId,
            ipAddress: meta.ipAddress,
            deviceInfo: meta.deviceInfo,
            client,
          });

          currentStage = 'pg_select_created_admin';
          const uRes = await client.query('SELECT * FROM users WHERE id = $1', [adminId]);
          return mapPgUserRow(uRes.rows[0]);
        });
      } catch (err) {
        if (err instanceof AppError && err.code === 'ALREADY_BOOTSTRAPPED') {
          logBootstrapEvent('info', 'bootstrap_admin_already_bootstrapped', {
            stage: currentStage,
            status: 403,
            code: 'ALREADY_BOOTSTRAPPED',
            source: meta.source || 'direct',
          });
          throw err;
        }

        if (err?.code === '23505') {
          const constraint = String(err?.constraint || '').toLowerCase();
          const detail = String(err?.detail || err?.message || '').toLowerCase();
          let confirmBootstrapped =
            constraint.includes('system_bootstrap_lock') ||
            constraint.includes('users') ||
            detail.includes('system_bootstrap_lock') ||
            detail.includes('singleton');
          if (!confirmBootstrapped) {
            try {
              const pool = getPool();
              const checkRes = await pool.query(
                `SELECT (SELECT COUNT(*)::int FROM users) AS u_cnt, (SELECT COUNT(*)::int FROM system_bootstrap_lock WHERE id = 'singleton') AS l_cnt`
              );
              confirmBootstrapped =
                Number(checkRes.rows[0]?.u_cnt || 0) > 0 ||
                Number(checkRes.rows[0]?.l_cnt || 0) > 0;
            } catch {
              // ignore secondary check failure
            }
          }
          if (confirmBootstrapped) {
            logBootstrapEvent('info', 'bootstrap_admin_concurrent_conflict', {
              stage: currentStage,
              status: 403,
              code: 'ALREADY_BOOTSTRAPPED',
              pgCode: err?.code,
              pgConstraint: err?.constraint || null,
            });
            throw new AppError(403, 'تم تهيئة حساب المدير مسبقًا. استخدم تسجيل الدخول.', 'ALREADY_BOOTSTRAPPED');
          }
        }

        logBootstrapEvent('error', 'bootstrap_admin_pg_failed', {
          stage: currentStage,
          status: err?.status || 500,
          code: err?.code || 'INTERNAL_ERROR',
          pgConstraint: err?.constraint || null,
          pgTable: err?.table || null,
          pgColumn: typeof err?.column === 'string' && !/^\d+$/.test(err.column.trim()) ? err.column.trim() : null,
          source: meta.source || 'direct',
          message: sanitizePgErrorMessage(err?.message || ''),
          stack: err?.stack,
        });
        throw err;
      }

      logBootstrapEvent('info', 'bootstrap_admin_succeeded', {
        mode: 'postgresql-enterprise',
        adminId: created.id,
        source: meta.source || 'direct',
        isLoopbackSocket,
        isPrivateLan,
      });

      return sanitizeUserForRole(created);
    }

    const created = await withJsonTransaction(async (db) => {
      const hasAdmin = (db.users || []).some((u) => u?.role === 'admin');
      const hasExistingGeneralManager = Boolean(String(db.generalManagerUserId || '').trim());
      if (isGeneralManagerSetup ? hasExistingGeneralManager : (Boolean(String(db.serverAdminUserId || '').trim()) || (db.users.length > 0 && !hasExistingGeneralManager))) {
        throw new AppError(403, 'تم إنشاء حساب المدير العام أو أدمن السيرفر مسبقًا. استخدم تسجيل الدخول.', 'ALREADY_BOOTSTRAPPED');
      }
      if (isGeneralManagerSetup) db.generalManagerUserId = adminId;
      else db.serverAdminUserId = adminId;
      if (!db.installationId) {
        db.installationId = ensuredInstallationId;
      }
      const adminUser = {
        id: adminId,
        fullName: cleanName,
        username: cleanUser,
        passwordHash,
        passwordAlgo: 'bcrypt',
        phone: cleanPhone,
        role: 'admin',
        jobTitle: 'المدير العام',
        department: 'الإدارة',
        isActive: true,
        mustChangePassword: false,
        permissions: FULL_ADMIN_PERMISSIONS,
        createdAt: now,
      };
      db.users.push(adminUser);
      attachRecordToIdentityJsonTx(db, {
        entityType: 'user',
        entityId: adminId,
        roleKey: 'user',
        fullName: cleanName,
        phone: cleanPhone,
        isPrimary: true,
        now,
      });
      if (cleanCompany) db.settings.companyName = cleanCompany;
      return adminUser;
    });

    try {
      await recordAuditLog({
        userId: created.id,
        userName: created.fullName,
        action: 'تهيئة حساب المدير العام لأول مرة',
        module: 'المصادقة',
        recordId: created.id,
        ipAddress: meta.ipAddress,
        deviceInfo: meta.deviceInfo,
      });
    } catch (auditErr) {
      logBootstrapEvent('warn', 'bootstrap_admin_audit_log_warning', {
        adminId: created.id,
        message: sanitizePgErrorMessage(auditErr?.message || ''),
      });
    }

    logBootstrapEvent('info', 'bootstrap_admin_succeeded', {
      mode: 'local-json-ledger',
      adminId: created.id,
      source: meta.source || 'direct',
      isLoopbackSocket,
      isPrivateLan,
    });

    return sanitizeUserForRole(created);
  });
}

function sanitizeCustomerProfileForSelf(profile) {
  if (!profile || typeof profile !== 'object') return profile || null;
  const {
    salesRouteId: _salesRouteId,
    salesRouteName: _salesRouteName,
    assignedRepId: _assignedRepId,
    assignedRep: _assignedRep,
    proposedRouteId: _proposedRouteId,
    routeAssignmentStatus: _routeAssignmentStatus,
    ...safeProfile
  } = profile;
  return safeProfile;
}

async function resolveLinkedProfilesPg(clientOrPool, user) {
  let customerProfile = null;
  let representativeProfile = null;
  let linkWarning = null;

  if (user.role === 'customer') {
    const custRes = await clientOrPool.query('SELECT * FROM customers WHERE user_id = $1 LIMIT 1', [user.id]);
    if (custRes.rows[0]) {
      customerProfile = sanitizeCustomerProfileForSelf(mapPgCustomerRow(custRes.rows[0]));
    } else if (String(user.notes || '').includes(CUSTOMER_PHONE_CONFLICT_MARKER)) {
      linkWarning = CUSTOMER_PHONE_CONFLICT_WARNING;
    } else {
      linkWarning = 'حساب العميل غير مربوط بملف عميل في الدليل. يرجى التواصل مع الإدارة لإتمام الربط.';
    }
  } else if (user.role === 'representative') {
    const repRes = await clientOrPool.query('SELECT * FROM representatives WHERE user_id = $1 LIMIT 1', [user.id]);
    if (repRes.rows[0]) {
      const r = repRes.rows[0];
      representativeProfile = {
        id: r.id,
        name: r.name,
        phone: r.phone || '',
        vehicleNumber: r.vehicle_number || '',
        warehouseId: r.warehouse_id || undefined,
        currentBalance: Number(r.current_balance || 0),
        status: r.status || 'active',
      };
    } else if (String(user.notes || '').includes(REP_PHONE_CONFLICT_MARKER)) {
      linkWarning = REP_PHONE_CONFLICT_WARNING;
    } else {
      linkWarning = 'حساب المندوب غير مربوط بملف مندوب مسجل. يرجى التواصل مع الإدارة لإتمام الربط.';
    }
  }

  const identityCtx = await resolveIdentityContextForUserPg(clientOrPool, user);
  return {
    customerProfile,
    representativeProfile,
    linkWarning,
    identityId: identityCtx.identityId,
    employeeId: identityCtx.employeeId,
    linkedRoles: identityCtx.linkedRoles,
  };
}

function resolveLinkedProfilesJson(db, user) {
  let customerProfile = null;
  let representativeProfile = null;
  let linkWarning = null;

  if (user.role === 'customer') {
    const cust = db.customers.find((c) => c.userId === user.id);
    if (cust) {
      customerProfile = sanitizeCustomerProfileForSelf(structuredClone(cust));
    } else if (String(user.notes || '').includes(CUSTOMER_PHONE_CONFLICT_MARKER)) {
      linkWarning = CUSTOMER_PHONE_CONFLICT_WARNING;
    } else {
      linkWarning = 'حساب العميل غير مربوط بملف عميل في الدليل. يرجى التواصل مع الإدارة لإتمام الربط.';
    }
  } else if (user.role === 'representative') {
    const rep = db.representatives.find((r) => r.userId === user.id);
    if (rep) {
      representativeProfile = {
        id: rep.id,
        name: rep.name,
        phone: rep.phone || '',
        vehicleNumber: rep.vehicleNumber || '',
        warehouseId: rep.warehouseId || undefined,
        currentBalance: Number(rep.currentBalance || 0),
        status: rep.status || 'active',
        identityId: rep.identityId || undefined,
      };
    } else if (String(user.notes || '').includes(REP_PHONE_CONFLICT_MARKER)) {
      linkWarning = REP_PHONE_CONFLICT_WARNING;
    } else {
      linkWarning = 'حساب المندوب غير مربوط بملف مندوب مسجل. يرجى التواصل مع الإدارة لإتمام الربط.';
    }
  }

  const identityCtx = resolveIdentityContextForUserJson(db, user);
  return {
    customerProfile,
    representativeProfile,
    linkWarning,
    identityId: identityCtx.identityId,
    employeeId: identityCtx.employeeId,
    linkedRoles: identityCtx.linkedRoles,
  };
}

async function checkDeviceAuthGuardInternal(deviceId, clientOrPool = null) {
  const cleanId = String(deviceId || '').trim();
  if (!cleanId) return;
  let device = null;
  if (await isPgMode()) {
    const q = clientOrPool || getPool();
    const res = await q.query('SELECT status FROM paired_devices WHERE device_id = $1 LIMIT 1', [cleanId]);
    device = res.rows[0] || null;
  } else {
    const db = readJsonDatabase();
    device = (db.pairedDevices || []).find((d) => d.deviceId === cleanId) || null;
  }
  if (!device) return;
  if (device.status === 'revoked') {
    throw new AppError(
      403,
      'تم فصل أو إلغاء ربط هذا الجهاز من قِبل الإدارة. يرجى إعادة الربط عبر رابط جديد.',
      'DEVICE_REVOKED'
    );
  }
  if (device.status === 'pending_approval') {
    throw new AppError(
      403,
      'هذا الجهاز بانتظار موافقة مدير النظام في لوحة إدارة الأجهزة.',
      'DEVICE_PENDING_APPROVAL'
    );
  }
}

export async function checkDeviceAuthGuard(deviceId) {
  return checkDeviceAuthGuardInternal(deviceId, null);
}

export async function loginUser({
  username,
  password,
  deviceId = '',
  deviceName = '',
  deviceType = '',
  osVersion = '',
  appVersion = '',
  connectionMode = '',
  serverUrlUsed = '',
  deviceInfo = '',
  ipAddress = '',
}) {
  const cleanUsername = String(username || '').trim().toLowerCase();
  const cleanPassword = String(password || '');
  const cleanDeviceId = String(deviceId || '').trim().slice(0, 64);
  if (!cleanUsername || !cleanPassword) {
    throw new AppError(400, 'يرجى إدخال اسم المستخدم وكلمة المرور', 'MISSING_CREDENTIALS');
  }

  if (cleanDeviceId) {
    await checkDeviceAuthGuardInternal(cleanDeviceId);
  }

  const expiresDate = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 86400 * 1000).toISOString();
  const refreshToken = generateRefreshToken();
  const refreshHash = sha256Hex(refreshToken);
  const sessionId = generateServerId('SES');
  const now = nowIso();

  if (await isPgMode()) {
    const result = await withTransaction(async (client) => {
      const res = await client.query(
        `SELECT * FROM users WHERE LOWER(username) = $1 OR phone = $2 LIMIT 1`,
        [cleanUsername, String(username || '').trim()]
      );
      const row = res.rows[0];
      if (!row) {
        throw new AppError(401, 'بيانات الدخول غير صحيحة', 'INVALID_CREDENTIALS');
      }
      if (row.role === 'customer') {
        const cRes = await client.query(`SELECT account_status FROM customers WHERE user_id = $1 LIMIT 1`, [row.id]);
        const accStatus = String(cRes.rows[0]?.account_status || '').trim();
        if (accStatus === 'pending_activation' || accStatus === 'pending_review') {
          throw new AppError(
            403,
            'حسابك بانتظار موافقة وتفعيل الإدارة، برجاء التواصل مع خدمة العملاء',
            'ACCOUNT_PENDING_ACTIVATION'
          );
        }
        if (accStatus === 'rejected') {
          throw new AppError(
            403,
            'تم رفض طلب تفعيل هذا الحساب، برجاء التواصل مع خدمة العملاء',
            'ACCOUNT_REJECTED'
          );
        }
        if (accStatus === 'suspended' || !row.is_active) {
          throw new AppError(403, 'تم إيقاف هذا الحساب من قِبل الإدارة', 'ACCOUNT_SUSPENDED');
        }
      } else if (!row.is_active) {
        throw new AppError(403, 'تم إيقاف هذا الحساب من قِبل الإدارة', 'ACCOUNT_SUSPENDED');
      }

      const { valid, needsUpgrade } = await verifyPasswordAndCheckUpgrade(cleanPassword, row.password_hash);
      if (!valid) {
        throw new AppError(401, 'بيانات الدخول غير صحيحة', 'INVALID_CREDENTIALS');
      }

      if (needsUpgrade) {
        const newHash = await hashPasswordBcrypt(cleanPassword);
        await client.query(
          `UPDATE users SET password_hash = $1, password_algo = 'bcrypt', last_login = $2, updated_at = $2 WHERE id = $3`,
          [newHash, now, row.id]
        );
      } else {
        await client.query(`UPDATE users SET last_login = $1 WHERE id = $2`, [now, row.id]);
      }

      await client.query(
        `INSERT INTO user_sessions (id, user_id, refresh_token_hash, device_info, device_id, ip_address, expires_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [sessionId, row.id, refreshHash, deviceInfo || '', cleanDeviceId || null, ipAddress || '', expiresDate, now]
      );

      const userObj = mapPgUserRow(row);
      userObj.lastLogin = now;

      if (cleanDeviceId) {
        const devRes = await client.query('SELECT device_id, status FROM paired_devices WHERE device_id = $1 LIMIT 1', [
          cleanDeviceId,
        ]);
        if (devRes.rows[0]) {
          await client.query(
            `UPDATE paired_devices SET linked_user_id = $1, linked_user_name = $2, last_seen_at = $3, ip_address = COALESCE($4, ip_address)
             WHERE device_id = $5`,
            [userObj.id, userObj.fullName, now, ipAddress || null, cleanDeviceId]
          );
        } else {
          const inferredType =
            deviceType || (/iphone|ipad/i.test(deviceInfo) ? 'ios' : /android/i.test(deviceInfo) ? 'android' : /electron|windows/i.test(deviceInfo) ? 'windows' : 'web');
          await client.query(
            `INSERT INTO paired_devices (device_id, device_name, device_type, os_version, app_version, linked_user_id, linked_user_name, connection_mode, server_url_used, ip_address, status, paired_at, last_seen_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'active',$11,$11)`,
            [
              cleanDeviceId,
              String(deviceName || `${userObj.fullName} (${inferredType})`).slice(0, 120),
              inferredType,
              String(osVersion || '').slice(0, 80),
              String(appVersion || '3.0.0').slice(0, 40),
              userObj.id,
              userObj.fullName,
              String(connectionMode || 'local_network').slice(0, 32),
              String(serverUrlUsed || '').slice(0, 300),
              String(ipAddress || '').slice(0, 64),
              now,
            ]
          );
        }
      }

      const profiles = await resolveLinkedProfilesPg(client, userObj);
      return { user: userObj, ...profiles };
    });

    const installationId = await ensureInstallationId();
    const accessToken = signJwt(
      {
        sub: result.user.id,
        role: result.user.role,
        sid: sessionId,
        did: cleanDeviceId || null,
        iid: installationId,
        cid: result.customerProfile?.id || null,
        rid: result.representativeProfile?.id || null,
      },
      ACCESS_TOKEN_TTL_SEC
    );

    await recordAuditLog({
      userId: result.user.id,
      userName: result.user.fullName,
      action: 'تسجيل دخول ناجح',
      module: 'المصادقة',
      recordId: sessionId,
      ipAddress,
      deviceInfo,
    });

    const enrichedUser = {
      ...result.user,
      identityId: result.user.identityId || result.identityId,
      employeeId: result.user.employeeId || result.employeeId,
    };

    return {
      installationId,
      accessToken,
      refreshToken,
      expiresIn: ACCESS_TOKEN_TTL_SEC,
      user: sanitizeUserForRole(enrichedUser),
      identityId: enrichedUser.identityId,
      employeeId: enrichedUser.employeeId,
      linkedRoles: result.linkedRoles || [],
      customerProfile: result.customerProfile,
      representativeProfile: result.representativeProfile,
      linkWarning: result.linkWarning,
    };
  }

  // JSON Ledger fallback
  const found = await withJsonTransaction(async (db) => {
    const rawTrim = String(username || '').trim();
    const user = db.users.find(
      (u) => String(u.username || '').toLowerCase() === cleanUsername || (u.phone && String(u.phone).trim() === rawTrim)
    );
    if (!user) {
      throw new AppError(401, 'بيانات الدخول غير صحيحة', 'INVALID_CREDENTIALS');
    }
    if (user.role === 'customer') {
      const cust = (db.customers || []).find((c) => c && c.userId === user.id);
      const accStatus = String(cust?.accountStatus || '').trim();
      if (accStatus === 'pending_activation' || accStatus === 'pending_review') {
        throw new AppError(
          403,
          'حسابك بانتظار موافقة وتفعيل الإدارة، برجاء التواصل مع خدمة العملاء',
          'ACCOUNT_PENDING_ACTIVATION'
        );
      }
      if (accStatus === 'rejected') {
        throw new AppError(
          403,
          'تم رفض طلب تفعيل هذا الحساب، برجاء التواصل مع خدمة العملاء',
          'ACCOUNT_REJECTED'
        );
      }
      if (accStatus === 'suspended' || !user.isActive) {
        throw new AppError(403, 'تم إيقاف هذا الحساب من قِبل الإدارة', 'ACCOUNT_SUSPENDED');
      }
    } else if (!user.isActive) {
      throw new AppError(403, 'تم إيقاف هذا الحساب من قِبل الإدارة', 'ACCOUNT_SUSPENDED');
    }
    const { valid, needsUpgrade } = await verifyPasswordAndCheckUpgrade(cleanPassword, user.passwordHash);
    if (!valid) {
      throw new AppError(401, 'بيانات الدخول غير صحيحة', 'INVALID_CREDENTIALS');
    }
    if (needsUpgrade) {
      user.passwordHash = await hashPasswordBcrypt(cleanPassword);
      user.passwordAlgo = 'bcrypt';
    }
    user.lastLogin = now;
    if (cleanDeviceId) {
      if (!Array.isArray(db.pairedDevices)) db.pairedDevices = [];
      const existingDev = db.pairedDevices.find((d) => d.deviceId === cleanDeviceId);
      if (existingDev) {
        existingDev.linkedUserId = user.id;
        existingDev.linkedUserName = user.fullName;
        existingDev.lastSeenAt = now;
        if (ipAddress) existingDev.ipAddress = ipAddress;
      } else {
        const inferredType =
          deviceType || (/iphone|ipad/i.test(deviceInfo) ? 'ios' : /android/i.test(deviceInfo) ? 'android' : /electron|windows/i.test(deviceInfo) ? 'windows' : 'web');
        db.pairedDevices.unshift({
          deviceId: cleanDeviceId,
          deviceName: String(deviceName || `${user.fullName} (${inferredType})`).slice(0, 120),
          deviceType: inferredType,
          osVersion: String(osVersion || '').slice(0, 80),
          appVersion: String(appVersion || '3.0.0').slice(0, 40),
          linkedUserId: user.id,
          linkedUserName: user.fullName,
          connectionMode: String(connectionMode || 'local_network').slice(0, 32),
          serverUrlUsed: String(serverUrlUsed || '').slice(0, 300),
          ipAddress: String(ipAddress || '').slice(0, 64),
          status: 'active',
          configVersion: 1,
          pairedAt: now,
          lastSeenAt: now,
        });
      }
    }
    const profiles = resolveLinkedProfilesJson(db, user);
    return { user: structuredClone(user), ...profiles };
  });

  const installationId = await ensureInstallationId();

  await withJsonMutex(async () => {
    const sessions = readJsonSessions().filter((s) => !s.revokedAt && new Date(s.expiresAt).getTime() > Date.now());
    sessions.push({
      id: sessionId,
      userId: found.user.id,
      installationId,
      refreshTokenHash: refreshHash,
      deviceInfo: deviceInfo || '',
      deviceId: cleanDeviceId || '',
      ipAddress: ipAddress || '',
      expiresAt: expiresDate,
      revokedAt: null,
      createdAt: now,
    });
    writeJsonSessions(sessions);
  });

  const accessToken = signJwt(
    {
      sub: found.user.id,
      role: found.user.role,
      sid: sessionId,
      did: cleanDeviceId || null,
      iid: installationId,
      cid: found.customerProfile?.id || null,
      rid: found.representativeProfile?.id || null,
    },
    ACCESS_TOKEN_TTL_SEC
  );

  await recordAuditLog({
    userId: found.user.id,
    userName: found.user.fullName,
    action: 'تسجيل دخول ناجح',
    module: 'المصادقة',
    recordId: sessionId,
    ipAddress,
    deviceInfo,
  });

  const enrichedFoundUser = {
    ...found.user,
    identityId: found.user.identityId || found.identityId,
    employeeId: found.user.employeeId || found.employeeId,
  };

  return {
    installationId,
    accessToken,
    refreshToken,
    expiresIn: ACCESS_TOKEN_TTL_SEC,
    user: sanitizeUserForRole(enrichedFoundUser),
    identityId: enrichedFoundUser.identityId,
    employeeId: enrichedFoundUser.employeeId,
    linkedRoles: found.linkedRoles || [],
    customerProfile: found.customerProfile,
    representativeProfile: found.representativeProfile,
    linkWarning: found.linkWarning,
  };
}

function normalizeRegPhone(raw) {
  return normalizePhoneDigits(raw);
}

function sanitizeRegisterPhoto(raw) {
  if (raw === undefined || raw === null) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return undefined;
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) {
    return trimmed;
  }
  if (/^\/api\/[A-Za-z0-9_./-]+$/.test(trimmed) || /^https:\/\/[^\s"'<>]+$/i.test(trimmed)) {
    return trimmed;
  }
  throw new AppError(
    400,
    'صيغة صورة المحل غير مدعومة أو غير آمنة (يُسمح بصور PNG أو JPG أو WEBP أو رابط HTTPS فقط)',
    'INVALID_CUSTOMER_PHOTO'
  );
}

function customerHasRegPhone(cust, normPhone) {
  if (!normPhone || !cust) return false;
  if (normalizeRegPhone(cust.phone) === normPhone) return true;
  if (normalizeRegPhone(cust.secondary_phone ?? cust.secondaryPhone) === normPhone) return true;
  if (Array.isArray(cust.phones)) {
    return cust.phones.some((p) => normalizeRegPhone(typeof p === 'string' ? p : (p?.number ?? p?.phone)) === normPhone);
  }
  return false;
}

const registrationKeyLocks = new Map();
async function withRegistrationLocks(keys, fn) {
  const uniqueKeys = [...new Set((keys || []).filter(Boolean))].sort();
  if (uniqueKeys.length === 0) return fn();

  const acquireChain = async (idx) => {
    if (idx >= uniqueKeys.length) return fn();
    const key = uniqueKeys[idx];
    const prev = registrationKeyLocks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const nextChain = prev.then(() => gate, () => gate);
    registrationKeyLocks.set(key, nextChain);
    await prev.catch(() => {});
    try {
      return await acquireChain(idx + 1);
    } finally {
      release();
      if (registrationKeyLocks.get(key) === nextChain) {
        registrationKeyLocks.delete(key);
      }
    }
  };

  return acquireChain(0);
}

export async function registerMobileAccount(payload = {}, meta = {}) {
  const role = String(payload.role || '').trim();
  if (role !== 'customer' && role !== 'representative') {
    throw new AppError(403, 'التسجيل الذاتي متاح لحسابات العملاء والمناديب فقط', 'FORBIDDEN_REGISTER_ROLE');
  }

  const fullName = String(payload.fullName || '').trim();
  const username = String(payload.username || '').trim();
  const cleanUsernameLower = username.toLowerCase();
  const password = String(payload.password || '');
  const phone = String(payload.phone || '').trim();
  const address = String(payload.address || '').trim();
  const shopName = String(payload.shopName || '').trim();
  const governorate = String(payload.governorate || '').trim();
  const governorateIdInput = String(payload.governorateId || '').trim();
  const cityIdInput = String(payload.cityId || '').trim();
  const neighborhoodIdInput = String(payload.neighborhoodId || '').trim();
  const neighborhoodNameInput = String(payload.neighborhoodName || payload.neighborhood || '').trim();
  const area = String(payload.area || neighborhoodNameInput || '').trim();
  const vehicleNumber = String(payload.vehicleNumber || '').trim();
  const submittedRouteId = String(payload.proposedRouteId || payload.salesRouteId || payload.routeId || '').trim() || null;
  const proposedRouteId = submittedRouteId;
  const nationalId = String(payload.nationalId || '').trim().slice(0, 32);
  const PENDING_ACTIVATION_MESSAGE =
    'تم استلام بيانات تسجيلك بنجاح. برجاء التواصل مع خدمة العملاء لتفعيل حسابك والاستمتاع بخدمات تجارتي ستور.';
  const isPendingCustomer = role === 'customer';
  const parsedGeo = role === 'customer'
    ? resolveCustomerGeoInput({
        geoCoordinates: payload.geoCoordinates,
        latitude: payload.latitude,
        longitude: payload.longitude,
        city: payload.city || area,
        locationCapturedAt: payload.locationCapturedAt,
      })
    : { geoCoordinates: undefined, latitude: undefined, longitude: undefined, city: undefined, locationCapturedAt: undefined };
  const geoCoordinates = parsedGeo.geoCoordinates || '';
  const safeShopPhoto = role === 'customer' ? sanitizeRegisterPhoto(payload.shopPhoto ?? payload.photo) : undefined;
  const regPhones = role === 'customer'
    ? normalizeCustomerPhonesList(Array.isArray(payload.phones) ? payload.phones : [], phone, '')
    : [];
  const cleanDeviceId = String(payload.deviceId || meta.deviceId || '').trim().slice(0, 64);

  if (fullName.length < 2) {
    throw new AppError(400, 'يرجى إدخال الاسم الكامل (حرفين على الأقل)', 'INVALID_NAME');
  }
  if (username.length < 3) {
    throw new AppError(400, 'اسم المستخدم يجب أن لا يقل عن 3 أحرف', 'INVALID_USERNAME');
  }
  if (password.length < 6) {
    throw new AppError(400, 'كلمة المرور يجب أن لا تقل عن 6 أحرف', 'WEAK_PASSWORD');
  }
  if (!phone) {
    throw new AppError(400, 'يرجى إدخال رقم الهاتف للتسجيل', 'PHONE_REQUIRED');
  }

  if (cleanDeviceId) {
    await checkDeviceAuthGuardInternal(cleanDeviceId);
  }

  const rawIdemKey = String(payload.idempotencyKey || payload.operationId || meta.idempotencyKey || '').trim();
  const scopedIdem = buildScopedIdemKey('POST /api/auth/register', { id: 'anon' }, rawIdemKey);
  const normPhone = normalizeRegPhone(phone);
  if (!/^01[0-9]{9}$/.test(normPhone)) {
    throw new AppError(400, 'رقم الهاتف يجب أن يتكون من 11 رقمًا ويبدأ بـ 01', 'INVALID_PHONE_FORMAT');
  }
  const payloadDigest = sha256Hex(`${role}::${cleanUsernameLower}::${normPhone}`);
  const installationId = await ensureInstallationId();

  const passwordHash = await hashPasswordBcrypt(password);
  const userId = generateServerId('USR');
  const sessionId = generateServerId('SES');
  const refreshToken = generateRefreshToken();
  const refreshHash = sha256Hex(refreshToken);
  const expiresDate = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 86400 * 1000).toISOString();
  const now = nowIso();
  const fallbackPermissions = resolveDefaultPermissionsForRole(role, {});

  const lockKeys = [
    `u:${cleanUsernameLower}`,
    normPhone ? `p:${normPhone}` : '',
  ];

  return withRegistrationLocks(lockKeys, async () => {
  if (await isPgMode()) {
    const preDup = scopedIdem ? await findPgIdempotency(getPool(), scopedIdem) : null;
    if (preDup?.response && preDup.payloadDigest === payloadDigest) {
      return preDup.response;
    }

    let result;
    try {
      result = await withTransaction(async (client) => {
        // Cross-process PostgreSQL transaction advisory locks on username & phone
        await acquirePgTxAdvisoryLock(client, 849202, toAdvisoryLockInt32(`u:${cleanUsernameLower}`));
        if (normPhone) {
          await acquirePgTxAdvisoryLock(client, 849203, toAdvisoryLockInt32(`p:${normPhone}`));
          if (!isUsingInjectedPool()) {
            await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`tejarty-global-phone:${normPhone}`]);
          }
        }

        if (scopedIdem) {
          const txDup = await findPgIdempotency(client, scopedIdem);
          if (txDup?.response && txDup.payloadDigest === payloadDigest) {
            return { deduplicated: true, response: txDup.response };
          }
        }

        const dupUser = await client.query(`SELECT id FROM users WHERE LOWER(username) = $1 LIMIT 1`, [cleanUsernameLower]);
        if (dupUser.rows[0]) {
          throw new AppError(409, 'اسم المستخدم مسجل مسبقًا، يرجى اختيار اسم آخر أو تسجيل الدخول', 'DUPLICATE_USERNAME');
        }
        if (normPhone) {
          const dupPhoneUser = await client.query(
            `SELECT id FROM users WHERE normalized_phone = $1 AND normalized_phone <> '' LIMIT 1`,
            [normPhone]
          );
          if (dupPhoneUser.rows[0]) {
            throw new AppError(
              409,
              role === 'representative' ? REP_PHONE_CONFLICT_WARNING : CUSTOMER_PHONE_CONFLICT_WARNING,
              role === 'representative' ? 'REP_PHONE_CONFLICT' : 'CUSTOMER_PHONE_CONFLICT'
            );
          }
          await assertCrossRolePhoneUniquePgTx(client, {
            entityType: role,
            phone,
            linkedUserId: userId,
          });
        }

        let customerProfile = null;
        let representativeProfile = null;
        const userNotes = 'حساب مسجل ذاتيًا عبر الموبايل';
        let lockedUnlinkedCustomer = null;
        let lockedUnlinkedRep = null;
        const { variants: phoneVariants, suffixPattern } = buildPhoneLookupVariants(phone);

        if (role === 'customer') {
          if (normPhone) {
            const custWhereParts = [`normalized_phone = $1`];
            const custParams = [normPhone];
            if (phoneVariants.length > 0) {
              const placeholders = phoneVariants
                .map((v) => {
                  custParams.push(v);
                  return `$${custParams.length}`;
                })
                .join(', ');
              custWhereParts.push(`phone IN (${placeholders})`);
              custWhereParts.push(`secondary_phone IN (${placeholders})`);
            }
            if (suffixPattern) {
              custParams.push(suffixPattern);
              custWhereParts.push(`CAST(phones AS TEXT) LIKE $${custParams.length}`);
            }
            const custCandRes = await client.query(
              `SELECT id, user_id, phone, secondary_phone, phones FROM customers WHERE ${custWhereParts.join(' OR ')} ORDER BY id ASC`,
              custParams
            );
            const candIds = custCandRes.rows
              .filter((c) => customerHasRegPhone(c, normPhone))
              .map((c) => c.id)
              .sort();
            const lockedCusts = [];
            for (const cid of candIds) {
              const r = await client.query(`SELECT * FROM customers WHERE id = $1 FOR UPDATE`, [cid]);
              if (r.rows[0]) lockedCusts.push(r.rows[0]);
            }
            const allMatches = lockedCusts.filter((c) => customerHasRegPhone(c, normPhone));
            const hasAlreadyLinkedMatch = allMatches.some((c) => Boolean(c.user_id));

            if (allMatches.length > 1 || hasAlreadyLinkedMatch) {
              throw new AppError(409, CUSTOMER_PHONE_CONFLICT_WARNING, 'CUSTOMER_PHONE_CONFLICT');
            }
            const unlinkedMatches = allMatches.filter((c) => !c.user_id);
            if (unlinkedMatches.length === 1) {
              lockedUnlinkedCustomer = unlinkedMatches[0];
            }
          }
        } else {
          if (normPhone) {
            const repWhereParts = [`normalized_phone = $1`];
            const repParams = [normPhone];
            if (phoneVariants.length > 0) {
              const placeholders = phoneVariants
                .map((v) => {
                  repParams.push(v);
                  return `$${repParams.length}`;
                })
                .join(', ');
              repWhereParts.push(`phone IN (${placeholders})`);
            }
            const repCandRes = await client.query(
              `SELECT id, user_id, phone FROM representatives WHERE ${repWhereParts.join(' OR ')} ORDER BY id ASC`,
              repParams
            );
            const candIds = repCandRes.rows
              .filter((r) => normalizeRegPhone(r.phone) === normPhone)
              .map((r) => r.id)
              .sort();
            const lockedReps = [];
            for (const rid of candIds) {
              const r = await client.query(`SELECT * FROM representatives WHERE id = $1 FOR UPDATE`, [rid]);
              if (r.rows[0]) lockedReps.push(r.rows[0]);
            }
            const repMatches = lockedReps.filter((r) => normalizeRegPhone(r.phone) === normPhone);
            const hasAlreadyLinkedRep = repMatches.some((r) => Boolean(r.user_id));

            if (repMatches.length > 1 || hasAlreadyLinkedRep) {
              throw new AppError(409, REP_PHONE_CONFLICT_WARNING, 'REP_PHONE_CONFLICT');
            }
            const unlinkedReps = repMatches.filter((r) => !r.user_id);
            if (unlinkedReps.length === 1) {
              lockedUnlinkedRep = unlinkedReps[0];
            }
          }
        }

        const sysPresetRes = await client.query(`SELECT extra_settings, customer_service_phone, customer_service_whatsapp, customer_service_message FROM system_settings LIMIT 1`);
        const sysRow = sysPresetRes.rows[0] || {};
        const livePermissions = resolveDefaultPermissionsForRole(role, sysRow.extra_settings || fallbackPermissions);

        let geoResolved = {
          governorateId: null,
          governorateName: governorate,
          cityId: null,
          cityName: parsedGeo.city || '',
          neighborhoodId: null,
          neighborhoodName: neighborhoodNameInput || area || '',
        };
        let autoRouteInfo = null;
        let effectiveSalesRouteId = null;
        let effectiveAssignedRepId = null;
        let effectiveRouteStatus = 'unassigned';
        let effectiveProposedRouteId = proposedRouteId;

        if (isPendingCustomer) {
          if (neighborhoodIdInput || cityIdInput || governorateIdInput) {
            geoResolved = await resolveGeoSelectionIds(
              {
                governorateId: governorateIdInput,
                governorate,
                cityId: cityIdInput,
                city: payload.city || area,
                neighborhoodId: neighborhoodIdInput,
                neighborhood: neighborhoodNameInput || area,
              },
              client
            );

            // When a client submits canonical geo IDs, every supplied ID must
            // resolve to that exact record. Do not silently recover a stale or
            // cross-city neighborhood ID by matching its display name.
            if (
              (governorateIdInput && geoResolved.governorateId !== governorateIdInput) ||
              (cityIdInput && geoResolved.cityId !== cityIdInput) ||
              (neighborhoodIdInput && geoResolved.neighborhoodId !== neighborhoodIdInput)
            ) {
              throw new AppError(
                400,
                'بيانات الموقع الجغرافي غير متطابقة. حدّث المحافظة والمدينة والحي ثم حاول التسجيل مرة أخرى.',
                'INVALID_GEO_SELECTION'
              );
            }
          }

          if (geoResolved.neighborhoodId) {
            const resolved = await resolveRouteByGeoIds(
              {
                governorateId: geoResolved.governorateId,
                cityId: geoResolved.cityId,
                neighborhoodId: geoResolved.neighborhoodId,
              },
              client
            );
            if (submittedRouteId && (!resolved.assigned || submittedRouteId !== resolved.route?.id)) {
              throw new AppError(
                403,
                'لا يمكن اختيار أو تعديل خط السير يدويًا؛ يتم تحديده تلقائيًا من قِبل الإدارة حسب الحي المختار',
                'ROUTE_TAMPERING_REJECTED'
              );
            }
            effectiveSalesRouteId = resolved.assigned ? resolved.route.id : null;
            effectiveAssignedRepId = resolved.assigned ? (resolved.route.representativeId || null) : null;
            effectiveRouteStatus = resolved.assigned ? 'auto_assigned' : 'unassigned';
            effectiveProposedRouteId = null;
            autoRouteInfo = {
              assigned: Boolean(resolved.assigned),
              // Internal route IDs/names and representative identity stay server-side.
              route: null,
              message: resolved.assigned
                ? 'تم تحديد التغطية الجغرافية بنجاح'
                : 'سيتم مراجعة التغطية الجغرافية من الإدارة',
            };
          } else if (proposedRouteId) {
            const rCheck = await client.query(
              `SELECT id, status, visible_on_registration FROM sales_routes WHERE id = $1 LIMIT 1`,
              [proposedRouteId]
            );
            if (!rCheck.rows[0] || rCheck.rows[0].status !== 'active' || rCheck.rows[0].visible_on_registration === false) {
              throw new AppError(400, 'خط السير المحدد غير متاح للتسجيل حاليًا', 'INVALID_PROPOSED_ROUTE');
            }
          }
        }

        await client.query(
          `INSERT INTO users (id, full_name, username, password_hash, password_algo, phone, normalized_phone, address, notes, role, job_title, department, is_active, must_change_password, permissions, created_at)
           VALUES ($1,$2,$3,$4,'bcrypt',$5,$6,$7,$8,$9,$10,$11,$12,FALSE,$13,$14)`,
          [
            userId,
            fullName,
            username,
            passwordHash,
            phone,
            normPhone,
            address,
            userNotes,
            role,
            role === 'representative' ? 'مندوب مبيعات' : 'عميل',
            role === 'representative' ? 'المندوبون' : 'العملاء',
            !isPendingCustomer,
            JSON.stringify(livePermissions),
            now,
          ]
        );

        if (role === 'customer') {
          const finalGovName = geoResolved.governorateName || governorate;
          const finalCityName = geoResolved.cityName || parsedGeo.city || '';
          const finalAreaName = geoResolved.neighborhoodName || area || null;
          if (lockedUnlinkedCustomer) {
            const target = lockedUnlinkedCustomer;
            const mergedPhones = normalizeCustomerPhonesList(target.phones, phone || target.phone || '', target.secondary_phone || '');
            const mergedPrimary = mergedPhones.find((p) => p.isPrimary)?.number || target.phone || phone || '';
            const nextLat = parsedGeo.latitude ?? target.latitude ?? null;
            const nextLng = parsedGeo.longitude ?? target.longitude ?? null;
            const nextCity = finalCityName || target.city || '';
            const nextCapturedAt = parsedGeo.locationCapturedAt || target.location_captured_at || null;
            const nextSalesRouteId = geoResolved.neighborhoodId ? effectiveSalesRouteId : (target.sales_route_id || null);
            const nextRouteStatus = geoResolved.neighborhoodId ? effectiveRouteStatus : (target.route_assignment_status || 'unassigned');
            const nextAssignedRepId = geoResolved.neighborhoodId
              ? (effectiveAssignedRepId || target.assigned_rep_id || null)
              : (target.assigned_rep_id || null);
            await client.query(
              `UPDATE customers SET user_id = $1, normalized_phone = $2, shop_name = $3, shop_photo = $4, photo = $4, address = $5, governorate = $6, area = $7, city = $8, geo_coordinates = $9, latitude = $10, longitude = $11, location_captured_at = $12, phones = $13, account_status = 'pending_activation', proposed_route_id = COALESCE($14, proposed_route_id), national_id = COALESCE($15, national_id), governorate_id = COALESCE($16, governorate_id), city_id = COALESCE($17, city_id), neighborhood_id = COALESCE($18, neighborhood_id), neighborhood_name = COALESCE($19, neighborhood_name), sales_route_id = $20, route_assignment_status = $21, assigned_rep_id = COALESCE($22, assigned_rep_id), updated_at = $23 WHERE id = $24`,
              [
                userId,
                normalizeRegPhone(mergedPrimary) || normPhone,
                shopName || target.shop_name || null,
                safeShopPhoto || target.shop_photo || target.photo || null,
                address || target.address || '',
                finalGovName || target.governorate || '',
                finalAreaName || target.area || null,
                nextCity,
                geoCoordinates || target.geo_coordinates || null,
                nextLat,
                nextLng,
                nextCapturedAt,
                JSON.stringify(mergedPhones),
                effectiveProposedRouteId,
                nationalId || null,
                geoResolved.governorateId || null,
                geoResolved.cityId || null,
                geoResolved.neighborhoodId || null,
                geoResolved.neighborhoodName || null,
                nextSalesRouteId,
                nextRouteStatus,
                nextAssignedRepId,
                now,
                target.id,
              ]
            );
            if (geoResolved.neighborhoodId && nextSalesRouteId && nextSalesRouteId !== target.sales_route_id) {
              await client.query(
                `INSERT INTO customer_route_history (id, customer_id, from_route_id, from_route_name, to_route_id, to_route_name, changed_by_user_id, changed_by_name, reason, changed_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
                [
                  generateServerId('CRH'),
                  target.id,
                  target.sales_route_id || null,
                  '',
                  nextSalesRouteId,
                  autoRouteInfo?.route?.name || '',
                  userId,
                  fullName,
                  'ربط جغرافي تلقائي عند التسجيل',
                  now,
                ]
              );
            }
            const refreshed = await client.query(`SELECT * FROM customers WHERE id = $1 LIMIT 1`, [target.id]);
            customerProfile = mapPgCustomerRow(refreshed.rows[0]);
            if (customerProfile && autoRouteInfo?.route?.name) {
              customerProfile.salesRouteName = autoRouteInfo.route.name;
            }
          } else {
            const custId = generateServerId('CUS');
            const custCode = `CUS-${String(Date.now()).slice(-5)}-${Math.floor(10 + Math.random() * 89)}`;
            const initialPhones = regPhones.length > 0 ? regPhones : normalizeCustomerPhonesList([], phone, '');
            const primaryRegPhone = initialPhones.find((p) => p.isPrimary)?.number || initialPhones[0]?.number || phone;
            const secondaryRegPhone = initialPhones.find((p) => !p.isPrimary && p.number !== primaryRegPhone)?.number || null;
            await client.query(
              `INSERT INTO customers (id, code, user_id, name, phone, normalized_phone, secondary_phone, phones, shop_name, shop_photo, photo, address, shop_address, governorate, area, city, geo_coordinates, latitude, longitude, location_captured_at, opening_balance, current_balance, notes, status, account_status, proposed_route_id, national_id, governorate_id, city_id, neighborhood_id, neighborhood_name, sales_route_id, route_assignment_status, assigned_rep_id, created_at, updated_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,$11,$12,$13,$14,$15,$16,$17,$18,0,0,'عميل مسجل ذاتيًا عبر التطبيق','active','pending_activation',$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$28)`,
              [
                custId,
                custCode,
                userId,
                fullName,
                primaryRegPhone,
                normalizeRegPhone(primaryRegPhone) || normPhone,
                secondaryRegPhone,
                JSON.stringify(initialPhones),
                shopName || null,
                safeShopPhoto || null,
                address,
                finalGovName,
                finalAreaName,
                finalCityName,
                geoCoordinates || null,
                parsedGeo.latitude ?? null,
                parsedGeo.longitude ?? null,
                parsedGeo.locationCapturedAt || null,
                effectiveProposedRouteId,
                nationalId || '',
                geoResolved.governorateId || null,
                geoResolved.cityId || null,
                geoResolved.neighborhoodId || null,
                geoResolved.neighborhoodName || '',
                effectiveSalesRouteId,
                effectiveRouteStatus,
                effectiveAssignedRepId,
                now,
              ]
            );
            if (effectiveSalesRouteId) {
              await client.query(
                `INSERT INTO customer_route_history (id, customer_id, from_route_id, from_route_name, to_route_id, to_route_name, changed_by_user_id, changed_by_name, reason, changed_at)
                 VALUES ($1,$2,NULL,'',$3,$4,$5,$6,$7,$8)`,
                [
                  generateServerId('CRH'),
                  custId,
                  effectiveSalesRouteId,
                  autoRouteInfo?.route?.name || '',
                  userId,
                  fullName,
                  'ربط جغرافي تلقائي عند التسجيل',
                  now,
                ]
              );
            }
            const refreshed = await client.query(`SELECT * FROM customers WHERE id = $1 LIMIT 1`, [custId]);
            customerProfile = mapPgCustomerRow(refreshed.rows[0]);
            if (customerProfile && autoRouteInfo?.route?.name) {
              customerProfile.salesRouteName = autoRouteInfo.route.name;
            }
          }
        } else if (role === 'representative') {
          if (lockedUnlinkedRep) {
            const targetRep = lockedUnlinkedRep;
            let targetWhId = targetRep.warehouse_id || null;
            if (!targetWhId) {
              targetWhId = generateServerId('WH');
              const vanCode = `VAN-${String(Date.now()).slice(-4)}-${Math.floor(10 + Math.random() * 89)}`;
              const vanName = `سيارة المندوب - ${targetRep.name || fullName}`;
              await client.query(
                `INSERT INTO warehouses (id, name, code, location, manager_name, phone, is_default, status, created_at)
                 VALUES ($1,$2,$3,'مخزون سيارة مندوب',$4,$5,FALSE,'active',$6)`,
                [targetWhId, vanName, vanCode, targetRep.name || fullName, phone, now]
              );
            }
            const nextRepPhone = phone || targetRep.phone || '';
            await client.query(
              `UPDATE representatives SET user_id = $1, phone = COALESCE($2, phone), normalized_phone = $3, vehicle_number = COALESCE($4, vehicle_number), warehouse_id = $5 WHERE id = $6`,
              [userId, phone || null, normalizeRegPhone(nextRepPhone) || normPhone, vehicleNumber || null, targetWhId, targetRep.id]
            );
            const refreshedRep = await client.query(`SELECT * FROM representatives WHERE id = $1 LIMIT 1`, [targetRep.id]);
            const rr = refreshedRep.rows[0];
            representativeProfile = {
              id: rr.id,
              userId: rr.user_id,
              name: rr.name,
              phone: rr.phone || '',
              vehicleNumber: rr.vehicle_number || '',
              warehouseId: rr.warehouse_id || undefined,
              currentBalance: Number(rr.current_balance || 0),
              status: rr.status || 'active',
            };
          } else {
            const vanId = generateServerId('WH');
            const vanCode = `VAN-${String(Date.now()).slice(-4)}-${Math.floor(10 + Math.random() * 89)}`;
            const vanName = `سيارة المندوب - ${fullName}`;
            await client.query(
              `INSERT INTO warehouses (id, name, code, location, manager_name, phone, is_default, status, created_at)
               VALUES ($1,$2,$3,'مخزون سيارة مندوب',$4,$5,FALSE,'active',$6)`,
              [vanId, vanName, vanCode, fullName, phone, now]
            );
            const repId = generateServerId('REP');
            const repCode = `REP-${String(Date.now()).slice(-5)}`;
            await client.query(
              `INSERT INTO representatives (id, code, user_id, name, phone, normalized_phone, vehicle_number, address, opening_balance, current_balance, commission_rate, warehouse_id, notes, status, created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,0,0,$9,'مندوب مسجل ذاتيًا عبر التطبيق','active',$10)`,
              [repId, repCode, userId, fullName, phone, normPhone, vehicleNumber, address, vanId, now]
            );
            representativeProfile = {
              id: repId,
              userId,
              name: fullName,
              phone,
              vehicleNumber,
              warehouseId: vanId,
              currentBalance: 0,
              status: 'active',
            };
          }
        }

        if (!isPendingCustomer) {
          await client.query(
            `INSERT INTO user_sessions (id, user_id, refresh_token_hash, device_info, device_id, ip_address, expires_at, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [sessionId, userId, refreshHash, meta.deviceInfo || '', cleanDeviceId || null, meta.ipAddress || '', expiresDate, now]
          );

          if (cleanDeviceId) {
            const devRes = await client.query(`SELECT device_id FROM paired_devices WHERE device_id = $1 LIMIT 1`, [cleanDeviceId]);
            if (devRes.rows[0]) {
              await client.query(
                `UPDATE paired_devices SET linked_user_id = $1, linked_user_name = $2, last_seen_at = $3 WHERE device_id = $4`,
                [userId, fullName, now, cleanDeviceId]
              );
            } else {
              const inferredType =
                payload.deviceType || (/iphone|ipad/i.test(meta.deviceInfo || '') ? 'ios' : /android/i.test(meta.deviceInfo || '') ? 'android' : 'web');
              await client.query(
                `INSERT INTO paired_devices (device_id, device_name, device_type, linked_user_id, linked_user_name, connection_mode, server_url_used, ip_address, status, paired_at, last_seen_at)
                 VALUES ($1,$2,$3,$4,$5,'local_network',$6,$7,'active',$8,$8)`,
                [cleanDeviceId, payload.deviceName || `${fullName} (${inferredType})`, inferredType, userId, fullName, payload.serverUrlUsed || '', meta.ipAddress || '', now]
              );
            }
          }
        }

        let sharedIdentityId =
          lockedUnlinkedCustomer?.identity_id ||
          lockedUnlinkedRep?.identity_id ||
          null;

        if (!sharedIdentityId && lockedUnlinkedCustomer) {
          sharedIdentityId = await attachRecordToIdentityPgTx(client, {
            entityType: 'customer',
            entityId: lockedUnlinkedCustomer.id,
            fullName: lockedUnlinkedCustomer.name || fullName,
            phone: lockedUnlinkedCustomer.phone || phone,
            address: lockedUnlinkedCustomer.address || address,
            isPrimary: false,
            now,
          });
        } else if (!sharedIdentityId && lockedUnlinkedRep) {
          sharedIdentityId = await attachRecordToIdentityPgTx(client, {
            entityType: 'representative',
            entityId: lockedUnlinkedRep.id,
            fullName: lockedUnlinkedRep.name || fullName,
            phone: lockedUnlinkedRep.phone || phone,
            address: lockedUnlinkedRep.address || address,
            isPrimary: false,
            now,
          });
        }

        sharedIdentityId = await attachRecordToIdentityPgTx(client, {
          entityType: 'user',
          entityId: userId,
          roleKey: 'user',
          fullName,
          phone,
          address,
          explicitIdentityId: sharedIdentityId,
          isPrimary: true,
          now,
        });

        if (customerProfile?.id) {
          await attachRecordToIdentityPgTx(client, {
            entityType: 'customer',
            entityId: customerProfile.id,
            roleKey: 'customer',
            fullName: customerProfile.name || fullName,
            phone: customerProfile.phone || phone,
            address: customerProfile.address || address,
            explicitIdentityId: sharedIdentityId,
            now,
          });
          customerProfile.identityId = sharedIdentityId;
        }
        if (representativeProfile?.id) {
          await attachRecordToIdentityPgTx(client, {
            entityType: 'representative',
            entityId: representativeProfile.id,
            roleKey: 'representative',
            fullName: representativeProfile.name || fullName,
            phone: representativeProfile.phone || phone,
            address: address || '',
            explicitIdentityId: sharedIdentityId,
            now,
          });
          representativeProfile.identityId = sharedIdentityId;
        }

        const uRes = await client.query(`SELECT * FROM users WHERE id = $1 LIMIT 1`, [userId]);
        const mappedUser = mapPgUserRow(uRes.rows[0]);
        mappedUser.identityId = mappedUser.identityId || sharedIdentityId;
        const idCtx = await resolveIdentityContextForUserPg(client, mappedUser);
        const accessToken = isPendingCustomer
          ? null
          : signJwt(
              {
                sub: mappedUser.id,
                role: mappedUser.role,
                sid: sessionId,
                did: cleanDeviceId || null,
                iid: installationId,
                cid: customerProfile?.id || null,
                rid: representativeProfile?.id || null,
              },
              ACCESS_TOKEN_TTL_SEC
            );
        const response = isPendingCustomer
          ? {
              installationId,
              pendingActivation: true,
              accountStatus: 'pending_activation',
              message: sysRow.customer_service_message || PENDING_ACTIVATION_MESSAGE,
              customerService: {
                phone: sysRow.customer_service_phone || '',
                whatsapp: sysRow.customer_service_whatsapp || '',
                message: sysRow.customer_service_message || PENDING_ACTIVATION_MESSAGE,
              },
              accessToken: null,
              refreshToken: null,
              expiresIn: 0,
              user: sanitizeUserForRole(mappedUser),
              identityId: idCtx.identityId,
              employeeId: idCtx.employeeId,
              linkedRoles: idCtx.linkedRoles,
              customerProfile: sanitizeCustomerProfileForSelf(customerProfile),
              routeInfo: autoRouteInfo,
              representativeProfile: null,
              linkWarning: null,
            }
          : {
              installationId,
              accessToken,
              refreshToken,
              expiresIn: ACCESS_TOKEN_TTL_SEC,
              user: sanitizeUserForRole(mappedUser),
              identityId: idCtx.identityId,
              employeeId: idCtx.employeeId,
              linkedRoles: idCtx.linkedRoles,
              customerProfile: sanitizeCustomerProfileForSelf(customerProfile),
              representativeProfile,
              linkWarning: null,
            };
        if (scopedIdem) {
          await savePgIdempotency(client, scopedIdem, { id: mappedUser.id }, 'POST /api/auth/register', {
            payloadDigest,
            response,
          });
        }
        return { deduplicated: false, user: mappedUser, response };
      });
    } catch (err) {
      if (err?.code === 'CUSTOMER_PHONE_CONFLICT' || err?.code === 'REP_PHONE_CONFLICT') {
        await recordAuditLog({
          userId: null,
          userName: fullName,
          action:
            err.code === 'REP_PHONE_CONFLICT'
              ? `رفض تسجيل ذاتي لتعارض رقم هاتف مندوب (${phone})`
              : `رفض تسجيل ذاتي لتعارض رقم هاتف عميل (${phone})`,
          module: 'المصادقة',
          recordId: cleanDeviceId || username,
          notes: err.message,
          ipAddress: meta.ipAddress,
          deviceInfo: meta.deviceInfo,
        });
        throw err;
      }
      if (scopedIdem && (err?.code === 'DUPLICATE_USERNAME' || err?.code === '23505')) {
        const racedDup = await findPgIdempotency(getPool(), scopedIdem);
        if (racedDup?.response && racedDup.payloadDigest === payloadDigest) {
          return racedDup.response;
        }
      }
      if (err?.code === '23505') {
        const constraint = String(err?.constraint || '').toLowerCase();
        const detail = String(err?.detail || err?.message || '').toLowerCase();
        if (constraint.includes('norm_phone') || detail.includes('normalized_phone')) {
          throw new AppError(
            409,
            role === 'representative' ? REP_PHONE_CONFLICT_WARNING : CUSTOMER_PHONE_CONFLICT_WARNING,
            role === 'representative' ? 'REP_PHONE_CONFLICT' : 'CUSTOMER_PHONE_CONFLICT'
          );
        }
        throw new AppError(409, 'اسم المستخدم مسجل مسبقًا، يرجى اختيار اسم آخر أو تسجيل الدخول', 'DUPLICATE_USERNAME');
      }
      throw err;
    }

    if (result.deduplicated) {
      return result.response;
    }

    await recordAuditLog({
      userId: result.user.id,
      userName: result.user.fullName,
      action: `تسجيل ذاتي لحساب ${role === 'representative' ? 'مندوب' : 'عميل'} (${result.user.username})`,
      module: 'المصادقة',
      recordId: result.user.id,
      ipAddress: meta.ipAddress,
      deviceInfo: meta.deviceInfo,
    });

    if (isPendingCustomer && result.response?.customerProfile?.id) {
      const custP = result.response.customerProfile;
      await recordCustomerActivationLog({
        customerId: custP.id,
        userId: result.user.id,
        action: 'registered',
        previousStatus: null,
        newStatus: 'pending_activation',
        actorUserId: result.user.id,
        actorName: result.user.fullName,
      }).catch(() => {});
      await emitCentralNotification({
        recipientRole: 'admin',
        type: 'customer_registered',
        severity: 'info',
        title: `تسجيل عميل جديد (${result.user.fullName})`,
        body: `الهاتف: ${custP.phone || result.user.phone || '-'} — بانتظار التفعيل`,
        entityType: 'customer',
        entityId: custP.id,
        actionRoute: 'customers',
        dedupKey: `cust-reg-${custP.id}`,
        metadata: { customerId: custP.id, phone: custP.phone || result.user.phone || '', accountStatus: 'pending_activation' },
      }).catch(() => {});
      await emitCentralNotification({
        recipientRole: 'customer',
        recipientUserId: result.user.id,
        recipientCustomerId: custP.id,
        type: 'registration_received',
        severity: 'info',
        title: 'تم استلام طلب تسجيل حسابك',
        body: 'أهلاً بك في تجارتي ستور! حسابك حالياً بانتظار تفعيل الإدارة ويمكنك التواصل مع خدمة العملاء.',
        entityType: 'account_status',
        entityId: custP.id,
        actionRoute: 'support',
        dedupKey: `cust-welcome-${custP.id}`,
        metadata: { accountStatus: 'pending_activation' },
      }).catch(() => {});
    }

    return result.response;
  }

  // JSON Ledger mode
  let found;
  try {
    found = await withJsonTransaction(async (db) => {
      if (scopedIdem) {
        const dup = findJsonIdempotency(scopedIdem);
        if (dup?.response && dup.payloadDigest === payloadDigest) {
          return { deduplicated: true, response: dup.response };
        }
      }

      if ((db.users || []).some((u) => String(u.username || '').toLowerCase() === cleanUsernameLower)) {
        throw new AppError(409, 'اسم المستخدم مسجل مسبقًا، يرجى اختيار اسم آخر أو تسجيل الدخول', 'DUPLICATE_USERNAME');
      }
      if (normPhone && (db.users || []).some((u) => normalizeRegPhone(u.phone) === normPhone)) {
        throw new AppError(
          409,
          role === 'representative' ? REP_PHONE_CONFLICT_WARNING : CUSTOMER_PHONE_CONFLICT_WARNING,
          role === 'representative' ? 'REP_PHONE_CONFLICT' : 'CUSTOMER_PHONE_CONFLICT'
        );
      }
      if (normPhone) {
        assertCrossRolePhoneUniqueJsonTx(db, { entityType: role, phone, linkedUserId: userId });
      }

      let customerProfile = null;
      let representativeProfile = null;
      const userNotes = 'حساب مسجل ذاتيًا عبر الموبايل';

      if (role === 'customer') {
        const allMatches = normPhone
          ? (db.customers || []).filter((c) => customerHasRegPhone(c, normPhone))
          : [];
        const hasAlreadyLinkedMatch = allMatches.some((c) => Boolean(c.userId));
        if (allMatches.length > 1 || hasAlreadyLinkedMatch) {
          throw new AppError(409, CUSTOMER_PHONE_CONFLICT_WARNING, 'CUSTOMER_PHONE_CONFLICT');
        }
      } else {
        const repMatches = normPhone
          ? (db.representatives || []).filter((r) => normalizeRegPhone(r.phone) === normPhone)
          : [];
        const hasAlreadyLinkedRep = repMatches.some((r) => Boolean(r.userId));
        if (repMatches.length > 1 || hasAlreadyLinkedRep) {
          throw new AppError(409, REP_PHONE_CONFLICT_WARNING, 'REP_PHONE_CONFLICT');
        }
      }

      let geoResolvedJson = {
        governorateId: null,
        governorateName: governorate,
        cityId: null,
        cityName: parsedGeo.city || '',
        neighborhoodId: null,
        neighborhoodName: neighborhoodNameInput || area || '',
      };
      let autoRouteInfoJson = null;
      let effectiveSalesRouteIdJson = undefined;
      let effectiveAssignedRepIdJson = undefined;
      let effectiveRouteStatusJson = 'unassigned';
      let effectiveProposedRouteIdJson = proposedRouteId || undefined;

      if (isPendingCustomer) {
        if (neighborhoodIdInput || cityIdInput || governorateIdInput) {
          geoResolvedJson = await resolveGeoSelectionIds(
            {
              governorateId: governorateIdInput,
              governorate,
              cityId: cityIdInput,
              city: payload.city || area,
              neighborhoodId: neighborhoodIdInput,
              neighborhood: neighborhoodNameInput || area,
            },
            null,
            db
          );

          // Apply the same canonical-ID consistency checks in JSON fallback
          // as PostgreSQL mode; never recover a stale ID by display-name match.
          if (
            (governorateIdInput && geoResolvedJson.governorateId !== governorateIdInput) ||
            (cityIdInput && geoResolvedJson.cityId !== cityIdInput) ||
            (neighborhoodIdInput && geoResolvedJson.neighborhoodId !== neighborhoodIdInput)
          ) {
            throw new AppError(
              400,
              'بيانات الموقع الجغرافي غير متطابقة. حدّث المحافظة والمدينة والحي ثم حاول التسجيل مرة أخرى.',
              'INVALID_GEO_SELECTION'
            );
          }
        }

        if (geoResolvedJson.neighborhoodId) {
          const resolved = await resolveRouteByGeoIds(
            {
              governorateId: geoResolvedJson.governorateId,
              cityId: geoResolvedJson.cityId,
              neighborhoodId: geoResolvedJson.neighborhoodId,
            },
            null,
            db
          );
          if (submittedRouteId && (!resolved.assigned || submittedRouteId !== resolved.route?.id)) {
            throw new AppError(
              403,
              'لا يمكن اختيار أو تعديل خط السير يدويًا؛ يتم تحديده تلقائيًا من قِبل الإدارة حسب الحي المختار',
              'ROUTE_TAMPERING_REJECTED'
            );
          }
          effectiveSalesRouteIdJson = resolved.assigned ? resolved.route.id : undefined;
          effectiveAssignedRepIdJson = resolved.assigned ? (resolved.route.representativeId || undefined) : undefined;
          effectiveRouteStatusJson = resolved.assigned ? 'auto_assigned' : 'unassigned';
          effectiveProposedRouteIdJson = undefined;
          autoRouteInfoJson = {
            assigned: Boolean(resolved.assigned),
            route: null,
            message: resolved.assigned
              ? 'تم تحديد التغطية الجغرافية بنجاح'
              : 'سيتم مراجعة التغطية الجغرافية من الإدارة',
          };
        } else if (proposedRouteId) {
          const routeList = Array.isArray(db.salesRoutes) ? db.salesRoutes : [];
          const matchedRoute = routeList.find((r) => r && r.id === proposedRouteId);
          if (!matchedRoute || matchedRoute.status !== 'active' || matchedRoute.visibleOnRegistration === false) {
            throw new AppError(400, 'خط السير المحدد غير متاح للتسجيل حاليًا', 'INVALID_PROPOSED_ROUTE');
          }
        }
      }

      const livePermissions = resolveDefaultPermissionsForRole(role, db.settings?.extraSettings || {});
      const newUser = {
        id: userId,
        fullName,
        username,
        passwordHash,
        passwordAlgo: 'bcrypt',
        phone,
        address,
        notes: userNotes,
        role,
        jobTitle: role === 'representative' ? 'مندوب مبيعات' : 'عميل',
        department: role === 'representative' ? 'المندوبون' : 'العملاء',
        isActive: !isPendingCustomer,
        mustChangePassword: false,
        permissions: livePermissions,
        shortcuts: [],
        createdAt: now,
      };
      db.users.push(newUser);

      if (role === 'customer') {
      const finalGovNameJson = geoResolvedJson.governorateName || governorate;
      const finalCityNameJson = geoResolvedJson.cityName || parsedGeo.city || '';
      const finalAreaNameJson = geoResolvedJson.neighborhoodName || area || undefined;
      if (!Array.isArray(db.customerRouteHistory)) db.customerRouteHistory = [];
      const unlinkedMatches = normPhone
        ? (db.customers || []).filter((c) => !c.userId && customerHasRegPhone(c, normPhone))
        : [];
      if (unlinkedMatches.length === 1) {
        const target = unlinkedMatches[0];
        const prevRouteId = target.salesRouteId || undefined;
        target.userId = userId;
        if (shopName) target.shopName = shopName;
        if (safeShopPhoto) {
          target.shopPhoto = safeShopPhoto;
          target.photo = safeShopPhoto;
        }
        if (address) target.address = address;
        if (finalGovNameJson) target.governorate = finalGovNameJson;
        if (finalAreaNameJson) target.area = finalAreaNameJson;
        if (finalCityNameJson) target.city = finalCityNameJson;
        if (geoResolvedJson.governorateId) target.governorateId = geoResolvedJson.governorateId;
        if (geoResolvedJson.cityId) target.cityId = geoResolvedJson.cityId;
        if (geoResolvedJson.neighborhoodId) {
          target.neighborhoodId = geoResolvedJson.neighborhoodId;
          target.neighborhoodName = geoResolvedJson.neighborhoodName || undefined;
          target.salesRouteId = effectiveSalesRouteIdJson;
          target.routeAssignmentStatus = effectiveRouteStatusJson;
          if (effectiveAssignedRepIdJson && !target.assignedRepId) target.assignedRepId = effectiveAssignedRepIdJson;
          if (effectiveSalesRouteIdJson && effectiveSalesRouteIdJson !== prevRouteId) {
            db.customerRouteHistory.unshift({
              id: generateServerId('CRH'),
              customerId: target.id,
              fromRouteId: prevRouteId,
              fromRouteName: '',
              toRouteId: effectiveSalesRouteIdJson,
              toRouteName: autoRouteInfoJson?.route?.name || '',
              changedByUserId: userId,
              changedByName: fullName,
              reason: 'ربط جغرافي تلقائي عند التسجيل',
              changedAt: now,
            });
          }
        } else if (effectiveProposedRouteIdJson) {
          target.proposedRouteId = effectiveProposedRouteIdJson;
        }
        if (geoCoordinates) target.geoCoordinates = geoCoordinates;
        if (parsedGeo.latitude !== undefined) target.latitude = parsedGeo.latitude;
        if (parsedGeo.longitude !== undefined) target.longitude = parsedGeo.longitude;
        if (parsedGeo.locationCapturedAt) target.locationCapturedAt = parsedGeo.locationCapturedAt;
        target.phones = normalizeCustomerPhonesList(target.phones, phone || target.phone || '', target.secondaryPhone || '');
        target.accountStatus = 'pending_activation';
        if (nationalId) target.nationalId = nationalId;
        target.updatedAt = now;
        customerProfile = {
          ...target,
          ...(autoRouteInfoJson?.route?.name ? { salesRouteName: autoRouteInfoJson.route.name } : {}),
        };
      } else {
        const custId = generateServerId('CUS');
        const custCode = `CUS-${String(Date.now()).slice(-5)}-${Math.floor(10 + Math.random() * 89)}`;
        const initialPhones = regPhones.length > 0 ? regPhones : normalizeCustomerPhonesList([], phone, '');
        const primaryRegPhone = initialPhones.find((p) => p.isPrimary)?.number || initialPhones[0]?.number || phone;
        const secondaryRegPhone = initialPhones.find((p) => !p.isPrimary && p.number !== primaryRegPhone)?.number || undefined;
        customerProfile = {
          id: custId,
          code: custCode,
          userId,
          name: fullName,
          phone: primaryRegPhone,
          secondaryPhone: secondaryRegPhone,
          phones: initialPhones,
          shopName: shopName || undefined,
          shopPhoto: safeShopPhoto || undefined,
          photo: safeShopPhoto || undefined,
          address,
          governorate: finalGovNameJson || undefined,
          governorateId: geoResolvedJson.governorateId || undefined,
          area: finalAreaNameJson,
          city: finalCityNameJson || undefined,
          cityId: geoResolvedJson.cityId || undefined,
          neighborhoodId: geoResolvedJson.neighborhoodId || undefined,
          neighborhoodName: geoResolvedJson.neighborhoodName || undefined,
          geoCoordinates: geoCoordinates || undefined,
          latitude: parsedGeo.latitude,
          longitude: parsedGeo.longitude,
          locationCapturedAt: parsedGeo.locationCapturedAt,
          favoriteProductIds: [],
          openingBalance: 0,
          currentBalance: 0,
          priceHistory: {},
          notes: 'عميل مسجل ذاتيًا عبر التطبيق',
          status: 'active',
          accountStatus: 'pending_activation',
          proposedRouteId: effectiveProposedRouteIdJson,
          salesRouteId: effectiveSalesRouteIdJson,
          salesRouteName: autoRouteInfoJson?.route?.name || undefined,
          routeAssignmentStatus: effectiveRouteStatusJson,
          assignedRepId: effectiveAssignedRepIdJson,
          nationalId: nationalId || undefined,
          createdAt: now,
          updatedAt: now,
        };
        db.customers.unshift(customerProfile);
        if (effectiveSalesRouteIdJson) {
          db.customerRouteHistory.unshift({
            id: generateServerId('CRH'),
            customerId: custId,
            fromRouteId: undefined,
            fromRouteName: '',
            toRouteId: effectiveSalesRouteIdJson,
            toRouteName: autoRouteInfoJson?.route?.name || '',
            changedByUserId: userId,
            changedByName: fullName,
            reason: 'ربط جغرافي تلقائي عند التسجيل',
            changedAt: now,
          });
        }
      }
    } else if (role === 'representative') {
      const unlinkedRepMatches = normPhone
        ? (db.representatives || []).filter((r) => !r.userId && normalizeRegPhone(r.phone) === normPhone)
        : [];
      if (unlinkedRepMatches.length === 1) {
        const targetRep = unlinkedRepMatches[0];
        if (!targetRep.warehouseId) {
          const vanId = generateServerId('WH');
          const vanCode = `VAN-${String(Date.now()).slice(-4)}-${Math.floor(10 + Math.random() * 89)}`;
          const vanName = `سيارة المندوب - ${targetRep.name || fullName}`;
          db.warehouses.push({
            id: vanId,
            name: vanName,
            code: vanCode,
            location: 'مخزون سيارة مندوب',
            managerName: targetRep.name || fullName,
            phone,
            isDefault: false,
            status: 'active',
          });
          targetRep.warehouseId = vanId;
        }
        targetRep.userId = userId;
        if (!targetRep.phone && phone) targetRep.phone = phone;
        if (!targetRep.vehicleNumber && vehicleNumber) targetRep.vehicleNumber = vehicleNumber;
        representativeProfile = targetRep;
      } else {
        const vanId = generateServerId('WH');
        const vanCode = `VAN-${String(Date.now()).slice(-4)}-${Math.floor(10 + Math.random() * 89)}`;
        const vanName = `سيارة المندوب - ${fullName}`;
        db.warehouses.push({
          id: vanId,
          name: vanName,
          code: vanCode,
          location: 'مخزون سيارة مندوب',
          managerName: fullName,
          phone,
          isDefault: false,
          status: 'active',
        });
        const repId = generateServerId('REP');
        representativeProfile = {
          id: repId,
          userId,
          name: fullName,
          phone,
          vehicleNumber,
          warehouseId: vanId,
          openingBalance: 0,
          currentBalance: 0,
          commissionRate: 0,
          notes: 'مندوب مسجل ذاتيًا عبر التطبيق',
          status: 'active',
        };
        db.representatives.unshift(representativeProfile);
      }
    }

    if (!isPendingCustomer) {
      if (cleanDeviceId) {
        db.pairedDevices = db.pairedDevices || [];
        const existingDev = db.pairedDevices.find((d) => d.deviceId === cleanDeviceId);
        if (existingDev) {
          existingDev.linkedUserId = userId;
          existingDev.linkedUserName = fullName;
          existingDev.lastSeenAt = now;
        } else {
          const inferredType =
            payload.deviceType || (/iphone|ipad/i.test(meta.deviceInfo || '') ? 'ios' : /android/i.test(meta.deviceInfo || '') ? 'android' : 'web');
          db.pairedDevices.unshift({
            deviceId: cleanDeviceId,
            deviceName: payload.deviceName || `${fullName} (${inferredType})`,
            deviceType: inferredType,
            linkedUserId: userId,
            linkedUserName: fullName,
            connectionMode: 'local_network',
            serverUrlUsed: payload.serverUrlUsed || '',
            ipAddress: meta.ipAddress || '',
            status: 'active',
            configVersion: 1,
            pairedAt: now,
            lastSeenAt: now,
          });
        }
      }

      const sessions = readJsonSessions().filter((s) => !s.revokedAt && new Date(s.expiresAt).getTime() > Date.now());
      sessions.push({
        id: sessionId,
        userId: newUser.id,
        installationId,
        refreshTokenHash: refreshHash,
        deviceInfo: meta.deviceInfo || '',
        deviceId: cleanDeviceId || '',
        ipAddress: meta.ipAddress || '',
        expiresAt: expiresDate,
        revokedAt: null,
        createdAt: now,
      });
      writeJsonSessions(sessions);
    }

    const sharedIdentityIdJson = attachRecordToIdentityJsonTx(db, {
      entityType: 'user',
      entityId: newUser.id,
      roleKey: 'user',
      fullName,
      phone,
      address,
      explicitIdentityId:
        customerProfile?.identityId ||
        representativeProfile?.identityId ||
        null,
      isPrimary: true,
      now,
    });
    newUser.identityId = sharedIdentityIdJson;
    if (customerProfile?.id) {
      attachRecordToIdentityJsonTx(db, {
        entityType: 'customer',
        entityId: customerProfile.id,
        roleKey: 'customer',
        fullName: customerProfile.name || fullName,
        phone: customerProfile.phone || phone,
        address: customerProfile.address || address,
        explicitIdentityId: sharedIdentityIdJson,
        now,
      });
    }
    if (representativeProfile?.id) {
      attachRecordToIdentityJsonTx(db, {
        entityType: 'representative',
        entityId: representativeProfile.id,
        roleKey: 'representative',
        fullName: representativeProfile.name || fullName,
        phone: representativeProfile.phone || phone,
        address: address || '',
        explicitIdentityId: sharedIdentityIdJson,
        now,
      });
    }
    const idCtxJson = resolveIdentityContextForUserJson(db, newUser);

    const accessToken = isPendingCustomer
      ? null
      : signJwt(
          {
            sub: newUser.id,
            role: newUser.role,
            sid: sessionId,
            did: cleanDeviceId || null,
            iid: installationId,
            cid: customerProfile?.id || null,
            rid: representativeProfile?.id || null,
          },
          ACCESS_TOKEN_TTL_SEC
        );
    const response = isPendingCustomer
      ? {
          installationId,
          pendingActivation: true,
          accountStatus: 'pending_activation',
          message: db.settings?.customerServiceMessage || PENDING_ACTIVATION_MESSAGE,
          customerService: {
            phone: db.settings?.customerServicePhone || '',
            whatsapp: db.settings?.customerServiceWhatsapp || '',
            message: db.settings?.customerServiceMessage || PENDING_ACTIVATION_MESSAGE,
          },
          accessToken: null,
          refreshToken: null,
          expiresIn: 0,
          user: sanitizeUserForRole(newUser),
          identityId: idCtxJson.identityId,
          employeeId: idCtxJson.employeeId,
          linkedRoles: idCtxJson.linkedRoles,
          customerProfile: sanitizeCustomerProfileForSelf(customerProfile),
          routeInfo: autoRouteInfoJson,
          representativeProfile: null,
          linkWarning: null,
        }
      : {
          installationId,
          accessToken,
          refreshToken,
          expiresIn: ACCESS_TOKEN_TTL_SEC,
          user: sanitizeUserForRole(newUser),
          identityId: idCtxJson.identityId,
          employeeId: idCtxJson.employeeId,
          linkedRoles: idCtxJson.linkedRoles,
          customerProfile: sanitizeCustomerProfileForSelf(customerProfile),
          representativeProfile,
          linkWarning: null,
        };

    if (scopedIdem) {
      saveJsonIdempotency(scopedIdem, { payloadDigest, response });
    }

    return { deduplicated: false, user: newUser, response };
    });
  } catch (err) {
    if (err?.code === 'CUSTOMER_PHONE_CONFLICT' || err?.code === 'REP_PHONE_CONFLICT') {
      await recordAuditLog({
        userId: null,
        userName: fullName,
        action:
          err.code === 'REP_PHONE_CONFLICT'
            ? `رفض تسجيل ذاتي لتعارض رقم هاتف مندوب (${phone})`
            : `رفض تسجيل ذاتي لتعارض رقم هاتف عميل (${phone})`,
        module: 'المصادقة',
        recordId: cleanDeviceId || username,
        notes: err.message,
        ipAddress: meta.ipAddress,
        deviceInfo: meta.deviceInfo,
      });
    }
    throw err;
  }

  if (found.deduplicated) {
    return found.response;
  }

  await recordAuditLog({
    userId: found.user.id,
    userName: found.user.fullName,
    action: `تسجيل ذاتي لحساب ${role === 'representative' ? 'مندوب' : 'عميل'} (${found.user.username})`,
    module: 'المصادقة',
    recordId: found.user.id,
    ipAddress: meta.ipAddress,
    deviceInfo: meta.deviceInfo,
  });

  if (isPendingCustomer && found.response?.customerProfile?.id) {
    const custP = found.response.customerProfile;
    await recordCustomerActivationLog({
      customerId: custP.id,
      userId: found.user.id,
      action: 'registered',
      previousStatus: null,
      newStatus: 'pending_activation',
      actorUserId: found.user.id,
      actorName: found.user.fullName,
    }).catch(() => {});
    await emitCentralNotification({
      recipientRole: 'admin',
      type: 'customer_registered',
      severity: 'info',
      title: `تسجيل عميل جديد (${found.user.fullName})`,
      body: `الهاتف: ${custP.phone || found.user.phone || '-'} — بانتظار التفعيل`,
      entityType: 'customer',
      entityId: custP.id,
      actionRoute: 'customers',
      dedupKey: `cust-reg-${custP.id}`,
      metadata: { customerId: custP.id, phone: custP.phone || found.user.phone || '', accountStatus: 'pending_activation' },
    }).catch(() => {});
    await emitCentralNotification({
      recipientRole: 'customer',
      recipientUserId: found.user.id,
      recipientCustomerId: custP.id,
      type: 'registration_received',
      severity: 'info',
      title: 'تم استلام طلب تسجيل حسابك',
      body: 'أهلاً بك في تجارتي ستور! حسابك حالياً بانتظار تفعيل الإدارة ويمكنك التواصل مع خدمة العملاء.',
      entityType: 'account_status',
      entityId: custP.id,
      actionRoute: 'support',
      dedupKey: `cust-welcome-${custP.id}`,
      metadata: { accountStatus: 'pending_activation' },
    }).catch(() => {});
  }

  return found.response;
  });
}

export async function refreshUserSession({ refreshToken, deviceId = '', deviceInfo = '', ipAddress = '' }) {
  if (!refreshToken) {
    throw new AppError(401, 'رمز التحديث مفقود', 'MISSING_REFRESH_TOKEN');
  }
  const cleanDeviceId = String(deviceId || '').trim().slice(0, 64);
  const hash = sha256Hex(refreshToken);
  const newRefresh = generateRefreshToken();
  const newRefreshHash = sha256Hex(newRefresh);
  const newExpires = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 86400 * 1000).toISOString();

  if (await isPgMode()) {
    const result = await withTransaction(async (client) => {
      const sesRes = await client.query(
        `SELECT * FROM user_sessions WHERE refresh_token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW() LIMIT 1 FOR UPDATE`,
        [hash]
      );
      const ses = sesRes.rows[0];
      if (!ses) {
        throw new AppError(401, 'انتهت صلاحية الجلسة أو تم إلغاؤها', 'INVALID_SESSION');
      }

      const effectiveDeviceId = cleanDeviceId || ses.device_id || '';
      if (effectiveDeviceId) {
        await checkDeviceAuthGuardInternal(effectiveDeviceId, client);
      }

      const uRes = await client.query(`SELECT * FROM users WHERE id = $1 LIMIT 1`, [ses.user_id]);
      const userRow = uRes.rows[0];
      if (!userRow) {
        throw new AppError(403, 'الحساب غير نشط', 'ACCOUNT_SUSPENDED');
      }
      if (userRow.role === 'customer') {
        const cRes = await client.query(`SELECT account_status FROM customers WHERE user_id = $1 LIMIT 1`, [userRow.id]);
        const accStatus = String(cRes.rows[0]?.account_status || '').trim();
        if (accStatus === 'pending_activation' || accStatus === 'pending_review') {
          throw new AppError(
            403,
            'حسابك بانتظار موافقة وتفعيل الإدارة، برجاء التواصل مع خدمة العملاء',
            'ACCOUNT_PENDING_ACTIVATION'
          );
        }
        if (accStatus === 'rejected') {
          throw new AppError(
            403,
            'تم رفض طلب تفعيل هذا الحساب، برجاء التواصل مع خدمة العملاء',
            'ACCOUNT_REJECTED'
          );
        }
        if (accStatus === 'suspended' || !userRow.is_active) {
          throw new AppError(403, 'الحساب غير نشط', 'ACCOUNT_SUSPENDED');
        }
      } else if (!userRow.is_active) {
        throw new AppError(403, 'الحساب غير نشط', 'ACCOUNT_SUSPENDED');
      }

      await client.query(
        `UPDATE user_sessions SET refresh_token_hash = $1, expires_at = $2, device_info = COALESCE($3, device_info), ip_address = COALESCE($4, ip_address), device_id = COALESCE($5, device_id) WHERE id = $6`,
        [newRefreshHash, newExpires, deviceInfo || null, ipAddress || null, effectiveDeviceId || null, ses.id]
      );

      const user = mapPgUserRow(userRow);
      const profiles = await resolveLinkedProfilesPg(client, user);
      return { sessionId: ses.id, effectiveDeviceId, user, ...profiles };
    });

    const installationId = await ensureInstallationId();
    const accessToken = signJwt(
      {
        sub: result.user.id,
        role: result.user.role,
        sid: result.sessionId,
        did: result.effectiveDeviceId || null,
        iid: installationId,
        cid: result.customerProfile?.id || null,
        rid: result.representativeProfile?.id || null,
      },
      ACCESS_TOKEN_TTL_SEC
    );

    const refreshedUser = {
      ...result.user,
      identityId: result.user.identityId || result.identityId,
      employeeId: result.user.employeeId || result.employeeId,
    };

    return {
      installationId,
      accessToken,
      refreshToken: newRefresh,
      expiresIn: ACCESS_TOKEN_TTL_SEC,
      user: sanitizeUserForRole(refreshedUser),
      identityId: refreshedUser.identityId,
      employeeId: refreshedUser.employeeId,
      linkedRoles: result.linkedRoles || [],
      customerProfile: result.customerProfile,
      representativeProfile: result.representativeProfile,
      linkWarning: result.linkWarning,
    };
  }

  // JSON Ledger mode
  const installationId = await ensureInstallationId();
  const sesFound = await withJsonMutex(async () => {
    const sessions = readJsonSessions();
    const idx = sessions.findIndex(
      (s) => s.refreshTokenHash === hash && !s.revokedAt && new Date(s.expiresAt).getTime() > Date.now()
    );
    if (idx === -1) {
      throw new AppError(401, 'انتهت صلاحية الجلسة أو تم إلغاؤها', 'INVALID_SESSION');
    }
    if (sessions[idx].installationId && sessions[idx].installationId !== installationId) {
      throw new AppError(401, 'الجلسة غير تابعة لهذا الخادم أو لهذه الشركة', 'INVALID_SESSION');
    }
    const effectiveDeviceId = cleanDeviceId || sessions[idx].deviceId || '';
    if (effectiveDeviceId) {
      await checkDeviceAuthGuardInternal(effectiveDeviceId);
    }
    const db = readJsonDatabase();
    const user = db.users.find((u) => u.id === sessions[idx].userId);
    if (!user) {
      throw new AppError(403, 'الحساب غير نشط', 'ACCOUNT_SUSPENDED');
    }
    if (user.role === 'customer') {
      const cust = (db.customers || []).find((c) => c && c.userId === user.id);
      const accStatus = String(cust?.accountStatus || '').trim();
      if (accStatus === 'pending_activation' || accStatus === 'pending_review') {
        throw new AppError(
          403,
          'حسابك بانتظار موافقة وتفعيل الإدارة، برجاء التواصل مع خدمة العملاء',
          'ACCOUNT_PENDING_ACTIVATION'
        );
      }
      if (accStatus === 'rejected') {
        throw new AppError(
          403,
          'تم رفض طلب تفعيل هذا الحساب، برجاء التواصل مع خدمة العملاء',
          'ACCOUNT_REJECTED'
        );
      }
      if (accStatus === 'suspended' || !user.isActive) {
        throw new AppError(403, 'الحساب غير نشط', 'ACCOUNT_SUSPENDED');
      }
    } else if (!user.isActive) {
      throw new AppError(403, 'الحساب غير نشط', 'ACCOUNT_SUSPENDED');
    }
    sessions[idx].refreshTokenHash = newRefreshHash;
    sessions[idx].expiresAt = newExpires;
    sessions[idx].installationId = installationId;
    if (effectiveDeviceId) sessions[idx].deviceId = effectiveDeviceId;
    writeJsonSessions(sessions);
    const profiles = resolveLinkedProfilesJson(db, user);
    return { sessionId: sessions[idx].id, effectiveDeviceId, user, ...profiles };
  });

  const accessToken = signJwt(
    {
      sub: sesFound.user.id,
      role: sesFound.user.role,
      sid: sesFound.sessionId,
      did: sesFound.effectiveDeviceId || null,
      iid: installationId,
      cid: sesFound.customerProfile?.id || null,
      rid: sesFound.representativeProfile?.id || null,
    },
    ACCESS_TOKEN_TTL_SEC
  );

  const refreshedJsonUser = {
    ...sesFound.user,
    identityId: sesFound.user.identityId || sesFound.identityId,
    employeeId: sesFound.user.employeeId || sesFound.employeeId,
  };

  return {
    installationId,
    accessToken,
    refreshToken: newRefresh,
    expiresIn: ACCESS_TOKEN_TTL_SEC,
    user: sanitizeUserForRole(refreshedJsonUser),
    identityId: refreshedJsonUser.identityId,
    employeeId: refreshedJsonUser.employeeId,
    linkedRoles: sesFound.linkedRoles || [],
    customerProfile: sesFound.customerProfile,
    representativeProfile: sesFound.representativeProfile,
    linkWarning: sesFound.linkWarning,
  };
}

export async function logoutSession({ sessionId = null, refreshToken = null }) {
  const now = nowIso();
  const hash = refreshToken ? sha256Hex(refreshToken) : null;
  let revokedSessionId = sessionId ? String(sessionId) : '';

  if (await isPgMode()) {
    const pool = getPool();
    if (sessionId) {
      await pool.query(`UPDATE user_sessions SET revoked_at = $1 WHERE id = $2`, [now, sessionId]);
    } else if (hash) {
      const res = await pool.query(`UPDATE user_sessions SET revoked_at = $1 WHERE refresh_token_hash = $2 RETURNING id`, [now, hash]);
      if (res.rows[0]?.id) revokedSessionId = String(res.rows[0].id);
    }
    if (revokedSessionId) {
      disconnectRealtimeClients({ sessionId: revokedSessionId, reason: 'logout' });
    }
    return { ok: true };
  }

  await withJsonMutex(() => {
    const sessions = readJsonSessions();
    let changed = false;
    for (const s of sessions) {
      if ((sessionId && s.id === sessionId) || (hash && s.refreshTokenHash === hash)) {
        s.revokedAt = now;
        changed = true;
        if (!revokedSessionId && s.id) revokedSessionId = String(s.id);
      }
    }
    if (changed) writeJsonSessions(sessions);
  });
  if (revokedSessionId) {
    disconnectRealtimeClients({ sessionId: revokedSessionId, reason: 'logout' });
  }
  return { ok: true };
}

export async function validateActiveSession(sessionId, userId, tokenInstallationId = null) {
  const installationId = await ensureInstallationId();
  if (!tokenInstallationId || tokenInstallationId !== installationId) {
    return null;
  }

  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(
      `SELECT u.*, s.id AS session_id, s.device_id AS session_device_id
       FROM users u
       JOIN user_sessions s ON s.user_id = u.id
       WHERE u.id = $1 AND s.id = $2 AND s.revoked_at IS NULL AND s.expires_at > NOW()
       LIMIT 1`,
      [userId, sessionId]
    );
    const row = res.rows[0];
    if (!row || !row.is_active) return null;
    const user = mapPgUserRow(row);
    const profiles = await resolveLinkedProfilesPg(pool, user);
    if (
      user.role === 'customer' &&
      profiles.customerProfile &&
      profiles.customerProfile.accountStatus &&
      profiles.customerProfile.accountStatus !== 'active'
    ) {
      return null;
    }
    const validatedUser = {
      ...user,
      identityId: user.identityId || profiles.identityId,
      employeeId: user.employeeId || profiles.employeeId,
    };
    return {
      installationId,
      user: sanitizeUserForRole(validatedUser),
      rawUser: validatedUser,
      identityId: validatedUser.identityId,
      employeeId: validatedUser.employeeId,
      linkedRoles: profiles.linkedRoles || [],
      deviceId: row.session_device_id || '',
      customerProfile: profiles.customerProfile,
      representativeProfile: profiles.representativeProfile,
      linkWarning: profiles.linkWarning,
    };
  }

  const sessions = readJsonSessions();
  const ses = sessions.find(
    (s) =>
      s.id === sessionId &&
      s.userId === userId &&
      !s.revokedAt &&
      new Date(s.expiresAt).getTime() > Date.now() &&
      (!s.installationId || s.installationId === installationId)
  );
  if (!ses) return null;
  const db = readJsonDatabase();
  const user = db.users.find((u) => u.id === userId);
  if (!user || !user.isActive) return null;
  const profiles = resolveLinkedProfilesJson(db, user);
  if (
    user.role === 'customer' &&
    profiles.customerProfile &&
    profiles.customerProfile.accountStatus &&
    profiles.customerProfile.accountStatus !== 'active'
  ) {
    return null;
  }
  const validatedJsonUser = {
    ...user,
    identityId: user.identityId || profiles.identityId,
    employeeId: user.employeeId || profiles.employeeId,
  };
  return {
    installationId,
    user: sanitizeUserForRole(validatedJsonUser),
    rawUser: validatedJsonUser,
    identityId: validatedJsonUser.identityId,
    employeeId: validatedJsonUser.employeeId,
    linkedRoles: profiles.linkedRoles || [],
    deviceId: ses.deviceId || '',
    customerProfile: profiles.customerProfile,
    representativeProfile: profiles.representativeProfile,
    linkWarning: profiles.linkWarning,
  };
}

export async function changeOwnPassword({ userId, currentPassword, newPassword }, meta = {}) {
  const cleanNew = String(newPassword || '');
  if (cleanNew.length < 6) {
    throw new AppError(400, 'كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف', 'WEAK_PASSWORD');
  }
  const newHash = await hashPasswordBcrypt(cleanNew);
  const now = nowIso();

  if (await isPgMode()) {
    const user = await withTransaction(async (client) => {
      const res = await client.query(`SELECT * FROM users WHERE id = $1 LIMIT 1 FOR UPDATE`, [userId]);
      const row = res.rows[0];
      if (!row) throw new AppError(404, 'المستخدم غير موجود', 'USER_NOT_FOUND');

      if (!row.must_change_password) {
        const { valid } = await verifyPasswordAndCheckUpgrade(currentPassword, row.password_hash);
        if (!valid) throw new AppError(401, 'كلمة المرور الحالية غير صحيحة', 'WRONG_CURRENT_PASSWORD');
      } else if (currentPassword) {
        const { valid } = await verifyPasswordAndCheckUpgrade(currentPassword, row.password_hash);
        if (!valid) throw new AppError(401, 'كلمة المرور الحالية غير صحيحة', 'WRONG_CURRENT_PASSWORD');
      }

      await client.query(
        `UPDATE users SET password_hash = $1, password_algo = 'bcrypt', must_change_password = FALSE, updated_at = $2 WHERE id = $3`,
        [newHash, now, userId]
      );
      return mapPgUserRow(row);
    });

    await recordAuditLog({
      userId: user.id,
      userName: user.fullName,
      action: 'تغيير كلمة المرور الشخصية',
      module: 'المصادقة',
      recordId: user.id,
      ipAddress: meta.ipAddress,
      deviceInfo: meta.deviceInfo,
    });
    return { ok: true };
  }

  const user = await withJsonTransaction(async (db) => {
    const u = db.users.find((x) => x.id === userId);
    if (!u) throw new AppError(404, 'المستخدم غير موجود', 'USER_NOT_FOUND');

    if (!u.mustChangePassword || currentPassword) {
      const { valid } = await verifyPasswordAndCheckUpgrade(currentPassword, u.passwordHash);
      if (!valid) throw new AppError(401, 'كلمة المرور الحالية غير صحيحة', 'WRONG_CURRENT_PASSWORD');
    }
    u.passwordHash = newHash;
    u.passwordAlgo = 'bcrypt';
    u.mustChangePassword = false;
    return u;
  });

  await recordAuditLog({
    userId: user.id,
    userName: user.fullName,
    action: 'تغيير كلمة المرور الشخصية',
    module: 'المصادقة',
    recordId: user.id,
    ipAddress: meta.ipAddress,
    deviceInfo: meta.deviceInfo,
  });
  return { ok: true };
}

function normalizeUserShortcutsList(rawShortcuts) {
  if (!Array.isArray(rawShortcuts)) {
    throw new AppError(400, 'صيغة اختصارات لوحة المفاتيح غير صالحة', 'INVALID_SHORTCUTS');
  }
  const seenActions = new Set();
  const seenCombos = new Map();
  const normalized = [];

  for (const item of rawShortcuts) {
    if (!item || typeof item !== 'object') continue;
    const actionId = String(item.actionId || '').trim();
    const keyCombo = String(item.keyCombo || '').trim();
    if (!actionId) continue;
    if (seenActions.has(actionId)) {
      throw new AppError(400, `الوظيفة (${actionId}) مكررة في قائمة الاختصارات`, 'DUPLICATE_SHORTCUT_ACTION');
    }
    seenActions.add(actionId);
    const enabled = item.enabled !== false && Boolean(keyCombo);
    const comboKey = keyCombo.toUpperCase();
    if (enabled && comboKey) {
      if (seenCombos.has(comboKey)) {
        throw new AppError(
          409,
          `الاختصار (${keyCombo}) مستخدم بالفعل في وظيفة أخرى (${seenCombos.get(comboKey)})`,
          'SHORTCUT_CONFLICT'
        );
      }
      seenCombos.set(comboKey, String(item.label || actionId));
    }
    normalized.push({
      id: String(item.id || `SC-${actionId}`).trim(),
      actionId,
      label: String(item.label || actionId).trim(),
      category: String(item.category || 'عام').trim(),
      keyCombo,
      enabled: item.enabled !== false,
    });
  }
  return normalized;
}

export async function getOwnShortcuts(userId) {
  if (await isPgMode()) {
    const res = await getPool().query('SELECT shortcuts FROM users WHERE id = $1 LIMIT 1', [userId]);
    if (!res.rows[0]) throw new AppError(404, 'المستخدم غير موجود', 'USER_NOT_FOUND');
    return Array.isArray(res.rows[0].shortcuts) ? res.rows[0].shortcuts : [];
  }
  const db = readJsonDatabase();
  const u = db.users.find((x) => x.id === userId);
  if (!u) throw new AppError(404, 'المستخدم غير موجود', 'USER_NOT_FOUND');
  return Array.isArray(u.shortcuts) ? u.shortcuts : [];
}

export async function updateOwnShortcuts(userId, rawShortcuts, meta = {}) {
  const shortcuts = normalizeUserShortcutsList(rawShortcuts);
  const now = nowIso();

  if (await isPgMode()) {
    const user = await withTransaction(async (client) => {
      const res = await client.query('SELECT * FROM users WHERE id = $1 LIMIT 1 FOR UPDATE', [userId]);
      if (!res.rows[0]) throw new AppError(404, 'المستخدم غير موجود', 'USER_NOT_FOUND');
      await client.query('UPDATE users SET shortcuts = $1, updated_at = $2 WHERE id = $3', [
        JSON.stringify(shortcuts),
        now,
        userId,
      ]);
      const next = await client.query('SELECT * FROM users WHERE id = $1 LIMIT 1', [userId]);
      return sanitizeUserForRole(mapPgUserRow(next.rows[0]));
    });
    await recordAuditLog({
      userId: user.id,
      userName: user.fullName,
      action: `تحديث اختصارات لوحة المفاتيح الشخصية (${shortcuts.length} اختصار)`,
      module: 'الإعدادات والاختصارات',
      recordId: user.id,
      ipAddress: meta.ipAddress,
      deviceInfo: meta.deviceInfo,
    });
    return { shortcuts, user };
  }

  const user = await withJsonTransaction(async (db) => {
    const u = db.users.find((x) => x.id === userId);
    if (!u) throw new AppError(404, 'المستخدم غير موجود', 'USER_NOT_FOUND');
    u.shortcuts = shortcuts;
    return sanitizeUserForRole(u);
  });
  await recordAuditLog({
    userId: user.id,
    userName: user.fullName,
    action: `تحديث اختصارات لوحة المفاتيح الشخصية (${shortcuts.length} اختصار)`,
    module: 'الإعدادات والاختصارات',
    recordId: user.id,
    ipAddress: meta.ipAddress,
    deviceInfo: meta.deviceInfo,
  });
  return { shortcuts, user };
}

export async function revokeAllUserSessions(userId) {
  if (!userId) return;
  const now = nowIso();
  if (await isPgMode()) {
    await getPool().query('UPDATE user_sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL', [now, userId]);
    disconnectRealtimeClients({ userId, reason: 'sessions_revoked' });
    return;
  }
  await withJsonMutex(() => {
    const sessions = readJsonSessions();
    let changed = false;
    for (const s of sessions) {
      if (s.userId === userId && !s.revokedAt) {
        s.revokedAt = now;
        changed = true;
      }
    }
    if (changed) writeJsonSessions(sessions);
  });
  disconnectRealtimeClients({ userId, reason: 'sessions_revoked' });
}

export async function revokeSessionsByDeviceId(deviceId) {
  const cleanId = String(deviceId || '').trim();
  if (!cleanId) return;
  const now = nowIso();
  if (await isPgMode()) {
    await getPool().query('UPDATE user_sessions SET revoked_at = $1 WHERE device_id = $2 AND revoked_at IS NULL', [now, cleanId]);
    disconnectRealtimeClients({ deviceId: cleanId, reason: 'device_revoked' });
    return;
  }
  await withJsonMutex(() => {
    const sessions = readJsonSessions();
    let changed = false;
    for (const s of sessions) {
      if (s.deviceId === cleanId && !s.revokedAt) {
        s.revokedAt = now;
        changed = true;
      }
    }
    if (changed) writeJsonSessions(sessions);
  });
  disconnectRealtimeClients({ deviceId: cleanId, reason: 'device_revoked' });
}


