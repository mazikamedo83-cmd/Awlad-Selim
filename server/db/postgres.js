import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { normalizePhoneDigits } from '../utils/errors.js';
import { autoBackupBeforeMigration } from './pgBackup.js';
import {
  BASE_SCHEMA_TABLES,
  CORE_REQUIRED_TABLES,
  CORE_REQUIRED_COLUMNS,
} from './postgresSchemaSpec.js';
import {
  GEO_GOVERNORATES,
  GEO_CITIES,
  GEO_NEIGHBORHOODS,
} from '../utils/egyptLocations.js';

export { BASE_SCHEMA_TABLES, CORE_REQUIRED_TABLES, CORE_REQUIRED_COLUMNS };

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

let dpapiVaultHelpers = null;
try {
  dpapiVaultHelpers = require('../../electron/smartSetup/dpapiVault.cjs');
} catch {
  dpapiVaultHelpers = null;
}

let pool = null;
let poolConfigSignature = '';
let injectedPool = null;
let poolErrorNotifier = null;

export function setPgConnectionFailureListener(listener) {
  poolErrorNotifier = typeof listener === 'function' ? listener : null;
}

function notifyPgConnectionFailure(reason) {
  if (poolErrorNotifier) {
    try {
      poolErrorNotifier(reason);
    } catch {
      // ignore listener errors
    }
  }
}

export function parseStrictBoolFlag(raw) {
  if (raw === undefined || raw === null) return null;
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return null;
}

export function readPriorityBoolEnv(names, env = process.env) {
  for (const name of names) {
    const parsed = parseStrictBoolFlag(env?.[name]);
    if (parsed !== null) return parsed;
  }
  return null;
}

export function readMonotonicStrictBoolEnv(names, env = process.env) {
  let sawFalse = false;
  for (const name of names) {
    const parsed = parseStrictBoolFlag(env?.[name]);
    if (parsed === true) return true;
    if (parsed === false) sawFalse = true;
  }
  return sawFalse ? false : null;
}

export function readPositivePortEnv(names, fallback = 3000, env = process.env) {
  for (const name of names) {
    const raw = env?.[name];
    if (raw === undefined || raw === null) continue;
    const cleaned = String(raw).trim();
    if (!/^\d+$/.test(cleaned)) continue;
    const parsed = Number.parseInt(cleaned, 10);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
      return parsed;
    }
  }
  return fallback;
}

export function readNonNegNumberEnv(names, fallback = 1000, env = process.env) {
  for (const name of names) {
    const raw = env?.[name];
    if (raw === undefined || raw === null) continue;
    const cleaned = String(raw).trim();
    if (!/^\d+(?:\.\d+)?$/.test(cleaned)) continue;
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return fallback;
}

export function readPriorityStringEnv(names, env = process.env) {
  for (const name of names) {
    const raw = env?.[name];
    if (typeof raw !== 'string') continue;
    const cleaned = raw.trim();
    if (cleaned.length > 0) return cleaned;
  }
  return '';
}

export function isStrictPostgresMode() {
  if (readMonotonicStrictBoolEnv(['TEJARTY_REQUIRE_POSTGRES', 'AWLAD_REQUIRE_POSTGRES']) === true) {
    return true;
  }
  if (
    readMonotonicStrictBoolEnv(['TEJARTY_ELECTRON', 'AWLAD_ELECTRON']) === true &&
    readMonotonicStrictBoolEnv(['TEJARTY_IS_PACKAGED', 'AWLAD_IS_PACKAGED']) === true
  ) {
    return true;
  }
  return process.env.NODE_ENV === 'production';
}

export function sanitizePgErrorMessage(rawMessage) {
  const msg = String(rawMessage || '');
  if (!msg) return '';
  return msg
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, 'postgresql://***:***@***')
    .replace(/(password\s*[=:]\s*)([^\s,;]+)/gi, '$1***');
}

export function normalizePgPassword(rawValue, options = {}) {
  if (dpapiVaultHelpers && typeof dpapiVaultHelpers.normalizePgPasswordValue === 'function') {
    return dpapiVaultHelpers.normalizePgPasswordValue(rawValue, options);
  }
  const allowPasswordless = Boolean(options?.allowPasswordless);
  if (rawValue === undefined || rawValue === null) {
    if (allowPasswordless) {
      return { valid: true, code: 'PG_PASSWORDLESS_ALLOWED', value: '', passwordless: true };
    }
    return {
      valid: false,
      code: 'PG_PASSWORD_MISSING',
      message: 'كلمة مرور PostgreSQL غير موجودة في إعدادات التشغيل (PGPASSWORD / DB_PASSWORD).',
      value: undefined,
    };
  }
  if (typeof rawValue !== 'string') {
    return {
      valid: false,
      code: 'PG_PASSWORD_INVALID_TYPE',
      message: 'صيغة كلمة مرور PostgreSQL غير صالحة (يجب أن تكون نصًا صحيحًا String لتجاوز مصادقة SCRAM).',
      value: undefined,
    };
  }
  let candidate = rawValue.replace(/[\r\n]+$/g, '');
  if (
    candidate.length >= 2 &&
    ((candidate.startsWith('"') && candidate.endsWith('"')) ||
      (candidate.startsWith("'") && candidate.endsWith("'")))
  ) {
    candidate = candidate.slice(1, -1);
  }
  if (candidate.length === 0 || candidate.trim().length === 0) {
    if (allowPasswordless) {
      return { valid: true, code: 'PG_PASSWORDLESS_ALLOWED', value: '', passwordless: true };
    }
    return {
      valid: false,
      code: candidate.length === 0 ? 'PG_PASSWORD_MISSING' : 'PG_PASSWORD_EMPTY',
      message: 'كلمة مرور PostgreSQL فارغة. لا يمكن إتمام مصادقة SCRAM-SHA-256 بدون كلمة مرور صالحة.',
      value: undefined,
    };
  }
  return { valid: true, code: 'OK', value: candidate, passwordless: false };
}

function unquoteSimpleEnv(raw) {
  if (typeof raw !== 'string') return '';
  let val = raw.replace(/[\r\n]+$/g, '').trim();
  if (
    val.length >= 2 &&
    ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
  ) {
    val = val.slice(1, -1);
  }
  return val.trim();
}

function resolveEnvPgPassword(allowPasswordless = false) {
  const hasPgPass = process.env.PGPASSWORD !== undefined;
  const hasDbPass = process.env.DB_PASSWORD !== undefined;

  if (hasPgPass && typeof process.env.PGPASSWORD !== 'string') {
    return normalizePgPassword(process.env.PGPASSWORD, { allowPasswordless });
  }
  const pgPassCheck = hasPgPass ? normalizePgPassword(process.env.PGPASSWORD, { allowPasswordless: false }) : null;
  if (pgPassCheck && pgPassCheck.valid) {
    return pgPassCheck;
  }

  if (hasDbPass) {
    if (typeof process.env.DB_PASSWORD !== 'string') {
      return normalizePgPassword(process.env.DB_PASSWORD, { allowPasswordless });
    }
    const dbPassCheck = normalizePgPassword(process.env.DB_PASSWORD, { allowPasswordless: false });
    if (dbPassCheck.valid) {
      return dbPassCheck;
    }
    // Preserve PG_PASSWORD_EMPTY when whitespace-only was supplied without valid fallback
    if (pgPassCheck && pgPassCheck.code === 'PG_PASSWORD_EMPTY') {
      return pgPassCheck;
    }
    return normalizePgPassword(process.env.DB_PASSWORD, { allowPasswordless });
  }

  return normalizePgPassword(process.env.PGPASSWORD, { allowPasswordless });
}

function buildPoolConfigSignature(config) {
  if (!config || config.injected) return '';
  const secretMaterial = config.connectionString || config.password || '';
  const secretHash = crypto.createHash('sha256').update(String(secretMaterial)).digest('hex').slice(0, 16);
  return JSON.stringify({
    mode: config.connectionString ? 'url' : 'discrete',
    host: config.host || '',
    port: config.port || '',
    user: config.user || '',
    database: config.database || '',
    ssl: Boolean(config.ssl),
    passwordValid: Boolean(config.passwordValid),
    secretHash,
  });
}

const PG_CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '08007',
  '08P01',
  '57P01',
  '57P02',
  '57P03',
  '57P04',
  '53300',
  'DATABASE_UNAVAILABLE',
]);

const PG_CONNECTION_ERROR_PATTERNS = [
  'connection terminated',
  'terminating connection',
  'connect econnrefused',
  'connection refused',
  'timeout exceeded',
  'client has encountered a connection error',
  'cannot use a pool after calling end',
  'pool is ending',
  'remaining connection slots',
  'server closed the connection unexpectedly',
  'the database system is starting up',
  'the database system is shutting down',
  'getaddrinfo enotfound',
  'socket hang up',
  'قاعدة بيانات postgresql غير متصلة',
];

export function isPgConnectionError(err, seen = new Set()) {
  if (!err || typeof err !== 'object' || seen.has(err)) return false;
  seen.add(err);

  const code = String(err.code || '').trim().toUpperCase();
  if (code && PG_CONNECTION_ERROR_CODES.has(code)) {
    return true;
  }

  const msg = String(err.message || '').toLowerCase();
  if (msg && PG_CONNECTION_ERROR_PATTERNS.some((pat) => msg.includes(pat))) {
    return true;
  }

  if (err.cause && isPgConnectionError(err.cause, seen)) {
    return true;
  }

  if (Array.isArray(err.errors)) {
    for (const inner of err.errors) {
      if (isPgConnectionError(inner, seen)) return true;
    }
  }

  return false;
}

export function setInjectedPool(customPool) {
  injectedPool = customPool || null;
}

export function isUsingInjectedPool() {
  return Boolean(injectedPool);
}

export function resolveDefaultPgBackupsDir() {
  if (process.env.TEJARTY_PG_BACKUPS_DIR || process.env.AWLAD_PG_BACKUPS_DIR) {
    return path.resolve(process.env.TEJARTY_PG_BACKUPS_DIR || process.env.AWLAD_PG_BACKUPS_DIR);
  }
  if (process.env.TEJARTY_DATA_DIR || process.env.AWLAD_DATA_DIR) {
    return path.join(path.resolve(process.env.TEJARTY_DATA_DIR || process.env.AWLAD_DATA_DIR), 'pg-backups');
  }
  return path.join(__dirname, '..', 'data', 'pg-backups');
}

export function getPostgresConfig() {
  if (injectedPool) {
    return { injected: true, passwordValid: true };
  }

  const allowPasswordless = String(process.env.PG_ALLOW_PASSWORDLESS || '').trim().toLowerCase() === 'true';
  const ssl = process.env.PG_SSL === 'true' ? { rejectUnauthorized: false } : false;
  const rawConnStr = process.env.DATABASE_URL ?? process.env.PG_CONNECTION_STRING;

  if (rawConnStr !== undefined && rawConnStr !== null && String(rawConnStr).trim() !== '') {
    if (typeof rawConnStr !== 'string') {
      return {
        ssl,
        passwordValid: false,
        passwordErrorCode: 'DATABASE_URL_INVALID',
        passwordErrorMessage: 'صيغة متغير DATABASE_URL غير صالحة (يجب أن يكون نصًا).',
      };
    }
    const connectionString = unquoteSimpleEnv(rawConnStr);
    try {
      const parsedUrl = new URL(connectionString);
      let urlPassword = '';
      try {
        urlPassword = parsedUrl.password ? decodeURIComponent(parsedUrl.password) : '';
      } catch {
        urlPassword = parsedUrl.password || '';
      }
      const envPass = resolveEnvPgPassword(allowPasswordless);
      const urlPassCheck = normalizePgPassword(urlPassword || undefined, { allowPasswordless: false });

      if (!urlPassCheck.valid && !(envPass.valid && !envPass.passwordless) && !allowPasswordless) {
        return {
          host: parsedUrl.hostname || '127.0.0.1',
          port: parsedUrl.port ? Number(parsedUrl.port) : 5432,
          user: parsedUrl.username ? decodeURIComponent(parsedUrl.username) : 'postgres',
          database: parsedUrl.pathname ? parsedUrl.pathname.replace(/^\/+/, '') : 'tejarty_store',
          ssl,
          application_name: process.env.PGAPPNAME || 'TEJARTY STORE',
          max: 20,
          idleTimeoutMillis: 30000,
          connectionTimeoutMillis: 5000,
          passwordValid: false,
          passwordErrorCode: 'DATABASE_URL_MISSING_PASSWORD',
          passwordErrorMessage:
            'رابط اتصال DATABASE_URL لا يحتوي على كلمة مرور صالحة لإتمام مصادقة SCRAM-SHA-256.',
        };
      }

      if (!urlPassCheck.valid && envPass.valid && !envPass.passwordless) {
        parsedUrl.password = encodeURIComponent(envPass.value);
      }

      return {
        connectionString: parsedUrl.toString(),
        host: parsedUrl.hostname || undefined,
        port: parsedUrl.port ? Number(parsedUrl.port) : 5432,
        user: parsedUrl.username ? decodeURIComponent(parsedUrl.username) : undefined,
        database: parsedUrl.pathname ? parsedUrl.pathname.replace(/^\/+/, '') : undefined,
        ssl,
        application_name: process.env.PGAPPNAME || 'TEJARTY STORE',
        max: 20,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000,
        passwordValid: true,
        passwordless: allowPasswordless && !urlPassCheck.valid && !(envPass.valid && !envPass.passwordless),
      };
    } catch {
      return {
        ssl,
        passwordValid: false,
        passwordErrorCode: 'DATABASE_URL_INVALID',
        passwordErrorMessage: 'صيغة رابط الاتصال DATABASE_URL غير صالحة ولا يمكن تحليلها.',
      };
    }
  }

  const normalizeIdent = (rawVal, fallback) => {
    const cleaned = unquoteSimpleEnv(String(rawVal ?? ''));
    return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned) ? cleaned : fallback;
  };

  const host = unquoteSimpleEnv(String(process.env.PGHOST ?? process.env.DB_HOST ?? ''));
  if (host) {
    const rawPort = Number(unquoteSimpleEnv(String(process.env.PGPORT ?? process.env.DB_PORT ?? '5432')));
    const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 5432;
    const user = normalizeIdent(process.env.PGUSER ?? process.env.DB_USER, 'tejarty_store_app');
    const database = normalizeIdent(process.env.PGDATABASE ?? process.env.DB_NAME, 'tejarty_store');
    const passCheck = resolveEnvPgPassword(allowPasswordless);

    const cfg = {
      host,
      port,
      user,
      database,
      ssl,
      application_name: process.env.PGAPPNAME || 'TEJARTY STORE',
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      passwordValid: passCheck.valid,
      passwordless: Boolean(passCheck.passwordless),
    };

    if (passCheck.valid && !passCheck.passwordless) {
      cfg.password = passCheck.value;
    } else if (!passCheck.valid) {
      cfg.passwordErrorCode = passCheck.code;
      cfg.passwordErrorMessage = passCheck.message;
    }
    return cfg;
  }

  return null;
}

function resetStalePoolReference(targetPool = null) {
  if (!pool) return;
  if (targetPool && pool !== targetPool) return;
  const stale = pool;
  pool = null;
  poolConfigSignature = '';
  stale.end().catch(() => {});
}

function resolveConfiguredPgSchema() {
  const raw = unquoteSimpleEnv(String(process.env.PGSCHEMA ?? process.env.PG_SCHEMA ?? 'public'));
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(raw) ? raw : 'public';
}

export function getPool() {
  if (injectedPool) return injectedPool;
  const config = getPostgresConfig();
  if (!config || config.passwordValid === false) {
    if (pool) {
      resetStalePoolReference();
    }
    return null;
  }

  const nextSignature = buildPoolConfigSignature(config);
  if (pool && poolConfigSignature === nextSignature) {
    return pool;
  }

  if (pool) {
    resetStalePoolReference();
  }

  const poolOpts = {
    max: config.max || 20,
    idleTimeoutMillis: config.idleTimeoutMillis || 30000,
    connectionTimeoutMillis: config.connectionTimeoutMillis || 5000,
    ssl: config.ssl ?? false,
  };
  if (config.connectionString) {
    poolOpts.connectionString = config.connectionString;
  } else {
    poolOpts.host = config.host;
    poolOpts.port = config.port;
    poolOpts.user = config.user;
    poolOpts.database = config.database;
    if (typeof config.password === 'string' && config.password.length > 0) {
      poolOpts.password = config.password;
    }
  }

  try {
    const createdPool = new Pool(poolOpts);
    const activeSchema = resolveConfiguredPgSchema();
    if (typeof createdPool.on === 'function') {
      createdPool.on('connect', (client) => {
        if (client && typeof client.query === 'function') {
          client.query(`SET search_path TO "${activeSchema}"`).catch(() => {});
        }
      });
      createdPool.on('error', (err) => {
        notifyPgConnectionFailure(err?.code || 'pool_error');
        console.error('[PostgreSQL Pool Error]:', sanitizePgErrorMessage(err?.message));
        if (isPgConnectionError(err)) {
          resetStalePoolReference(createdPool);
        }
      });
    }
    pool = createdPool;
    poolConfigSignature = nextSignature;
    return pool;
  } catch (error) {
    poolConfigSignature = '';
    notifyPgConnectionFailure(error?.code || 'pool_init_error');
    console.error('[PostgreSQL Init Error]:', sanitizePgErrorMessage(error?.message));
    return null;
  }
}

function resolveCredentialFailureDiagnostics(config) {
  let diagCode = config?.passwordErrorCode || 'PG_PASSWORD_MISSING';
  let diagMessage =
    config?.passwordErrorMessage ||
    'تعذر مصادقة الاتصال بـ PostgreSQL: كلمة مرور الاتصال مفقودة أو ليست نصًا صالحًا.';

  const pgCredDiagRaw = process.env.TEJARTY_PG_CREDENTIAL_DIAGNOSTIC || process.env.AWLAD_PG_CREDENTIAL_DIAGNOSTIC;
  if (pgCredDiagRaw) {
    try {
      const parsed = JSON.parse(pgCredDiagRaw);
      if (parsed?.code && parsed?.message) {
        diagCode = parsed.code;
        diagMessage = parsed.message;
      }
    } catch {
      // ignore malformed env diagnostic note
    }
  }

  if (dpapiVaultHelpers && typeof dpapiVaultHelpers.inspectRuntimeCredentialState === 'function') {
    try {
      const inspected = dpapiVaultHelpers.inspectRuntimeCredentialState({ env: process.env });
      if (inspected && inspected.diagnosticCode && inspected.diagnosticCode !== 'OK') {
        if (
          inspected.diagnosticCode === 'DPAPI_VAULT_ACL_RESTRICTED' ||
          inspected.diagnosticCode === 'DPAPI_VAULT_UNREADABLE' ||
          diagCode === 'PG_PASSWORD_MISSING'
        ) {
          diagCode = inspected.diagnosticCode;
          diagMessage = inspected.diagnosticMessage || diagMessage;
        }
      }
    } catch {
      // ignore fs inspection failures
    }
  }

  return { code: diagCode, message: diagMessage };
}

export async function checkPostgresHealth() {
  const config = getPostgresConfig();
  if (!config) {
    return {
      configured: false,
      status: 'not_configured',
      message: isStrictPostgresMode()
        ? 'لم يتم ضبط إعدادات PostgreSQL المطلوبة لتشغيل وضع الإنتاج الصارم.'
        : 'لم يتم ضبط إعدادات PostgreSQL بعد. يعمل الخادم بقاعدة السجلات التسلسلية المؤمنة.',
    };
  }

  if (config.passwordValid === false) {
    const diag = resolveCredentialFailureDiagnostics(config);
    return {
      configured: true,
      status: 'connection_failed',
      code: diag.code,
      latencyMs: 0,
      error: diag.message,
      message: diag.message,
    };
  }

  const currentPool = getPool();
  if (!currentPool) {
    return {
      configured: true,
      status: 'pool_failed',
      message: 'تعذر إنشاء حوض اتصال PostgreSQL.',
    };
  }

  const start = Date.now();
  try {
    const client = await currentPool.connect();
    try {
      const res = await client.query('SELECT NOW() AS server_time');
      let dbName = 'tejarty_store';
      let pgVersion = 'PostgreSQL';
      try {
        const metaRes = await client.query('SELECT current_database() AS db_name, version() AS pg_version');
        dbName = metaRes.rows[0]?.db_name || dbName;
        pgVersion = metaRes.rows[0]?.pg_version || pgVersion;
      } catch {
        // Lightweight PG-compatible engines (e.g., pg-mem) may omit current_database()/version()
      }
      const latency = Date.now() - start;
      return {
        configured: true,
        status: 'online',
        databaseName: dbName,
        timestamp: res.rows[0]?.server_time,
        version: pgVersion,
        latencyMs: latency,
        message: `متصل بقاعدة بيانات ${dbName} بنجاح (${latency}ms)`,
      };
    } finally {
      client.release();
    }
  } catch (err) {
    if (!injectedPool && isPgConnectionError(err)) {
      resetStalePoolReference(currentPool);
      notifyPgConnectionFailure(err?.code || 'health_check_error');
    }
    const rawSafe = sanitizePgErrorMessage(err?.message);
    const isScramTypeErr = /client password must be a string|scram-server-first-message/i.test(rawSafe);
    const isAuthFail = String(err?.code || '') === '28P01' || /password authentication failed/i.test(rawSafe);
    let finalMsg = `فشل الاتصال بـ PostgreSQL: ${rawSafe}`;
    let errCode = err?.code || 'CONNECTION_FAILED';

    if (isScramTypeErr) {
      const diag = resolveCredentialFailureDiagnostics(config);
      errCode = diag.code || 'PG_PASSWORD_MISSING';
      finalMsg = diag.message;
    } else if (isAuthFail) {
      errCode = '28P01';
      finalMsg = `فشل مصادقة PostgreSQL (SCRAM / كلمة المرور غير متطابقة للمستخدم ${config.user || 'المحدد'}). يرجى إعادة مزامنة بيانات الاتصال عبر Smart Setup.`;
    }

    return {
      configured: true,
      status: 'connection_failed',
      code: errCode,
      latencyMs: Date.now() - start,
      error: isScramTypeErr || isAuthFail ? finalMsg : rawSafe,
      message: finalMsg,
    };
  }
}

export async function withTransaction(callback, customPool = null) {
  let activePool = customPool || getPool();
  if (!activePool) {
    const err = new Error('قاعدة بيانات PostgreSQL غير متصلة.');
    err.code = 'DATABASE_UNAVAILABLE';
    throw err;
  }

  let client;
  const canRetryConnect = !customPool && !injectedPool;
  try {
    client = await activePool.connect();
    await client.query('BEGIN');
  } catch (error) {
    if (client) {
      try {
        client.release();
      } catch {
        // ignore release error on dead socket
      }
      client = null;
    }
    if (canRetryConnect && isPgConnectionError(error)) {
      resetStalePoolReference(activePool);
      activePool = getPool();
      if (activePool) {
        try {
          client = await activePool.connect();
          await client.query('BEGIN');
        } catch (retryErr) {
          if (client) {
            try {
              client.release();
            } catch {
              // ignore release error
            }
            client = null;
          }
          if (isPgConnectionError(retryErr)) {
            notifyPgConnectionFailure(retryErr?.code || 'connect_error');
          }
          throw retryErr;
        }
      } else {
        notifyPgConnectionFailure(error?.code || 'connect_error');
        throw error;
      }
    } else {
      if (isPgConnectionError(error)) {
        notifyPgConnectionFailure(error?.code || 'connect_error');
      }
      throw error;
    }
  }

  try {
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    if (isPgConnectionError(error)) {
      notifyPgConnectionFailure(error?.code || 'transaction_error');
      if (!customPool && !injectedPool) {
        resetStalePoolReference(activePool);
      }
    }
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      console.error('[postgres] ROLLBACK failed after transaction error:', {
        rollbackCode: rollbackErr?.code || rollbackErr?.name || 'ROLLBACK_ERROR',
        rollbackMessage: sanitizePgErrorMessage(rollbackErr?.message) || 'Unknown rollback failure',
        originalCode: error?.code || error?.name || 'TX_ERROR',
        originalMessage: sanitizePgErrorMessage(error?.message) || 'Unknown transaction failure',
      });
    }
    throw error;
  } finally {
    client.release();
  }
}

// Schema table/column specifications live in ./postgresSchemaSpec.js and are re-exported above.

function splitTopLevelSqlStatementsWithSpans(sqlText) {
  const statements = [];
  let start = 0;
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag = null;

  while (i < sqlText.length) {
    const ch = sqlText[i];
    const next = sqlText[i + 1] || '';

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      i += 1;
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    if (dollarTag !== null) {
      if (sqlText.startsWith(dollarTag, i)) {
        i += dollarTag.length;
        dollarTag = null;
        continue;
      }
      i += 1;
      continue;
    }

    if (inSingle) {
      if (ch === "'" && next === "'") {
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i += 1;
      continue;
    }

    if (inDouble) {
      if (ch === '"' && next === '"') {
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i += 1;
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 2;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 2;
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      i += 1;
      continue;
    }

    if (ch === '$') {
      const rest = sqlText.slice(i);
      const tagMatch = rest.match(/^(\$[a-zA-Z0-9_]*\$)/);
      if (tagMatch) {
        dollarTag = tagMatch[1];
        i += dollarTag.length;
        continue;
      }
    }

    if (ch === ';') {
      const raw = sqlText.slice(start, i);
      const trimmed = raw.trim();
      if (trimmed) {
        statements.push({ sql: trimmed, start, end: i + 1 });
      }
      start = i + 1;
      i += 1;
      continue;
    }

    i += 1;
  }

  const tail = sqlText.slice(start).trim();
  if (tail) {
    statements.push({ sql: tail, start, end: sqlText.length });
  }
  return statements;
}

function splitTopLevelSqlStatements(sqlText) {
  return splitTopLevelSqlStatementsWithSpans(sqlText).map((item) => item.sql);
}

function extractPgErrorDiagnostics(err, stmt = '', fallbackStep = '') {
  const msg = String(err?.message || '');
  const rawStmt = String(stmt || '');
  const isMultiStatement = splitTopLevelSqlStatements(rawStmt).length > 1;
  const cleanStmt = isMultiStatement ? '' : rawStmt.replace(/\s+/g, ' ').trim();
  let failedTable = err?.table ? String(err.table).trim() : null;
  const rawErrColumn = typeof err?.column === 'string' ? err.column.trim() : '';
  let failedColumn = rawErrColumn && !/^\d+$/.test(rawErrColumn) ? rawErrColumn : null;
  const failedConstraint = err?.constraint ? String(err.constraint).trim() : null;

  if (!failedColumn) {
    const colMsgMatch =
      msg.match(/column\s+"([^"]+)"/i) ||
      msg.match(/column\s+([a-zA-Z_][a-zA-Z0-9_]*)\s+does not exist/i);
    if (colMsgMatch) failedColumn = colMsgMatch[1];
  }
  if (!failedTable) {
    const tblMsgMatch =
      msg.match(/of relation\s+"([^"]+)"/i) ||
      msg.match(/relation\s+"([^"]+)"/i) ||
      msg.match(/on table\s+"([^"]+)"/i);
    if (tblMsgMatch) failedTable = tblMsgMatch[1];
  }
  if (!failedTable && cleanStmt) {
    const stmtTblMatch =
      cleanStmt.match(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?[a-zA-Z0-9_"]+\s+ON\s+"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i) ||
      cleanStmt.match(/ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i) ||
      cleanStmt.match(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i) ||
      cleanStmt.match(/UPDATE\s+"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i);
    if (stmtTblMatch) failedTable = stmtTblMatch[1];
  }
  if (!failedColumn && cleanStmt) {
    const stmtColMatch =
      cleanStmt.match(/ALTER\s+TABLE\s+[^\s]+\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i) ||
      cleanStmt.match(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+[^\(]+\(\s*"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i) ||
      cleanStmt.match(/FOREIGN\s+KEY\s*\(\s*"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i);
    if (stmtColMatch) failedColumn = stmtColMatch[1];
  }

  return {
    migrationStep: err?.migrationStep || fallbackStep || null,
    failedTable,
    failedColumn,
    failedConstraint,
    failedStatement: cleanStmt ? cleanStmt.slice(0, 260) : null,
  };
}

function attachPgErrorDiagnostics(err, stmt = '', fallbackStep = '') {
  if (!err || typeof err !== 'object') return err;
  const diag = extractPgErrorDiagnostics(err, stmt, fallbackStep);
  if (!err.migrationStep && diag.migrationStep) err.migrationStep = diag.migrationStep;
  if (!err.failedTable && diag.failedTable) err.failedTable = diag.failedTable;
  if (!err.failedColumn && diag.failedColumn) err.failedColumn = diag.failedColumn;
  if (!err.failedConstraint && diag.failedConstraint) err.failedConstraint = diag.failedConstraint;
  if (!err.failedStatement && diag.failedStatement) err.failedStatement = diag.failedStatement;
  return err;
}

// Legacy splitTopLevelSqlStatements helper replaced by splitTopLevelSqlStatementsWithSpans above

async function resolveActiveSchema(queryable) {
  try {
    const res = await queryable.query('SELECT current_schema() AS schema_name');
    const name = String(res?.rows?.[0]?.schema_name || '').trim();
    if (name) return name;
  } catch {
    // Lightweight PG engines may omit current_schema()
  }
  return 'public';
}

async function listSchemaTables(queryable, activeSchema) {
  const res = await queryable.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
    [activeSchema]
  );
  return new Set((res.rows || []).map((r) => r.table_name));
}

function isIdempotentDdlError(err, stmt = '') {
  const code = String(err?.code || '');
  if (['42701', '42P07', '42710'].includes(code)) return true;
  if (code === '42704' && /DROP\s+CONSTRAINT\s+IF\s+EXISTS/i.test(stmt)) return true;
  const msg = String(err?.message || '');
  if (!code && /already exists/i.test(msg) && /IF\s+NOT\s+EXISTS/i.test(stmt)) return true;
  // pg-mem throws NotSupported AST coverage errors when re-running IF NOT EXISTS DDL on existing objects
  if (!code && /pg-mem/i.test(msg) && /IF\s+NOT\s+EXISTS/i.test(stmt)) return true;
  return false;
}

async function ensureSchemaMigrationsTable(currentPool) {
  try {
    await currentPool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id VARCHAR(64) PRIMARY KEY,
        migration_name TEXT UNIQUE NOT NULL,
        version VARCHAR(32) NOT NULL DEFAULT '3.0.0',
        checksum VARCHAR(64) NOT NULL DEFAULT '',
        status VARCHAR(24) NOT NULL DEFAULT 'running',
        error_message TEXT NOT NULL DEFAULT '',
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        completed_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
  } catch (err) {
    if (!isIdempotentDdlError(err, 'CREATE TABLE IF NOT EXISTS schema_migrations')) {
      throw err;
    }
  }
}

async function getAppliedMigrationMap(currentPool) {
  try {
    const res = await currentPool.query(
      `SELECT migration_name, checksum, status FROM schema_migrations`
    );
    const map = new Map();
    for (const r of res.rows || []) {
      map.set(r.migration_name, {
        checksum: String(r.checksum || ''),
        status: String(r.status || ''),
      });
    }
    return map;
  } catch {
    return new Map();
  }
}

async function recordMigrationState(currentPool, { stepName, version = '3.0.0', checksum = '', status, errorMessage = '' }) {
  const safeError = sanitizePgErrorMessage(errorMessage);
  const existing = await currentPool.query(
    `SELECT id FROM schema_migrations WHERE migration_name = $1 LIMIT 1`,
    [stepName]
  );
  if (existing.rows && existing.rows.length > 0) {
    if (status === 'applied') {
      await currentPool.query(
        `UPDATE schema_migrations
         SET version = $1, checksum = $2, status = $3, error_message = '', completed_at = NOW(), updated_at = NOW()
         WHERE migration_name = $4`,
        [version, checksum, status, stepName]
      );
    } else if (status === 'running') {
      await currentPool.query(
        `UPDATE schema_migrations
         SET version = $1, checksum = $2, status = 'running', error_message = '', started_at = NOW(), updated_at = NOW()
         WHERE migration_name = $3`,
        [version, checksum, stepName]
      );
    } else {
      await currentPool.query(
        `UPDATE schema_migrations
         SET version = $1, checksum = $2, status = $3, error_message = $4, updated_at = NOW()
         WHERE migration_name = $5`,
        [version, checksum, status, safeError, stepName]
      );
    }
  } else {
    const id = `MIG_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    await currentPool.query(
      `INSERT INTO schema_migrations (id, migration_name, version, checksum, status, error_message, started_at, completed_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW(), ${status === 'applied' ? 'NOW()' : 'NULL'}, NOW())`,
      [id, stepName, version, checksum, status, safeError]
    );
  }
}

export async function initializeSchema(customPool = null, options = {}) {
  const currentPool = customPool || getPool();
  if (!currentPool) return { success: false, error: 'قاعدة بيانات PostgreSQL غير مهيأة', failedMigrationStep: 'pool_init' };

  const schemaPath = path.join(__dirname, 'schema.sql');
  if (!fs.existsSync(schemaPath)) {
    return { success: false, error: 'ملف schema.sql غير موجود', failedMigrationStep: 'read_schema_sql' };
  }

  const sql = fs.readFileSync(schemaPath, 'utf8');
  const schemaChecksum = crypto.createHash('sha256').update(sql).digest('hex').slice(0, 16);
  const beforeStepHook = typeof options?.beforeStep === 'function' ? options.beforeStep : null;
  const migrationSteps = [];

  try {
    const activeSchema = await resolveActiveSchema(currentPool);

    const shouldRunPreMigrationBackup =
      options?.preMigrationBackup !== false &&
      (Boolean(options?.backupsDir) ||
        typeof options?.backupRunner === 'function' ||
        options?.requireBackupOnExistingData === true ||
        Boolean(process.env.TEJARTY_PG_BACKUPS_DIR || process.env.AWLAD_PG_BACKUPS_DIR) ||
        (!customPool && !injectedPool && isStrictPostgresMode()));

    if (shouldRunPreMigrationBackup) {
      const backupsDir = options?.backupsDir || resolveDefaultPgBackupsDir();
      try {
        const backupRes =
          typeof options?.backupRunner === 'function'
            ? await options.backupRunner({
                pool: currentPool,
                backupsDir,
                schema: activeSchema,
                reason: options?.backupReason || 'pre_migration',
              })
            : await autoBackupBeforeMigration({
                pool: currentPool,
                backupsDir,
                pgConfig: getPostgresConfig(),
                reason: options?.backupReason || 'pre_migration',
                schema: activeSchema,
                requireBackupsDir: true,
              });
        if (!backupRes?.ok) {
          throw new Error(backupRes?.error || 'فشل إنشاء أو التحقق من النسخة الاحتياطية قبل الترحيل.');
        }
      } catch (backupErr) {
        const err = new Error(
          `تم إيقاف الترحيل لحماية البيانات — فشل النسخ الاحتياطي قبل الترحيل: ${backupErr?.message || backupErr}`
        );
        err.code = 'DB_PRE_MIGRATION_BACKUP_FAILED';
        err.migrationStep = 'pre_migration_backup';
        throw err;
      }
    }

    await ensureSchemaMigrationsTable(currentPool);
    const appliedMap = await getAppliedMigrationMap(currentPool);

    const runTrackedMigrationStep = async (stepName, checksum, fn) => {
      await recordMigrationState(currentPool, { stepName, checksum, status: 'running' });
      try {
        if (beforeStepHook) {
          await beforeStepHook(stepName, currentPool);
        }
        const detail = await fn();
        await recordMigrationState(currentPool, { stepName, checksum, status: 'applied' });
        migrationSteps.push({ step: stepName, status: 'applied', detail: detail || 'ok' });
        return detail;
      } catch (stepErr) {
        if (stepErr && typeof stepErr === 'object' && !stepErr.migrationStep) {
          stepErr.migrationStep = stepName;
        }
        try {
          await recordMigrationState(currentPool, {
            stepName,
            checksum,
            status: 'failed',
            errorMessage: stepErr?.message || String(stepErr),
          });
        } catch {
          // Never mask original DB/permission failure if schema_migrations write itself fails
        }
        throw stepErr;
      }
    };

    const execSchemaSqlFragment = async (sqlFragment, stepName = '01_base_schema_sql') => {
      const stmts = splitTopLevelSqlStatements(sqlFragment);
      for (const stmt of stmts) {
        const trimmedNoComments = stmt.replace(/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/g, '').trim();
        if (!trimmedNoComments) {
          continue;
        }
        if (/^DO\s+\$[a-zA-Z0-9_]*\$/i.test(trimmedNoComments)) {
          try {
            await currentPool.query(stmt);
          } catch (doErr) {
            const doMsg = String(doErr?.message || '');
            if (!doErr?.code && /plpgsql|Unkonwn language|Unknown language/i.test(doMsg)) {
              continue;
            }
            if (isIdempotentDdlError(doErr, stmt)) {
              continue;
            }
            throw attachPgErrorDiagnostics(doErr, stmt, stepName);
          }
          continue;
        }
        try {
          await currentPool.query(stmt);
        } catch (stmtErr) {
          if (!isIdempotentDdlError(stmtErr, stmt)) {
            throw attachPgErrorDiagnostics(stmtErr, stmt, stepName);
          }
        }
      }
    };

    await runTrackedMigrationStep('01_base_schema_sql', schemaChecksum, async () => {
      const initialTableSet = await listSchemaTables(currentPool, activeSchema);
      const missingBaseTables = BASE_SCHEMA_TABLES.filter((t) => !initialTableSet.has(t));
      const missingCoreTables = CORE_REQUIRED_TABLES.filter((t) => !initialTableSet.has(t));
      const baseMarker = appliedMap.get('01_base_schema_sql');
      let hasBrandColumns = false;
      if (
        missingCoreTables.length === 0 &&
        initialTableSet.has('products') &&
        initialTableSet.has('marketing_brands') &&
        initialTableSet.has('marketing_section_brands')
      ) {
        try {
          const brandColRes = await currentPool.query(
            `SELECT table_name, column_name
             FROM information_schema.columns
             WHERE table_schema = $1
               AND ((table_name = 'products' AND column_name = 'brand_id')
                 OR (table_name = 'marketing_section_brands' AND column_name = 'brand_id')
                 OR (table_name = 'marketing_brands' AND column_name = 'normalized_name'))`,
            [activeSchema]
          );
          const foundKeys = new Set((brandColRes.rows || []).map((r) => `${r.table_name}.${r.column_name}`));
          hasBrandColumns =
            foundKeys.has('products.brand_id') &&
            foundKeys.has('marketing_section_brands.brand_id') &&
            foundKeys.has('marketing_brands.normalized_name');
        } catch {
          hasBrandColumns = false;
        }
      }
      const alreadyAppliedCleanly =
        missingBaseTables.length === 0 &&
        missingCoreTables.length === 0 &&
        hasBrandColumns &&
        baseMarker &&
        baseMarker.status === 'applied' &&
        baseMarker.checksum === schemaChecksum;
      if (!alreadyAppliedCleanly) {
        await execSchemaSqlFragment(sql, '01_base_schema_sql');
        return missingBaseTables.length > 0
          ? `repaired_missing_tables:${missingBaseTables.join(',')}`
          : 'applied_full_schema_sql';
      }
      return 'verified_existing_base_schema';
    });

    // Non-destructive column and v4 table upgrades for pre-existing PostgreSQL databases
    const alterStatements = [
      "CREATE SEQUENCE IF NOT EXISTS seq_owner_tx_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_stock_count_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_stock_transfer_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_cash_op_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_customer_order_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_order_advance_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_quote_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_custody_op_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_purchase_return_req_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_sales_return_req_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_custody_return_req_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_fin_tx_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_transfer_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_item_transfer_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_stock_availability_req_no",
      "ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS extra_settings JSONB NOT NULL DEFAULT '{}'::jsonb",
      "ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS branch_number VARCHAR(64)",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS password_algo VARCHAR(24) NOT NULL DEFAULT 'bcrypt'",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS address TEXT DEFAULT ''",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT ''",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login TIMESTAMPTZ",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS shortcuts JSONB NOT NULL DEFAULT '[]'::jsonb",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE employees ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS user_id VARCHAR(64)",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS secondary_phone VARCHAR(32)",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS address TEXT",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS geo_coordinates TEXT",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS photo TEXT",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS shop_photo TEXT",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS description TEXT",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS category_id VARCHAR(64)",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id VARCHAR(64)",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS reorder_level NUMERIC(12, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS image TEXT",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS import_batch_id VARCHAR(64)",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS imported_from_file BOOLEAN NOT NULL DEFAULT FALSE",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS source_file_name TEXT",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS applied_advance_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_customer_order_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS returned_quantity_by_item JSONB NOT NULL DEFAULT '{}'::jsonb",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS origin_device_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sync_status VARCHAR(24) NOT NULL DEFAULT 'synced'",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE invoice_return_items ADD COLUMN IF NOT EXISTS unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS user_id VARCHAR(64)",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS vehicle_number VARCHAR(64)",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS current_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS commission_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS notes TEXT",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS assigned_rep_id VARCHAR(64)",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS allowed_rep_ids JSONB NOT NULL DEFAULT '[]'::jsonb",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS received_by VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_method VARCHAR(32) NOT NULL DEFAULT 'cash'",
      "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS payment_method VARCHAR(32) NOT NULL DEFAULT 'cash'",
      "ALTER TABLE invoices ALTER COLUMN payment_method TYPE VARCHAR(32)",
      "ALTER TABLE invoice_payments ALTER COLUMN payment_method TYPE VARCHAR(32)",
      "ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS device_id VARCHAR(64)",
      "ALTER TABLE pairing_tokens ADD COLUMN IF NOT EXISTS server_base_url TEXT DEFAULT ''",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS requester_type VARCHAR(24) NOT NULL DEFAULT 'customer'",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS submitted_by_name TEXT DEFAULT ''",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS representative_id VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS representative_name TEXT DEFAULT ''",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS total_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS advance_paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS remaining_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS delivery_rep_id VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS delivery_rep_name TEXT DEFAULT ''",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS delivery_notes TEXT DEFAULT ''",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS delivery_proof TEXT",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS collected_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS source_platform VARCHAR(24) NOT NULL DEFAULT 'web'",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS origin_device_id VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS sync_status VARCHAR(24) NOT NULL DEFAULT 'synced'",
      "ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS product_image TEXT",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS review_status VARCHAR(24) NOT NULL DEFAULT 'not_required'",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS reviewed_by VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS review_notes TEXT DEFAULT ''",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS edited_by VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS edit_history JSONB NOT NULL DEFAULT '[]'::jsonb",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cancelled_by VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cancel_reason TEXT DEFAULT ''",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS print_count INT NOT NULL DEFAULT 0",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS last_printed_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS last_printed_by TEXT",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS balance_before NUMERIC(12, 3)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS transfer_mode VARCHAR(32) NOT NULL DEFAULT 'transfer'",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS dispatched_by TEXT",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS governorate TEXT DEFAULT ''",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS phones JSONB NOT NULL DEFAULT '[]'::jsonb",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS dispatch_status VARCHAR(24) NOT NULL DEFAULT 'draft'",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sent_by TEXT",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sent_by_user_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS recipient_user_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS recipient_name TEXT",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS received_by TEXT",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS received_by_user_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS rejected_by TEXT",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS rejected_by_user_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS rejection_reason TEXT DEFAULT ''",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS dispatch_history JSONB NOT NULL DEFAULT '[]'::jsonb",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(32)",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS phone VARCHAR(32)",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT ''",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT ''",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT ''",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS reviewed_by VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS reviewed_by_user_id VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS invoice_id VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS invoice_number VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE order_status_history ADD COLUMN IF NOT EXISTS changed_by_user_id VARCHAR(64)",
      "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS applied_invoice_id VARCHAR(64)",
      "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)",
      "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS origin_device_id VARCHAR(64)",
      "ALTER TABLE customer_item_orders DROP CONSTRAINT IF EXISTS customer_item_orders_status_check",
      "ALTER TABLE customer_item_orders ADD CONSTRAINT customer_item_orders_status_check CHECK (status IN ('pending', 'under_review', 'approved', 'rejected', 'preparing', 'rep_assigned', 'out_for_delivery', 'delivered', 'needs_review', 'invoiced', 'collected', 'closed', 'cancelled'))",
      "ALTER TABLE order_advance_payments DROP CONSTRAINT IF EXISTS order_advance_payments_status_check",
      "ALTER TABLE order_advance_payments ADD CONSTRAINT order_advance_payments_status_check CHECK (status IN ('active', 'applied', 'credited', 'refunded'))",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS credit_limit NUMERIC(14, 2)",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS allow_credit BOOLEAN NOT NULL DEFAULT TRUE",
    ];
    await runTrackedMigrationStep('02_core_alter_and_sequences', 'v2', async () => {
      for (const stmt of alterStatements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] Migration ALTER statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '02_core_alter_and_sequences');
          }
        }
      }
    });

    await runTrackedMigrationStep('03_v4_to_v7_legacy_upgrades', 'v7', async () => {
      const existingSet = await listSchemaTables(currentPool, activeSchema);
      const sliceBetween = (startMarker, endMarker) => {
        const startIdx = sql.indexOf(startMarker);
        if (startIdx === -1) return '';
        const endIdx = endMarker ? sql.indexOf(endMarker, startIdx + startMarker.length) : -1;
        return endIdx !== -1 ? sql.slice(startIdx, endIdx) : sql.slice(startIdx);
      };

      const hasV4Tables = [
        'owner_accounts',
        'owner_transactions',
        'stock_counts',
        'stock_transfer_requests',
        'stock_transfer_request_items',
      ].every((t) => existingSet.has(t));
      if (!hasV4Tables) {
        const frag4 = sliceBetween('-- 34. الحسابات الشخصية', '-- 40. روابط الربط الذكي');
        if (frag4) {
          await execSchemaSqlFragment(frag4, '03_v4_to_v7_legacy_upgrades');
        }
      }

      const hasV5PairingTables = ['pairing_tokens', 'paired_devices'].every((t) => existingSet.has(t));
      if (!hasV5PairingTables) {
        const frag5 = sliceBetween('-- 40. روابط الربط الذكي', '-- 41. الدفعات المقدمة لطلبات العملاء');
        if (frag5) {
          await execSchemaSqlFragment(frag5, '03_v4_to_v7_legacy_upgrades');
        }
      }

      const hasV6SyncTables = [
        'order_advance_payments',
        'idempotency_keys',
        'sync_conflicts',
        'sync_operation_logs',
        'user_sync_states',
      ].every((t) => existingSet.has(t));
      if (!hasV6SyncTables) {
        const frag6 = sliceBetween('-- 41. الدفعات المقدمة لطلبات العملاء', '-- 44. سجل عمليات عهدة المندوب');
        if (frag6) {
          await execSchemaSqlFragment(frag6, '03_v4_to_v7_legacy_upgrades');
        }
      }

      const hasV7CustodyTable = existingSet.has('rep_custody_operations');
      if (!hasV7CustodyTable) {
        const frag7 = sliceBetween('-- 44. سجل عمليات عهدة المندوب', '-- 45. قفل التهيئة الذرية');
        if (frag7) {
          await execSchemaSqlFragment(frag7, '03_v4_to_v7_legacy_upgrades');
        }
      }
    });

    await runTrackedMigrationStep('04_v8_bootstrap_lock_and_phone_indexes', 'v8', async () => {
      const v8Statements = [
        `CREATE TABLE IF NOT EXISTS system_bootstrap_lock (
          id VARCHAR(32) PRIMARY KEY,
          admin_user_id VARCHAR(64) NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        'CREATE INDEX IF NOT EXISTS idx_invoices_date_type ON invoices(date DESC, type)',
        'CREATE INDEX IF NOT EXISTS idx_invoices_rep_date ON invoices(representative_id, date DESC)',
        'CREATE INDEX IF NOT EXISTS idx_invoices_cashbox_date ON invoices(cashbox_id, date DESC)',
        'CREATE INDEX IF NOT EXISTS idx_invoices_number ON invoices(invoice_number)',
        'CREATE INDEX IF NOT EXISTS idx_invoice_returns_party_date ON invoice_returns(party_id, date DESC)',
        'CREATE INDEX IF NOT EXISTS idx_fin_tx_cashbox_date ON financial_transactions(cashbox_id, date DESC)',
        'CREATE INDEX IF NOT EXISTS idx_stock_movements_prod_date ON stock_movements(product_id, date DESC)',
        'CREATE INDEX IF NOT EXISTS idx_rep_custody_ops_date_prod ON rep_custody_operations(date DESC, product_id)',
        'CREATE INDEX IF NOT EXISTS idx_users_role_norm_phone ON users(role, normalized_phone)',
        'CREATE INDEX IF NOT EXISTS idx_customers_norm_phone ON customers(normalized_phone)',
        'CREATE INDEX IF NOT EXISTS idx_reps_norm_phone ON representatives(normalized_phone)',
      ];
      for (const stmt of v8Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v8 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '04_v8_bootstrap_lock_and_phone_indexes');
          }
        }
      }

      // Non-destructive normalized_phone backfill for pre-existing databases
      for (const tbl of ['users', 'customers', 'representatives']) {
        const pending = await currentPool.query(
          `SELECT id, phone FROM ${tbl} WHERE (normalized_phone IS NULL OR normalized_phone = '') AND phone IS NOT NULL AND phone <> ''`
        );
        for (const row of pending.rows || []) {
          const norm = normalizePhoneDigits(row.phone);
          if (norm) {
            await currentPool.query(`UPDATE ${tbl} SET normalized_phone = $1 WHERE id = $2`, [norm, row.id]);
          }
        }
      }

      // Check legacy duplicate phone entries before creating strict partial unique index
      const dupRes = await currentPool.query(
        `SELECT role, normalized_phone, COUNT(*) AS cnt
         FROM users
         WHERE role IN ('customer', 'representative') AND normalized_phone IS NOT NULL AND normalized_phone <> ''
         GROUP BY role, normalized_phone`
      );
      const dupRows = (dupRes.rows || []).filter((r) => Number(r.cnt || 0) > 1);
      if (dupRows.length > 0) {
        console.warn(
          '[postgres] Skipped idx_users_role_norm_phone_unique due to pre-existing duplicate role+normalized_phone rows:',
          dupRows
        );
      } else {
        try {
          await currentPool.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_role_norm_phone_unique ON users(role, normalized_phone) WHERE role IN ('customer', 'representative') AND normalized_phone <> ''`
          );
        } catch (err) {
          // pg-mem does not support WHERE clauses on CREATE UNIQUE INDEX in all versions; genuine PG errors must still throw
          const msg = String(err?.message || '');
          const isInMemoryPartialIndexLimit = !err?.code && /pg-mem|partial index|not supported|where/i.test(msg);
          if (!isInMemoryPartialIndexLimit && !isIdempotentDdlError(err, 'CREATE UNIQUE INDEX IF NOT EXISTS')) {
            console.error('[postgres] Failed to create idx_users_role_norm_phone_unique:', err);
            throw err;
          }
        }
      }
    });

    await runTrackedMigrationStep('10_v10_user_phone_guard_triggers', 'v10', async () => {
      // pg-mem does not implement PL/pgSQL triggers. Real PostgreSQL installations enforce
      // the rule below; the application still validates every supported write path.
      if (isUsingInjectedPool()) {
        console.warn('[postgres] Skipping PL/pgSQL user-phone trigger in injected test pool.');
        return;
      }
      const phoneGuardSql = `CREATE OR REPLACE FUNCTION tejarty_guard_user_phone()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $tejarty_phone_guard$
        DECLARE
          normalized text;
        BEGIN
          normalized := regexp_replace(
            translate(COALESCE(NEW.phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
            '[^0-9]', '', 'g'
          );
          IF normalized = '' THEN
            NEW.normalized_phone := '';
            RETURN NEW;
          END IF;
          IF left(normalized, 4) = '0020' AND length(normalized) >= 13 THEN
            normalized := '0' || substr(normalized, 5);
          ELSIF left(normalized, 2) = '20' AND length(normalized) >= 12 THEN
            normalized := '0' || substr(normalized, 3);
          END IF;
          IF normalized !~ '^01[0-9]{9}
      const v9Statements = [
        `CREATE TABLE IF NOT EXISTS purchase_return_requests (
          id VARCHAR(64) PRIMARY KEY,
          request_number VARCHAR(64) UNIQUE NOT NULL,
          date DATE NOT NULL,
          original_invoice_id VARCHAR(64) NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
          original_invoice_number VARCHAR(64) NOT NULL,
          supplier_id VARCHAR(64) NOT NULL,
          supplier_name TEXT NOT NULL DEFAULT '',
          warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
          warehouse_name TEXT NOT NULL DEFAULT '',
          representative_id VARCHAR(64),
          representative_name TEXT DEFAULT '',
          requested_by_user_id VARCHAR(64) NOT NULL,
          requested_by_name TEXT NOT NULL,
          grand_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          refund_type VARCHAR(16) NOT NULL DEFAULT 'credit',
          cashbox_id VARCHAR(64),
          reason TEXT NOT NULL,
          notes TEXT DEFAULT '',
          status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
          reviewed_by_user_id VARCHAR(64),
          reviewed_by_name TEXT DEFAULT '',
          reviewed_at TIMESTAMPTZ,
          rejection_reason TEXT DEFAULT '',
          approved_return_id VARCHAR(64),
          approved_return_number VARCHAR(64),
          idempotency_key VARCHAR(128) UNIQUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS purchase_return_request_items (
          id VARCHAR(64) PRIMARY KEY,
          request_id VARCHAR(64) NOT NULL REFERENCES purchase_return_requests(id) ON DELETE CASCADE,
          product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
          product_name TEXT NOT NULL,
          unit VARCHAR(32) NOT NULL,
          unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
          quantity NUMERIC(12, 3) NOT NULL CHECK (quantity > 0),
          unit_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          total NUMERIC(14, 2) NOT NULL DEFAULT 0.00
        )`,
        'CREATE INDEX IF NOT EXISTS idx_invoices_created_by_uid ON invoices(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_invoices_cust_type_status_date ON invoices(customer_id, type, status, date DESC, created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_invoice_payments_created_by_uid ON invoice_payments(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_invoice_returns_created_by_uid ON invoice_returns(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_fin_tx_created_by_uid ON financial_transactions(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_stock_movements_created_by_uid ON stock_movements(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_rep_custody_created_by_uid ON rep_custody_operations(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_order_adv_created_by_uid ON order_advance_payments(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_expenses_incomes_created_by_uid ON expenses_incomes(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_pr_req_status ON purchase_return_requests(status, created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_pr_req_rep ON purchase_return_requests(representative_id)',
        'CREATE INDEX IF NOT EXISTS idx_pr_req_user ON purchase_return_requests(requested_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_pr_req_inv ON purchase_return_requests(original_invoice_id)',
        'CREATE INDEX IF NOT EXISTS idx_pr_req_items_req ON purchase_return_request_items(request_id)',
      ];
      for (const stmt of v9Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v9 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '05_v9_purchase_returns_and_ownership_backfill');
          }
        }
      }

      // Conservative non-destructive backfill for created_by_user_id on pre-existing PG DBs
      const allUsersRes = await currentPool.query('SELECT id, full_name, username FROM users');
      const fullNameCounts = new Map();
      const uniqueUserByFullName = new Map();
      const userById = new Set();
      const userByUsername = new Map();
      for (const u of allUsersRes.rows || []) {
        userById.add(u.id);
        if (u.username) userByUsername.set(String(u.username).trim(), u.id);
        const fn = String(u.full_name || '').trim();
        if (fn) {
          fullNameCounts.set(fn, (fullNameCounts.get(fn) || 0) + 1);
          uniqueUserByFullName.set(fn, u.id);
        }
      }
      for (const [fn, cnt] of fullNameCounts.entries()) {
        if (cnt > 1) uniqueUserByFullName.delete(fn);
      }

      await currentPool.query(
        `UPDATE invoices SET created_by_user_id = sent_by_user_id
         WHERE created_by_user_id IS NULL AND sent_by_user_id IS NOT NULL`
      );
      const invRepBackfill = await currentPool.query(
        `SELECT i.id, r.user_id
         FROM invoices i
         JOIN representatives r ON r.id = i.representative_id
         WHERE i.created_by_user_id IS NULL
           AND r.user_id IS NOT NULL
           AND (i.created_by = r.name OR i.created_by = r.user_id)`
      );
      for (const row of invRepBackfill.rows || []) {
        await currentPool.query(
          `UPDATE invoices SET created_by_user_id = $1 WHERE id = $2 AND created_by_user_id IS NULL`,
          [row.user_id, row.id]
        );
      }

      const ownershipTables = [
        'invoices',
        'invoice_payments',
        'invoice_returns',
        'financial_transactions',
        'stock_movements',
        'expenses_incomes',
        'order_advance_payments',
        'rep_custody_operations',
      ];
      for (const tbl of ownershipTables) {
        const nullRes = await currentPool.query(
          `SELECT DISTINCT created_by FROM ${tbl} WHERE created_by_user_id IS NULL AND created_by IS NOT NULL AND created_by <> ''`
        );
        for (const row of nullRes.rows || []) {
          const cb = String(row.created_by || '').trim();
          let resolvedUserId = null;
          if (userById.has(cb)) {
            resolvedUserId = cb;
          } else if (uniqueUserByFullName.has(cb)) {
            resolvedUserId = uniqueUserByFullName.get(cb);
          } else if (userByUsername.has(cb)) {
            resolvedUserId = userByUsername.get(cb);
          }
          if (resolvedUserId) {
            await currentPool.query(
              `UPDATE ${tbl} SET created_by_user_id = $1 WHERE created_by_user_id IS NULL AND created_by = $2`,
              [resolvedUserId, row.created_by]
            );
          }
        }
      }

      const colCheck = await currentPool.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'invoices' AND column_name = 'created_by_user_id'`,
        [activeSchema]
      );
      if (!colCheck.rows || colCheck.rows.length === 0) {
        throw new Error('Verification failed: invoices.created_by_user_id column missing after schema init');
      }
      const tblCheck = await currentPool.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = $1 AND table_name = 'purchase_return_requests'`,
        [activeSchema]
      );
      if (!tblCheck.rows || tblCheck.rows.length === 0) {
        throw new Error('Verification failed: purchase_return_requests table missing after schema init');
      }
    });

    await runTrackedMigrationStep('06_v10_sales_returns', 'v10', async () => {
      const v10Statements = [
        `CREATE SEQUENCE IF NOT EXISTS seq_sales_return_req_no`,
        `CREATE TABLE IF NOT EXISTS sales_return_requests (
          id VARCHAR(64) PRIMARY KEY,
          request_number VARCHAR(64) UNIQUE NOT NULL,
          date DATE NOT NULL,
          original_invoice_id VARCHAR(64) NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
          original_invoice_number VARCHAR(64) NOT NULL,
          customer_id VARCHAR(64) NOT NULL,
          customer_name TEXT NOT NULL DEFAULT '',
          warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
          warehouse_name TEXT NOT NULL DEFAULT '',
          representative_id VARCHAR(64),
          representative_name TEXT DEFAULT '',
          requested_by_user_id VARCHAR(64) NOT NULL,
          requested_by_name TEXT NOT NULL,
          grand_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          refund_type VARCHAR(16) NOT NULL DEFAULT 'cash',
          cashbox_id VARCHAR(64),
          reason TEXT NOT NULL,
          notes TEXT DEFAULT '',
          status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
          reviewed_by_user_id VARCHAR(64),
          reviewed_by_name TEXT DEFAULT '',
          reviewed_at TIMESTAMPTZ,
          rejection_reason TEXT DEFAULT '',
          approved_return_id VARCHAR(64),
          approved_return_number VARCHAR(64),
          idempotency_key VARCHAR(128) UNIQUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS sales_return_request_items (
          id VARCHAR(64) PRIMARY KEY,
          request_id VARCHAR(64) NOT NULL REFERENCES sales_return_requests(id) ON DELETE CASCADE,
          product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
          product_name TEXT NOT NULL,
          unit VARCHAR(32) NOT NULL,
          unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
          quantity NUMERIC(12, 3) NOT NULL CHECK (quantity > 0),
          unit_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          total NUMERIC(14, 2) NOT NULL DEFAULT 0.00
        )`,
        'CREATE INDEX IF NOT EXISTS idx_sr_req_status ON sales_return_requests(status, created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_sr_req_rep ON sales_return_requests(representative_id)',
        'CREATE INDEX IF NOT EXISTS idx_sr_req_user ON sales_return_requests(requested_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_sr_req_inv ON sales_return_requests(original_invoice_id)',
        'CREATE INDEX IF NOT EXISTS idx_sr_req_items_req ON sales_return_request_items(request_id)',
      ];
      for (const stmt of v10Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v10 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '06_v10_sales_returns');
          }
        }
      }

      const srTblCheck = await currentPool.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = $1 AND table_name = 'sales_return_requests'`,
        [activeSchema]
      );
      if (!srTblCheck.rows || srTblCheck.rows.length === 0) {
        throw new Error('Verification failed: sales_return_requests table missing after schema init');
      }
    });

    await runTrackedMigrationStep('07_v11_v12_unified_identity_and_geo', 'v12', async () => {
      const v11Statements = [
        `CREATE TABLE IF NOT EXISTS identities (
          id VARCHAR(64) PRIMARY KEY,
          identity_type VARCHAR(24) NOT NULL DEFAULT 'person' CHECK (identity_type IN ('person', 'organization')),
          full_name TEXT NOT NULL,
          primary_phone VARCHAR(32) DEFAULT '',
          normalized_phone VARCHAR(32) DEFAULT '',
          secondary_phone VARCHAR(32) DEFAULT '',
          national_id VARCHAR(64) DEFAULT '',
          commercial_reg VARCHAR(64) DEFAULT '',
          address TEXT DEFAULT '',
          status VARCHAR(24) NOT NULL DEFAULT 'active',
          notes TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS identity_roles (
          id VARCHAR(64) PRIMARY KEY,
          identity_id VARCHAR(64) NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
          role_key VARCHAR(32) NOT NULL,
          linked_record_type VARCHAR(32) NOT NULL CHECK (linked_record_type IN ('user', 'employee', 'representative', 'customer', 'supplier')),
          linked_record_id VARCHAR(64) NOT NULL,
          is_primary BOOLEAN NOT NULL DEFAULT FALSE,
          status VARCHAR(24) NOT NULL DEFAULT 'active',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE(linked_record_type, linked_record_id),
          UNIQUE(identity_id, role_key)
        )`,
        `CREATE TABLE IF NOT EXISTS identity_conflicts (
          id VARCHAR(64) PRIMARY KEY,
          conflict_type VARCHAR(64) NOT NULL,
          severity VARCHAR(24) NOT NULL DEFAULT 'warning',
          identifier_key VARCHAR(128) DEFAULT '',
          candidate_records JSONB NOT NULL DEFAULT '[]'::jsonb,
          status VARCHAR(24) NOT NULL DEFAULT 'pending_review',
          resolution_notes TEXT DEFAULT '',
          resolved_by VARCHAR(64),
          resolved_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64)",
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS employee_id VARCHAR(64)",
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS active_role VARCHAR(32)",
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS additional_roles JSONB NOT NULL DEFAULT '[]'::jsonb",
        "ALTER TABLE employees ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64)",
        "ALTER TABLE employees ADD COLUMN IF NOT EXISTS user_id VARCHAR(64)",
        "ALTER TABLE employees ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT ''",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64)",
        "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64)",
        "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64)",
        "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS user_id VARCHAR(64)",
        "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS phone VARCHAR(32)",
        "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT ''",
        "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS collection_location VARCHAR(24)",
        "ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        'CREATE INDEX IF NOT EXISTS idx_identities_norm_phone ON identities(normalized_phone)',
        'CREATE INDEX IF NOT EXISTS idx_identities_national_id ON identities(national_id)',
        'CREATE INDEX IF NOT EXISTS idx_identity_roles_identity ON identity_roles(identity_id)',
        'CREATE INDEX IF NOT EXISTS idx_identity_conflicts_status ON identity_conflicts(status, created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_users_identity ON users(identity_id)',
        'CREATE INDEX IF NOT EXISTS idx_users_employee ON users(employee_id)',
        'CREATE INDEX IF NOT EXISTS idx_employees_identity ON employees(identity_id)',
        'CREATE INDEX IF NOT EXISTS idx_employees_norm_phone ON employees(normalized_phone)',
        'CREATE INDEX IF NOT EXISTS idx_customers_identity ON customers(identity_id)',
        'CREATE INDEX IF NOT EXISTS idx_reps_identity ON representatives(identity_id)',
        'CREATE INDEX IF NOT EXISTS idx_suppliers_identity ON suppliers(identity_id)',
        'CREATE INDEX IF NOT EXISTS idx_suppliers_norm_phone ON suppliers(normalized_phone)',
      ];
      for (const stmt of v11Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v11 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '07_v11_v12_unified_identity_and_geo');
          }
        }
      }

      for (const tbl of ['employees', 'suppliers']) {
        const pending = await currentPool.query(
          `SELECT id, phone FROM ${tbl} WHERE (normalized_phone IS NULL OR normalized_phone = '') AND phone IS NOT NULL AND phone <> ''`
        );
        for (const row of pending.rows || []) {
          const norm = normalizePhoneDigits(row.phone);
          if (norm) {
            await currentPool.query(`UPDATE ${tbl} SET normalized_phone = $1 WHERE id = $2`, [norm, row.id]);
          }
        }
      }

      const v12Statements = [
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS latitude NUMERIC(10, 7)",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS longitude NUMERIC(10, 7)",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS city TEXT DEFAULT ''",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS location_captured_at TIMESTAMPTZ",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS favorite_product_ids JSONB NOT NULL DEFAULT '[]'::jsonb",
      ];
      for (const stmt of v12Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v12 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '07_v11_v12_unified_identity_and_geo');
          }
        }
      }
    });

    await runTrackedMigrationStep('08_v13_sync_dispatch_batches', 'v13', async () => {
      const v13Statements = [
        'CREATE SEQUENCE IF NOT EXISTS seq_sync_dispatch_no START 1',
        `CREATE TABLE IF NOT EXISTS sync_dispatch_batches (
          id VARCHAR(64) PRIMARY KEY,
          batch_number VARCHAR(64) UNIQUE NOT NULL,
          client_batch_uuid VARCHAR(128) UNIQUE NOT NULL,
          idempotency_key VARCHAR(128) UNIQUE NOT NULL,
          device_id VARCHAR(64),
          sender_user_id VARCHAR(64) NOT NULL,
          sender_name TEXT NOT NULL,
          representative_id VARCHAR(64),
          representative_name TEXT DEFAULT '',
          recipient_user_id VARCHAR(64) NOT NULL,
          recipient_name TEXT NOT NULL,
          recipient_role VARCHAR(32) DEFAULT '',
          send_status VARCHAR(48) NOT NULL DEFAULT 'تم الإرسال',
          receipt_status VARCHAR(48) NOT NULL DEFAULT 'في انتظار الاستلام',
          sales_count INT NOT NULL DEFAULT 0,
          purchases_count INT NOT NULL DEFAULT 0,
          returns_count INT NOT NULL DEFAULT 0,
          collections_count INT NOT NULL DEFAULT 0,
          orders_count INT NOT NULL DEFAULT 0,
          customers_count INT NOT NULL DEFAULT 0,
          custody_ops_count INT NOT NULL DEFAULT 0,
          total_sales_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          total_cash_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          operation_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
          operations_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
          doc_summary JSONB NOT NULL DEFAULT '[]'::jsonb,
          notes TEXT DEFAULT '',
          receipt_notes TEXT DEFAULT '',
          error_message TEXT DEFAULT '',
          sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          received_by_user_id VARCHAR(64),
          received_by_name TEXT DEFAULT '',
          received_at TIMESTAMPTZ,
          received_device_id VARCHAR(64),
          discrepancy_details JSONB NOT NULL DEFAULT '{}'::jsonb,
          rejection_reason TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        "ALTER TABLE sync_dispatch_batches ADD COLUMN IF NOT EXISTS received_device_id VARCHAR(64)",
        "ALTER TABLE sync_dispatch_batches ADD COLUMN IF NOT EXISTS discrepancy_details JSONB NOT NULL DEFAULT '{}'::jsonb",
        "ALTER TABLE sync_dispatch_batches ADD COLUMN IF NOT EXISTS rejection_reason TEXT DEFAULT ''",
        'CREATE INDEX IF NOT EXISTS idx_sync_dispatch_sender ON sync_dispatch_batches(sender_user_id, created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_sync_dispatch_rep ON sync_dispatch_batches(representative_id, created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_sync_dispatch_recipient ON sync_dispatch_batches(recipient_user_id, receipt_status)',
        'CREATE INDEX IF NOT EXISTS idx_sync_dispatch_status ON sync_dispatch_batches(receipt_status, created_at DESC)',
      ];
      for (const stmt of v13Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v13 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '08_v13_sync_dispatch_batches');
          }
        }
      }
    });

    let existingConstraintKeys = new Set();
    try {
      const tcRes = await currentPool.query(
        `SELECT table_name, constraint_name
         FROM information_schema.table_constraints
         WHERE constraint_schema = $1`,
        [activeSchema]
      );
      existingConstraintKeys = new Set((tcRes.rows || []).map((r) => `${r.table_name}:${r.constraint_name}`));
    } catch {
      try {
        const tcFallback = await currentPool.query(
          `SELECT table_name, constraint_name FROM information_schema.table_constraints WHERE table_schema = $1`,
          [activeSchema]
        );
        existingConstraintKeys = new Set((tcFallback.rows || []).map((r) => `${r.table_name}:${r.constraint_name}`));
      } catch {
        existingConstraintKeys = new Set();
      }
    }

    let existingIndexNames = new Set();
    try {
      const idxRes = await currentPool.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = $1`,
        [activeSchema]
      );
      existingIndexNames = new Set((idxRes.rows || []).map((r) => r.indexname));
    } catch {
      try {
        const idxFallback = await currentPool.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`);
        existingIndexNames = new Set((idxFallback.rows || []).map((r) => r.indexname));
      } catch {
        existingIndexNames = new Set();
      }
    }

    await runTrackedMigrationStep('09_v14_to_v23_relational_upgrades', 'v23', async () => {
      await withTransaction(async (txClient) => {
      await txClient.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
      await txClient.query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
      const usersEmpRows = await txClient.query(
        `SELECT id, full_name, username, phone, employee_id, created_at FROM users ORDER BY created_at ASC, id ASC`
      );
      const empUserRows = await txClient.query(
        `SELECT id, full_name, code, phone, user_id, created_at FROM employees ORDER BY created_at ASC, id ASC`
      );

      for (const u of usersEmpRows.rows || []) {
        if (u.employee_id !== null && u.employee_id !== undefined && String(u.employee_id).trim() === '') {
          await txClient.query(`UPDATE users SET employee_id = NULL WHERE id = $1`, [u.id]);
          u.employee_id = null;
        }
      }
      for (const e of empUserRows.rows || []) {
        if (e.user_id !== null && e.user_id !== undefined && String(e.user_id).trim() === '') {
          await txClient.query(`UPDATE employees SET user_id = NULL WHERE id = $1`, [e.id]);
          e.user_id = null;
        }
      }

      const userRowById = new Map((usersEmpRows.rows || []).map((u) => [u.id, u]));
      const empRowById = new Map((empUserRows.rows || []).map((e) => [e.id, e]));
      const usersByEmpId = new Map();
      const empsByUserId = new Map();

      for (const u of usersEmpRows.rows || []) {
        if (u.employee_id) {
          const list = usersByEmpId.get(u.employee_id) || [];
          list.push(u);
          usersByEmpId.set(u.employee_id, list);
        }
      }
      for (const e of empUserRows.rows || []) {
        if (e.user_id) {
          const list = empsByUserId.get(e.user_id) || [];
          list.push(e);
          empsByUserId.set(e.user_id, list);
        }
      }

      let hasUserEmpDup = false;
      let hasEmpUserDup = false;
      let hasUserEmpOrphan = false;
      let hasEmpUserOrphan = false;
      const v14Conflicts = [];

      for (const [empId, uList] of usersByEmpId.entries()) {
        if (uList.length > 1) {
          hasUserEmpDup = true;
          v14Conflicts.push({
            conflictType: 'employee_user_link_conflict',
            severity: 'high',
            identifierKey: `employee:${empId}:multiple_users`,
            candidates: [
              ...(empRowById.has(empId)
                ? [{ recordType: 'employee', recordId: empId, name: empRowById.get(empId).full_name, phone: empRowById.get(empId).phone || '' }]
                : []),
              ...uList.map((u) => ({ recordType: 'user', recordId: u.id, name: u.full_name, username: u.username, phone: u.phone || '' })),
            ],
          });
        }
        if (!empRowById.has(empId)) {
          hasUserEmpOrphan = true;
          v14Conflicts.push({
            conflictType: 'employee_user_link_conflict',
            severity: 'high',
            identifierKey: `user_orphan_employee:${empId}`,
            candidates: uList.map((u) => ({
              recordType: 'user',
              recordId: u.id,
              name: u.full_name,
              username: u.username,
              missingEmployeeId: empId,
            })),
          });
        }
      }

      for (const [usrId, eList] of empsByUserId.entries()) {
        if (eList.length > 1) {
          hasEmpUserDup = true;
          v14Conflicts.push({
            conflictType: 'employee_user_link_conflict',
            severity: 'high',
            identifierKey: `user:${usrId}:multiple_employees`,
            candidates: [
              ...(userRowById.has(usrId)
                ? [{ recordType: 'user', recordId: usrId, name: userRowById.get(usrId).full_name, username: userRowById.get(usrId).username }]
                : []),
              ...eList.map((e) => ({ recordType: 'employee', recordId: e.id, name: e.full_name, phone: e.phone || '' })),
            ],
          });
        }
        if (!userRowById.has(usrId)) {
          hasEmpUserOrphan = true;
          v14Conflicts.push({
            conflictType: 'employee_user_link_conflict',
            severity: 'high',
            identifierKey: `employee_orphan_user:${usrId}`,
            candidates: eList.map((e) => ({
              recordType: 'employee',
              recordId: e.id,
              name: e.full_name,
              missingUserId: usrId,
            })),
          });
        }
      }

      // Detect asymmetric cross-links before symmetrical backfill
      for (const u of usersEmpRows.rows || []) {
        if (!u.employee_id) continue;
        const emp = empRowById.get(u.employee_id);
        if (emp && emp.user_id && emp.user_id !== u.id) {
          v14Conflicts.push({
            conflictType: 'employee_user_link_conflict',
            severity: 'high',
            identifierKey: `asymmetric_user_emp:${u.id}:${emp.id}`,
            candidates: [
              { recordType: 'user', recordId: u.id, name: u.full_name, username: u.username },
              { recordType: 'employee', recordId: emp.id, name: emp.full_name },
              ...(userRowById.has(emp.user_id)
                ? [{ recordType: 'user', recordId: emp.user_id, name: userRowById.get(emp.user_id).full_name, username: userRowById.get(emp.user_id).username }]
                : []),
            ],
          });
        }
      }

      // Non-destructive symmetrical backfill ONLY for strictly unambiguous 1:1 pairs
      for (const u of usersEmpRows.rows || []) {
        if (!u.employee_id) continue;
        const emp = empRowById.get(u.employee_id);
        if (
          emp &&
          !emp.user_id &&
          (usersByEmpId.get(emp.id) || []).length === 1 &&
          (empsByUserId.get(u.id) || []).length === 0
        ) {
          await txClient.query(`UPDATE employees SET user_id = $1 WHERE id = $2 AND user_id IS NULL`, [u.id, emp.id]);
          emp.user_id = u.id;
          empsByUserId.set(u.id, [emp]);
        }
      }
      for (const e of empUserRows.rows || []) {
        if (!e.user_id) continue;
        const usr = userRowById.get(e.user_id);
        if (
          usr &&
          !usr.employee_id &&
          (empsByUserId.get(usr.id) || []).length === 1 &&
          (usersByEmpId.get(e.id) || []).length === 0
        ) {
          await txClient.query(`UPDATE users SET employee_id = $1 WHERE id = $2 AND employee_id IS NULL`, [e.id, usr.id]);
          usr.employee_id = e.id;
          usersByEmpId.set(e.id, [usr]);
        }
      }

      // Record detected legacy conflicts into identity_conflicts without deleting any records
      for (const cf of v14Conflicts) {
        const existingCf = await txClient.query(
          `SELECT id FROM identity_conflicts WHERE conflict_type = $1 AND identifier_key = $2 AND status = 'pending_review' LIMIT 1`,
          [cf.conflictType, cf.identifierKey]
        );
        if (!existingCf.rows[0]) {
          const cfId = `IDCF_V14_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
          await txClient.query(
            `INSERT INTO identity_conflicts (id, conflict_type, severity, identifier_key, candidate_records, status, created_at)
             VALUES ($1, $2, $3, $4, $5, 'pending_review', NOW())`,
            [cfId, cf.conflictType, cf.severity, cf.identifierKey, JSON.stringify(cf.candidates)]
          );
        }
        console.warn('[postgres] Detected Employee<->User 1:1 legacy link conflict:', cf.identifierKey);
      }

      // Re-evaluate post-backfill counts cleanly before creating unique indexes & foreign keys
      const postUsersDupCheck = await txClient.query(
        `SELECT employee_id, COUNT(*) AS cnt FROM users WHERE employee_id IS NOT NULL GROUP BY employee_id`
      );
      const postEmpsDupCheck = await txClient.query(
        `SELECT user_id, COUNT(*) AS cnt FROM employees WHERE user_id IS NOT NULL GROUP BY user_id`
      );
      hasUserEmpDup = hasUserEmpDup || (postUsersDupCheck.rows || []).some((r) => Number(r.cnt || 0) > 1);
      hasEmpUserDup = hasEmpUserDup || (postEmpsDupCheck.rows || []).some((r) => Number(r.cnt || 0) > 1);

      const v14Statements = [];
      if (!hasUserEmpDup && !existingIndexNames.has('idx_users_employee_id_unique')) {
        v14Statements.push('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_employee_id_unique ON users(employee_id)');
      } else if (hasUserEmpDup) {
        console.warn('[postgres] Skipped idx_users_employee_id_unique until duplicate users.employee_id conflicts are resolved.');
      }
      if (!hasEmpUserDup && !existingIndexNames.has('idx_employees_user_id_unique')) {
        v14Statements.push('CREATE UNIQUE INDEX IF NOT EXISTS idx_employees_user_id_unique ON employees(user_id)');
      } else if (hasEmpUserDup) {
        console.warn('[postgres] Skipped idx_employees_user_id_unique until duplicate employees.user_id conflicts are resolved.');
      }
      if (!hasUserEmpOrphan && !existingConstraintKeys.has('users:fk_users_employee_id')) {
        v14Statements.push(
          'ALTER TABLE users ADD CONSTRAINT fk_users_employee_id FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL'
        );
      }
      if (!hasEmpUserOrphan && !existingConstraintKeys.has('employees:fk_employees_user_id')) {
        v14Statements.push(
          'ALTER TABLE employees ADD CONSTRAINT fk_employees_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL'
        );
      }

      for (const stmt of v14Statements) {
        await txClient.query(stmt);
      }

      // Product images are persisted under data/media/products via /api/products/:id/image?v=...; do not clear them on startup.

      // Ensure v15 safe non-destructive archival & removal of retired employee HR systems (advances_deductions, attendance, payrolls, employees.basic_salary)
      const retiredTablesRes = await txClient.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = $1 AND table_name IN ('payrolls', 'attendance', 'advances_deductions')`,
        [activeSchema]
      );
      const retiredTables = new Set((retiredTablesRes.rows || []).map((r) => r.table_name));
      const retiredSalaryColRes = await txClient.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'employees' AND column_name = 'basic_salary'`,
        [activeSchema]
      );
      const hasBasicSalaryCol = Boolean(retiredSalaryColRes.rows && retiredSalaryColRes.rows.length > 0);

      if (retiredTables.size > 0 || hasBasicSalaryCol) {
        const archivedPayrolls = retiredTables.has('payrolls')
          ? (await txClient.query('SELECT * FROM payrolls')).rows || []
          : [];
        const archivedAdvances = retiredTables.has('advances_deductions')
          ? (await txClient.query('SELECT * FROM advances_deductions')).rows || []
          : [];
        const archivedAttendance = retiredTables.has('attendance')
          ? (await txClient.query('SELECT * FROM attendance')).rows || []
          : [];
        const archivedSalaries = hasBasicSalaryCol
          ? (await txClient.query(
              'SELECT id, code, full_name, basic_salary FROM employees WHERE basic_salary IS NOT NULL AND basic_salary <> 0'
            )).rows || []
          : [];

        if (
          archivedPayrolls.length > 0 ||
          archivedAdvances.length > 0 ||
          archivedAttendance.length > 0 ||
          archivedSalaries.length > 0
        ) {
          const archiveId = `AUD_V15_HR_ARCHIVE_${Date.now().toString(36).toUpperCase()}`;
          await txClient.query(
            `INSERT INTO audit_logs (id, timestamp, user_id, user_name, action, module, record_id, old_values, notes)
             VALUES ($1, NOW(), NULL, 'النظام (ترقية المخطط)', $2, 'الموظفون', 'schema-v15-hr-cleanup', $3::jsonb, $4)`,
            [
              archiveId,
              'أرشفة وإزالة جداول الحضور والرواتب والسلف القديمة مع الحفاظ الكامل على الحركات المالية التاريخية والموظفين',
              JSON.stringify({
                payrollsCount: archivedPayrolls.length,
                advancesDeductionsCount: archivedAdvances.length,
                attendanceCount: archivedAttendance.length,
                employeesWithBasicSalaryCount: archivedSalaries.length,
                payrolls: archivedPayrolls,
                advancesDeductions: archivedAdvances,
                attendance: archivedAttendance,
                employeeSalaries: archivedSalaries,
              }),
              `أرشفة v15: رواتب (${archivedPayrolls.length})، سلف/خصومات (${archivedAdvances.length})، حضور (${archivedAttendance.length})، رواتب أساسية (${archivedSalaries.length}). لم يتم تعديل أو حذف أي قيود في financial_transactions أو cashboxes أو order_advance_payments.`,
            ]
          );
        }

        // Drop in FK-safe order without touching financial_transactions, cashboxes, employees, or customer order_advance_payments
        if (retiredTables.has('payrolls')) {
          await txClient.query('DROP TABLE payrolls');
        }
        if (retiredTables.has('attendance')) {
          await txClient.query('DROP TABLE attendance');
        }
        if (retiredTables.has('advances_deductions')) {
          await txClient.query('DROP TABLE advances_deductions');
        }
        if (hasBasicSalaryCol) {
          await txClient.query('ALTER TABLE employees DROP COLUMN basic_salary');
        }
      }

      // Query existing tables and columns first so pg-mem and PostgreSQL skip already-applied v16/v17 DDL cleanly inside txClient
      const existingTablesRes = await txClient.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
        [activeSchema]
      );
      const existingTableSet = new Set((existingTablesRes.rows || []).map((r) => r.table_name));

      const existingColumnsRes = await txClient.query(
        `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1`,
        [activeSchema]
      );
      const hasColumn = (tableName, columnName) =>
        (existingColumnsRes.rows || []).some((r) => r.table_name === tableName && r.column_name === columnName);

      // v16 non-destructive transfer enhancements (idempotency + rep-to-rep sender metadata)
      const v16ColumnDefs = [
        { table: 'rep_transfers', column: 'idempotency_key', sql: 'ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)' },
        { table: 'rep_item_transfers', column: 'idempotency_key', sql: 'ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)' },
        { table: 'rep_item_transfers', column: 'sender_representative_id', sql: 'ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sender_representative_id VARCHAR(64)' },
        { table: 'rep_item_transfers', column: 'sender_representative_name', sql: "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sender_representative_name TEXT DEFAULT ''" },
      ];
      for (const def of v16ColumnDefs) {
        if (!hasColumn(def.table, def.column)) {
          await txClient.query(def.sql);
        }
      }

      // v17 linked Product Groups -> Categories & historical item category/group snapshots
      if (!existingTableSet.has('product_groups')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS product_groups (
            id VARCHAR(64) PRIMARY KEY,
            name TEXT NOT NULL,
            normalized_name TEXT UNIQUE NOT NULL,
            description TEXT DEFAULT '',
            status VARCHAR(16) NOT NULL DEFAULT 'active',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      }

      const v17ColumnDefs = [
        { table: 'product_categories', column: 'normalized_name', sql: "ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS normalized_name TEXT NOT NULL DEFAULT ''" },
        { table: 'product_categories', column: 'group_id', sql: "ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS group_id VARCHAR(64) NOT NULL DEFAULT ''" },
        { table: 'product_categories', column: 'group_name', sql: "ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS group_name TEXT NOT NULL DEFAULT ''" },
        { table: 'products', column: 'group_id', sql: "ALTER TABLE products ADD COLUMN IF NOT EXISTS group_id VARCHAR(64)" },
        { table: 'products', column: 'group_name', sql: "ALTER TABLE products ADD COLUMN IF NOT EXISTS group_name TEXT NOT NULL DEFAULT ''" },
        { table: 'invoice_items', column: 'group_id', sql: "ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS group_id VARCHAR(64)" },
        { table: 'invoice_items', column: 'group_name', sql: "ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS group_name TEXT DEFAULT ''" },
        { table: 'invoice_items', column: 'category_id', sql: "ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS category_id VARCHAR(64)" },
        { table: 'invoice_items', column: 'category_name', sql: "ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS category_name TEXT DEFAULT ''" },
        { table: 'invoice_return_items', column: 'group_id', sql: "ALTER TABLE invoice_return_items ADD COLUMN IF NOT EXISTS group_id VARCHAR(64)" },
        { table: 'invoice_return_items', column: 'group_name', sql: "ALTER TABLE invoice_return_items ADD COLUMN IF NOT EXISTS group_name TEXT DEFAULT ''" },
        { table: 'invoice_return_items', column: 'category_id', sql: "ALTER TABLE invoice_return_items ADD COLUMN IF NOT EXISTS category_id VARCHAR(64)" },
        { table: 'invoice_return_items', column: 'category_name', sql: "ALTER TABLE invoice_return_items ADD COLUMN IF NOT EXISTS category_name TEXT DEFAULT ''" },
      ];
      for (const def of v17ColumnDefs) {
        if (!hasColumn(def.table, def.column)) {
          await txClient.query(def.sql);
        }
      }

      // Drop legacy global UNIQUE(name) constraint on product_categories so category names are scoped per group
      try {
        const legacyUniqueRes = await txClient.query(
          `SELECT tc.constraint_name
           FROM information_schema.table_constraints tc
           WHERE tc.table_name = 'product_categories'
             AND tc.constraint_type = 'UNIQUE'`
        );
        for (const r of legacyUniqueRes.rows || []) {
          const cName = String(r.constraint_name || '');
          if (cName === 'product_categories_name_key') {
            await txClient.query(`ALTER TABLE product_categories DROP CONSTRAINT IF EXISTS ${cName}`);
          }
        }
      } catch {
        // Ignore constraint inspection gaps on lightweight engines when schema.sql was already applied
      }

      // Backfill normalized_name on existing product_categories
      if (!hasColumn('product_categories', 'created_at')) {
        await txClient.query('ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()');
      }
      const existingCatsRes = await txClient.query('SELECT id, name, group_id, normalized_name FROM product_categories ORDER BY created_at ASC');
      const seenGroupNormKeys = new Set();
      for (const c of existingCatsRes.rows || []) {
        let norm = String(c.normalized_name || '').trim();
        if (!norm) {
          norm = String(c.name || '')
            .trim()
            .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
            .replace(/[أإآ]/g, 'ا')
            .replace(/ة/g, 'ه')
            .replace(/ى/g, 'ي')
            .replace(/\s+/g, ' ')
            .toLowerCase();
        }
        const gid = String(c.group_id || '').trim();
        let compositeKey = `${gid}::${norm}`;
        if (seenGroupNormKeys.has(compositeKey)) {
          norm = `${norm}__${c.id}`;
          compositeKey = `${gid}::${norm}`;
        }
        seenGroupNormKeys.add(compositeKey);
        if (norm !== String(c.normalized_name || '')) {
          await txClient.query('UPDATE product_categories SET normalized_name = $1 WHERE id = $2', [norm, c.id]);
        }
      }
      if (!existingIndexNames.has('idx_product_categories_group_norm_name')) {
        await txClient.query(
          'CREATE UNIQUE INDEX IF NOT EXISTS idx_product_categories_group_norm_name ON product_categories (group_id, normalized_name)'
        );
      }

      // v18: Product units catalog entity + optional unit_id link on products
      if (!existingTableSet.has('product_units_catalog')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS product_units_catalog (
            id VARCHAR(64) PRIMARY KEY,
            name TEXT NOT NULL,
            normalized_name TEXT UNIQUE NOT NULL,
            short_code VARCHAR(32) DEFAULT '',
            notes TEXT DEFAULT '',
            status VARCHAR(16) NOT NULL DEFAULT 'active',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      }
      if (!hasColumn('products', 'unit_id')) {
        await txClient.query('ALTER TABLE products ADD COLUMN IF NOT EXISTS unit_id VARCHAR(64)');
      }

      // v19: Independent product classifications (class1, class2), rep custody return requests, & transfer tracking fields
      if (!hasColumn('products', 'class1')) {
        await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS class1 TEXT DEFAULT ''`);
      }
      if (!hasColumn('products', 'class2')) {
        await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS class2 TEXT DEFAULT ''`);
      }
      if (!hasColumn('rep_item_transfers', 'sent_by')) {
        await txClient.query(`ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_by TEXT`);
      }
      if (!hasColumn('rep_item_transfers', 'sent_at')) {
        await txClient.query(`ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ`);
      }
      if (!hasColumn('rep_item_transfers', 'duration_ms')) {
        await txClient.query(`ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS duration_ms INT`);
      }
      if (!hasColumn('rep_item_transfers', 'confirmed_by_user_id')) {
        await txClient.query(`ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmed_by_user_id VARCHAR(64)`);
      }
      if (!hasColumn('rep_item_transfers', 'confirmation_notes')) {
        await txClient.query(`ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmation_notes TEXT DEFAULT ''`);
      }
      if (!existingTableSet.has('rep_custody_return_requests')) {
        await txClient.query('CREATE SEQUENCE IF NOT EXISTS seq_rep_custody_return_req_no');
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS rep_custody_return_requests (
            id VARCHAR(64) PRIMARY KEY,
            request_number VARCHAR(64) UNIQUE NOT NULL,
            date DATE NOT NULL,
            representative_id VARCHAR(64) NOT NULL REFERENCES representatives(id) ON DELETE RESTRICT,
            representative_name TEXT NOT NULL,
            van_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
            van_warehouse_name TEXT NOT NULL DEFAULT '',
            target_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
            target_warehouse_name TEXT NOT NULL DEFAULT '',
            requested_by_user_id VARCHAR(64) NOT NULL,
            requested_by_name TEXT NOT NULL,
            notes TEXT DEFAULT '',
            status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'partially_approved', 'approved', 'rejected', 'cancelled')),
            sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            reviewed_by_user_id VARCHAR(64),
            reviewed_by_name TEXT DEFAULT '',
            reviewed_at TIMESTAMPTZ,
            approved_at TIMESTAMPTZ,
            rejection_reason TEXT DEFAULT '',
            review_notes TEXT DEFAULT '',
            idempotency_key VARCHAR(128) UNIQUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      }
      if (!existingTableSet.has('rep_custody_return_request_items')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS rep_custody_return_request_items (
            id VARCHAR(64) PRIMARY KEY,
            request_id VARCHAR(64) NOT NULL REFERENCES rep_custody_return_requests(id) ON DELETE CASCADE,
            product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
            product_name TEXT NOT NULL,
            barcode VARCHAR(64) DEFAULT '',
            unit VARCHAR(32) NOT NULL,
            unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
            requested_qty NUMERIC(12, 3) NOT NULL CHECK (requested_qty > 0),
            actual_received_qty NUMERIC(12, 3),
            approved_qty NUMERIC(12, 3),
            rejected_qty NUMERIC(12, 3),
            remaining_custody_qty NUMERIC(12, 3),
            notes TEXT DEFAULT ''
          )
        `);
      }
      if (!existingIndexNames.has('idx_rcr_req_status')) {
        await txClient.query('CREATE INDEX IF NOT EXISTS idx_rcr_req_status ON rep_custody_return_requests(status, created_at DESC)');
      }
      if (!existingIndexNames.has('idx_rcr_req_rep')) {
        await txClient.query('CREATE INDEX IF NOT EXISTS idx_rcr_req_rep ON rep_custody_return_requests(representative_id)');
      }
      if (!existingIndexNames.has('idx_rcr_req_items_req')) {
        await txClient.query('CREATE INDEX IF NOT EXISTS idx_rcr_req_items_req ON rep_custody_return_request_items(request_id)');
      }

      // v20: Idempotency on stock transfers and receipt discrepancy tracking (sequences ensured in alterStatements above)
      if (!hasColumn('stock_transfer_requests', 'idempotency_key')) {
        await txClient.query('ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)');
      }
      if (!hasColumn('rep_item_transfer_items', 'received_qty')) {
        await txClient.query('ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS received_qty NUMERIC(12, 3)');
      }
      if (!hasColumn('rep_item_transfer_items', 'discrepancy_qty')) {
        await txClient.query('ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS discrepancy_qty NUMERIC(12, 3)');
      }
      // v21: Non-destructive upgrade of any legacy/system-named CHECK constraints on orders & advance payments
      try {
        await txClient.query(`UPDATE customer_item_orders SET status = 'pending' WHERE LOWER(TRIM(COALESCE(status, ''))) IN ('', 'new')`);
        await txClient.query(`UPDATE customer_item_orders SET status = 'cancelled' WHERE LOWER(TRIM(status)) = 'canceled'`);
        await txClient.query(`UPDATE customer_item_orders SET status = 'under_review' WHERE LOWER(TRIM(status)) IN ('reviewed', 'in_review')`);
        await txClient.query(`UPDATE customer_item_orders SET status = 'collected' WHERE LOWER(TRIM(status)) IN ('partially_collected', 'partial_collected')`);

        const orderChecks = await txClient.query(`
          SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS def
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = current_schema()
            AND t.relname = 'customer_item_orders'
            AND c.contype = 'c'
        `);
        let hasValidOrderCheck = false;
        for (const r of orderChecks.rows || []) {
          const def = String(r.def || '');
          const name = String(r.name || '');
          if (def.includes('status')) {
            if (name === 'customer_item_orders_status_check' && def.includes('preparing') && def.includes('closed') && def.includes('cancelled')) {
              hasValidOrderCheck = true;
            } else if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
              await txClient.query(`ALTER TABLE customer_item_orders DROP CONSTRAINT IF EXISTS "${name}"`);
            }
          }
        }
        if (!hasValidOrderCheck) {
          await txClient.query(`ALTER TABLE customer_item_orders DROP CONSTRAINT IF EXISTS customer_item_orders_status_check`);
          await txClient.query(
            `ALTER TABLE customer_item_orders ADD CONSTRAINT customer_item_orders_status_check CHECK (status IN ('pending', 'under_review', 'approved', 'rejected', 'preparing', 'rep_assigned', 'out_for_delivery', 'delivered', 'needs_review', 'invoiced', 'collected', 'closed', 'cancelled'))`
          );
        }

        const advChecks = await txClient.query(`
          SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS def
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = current_schema()
            AND t.relname = 'order_advance_payments'
            AND c.contype = 'c'
        `);
        let hasValidAdvCheck = false;
        for (const r of advChecks.rows || []) {
          const def = String(r.def || '');
          const name = String(r.name || '');
          if (def.includes('status')) {
            if (name === 'order_advance_payments_status_check' && def.includes('credited')) {
              hasValidAdvCheck = true;
            } else if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
              await txClient.query(`ALTER TABLE order_advance_payments DROP CONSTRAINT IF EXISTS "${name}"`);
            }
          }
        }
        if (!hasValidAdvCheck) {
          await txClient.query(`ALTER TABLE order_advance_payments DROP CONSTRAINT IF EXISTS order_advance_payments_status_check`);
          await txClient.query(
            `ALTER TABLE order_advance_payments ADD CONSTRAINT order_advance_payments_status_check CHECK (status IN ('active', 'applied', 'credited', 'refunded'))`
          );
        }
      } catch {
        // Lightweight engines (e.g., pg-mem) may omit pg_get_constraintdef; alterStatements above already handles named constraints
      }

      // v22: Relational Marketing Offers, Banners & Unlimited-Depth Collections Tree
      if (!existingTableSet.has('marketing_collections')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS marketing_collections (
            id VARCHAR(64) PRIMARY KEY,
            parent_id VARCHAR(64),
            name TEXT NOT NULL,
            slug TEXT DEFAULT '',
            description TEXT DEFAULT '',
            image_url TEXT DEFAULT '',
            sort_order INT NOT NULL DEFAULT 0,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_by VARCHAR(64),
            updated_by VARCHAR(64),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      }
      if (!existingTableSet.has('marketing_collection_products')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS marketing_collection_products (
            id VARCHAR(64) PRIMARY KEY,
            collection_id VARCHAR(64) NOT NULL REFERENCES marketing_collections(id) ON DELETE CASCADE,
            product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE CASCADE,
            sort_order INT NOT NULL DEFAULT 0,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (collection_id, product_id)
          )
        `);
      }
      if (!existingTableSet.has('marketing_offers')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS marketing_offers (
            id VARCHAR(64) PRIMARY KEY,
            title TEXT NOT NULL,
            description TEXT DEFAULT '',
            offer_type VARCHAR(32) NOT NULL DEFAULT 'single_product',
            badge_text TEXT DEFAULT 'عرض خاص',
            collection_id VARCHAR(64),
            discount_type VARCHAR(24) NOT NULL DEFAULT 'none',
            discount_value NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
            offer_price NUMERIC(12, 2),
            apply_to_pricing BOOLEAN NOT NULL DEFAULT FALSE,
            unit VARCHAR(32) DEFAULT '',
            target_product_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
            target_collection_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
            target_customer_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
            starts_at TIMESTAMPTZ,
            ends_at TIMESTAMPTZ,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            is_published BOOLEAN NOT NULL DEFAULT TRUE,
            sort_order INT NOT NULL DEFAULT 0,
            created_by VARCHAR(64),
            updated_by VARCHAR(64),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      }
      if (!existingTableSet.has('marketing_offer_images')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS marketing_offer_images (
            id VARCHAR(64) PRIMARY KEY,
            offer_id VARCHAR(64) NOT NULL REFERENCES marketing_offers(id) ON DELETE CASCADE,
            image_url TEXT NOT NULL,
            alt_text TEXT DEFAULT '',
            sort_order INT NOT NULL DEFAULT 0,
            is_primary BOOLEAN NOT NULL DEFAULT FALSE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      }
      if (!existingTableSet.has('marketing_banners')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS marketing_banners (
            id VARCHAR(64) PRIMARY KEY,
            offer_id VARCHAR(64),
            title TEXT DEFAULT '',
            subtitle TEXT DEFAULT '',
            image_url TEXT DEFAULT '',
            target_type VARCHAR(32) NOT NULL DEFAULT 'none',
            target_id VARCHAR(64) DEFAULT '',
            target_label TEXT DEFAULT '',
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            is_static BOOLEAN NOT NULL DEFAULT FALSE,
            duration_ms INT NOT NULL DEFAULT 4500,
            sort_order INT NOT NULL DEFAULT 0,
            starts_at TIMESTAMPTZ,
            ends_at TIMESTAMPTZ,
            created_by VARCHAR(64),
            updated_by VARCHAR(64),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      }
      const mktIndexes = [
        ['idx_mkt_collections_parent', 'CREATE INDEX IF NOT EXISTS idx_mkt_collections_parent ON marketing_collections(parent_id, sort_order ASC)'],
        ['idx_mkt_col_prods_col', 'CREATE INDEX IF NOT EXISTS idx_mkt_col_prods_col ON marketing_collection_products(collection_id, sort_order ASC)'],
        ['idx_mkt_col_prods_prod', 'CREATE INDEX IF NOT EXISTS idx_mkt_col_prods_prod ON marketing_collection_products(product_id)'],
        ['idx_mkt_offers_active', 'CREATE INDEX IF NOT EXISTS idx_mkt_offers_active ON marketing_offers(is_active, is_published, sort_order ASC)'],
        ['idx_mkt_offer_images_offer', 'CREATE INDEX IF NOT EXISTS idx_mkt_offer_images_offer ON marketing_offer_images(offer_id, sort_order ASC)'],
        ['idx_mkt_banners_active', 'CREATE INDEX IF NOT EXISTS idx_mkt_banners_active ON marketing_banners(is_active, sort_order ASC)'],
      ];
      for (const [idxName, idxSql] of mktIndexes) {
        if (!existingIndexNames.has(idxName)) {
          await txClient.query(idxSql);
        }
      }

      // v23: Enhanced Product fields (brand, short_description, wholesale_tiers), Customer group, and Marketing Offer rules/statuses
      if (!hasColumn('products', 'brand')) {
        await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS brand TEXT DEFAULT ''`);
      }
      if (!hasColumn('products', 'short_description')) {
        await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS short_description TEXT DEFAULT ''`);
      }
      if (!hasColumn('products', 'wholesale_tiers')) {
        await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_tiers JSONB NOT NULL DEFAULT '[]'::jsonb`);
      }
      if (!hasColumn('customers', 'customer_group')) {
        await txClient.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS customer_group TEXT DEFAULT ''`);
      }
      if (!hasColumn('marketing_offers', 'internal_name')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS internal_name TEXT DEFAULT ''`);
      }
      if (!hasColumn('marketing_offers', 'status')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'published'`);
      }
      if (!hasColumn('marketing_offers', 'min_quantity')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS min_quantity NUMERIC(12, 3) NOT NULL DEFAULT 1.000`);
      }
      if (!hasColumn('marketing_offers', 'buy_qty')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS buy_qty INT NOT NULL DEFAULT 0`);
      }
      if (!hasColumn('marketing_offers', 'get_qty')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS get_qty INT NOT NULL DEFAULT 0`);
      }
      if (!hasColumn('marketing_offers', 'terms')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS terms TEXT DEFAULT ''`);
      }
      if (!hasColumn('marketing_offers', 'allow_stacking')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS allow_stacking BOOLEAN NOT NULL DEFAULT FALSE`);
      }
      if (!hasColumn('marketing_offers', 'target_customer_groups')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_customer_groups JSONB NOT NULL DEFAULT '[]'::jsonb`);
      }
      if (!hasColumn('marketing_offers', 'target_brand_ids')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_brand_ids JSONB NOT NULL DEFAULT '[]'::jsonb`);
      }
    }, currentPool);
    });

    await runTrackedMigrationStep('09b_v24_brands_availability_notifications', 'v24', async () => {
      await withTransaction(async (txClient) => {
        const existingTableSet = await listSchemaTables(txClient, activeSchema);
        const colRes = await txClient.query(
          `SELECT table_name, column_name
           FROM information_schema.columns
           WHERE table_schema = $1`,
          [activeSchema]
        );
        const colsByTable = new Map();
        for (const r of colRes.rows) {
          if (!colsByTable.has(r.table_name)) colsByTable.set(r.table_name, new Set());
          colsByTable.get(r.table_name).add(r.column_name);
        }
        const hasCol = (tbl, col) => Boolean(colsByTable.get(tbl)?.has(col));
        let existingIndexNames = new Set();
        try {
          const idxRes = await txClient.query(
            `SELECT indexname FROM pg_indexes WHERE schemaname = $1`,
            [activeSchema]
          );
          existingIndexNames = new Set(idxRes.rows.map((r) => r.indexname));
        } catch {
          existingIndexNames = new Set();
        }

        if (!hasCol('products', 'brand_id')) {
          await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id VARCHAR(64)`);
        }
        if (!hasCol('products', 'brand')) {
          await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS brand TEXT DEFAULT ''`);
        }
        if (!hasCol('products', 'reorder_level')) {
          await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS reorder_level NUMERIC(12, 2) NOT NULL DEFAULT 0.00`);
        }
        if (!hasCol('customers', 'customer_group')) {
          await txClient.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS customer_group TEXT DEFAULT ''`);
        }
        if (!hasCol('marketing_offers', 'target_brand_ids')) {
          await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_brand_ids JSONB NOT NULL DEFAULT '[]'::jsonb`);
        }

        if (!existingTableSet.has('marketing_brands')) {
          await txClient.query(`
            CREATE TABLE IF NOT EXISTS marketing_brands (
              id VARCHAR(64) PRIMARY KEY,
              name TEXT NOT NULL,
              normalized_name TEXT UNIQUE NOT NULL,
              slug TEXT DEFAULT '',
              description TEXT DEFAULT '',
              logo_url TEXT DEFAULT '',
              sort_order INT NOT NULL DEFAULT 0,
              is_active BOOLEAN NOT NULL DEFAULT TRUE,
              created_by VARCHAR(64),
              updated_by VARCHAR(64),
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
          `);
        } else {
          if (!hasCol('marketing_brands', 'normalized_name')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS normalized_name TEXT DEFAULT ''`);
          }
          if (!hasCol('marketing_brands', 'slug')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS slug TEXT DEFAULT ''`);
          }
          if (!hasCol('marketing_brands', 'description')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS description TEXT DEFAULT ''`);
          }
          if (!hasCol('marketing_brands', 'logo_url')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS logo_url TEXT DEFAULT ''`);
          }
          if (!hasCol('marketing_brands', 'sort_order')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0`);
          }
          if (!hasCol('marketing_brands', 'is_active')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE`);
          }
          if (!hasCol('marketing_brands', 'created_at')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
          }
          if (!hasCol('marketing_brands', 'updated_at')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
          }
          const brandNormRows = await txClient.query(
            `SELECT id, name, normalized_name FROM marketing_brands`
          );
          for (const br of brandNormRows.rows || []) {
            if (String(br.normalized_name || '').trim() !== '') continue;
            const norm = String(br.name || br.id)
              .trim()
              .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
              .replace(/[أإآ]/g, 'ا')
              .replace(/ة/g, 'ه')
              .replace(/ى/g, 'ي')
              .replace(/\s+/g, ' ')
              .toLowerCase() || br.id;
            await txClient.query(`UPDATE marketing_brands SET normalized_name = $1 WHERE id = $2`, [norm, br.id]);
          }
        }
        if (!existingTableSet.has('marketing_section_brands')) {
          await txClient.query(`
            CREATE TABLE IF NOT EXISTS marketing_section_brands (
              id VARCHAR(64) PRIMARY KEY,
              collection_id VARCHAR(64) NOT NULL REFERENCES marketing_collections(id) ON DELETE CASCADE,
              brand_id VARCHAR(64) NOT NULL REFERENCES marketing_brands(id) ON DELETE CASCADE,
              sort_order INT NOT NULL DEFAULT 0,
              is_active BOOLEAN NOT NULL DEFAULT TRUE,
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              UNIQUE (collection_id, brand_id)
            )
          `);
        } else {
          if (!hasCol('marketing_section_brands', 'collection_id')) {
            await txClient.query(`ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS collection_id VARCHAR(64)`);
          }
          if (!hasCol('marketing_section_brands', 'brand_id')) {
            await txClient.query(`ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS brand_id VARCHAR(64)`);
          }
          if (!hasCol('marketing_section_brands', 'sort_order')) {
            await txClient.query(`ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0`);
          }
          if (!hasCol('marketing_section_brands', 'is_active')) {
            await txClient.query(`ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE`);
          }
          if (!hasCol('marketing_section_brands', 'created_at')) {
            await txClient.query(`ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
          }
        }
        if (!existingTableSet.has('stock_availability_requests')) {
          await txClient.query(`
            CREATE TABLE IF NOT EXISTS stock_availability_requests (
              id VARCHAR(64) PRIMARY KEY,
              request_number VARCHAR(64) UNIQUE NOT NULL,
              customer_id VARCHAR(64) NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
              customer_name TEXT NOT NULL DEFAULT '',
              customer_phone VARCHAR(32) DEFAULT '',
              user_id VARCHAR(64),
              product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE CASCADE,
              product_code VARCHAR(64) DEFAULT '',
              product_name TEXT NOT NULL DEFAULT '',
              product_unit VARCHAR(32) DEFAULT '',
              requested_qty NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
              notes TEXT DEFAULT '',
              stock_at_request NUMERIC(12, 3) NOT NULL DEFAULT 0.000,
              min_stock_at_request NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
              status VARCHAR(32) NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'waiting_restock', 'back_in_stock', 'reviewed', 'customer_notified', 'closed', 'cancelled')),
              status_history JSONB NOT NULL DEFAULT '[]'::jsonb,
              became_available_at TIMESTAMPTZ,
              reviewed_by_user_id VARCHAR(64),
              reviewed_by_name TEXT DEFAULT '',
              reviewed_at TIMESTAMPTZ,
              notified_customer_at TIMESTAMPTZ,
              closed_at TIMESTAMPTZ,
              idempotency_key VARCHAR(128) UNIQUE,
              origin_device_id VARCHAR(64),
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
          `);
        } else {
          if (!hasCol('stock_availability_requests', 'request_number')) {
            await txClient.query(`ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS request_number VARCHAR(64)`);
          }
          if (!hasCol('stock_availability_requests', 'customer_id')) {
            await txClient.query(`ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS customer_id VARCHAR(64)`);
          }
          if (!hasCol('stock_availability_requests', 'product_id')) {
            await txClient.query(`ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS product_id VARCHAR(64)`);
          }
          if (!hasCol('stock_availability_requests', 'requested_qty')) {
            await txClient.query(`ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS requested_qty NUMERIC(12, 3) NOT NULL DEFAULT 1.000`);
          }
          if (!hasCol('stock_availability_requests', 'status')) {
            await txClient.query(`ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS status VARCHAR(32) NOT NULL DEFAULT 'new'`);
          }
          if (!hasCol('stock_availability_requests', 'created_at')) {
            await txClient.query(`ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
          }
        }
        if (!existingTableSet.has('admin_notifications')) {
          await txClient.query(`
            CREATE TABLE IF NOT EXISTS admin_notifications (
              id VARCHAR(64) PRIMARY KEY,
              type VARCHAR(48) NOT NULL DEFAULT 'product_back_in_stock',
              title TEXT NOT NULL,
              message TEXT NOT NULL DEFAULT '',
              entity_type VARCHAR(48) DEFAULT '',
              entity_id VARCHAR(64) DEFAULT '',
              dedup_key VARCHAR(160),
              metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
              is_read BOOLEAN NOT NULL DEFAULT FALSE,
              read_by_user_id VARCHAR(64),
              read_at TIMESTAMPTZ,
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
          `);
        } else {
          if (!hasCol('admin_notifications', 'type')) {
            await txClient.query(`ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS type VARCHAR(48) NOT NULL DEFAULT 'product_back_in_stock'`);
          }
          if (!hasCol('admin_notifications', 'title')) {
            await txClient.query(`ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS title TEXT DEFAULT ''`);
          }
          if (!hasCol('admin_notifications', 'entity_id')) {
            await txClient.query(`ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS entity_id VARCHAR(64) DEFAULT ''`);
          }
          if (!hasCol('admin_notifications', 'dedup_key')) {
            await txClient.query(`ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS dedup_key VARCHAR(160)`);
          }
          if (!hasCol('admin_notifications', 'is_read')) {
            await txClient.query(`ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS is_read BOOLEAN NOT NULL DEFAULT FALSE`);
          }
          if (!hasCol('admin_notifications', 'created_at')) {
            await txClient.query(`ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
          }
        }

        // Safely clean empty/whitespace string brand_id and add fk_products_brand_id when no orphan brand_id exists
        const brandValRows = await txClient.query(`SELECT id, brand_id FROM products WHERE brand_id IS NOT NULL`);
        const blankBrandIds = (brandValRows.rows || [])
          .filter((r) => String(r.brand_id || '').trim() === '')
          .map((r) => r.id);
        for (const pid of blankBrandIds) {
          await txClient.query(`UPDATE products SET brand_id = NULL WHERE id = $1`, [pid]);
        }
        const fkRes = await txClient.query(
          `SELECT constraint_name
           FROM information_schema.table_constraints
           WHERE table_schema = $1
             AND table_name = 'products'
             AND constraint_name = 'fk_products_brand_id'`,
          [activeSchema]
        );
        if ((fkRes.rows || []).length === 0) {
          const orphanBrandRes = await txClient.query(
            `SELECT p.id, p.brand_id
             FROM products p
             LEFT JOIN marketing_brands b ON b.id = p.brand_id
             WHERE p.brand_id IS NOT NULL
               AND b.id IS NULL
             LIMIT 1`
          );
          if ((orphanBrandRes.rows || []).length === 0) {
            await txClient.query(
              `ALTER TABLE products ADD CONSTRAINT fk_products_brand_id FOREIGN KEY (brand_id) REFERENCES marketing_brands(id) ON DELETE SET NULL`
            );
          } else {
            console.warn(
              '[postgres] Skipped fk_products_brand_id due to existing non-matching products.brand_id (preserved data):',
              orphanBrandRes.rows[0]
            );
          }
        }

        const v24Indexes = [
          ['idx_products_brand', 'CREATE INDEX IF NOT EXISTS idx_products_brand ON products(brand_id)'],
          ['idx_mkt_brands_active', 'CREATE INDEX IF NOT EXISTS idx_mkt_brands_active ON marketing_brands(is_active, sort_order ASC)'],
          ['idx_mkt_sec_brands_col', 'CREATE INDEX IF NOT EXISTS idx_mkt_sec_brands_col ON marketing_section_brands(collection_id, sort_order ASC)'],
          ['idx_mkt_sec_brands_brand', 'CREATE INDEX IF NOT EXISTS idx_mkt_sec_brands_brand ON marketing_section_brands(brand_id)'],
          ['idx_stock_avail_req_prod', 'CREATE INDEX IF NOT EXISTS idx_stock_avail_req_prod ON stock_availability_requests(product_id, status)'],
          ['idx_stock_avail_req_cust', 'CREATE INDEX IF NOT EXISTS idx_stock_avail_req_cust ON stock_availability_requests(customer_id, created_at DESC)'],
          ['idx_admin_notif_read', 'CREATE INDEX IF NOT EXISTS idx_admin_notif_read ON admin_notifications(is_read, created_at DESC)'],
          ['idx_admin_notif_dedup', 'CREATE INDEX IF NOT EXISTS idx_admin_notif_dedup ON admin_notifications(dedup_key)'],
        ];
        for (const [idxName, idxSql] of v24Indexes) {
          if (!existingIndexNames.has(idxName)) {
            await txClient.query(idxSql);
          }
        }
      }, currentPool);
    });

    await runTrackedMigrationStep('09c_v25_transfer_schema_hardening', 'v25', async () => {
      const transferSeqs = [
        'seq_stock_transfer_no',
        'seq_rep_transfer_no',
        'seq_rep_item_transfer_no',
        'seq_rep_custody_op_no',
        'seq_rep_custody_return_req_no',
        'seq_fin_tx_no',
      ];
      for (const seqName of transferSeqs) {
        const seqStmt = `CREATE SEQUENCE IF NOT EXISTS ${seqName}`;
        try {
          await currentPool.query(seqStmt);
        } catch (seqErr) {
          if (!isIdempotentDdlError(seqErr, seqStmt)) {
            throw attachPgErrorDiagnostics(seqErr, seqStmt, '09c_v25_transfer_schema_hardening');
          }
        }
      }

      await withTransaction(async (txClient) => {
        const tblRes = await txClient.query(
          `SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
          [activeSchema]
        );
        const existingTblSet = new Set((tblRes.rows || []).map((r) => r.table_name));
        const colRes = await txClient.query(
          `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1`,
          [activeSchema]
        );
        const colMap = new Map();
        for (const r of colRes.rows || []) {
          if (!colMap.has(r.table_name)) colMap.set(r.table_name, new Set());
          colMap.get(r.table_name).add(r.column_name);
        }
        const hasCol = (tbl, col) => colMap.get(tbl)?.has(col) || false;
        let existingIndexNames = new Set();
        try {
          const idxRes = await txClient.query(
            `SELECT indexname FROM pg_indexes WHERE schemaname = $1`,
            [activeSchema]
          );
          existingIndexNames = new Set((idxRes.rows || []).map((r) => r.indexname));
        } catch {
          existingIndexNames = new Set();
        }

        if (!existingTblSet.has('stock_transfer_requests')) {
          await txClient.query(`
            CREATE TABLE IF NOT EXISTS stock_transfer_requests (
              id VARCHAR(64) PRIMARY KEY,
              transfer_number VARCHAR(64) UNIQUE NOT NULL,
              date DATE NOT NULL,
              source_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
              source_warehouse_name TEXT NOT NULL,
              target_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
              target_warehouse_name TEXT NOT NULL,
              transfer_type VARCHAR(32) NOT NULL DEFAULT 'warehouse_transfer',
              status VARCHAR(24) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected', 'executed')),
              reason TEXT DEFAULT '',
              notes TEXT DEFAULT '',
              rejection_reason TEXT,
              created_by_user_id VARCHAR(64),
              created_by TEXT NOT NULL,
              submitted_at TIMESTAMPTZ,
              approved_by_user_id VARCHAR(64),
              approved_by TEXT,
              approved_at TIMESTAMPTZ,
              executed_by_user_id VARCHAR(64),
              executed_by TEXT,
              executed_at TIMESTAMPTZ,
              idempotency_key VARCHAR(128),
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
          `);
          existingTblSet.add('stock_transfer_requests');
        }

        if (!existingTblSet.has('stock_transfer_request_items')) {
          await txClient.query(`
            CREATE TABLE IF NOT EXISTS stock_transfer_request_items (
              id VARCHAR(64) PRIMARY KEY,
              transfer_id VARCHAR(64) NOT NULL REFERENCES stock_transfer_requests(id) ON DELETE CASCADE,
              product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
              product_code VARCHAR(64) DEFAULT '',
              product_barcode VARCHAR(64) DEFAULT '',
              product_name TEXT NOT NULL,
              unit VARCHAR(32) NOT NULL,
              unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
              requested_qty NUMERIC(14, 3) NOT NULL CHECK (requested_qty > 0),
              available_qty_snapshot NUMERIC(14, 3) NOT NULL DEFAULT 0.000,
              executed_qty NUMERIC(14, 3),
              notes TEXT DEFAULT ''
            )
          `);
          existingTblSet.add('stock_transfer_request_items');
        }

        const missingColPatches = [
          ['stock_transfer_requests', 'transfer_type', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS transfer_type VARCHAR(32) NOT NULL DEFAULT 'warehouse_transfer'`],
          ['stock_transfer_requests', 'reason', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS reason TEXT DEFAULT ''`],
          ['stock_transfer_requests', 'notes', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT ''`],
          ['stock_transfer_requests', 'rejection_reason', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS rejection_reason TEXT`],
          ['stock_transfer_requests', 'created_by_user_id', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)`],
          ['stock_transfer_requests', 'submitted_at', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ`],
          ['stock_transfer_requests', 'approved_by_user_id', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS approved_by_user_id VARCHAR(64)`],
          ['stock_transfer_requests', 'approved_by', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS approved_by TEXT`],
          ['stock_transfer_requests', 'approved_at', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ`],
          ['stock_transfer_requests', 'executed_by_user_id', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS executed_by_user_id VARCHAR(64)`],
          ['stock_transfer_requests', 'executed_by', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS executed_by TEXT`],
          ['stock_transfer_requests', 'executed_at', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS executed_at TIMESTAMPTZ`],
          ['stock_transfer_requests', 'idempotency_key', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)`],
          ['stock_transfer_requests', 'updated_at', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`],
          ['stock_transfer_request_items', 'product_code', `ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS product_code VARCHAR(64) DEFAULT ''`],
          ['stock_transfer_request_items', 'product_barcode', `ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS product_barcode VARCHAR(64) DEFAULT ''`],
          ['stock_transfer_request_items', 'unit_factor', `ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000`],
          ['stock_transfer_request_items', 'available_qty_snapshot', `ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS available_qty_snapshot NUMERIC(14, 3) NOT NULL DEFAULT 0.000`],
          ['stock_transfer_request_items', 'executed_qty', `ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS executed_qty NUMERIC(14, 3)`],
          ['stock_transfer_request_items', 'notes', `ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT ''`],
          ['stock_movements', 'movement_number', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS movement_number VARCHAR(64)`],
          ['stock_movements', 'target_warehouse_id', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS target_warehouse_id VARCHAR(64)`],
          ['stock_movements', 'target_warehouse_name', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS target_warehouse_name TEXT`],
          ['stock_movements', 'unit', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit VARCHAR(32) DEFAULT ''`],
          ['stock_movements', 'unit_factor', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000`],
          ['stock_movements', 'unit_cost', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(14, 2) NOT NULL DEFAULT 0.00`],
          ['stock_movements', 'balance_before', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS balance_before NUMERIC(12, 3)`],
          ['stock_movements', 'balance_after', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS balance_after NUMERIC(12, 3) DEFAULT 0.000`],
          ['stock_movements', 'related_doc_type', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS related_doc_type VARCHAR(32)`],
          ['stock_movements', 'related_doc_id', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS related_doc_id VARCHAR(64)`],
          ['stock_movements', 'related_doc_number', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS related_doc_number VARCHAR(64)`],
          ['stock_movements', 'created_by_user_id', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)`],
          ['stock_movements', 'actor_identity_id', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)`],
          ['stock_movements', 'actor_employee_id', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)`],
          ['stock_movements', 'acting_role', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)`],
          ['rep_transfers', 'direction', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS direction VARCHAR(32)`],
          ['rep_transfers', 'sender_id', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS sender_id VARCHAR(64)`],
          ['rep_transfers', 'sender_name', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS sender_name TEXT`],
          ['rep_transfers', 'receiver_id', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS receiver_id VARCHAR(64)`],
          ['rep_transfers', 'receiver_name', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS receiver_name TEXT`],
          ['rep_transfers', 'type', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS type VARCHAR(32)`],
          ['rep_transfers', 'rejection_reason', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS rejection_reason TEXT`],
          ['rep_transfers', 'sent_at', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ`],
          ['rep_transfers', 'confirmed_at', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ`],
          ['rep_transfers', 'rejected_at', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ`],
          ['rep_transfers', 'confirmed_by', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS confirmed_by TEXT`],
          ['rep_transfers', 'audit_trail', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS audit_trail JSONB NOT NULL DEFAULT '[]'::jsonb`],
          ['rep_transfers', 'idempotency_key', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)`],
          ['rep_transfers', 'actor_identity_id', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)`],
          ['rep_transfers', 'actor_employee_id', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)`],
          ['rep_transfers', 'acting_role', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)`],
          ['invoices', 'linked_rep_transfer_id', `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)`],
          ['invoices', 'linked_rep_transfer_number', `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)`],
          ['rep_item_transfers', 'invoice_id', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS invoice_id VARCHAR(64)`],
          ['rep_item_transfers', 'invoice_number', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS invoice_number VARCHAR(64)`],
          ['rep_item_transfers', 'sender_representative_id', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sender_representative_id VARCHAR(64)`],
          ['rep_item_transfers', 'sender_representative_name', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sender_representative_name TEXT DEFAULT ''`],
          ['rep_item_transfers', 'transfer_mode', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS transfer_mode VARCHAR(32) NOT NULL DEFAULT 'transfer'`],
          ['rep_item_transfers', 'dispatched_by', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS dispatched_by TEXT`],
          ['rep_item_transfers', 'dispatched_at', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ`],
          ['rep_item_transfers', 'sent_by', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_by TEXT`],
          ['rep_item_transfers', 'sent_at', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ`],
          ['rep_item_transfers', 'duration_ms', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS duration_ms INT`],
          ['rep_item_transfers', 'reviewed_by', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS reviewed_by TEXT`],
          ['rep_item_transfers', 'reviewed_at', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ`],
          ['rep_item_transfers', 'executed_at', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS executed_at TIMESTAMPTZ`],
          ['rep_item_transfers', 'received_by', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS received_by TEXT`],
          ['rep_item_transfers', 'received_at', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ`],
          ['rep_item_transfers', 'confirmed_by_user_id', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmed_by_user_id VARCHAR(64)`],
          ['rep_item_transfers', 'confirmation_notes', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmation_notes TEXT DEFAULT ''`],
          ['rep_item_transfers', 'idempotency_key', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)`],
          ['rep_item_transfers', 'actor_identity_id', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)`],
          ['rep_item_transfers', 'actor_employee_id', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)`],
          ['rep_item_transfers', 'acting_role', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)`],
          ['rep_item_transfer_items', 'barcode', `ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS barcode VARCHAR(64)`],
          ['rep_item_transfer_items', 'approved_qty', `ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS approved_qty NUMERIC(12, 3)`],
          ['rep_item_transfer_items', 'executed_qty', `ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS executed_qty NUMERIC(12, 3)`],
          ['rep_item_transfer_items', 'received_qty', `ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS received_qty NUMERIC(12, 3)`],
          ['rep_item_transfer_items', 'discrepancy_qty', `ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS discrepancy_qty NUMERIC(12, 3)`],
          ['rep_custody_operations', 'invoice_id', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS invoice_id VARCHAR(64)`],
          ['rep_custody_operations', 'invoice_number', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS invoice_number VARCHAR(64)`],
          ['rep_custody_operations', 'customer_id', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS customer_id VARCHAR(64)`],
          ['rep_custody_operations', 'customer_name', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS customer_name TEXT DEFAULT ''`],
          ['rep_custody_operations', 'created_by_user_id', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)`],
          ['rep_custody_operations', 'actor_identity_id', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)`],
          ['rep_custody_operations', 'actor_employee_id', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)`],
          ['rep_custody_operations', 'acting_role', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)`],
        ];
        for (const [tbl, col, ddl] of missingColPatches) {
          if (existingTblSet.has(tbl) && !hasCol(tbl, col)) {
            await txClient.query(ddl);
          }
        }

        if (!existingIndexNames.has('idx_stock_transfers_status')) {
          await txClient.query('CREATE INDEX IF NOT EXISTS idx_stock_transfers_status ON stock_transfer_requests(status)');
        }
        if (!existingIndexNames.has('idx_stock_transfer_items_transfer')) {
          await txClient.query('CREATE INDEX IF NOT EXISTS idx_stock_transfer_items_transfer ON stock_transfer_request_items(transfer_id)');
        }

        // Non-destructively advance transfer/custody sequences ahead of any existing document numbers
        const seqSources = [
          ['seq_stock_transfer_no', 'stock_transfer_requests', 'transfer_number'],
          ['seq_rep_transfer_no', 'rep_transfers', 'transfer_number'],
          ['seq_rep_item_transfer_no', 'rep_item_transfers', 'request_number'],
          ['seq_rep_custody_op_no', 'rep_custody_operations', 'operation_number'],
          ['seq_rep_custody_return_req_no', 'rep_custody_return_requests', 'request_number'],
          ['seq_sync_dispatch_no', 'sync_dispatch_batches', 'batch_number'],
        ];
        for (const [seqName, tblName, colName] of seqSources) {
          try {
            const numRows = await txClient.query(`SELECT ${colName} AS num FROM ${tblName} WHERE ${colName} IS NOT NULL`);
            let maxVal = 0;
            for (const nr of numRows.rows || []) {
              const m = String(nr.num || '').match(/(\d+)$/);
              if (m) {
                const parsed = Number.parseInt(m[1], 10);
                if (Number.isFinite(parsed) && parsed > maxVal) maxVal = parsed;
              }
            }
            if (maxVal > 0) {
              let currentLast = 0;
              try {
                const lvRes = await txClient.query(`SELECT last_value, is_called FROM ${seqName}`);
                if (lvRes.rows?.[0]) {
                  currentLast = lvRes.rows[0].is_called ? Number(lvRes.rows[0].last_value || 0) : 0;
                }
              } catch {
                currentLast = 0;
              }
              if (maxVal > currentLast) {
                await txClient.query(`SELECT setval($1, $2, true)`, [seqName, maxVal]);
              }
            }
          } catch {
            // Skip sequence adjustment if sequence metadata differs (e.g., pg-mem)
          }
        }
      }, currentPool);
    });

    await runTrackedMigrationStep('09d_v26_excel_import_tables', 'v26', async () => {
      const v26Statements = [
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS import_batch_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS imported_from_file BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS source_file_name TEXT`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS company_name TEXT DEFAULT ''`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS secondary_phone VARCHAR(32)`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT ''`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS governorate TEXT DEFAULT ''`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS area TEXT DEFAULT ''`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS contact_info TEXT DEFAULT ''`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS import_batch_id VARCHAR(64)`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS imported_from_file BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS source_file_name TEXT`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
        `CREATE TABLE IF NOT EXISTS import_batches (
          id VARCHAR(64) PRIMARY KEY,
          entity_type VARCHAR(24) NOT NULL CHECK (entity_type IN ('customers', 'suppliers', 'products')),
          source_program VARCHAR(64) NOT NULL DEFAULT 'excel',
          file_name TEXT NOT NULL DEFAULT '',
          sheet_name TEXT NOT NULL DEFAULT '',
          duplicate_mode VARCHAR(24) NOT NULL DEFAULT 'skip',
          allow_update_balances_and_stock BOOLEAN NOT NULL DEFAULT FALSE,
          default_warehouse_id VARCHAR(64),
          total_rows INT NOT NULL DEFAULT 0,
          created_count INT NOT NULL DEFAULT 0,
          updated_count INT NOT NULL DEFAULT 0,
          skipped_count INT NOT NULL DEFAULT 0,
          error_count INT NOT NULL DEFAULT 0,
          status VARCHAR(32) NOT NULL DEFAULT 'committed' CHECK (status IN ('committed', 'rolled_back', 'partially_rolled_back')),
          mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
          record_ops JSONB NOT NULL DEFAULT '[]'::jsonb,
          summary JSONB NOT NULL DEFAULT '{}'::jsonb,
          idempotency_key VARCHAR(128),
          created_by_user_id VARCHAR(64),
          created_by_name TEXT NOT NULL DEFAULT '',
          rolled_back_by_user_id VARCHAR(64),
          rolled_back_by_name TEXT DEFAULT '',
          rolled_back_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS import_mapping_presets (
          id VARCHAR(64) PRIMARY KEY,
          name TEXT NOT NULL,
          entity_type VARCHAR(24) NOT NULL CHECK (entity_type IN ('customers', 'suppliers', 'products')),
          source_program VARCHAR(64) NOT NULL DEFAULT 'custom',
          mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
          options JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_by_user_id VARCHAR(64),
          created_by_name TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_import_batches_entity ON import_batches(entity_type, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_import_batches_idem ON import_batches(idempotency_key)`,
        `CREATE INDEX IF NOT EXISTS idx_customers_import_batch ON customers(import_batch_id)`,
        `CREATE INDEX IF NOT EXISTS idx_suppliers_import_batch ON suppliers(import_batch_id)`,
        `CREATE INDEX IF NOT EXISTS idx_import_presets_entity ON import_mapping_presets(entity_type, updated_at DESC)`,
      ];
      for (const stmt of v26Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v26 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '09d_v26_excel_import_tables');
          }
        }
      }
    });

    await runTrackedMigrationStep('09e_v27_ecommerce_channels_bundles_gifts', 'v27', async () => {
      const v27Statements = [
        `ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_selling_price NUMERIC(14, 2)`,
        `ALTER TABLE products ADD COLUMN IF NOT EXISTS retail_selling_price NUMERIC(14, 2)`,
        `ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_visible BOOLEAN NOT NULL DEFAULT TRUE`,
        `ALTER TABLE products ADD COLUMN IF NOT EXISTS retail_visible BOOLEAN NOT NULL DEFAULT TRUE`,
        `ALTER TABLE products ADD COLUMN IF NOT EXISTS is_featured BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE product_units ADD COLUMN IF NOT EXISTS wholesale_selling_price NUMERIC(14, 2)`,
        `ALTER TABLE product_units ADD COLUMN IF NOT EXISTS retail_selling_price NUMERIC(14, 2)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS default_sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale'`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS sale_channel VARCHAR(16) NOT NULL DEFAULT 'both'`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS conflict_policy VARCHAR(24) NOT NULL DEFAULT 'highest_discount'`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS min_cart_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS bundle_items JSONB NOT NULL DEFAULT '[]'::jsonb`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS max_total_uses INT`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS max_uses_per_customer INT`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS usage_count INT NOT NULL DEFAULT 0`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS priority INT NOT NULL DEFAULT 0`,
        `ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS placement VARCHAR(24) NOT NULL DEFAULT 'hero'`,
        `ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS badge_text TEXT DEFAULT ''`,
        `ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS cta_text TEXT DEFAULT ''`,
        `ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS accent_theme VARCHAR(32) DEFAULT ''`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale'`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS subtotal_before_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS offer_discount_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS cart_offer_id VARCHAR(64)`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS cart_offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS applied_offer_ids JSONB NOT NULL DEFAULT '[]'::jsonb`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS applied_offers_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb`,
        `ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS regular_unit_price NUMERIC(14, 2)`,
        `ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS applied_offer_id VARCHAR(64)`,
        `ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS is_free_gift BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS gift_source_offer_id VARCHAR(64)`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale'`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS offer_discount_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cart_offer_id VARCHAR(64)`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cart_offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS applied_offer_ids JSONB NOT NULL DEFAULT '[]'::jsonb`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS applied_offers_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb`,
        `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS regular_unit_price NUMERIC(14, 2)`,
        `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS applied_offer_id VARCHAR(64)`,
        `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS is_free_gift BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS gift_source_offer_id VARCHAR(64)`,
        `CREATE TABLE IF NOT EXISTS offer_redemptions (
          id VARCHAR(64) PRIMARY KEY,
          offer_id VARCHAR(64) NOT NULL,
          customer_id VARCHAR(64) NOT NULL,
          order_id VARCHAR(64),
          invoice_id VARCHAR(64),
          discount_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          free_gift_cost NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale',
          status VARCHAR(24) NOT NULL DEFAULT 'reserved',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_offer_redemptions_offer ON offer_redemptions(offer_id, status)`,
        `CREATE INDEX IF NOT EXISTS idx_offer_redemptions_customer ON offer_redemptions(offer_id, customer_id, status)`,
        `CREATE INDEX IF NOT EXISTS idx_offer_redemptions_order ON offer_redemptions(order_id)`,
        `CREATE INDEX IF NOT EXISTS idx_offer_redemptions_invoice ON offer_redemptions(invoice_id)`,
      ];
      for (const stmt of v27Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v27 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '09e_v27_ecommerce_channels_bundles_gifts');
          }
        }
      }
    });

    await runTrackedMigrationStep('09f_v28_taxonomy_images_and_sort_order', 'v28', async () => {
      const v28ColumnChecks = [
        { table: 'product_groups', column: 'image', sql: `ALTER TABLE product_groups ADD COLUMN IF NOT EXISTS image TEXT` },
        { table: 'product_groups', column: 'sort_order', sql: `ALTER TABLE product_groups ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0` },
        { table: 'product_categories', column: 'image', sql: `ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS image TEXT` },
        { table: 'product_categories', column: 'sort_order', sql: `ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0` },
        { table: 'product_categories', column: 'updated_at', sql: `ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()` },
      ];
      let existingColSet = null;
      try {
        const colRes = await currentPool.query(
          `SELECT table_name, column_name
           FROM information_schema.columns
           WHERE table_schema = current_schema()
             AND table_name IN ('product_groups', 'product_categories')`
        );
        existingColSet = new Set(colRes.rows.map((r) => `${r.table_name}.${r.column_name}`));
      } catch {
        existingColSet = null;
      }

      const v28Statements = [
        ...v28ColumnChecks
          .filter((item) => !existingColSet || !existingColSet.has(`${item.table}.${item.column}`))
          .map((item) => item.sql),
        `CREATE INDEX IF NOT EXISTS idx_product_groups_sort_order ON product_groups(sort_order, created_at)`,
        `CREATE INDEX IF NOT EXISTS idx_product_categories_group_sort ON product_categories(group_id, sort_order, created_at)`,
      ];
      for (const stmt of v28Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v28 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '09f_v28_taxonomy_images_and_sort_order');
          }
        }
      }
    });

    await runTrackedMigrationStep('09g_v29_sales_routes_and_customer_activation', 'v29', async () => {
      const v29Statements = [
        `ALTER TABLE products ADD COLUMN IF NOT EXISTS show_in_wholesale BOOLEAN NOT NULL DEFAULT TRUE`,
        `ALTER TABLE products ADD COLUMN IF NOT EXISTS show_in_retail BOOLEAN NOT NULL DEFAULT TRUE`,
        `ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS customer_service_phone VARCHAR(64) NOT NULL DEFAULT ''`,
        `ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS customer_service_whatsapp VARCHAR(64) NOT NULL DEFAULT ''`,
        `ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS customer_service_message TEXT NOT NULL DEFAULT ''`,
        `CREATE TABLE IF NOT EXISTS sales_routes (
          id VARCHAR(64) PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
          visible_on_registration BOOLEAN NOT NULL DEFAULT TRUE,
          representative_id VARCHAR(64),
          representative_name TEXT NOT NULL DEFAULT '',
          created_by_user_id VARCHAR(64),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS customer_route_history (
          id VARCHAR(64) PRIMARY KEY,
          customer_id VARCHAR(64) NOT NULL,
          from_route_id VARCHAR(64),
          from_route_name TEXT NOT NULL DEFAULT '',
          to_route_id VARCHAR(64),
          to_route_name TEXT NOT NULL DEFAULT '',
          changed_by_user_id VARCHAR(64),
          changed_by_name TEXT NOT NULL DEFAULT '',
          reason TEXT NOT NULL DEFAULT '',
          changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS account_status VARCHAR(32) NOT NULL DEFAULT 'active'`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS proposed_route_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS sales_route_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS national_id VARCHAR(64) DEFAULT ''`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS activation_notes TEXT DEFAULT ''`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_by_user_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ`,
        `CREATE INDEX IF NOT EXISTS idx_sales_routes_status ON sales_routes(status, visible_on_registration)`,
        `CREATE INDEX IF NOT EXISTS idx_sales_routes_rep ON sales_routes(representative_id)`,
        `CREATE INDEX IF NOT EXISTS idx_customer_route_history_cust ON customer_route_history(customer_id, changed_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_customer_route_history_to_route ON customer_route_history(to_route_id)`,
        `CREATE INDEX IF NOT EXISTS idx_customers_sales_route ON customers(sales_route_id)`,
        `CREATE INDEX IF NOT EXISTS idx_customers_proposed_route ON customers(proposed_route_id)`,
        `CREATE INDEX IF NOT EXISTS idx_customers_account_status ON customers(account_status)`,
      ];
      for (const stmt of v29Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v29 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '09g_v29_sales_routes_and_customer_activation');
          }
        }
      }
      // Preserve existing active status for any legacy rows that had null/empty account_status
      try {
        await currentPool.query(
          `UPDATE customers SET account_status = 'active' WHERE account_status IS NULL OR account_status = ''`
        );
      } catch (updErr) {
        if (!isIdempotentDdlError(updErr, 'UPDATE customers account_status')) {
          throw attachPgErrorDiagnostics(updErr, 'UPDATE customers SET account_status', '09g_v29_sales_routes_and_customer_activation');
        }
      }
      // Preserve existing wholesale/retail visibility flags when adding show_in_wholesale/show_in_retail
      try {
        await currentPool.query(
          `UPDATE products SET show_in_wholesale = FALSE WHERE wholesale_visible = FALSE AND show_in_wholesale = TRUE`
        );
        await currentPool.query(
          `UPDATE products SET show_in_retail = FALSE WHERE retail_visible = FALSE AND show_in_retail = TRUE`
        );
      } catch (visErr) {
        if (!isIdempotentDdlError(visErr, 'UPDATE products show_in_wholesale/show_in_retail')) {
          throw attachPgErrorDiagnostics(visErr, 'UPDATE products show_in_wholesale/show_in_retail', '09g_v29_sales_routes_and_customer_activation');
        }
      }
      // Apply whitespace normalization, unique lower(name) index, guarded foreign keys, and account_status CHECK on real PostgreSQL
      const v29ConstraintBlock = `
        DO $$
        BEGIN
          UPDATE customers
          SET account_status = 'active'
          WHERE account_status IS NULL OR BTRIM(account_status) = '';

          IF NOT EXISTS (
            SELECT 1 FROM pg_indexes
            WHERE schemaname = current_schema()
              AND tablename = 'sales_routes'
              AND indexname = 'idx_sales_routes_name_lower_unique'
          ) AND NOT EXISTS (
            SELECT 1 FROM sales_routes
            GROUP BY LOWER(BTRIM(name))
            HAVING COUNT(*) > 1
          ) THEN
            EXECUTE 'CREATE UNIQUE INDEX idx_sales_routes_name_lower_unique ON sales_routes (LOWER(name))';
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'sales_routes'
              AND constraint_name = 'fk_sales_routes_rep_id'
          ) AND NOT EXISTS (
            SELECT 1 FROM sales_routes sr
            LEFT JOIN representatives r ON r.id = sr.representative_id
            WHERE sr.representative_id IS NOT NULL AND BTRIM(sr.representative_id) <> '' AND r.id IS NULL
          ) THEN
            EXECUTE 'ALTER TABLE sales_routes ADD CONSTRAINT fk_sales_routes_rep_id FOREIGN KEY (representative_id) REFERENCES representatives(id) ON DELETE SET NULL';
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'customer_route_history'
              AND constraint_name = 'fk_customer_route_history_customer_id'
          ) AND NOT EXISTS (
            SELECT 1 FROM customer_route_history h
            LEFT JOIN customers c ON c.id = h.customer_id
            WHERE c.id IS NULL
          ) THEN
            EXECUTE 'ALTER TABLE customer_route_history ADD CONSTRAINT fk_customer_route_history_customer_id FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE';
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'customer_route_history'
              AND constraint_name = 'fk_customer_route_history_from_route_id'
          ) AND NOT EXISTS (
            SELECT 1 FROM customer_route_history h
            LEFT JOIN sales_routes sr ON sr.id = h.from_route_id
            WHERE h.from_route_id IS NOT NULL AND BTRIM(h.from_route_id) <> '' AND sr.id IS NULL
          ) THEN
            EXECUTE 'ALTER TABLE customer_route_history ADD CONSTRAINT fk_customer_route_history_from_route_id FOREIGN KEY (from_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'customer_route_history'
              AND constraint_name = 'fk_customer_route_history_to_route_id'
          ) AND NOT EXISTS (
            SELECT 1 FROM customer_route_history h
            LEFT JOIN sales_routes sr ON sr.id = h.to_route_id
            WHERE h.to_route_id IS NOT NULL AND BTRIM(h.to_route_id) <> '' AND sr.id IS NULL
          ) THEN
            EXECUTE 'ALTER TABLE customer_route_history ADD CONSTRAINT fk_customer_route_history_to_route_id FOREIGN KEY (to_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'customers'
              AND constraint_name = 'fk_customers_sales_route_id'
          ) AND NOT EXISTS (
            SELECT 1 FROM customers c
            LEFT JOIN sales_routes sr ON sr.id = c.sales_route_id
            WHERE c.sales_route_id IS NOT NULL AND BTRIM(c.sales_route_id) <> '' AND sr.id IS NULL
          ) THEN
            EXECUTE 'ALTER TABLE customers ADD CONSTRAINT fk_customers_sales_route_id FOREIGN KEY (sales_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'customers'
              AND constraint_name = 'fk_customers_proposed_route_id'
          ) AND NOT EXISTS (
            SELECT 1 FROM customers c
            LEFT JOIN sales_routes sr ON sr.id = c.proposed_route_id
            WHERE c.proposed_route_id IS NOT NULL AND BTRIM(c.proposed_route_id) <> '' AND sr.id IS NULL
          ) THEN
            EXECUTE 'ALTER TABLE customers ADD CONSTRAINT fk_customers_proposed_route_id FOREIGN KEY (proposed_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'customers'
              AND constraint_name = 'chk_customers_account_status'
          ) AND NOT EXISTS (
            SELECT 1 FROM customers
            WHERE account_status NOT IN ('pending_review', 'pending_activation', 'active', 'suspended', 'rejected')
          ) THEN
            EXECUTE 'ALTER TABLE customers ADD CONSTRAINT chk_customers_account_status CHECK (account_status IN (''pending_review'', ''pending_activation'', ''active'', ''suspended'', ''rejected''))';
          END IF;
        END
        $$;
      `;
      await execSchemaSqlFragment(v29ConstraintBlock, '09g_v29_sales_routes_and_customer_activation');
    });

    await runTrackedMigrationStep('09h_v30_min_order_limits', 'v30', async () => {
      const v30Statements = [
        `CREATE TABLE IF NOT EXISTS store_order_settings (
          id VARCHAR(64) PRIMARY KEY,
          default_min_order_amount NUMERIC(14, 2) NOT NULL DEFAULT 1500.00 CHECK (default_min_order_amount >= 0),
          updated_by_user_id VARCHAR(64),
          updated_by_name TEXT NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `INSERT INTO store_order_settings (id, default_min_order_amount, updated_by_name)
         VALUES ('default', 1500.00, 'system')
         ON CONFLICT (id) DO NOTHING`,
        `CREATE TABLE IF NOT EXISTS customer_min_order_overrides (
          id VARCHAR(64) PRIMARY KEY,
          customer_id VARCHAR(64) NOT NULL UNIQUE,
          min_order_amount NUMERIC(14, 2) NOT NULL CHECK (min_order_amount >= 0),
          notes TEXT NOT NULL DEFAULT '',
          updated_by_user_id VARCHAR(64),
          updated_by_name TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_customer_min_order_overrides_updated_at
         ON customer_min_order_overrides(updated_at DESC)`,
        `CREATE TABLE IF NOT EXISTS min_order_audit_logs (
          id VARCHAR(64) PRIMARY KEY,
          scope VARCHAR(24) NOT NULL CHECK (scope IN ('global', 'customer_override', 'bulk_override')),
          customer_id VARCHAR(64),
          customer_name TEXT NOT NULL DEFAULT '',
          action VARCHAR(32) NOT NULL CONSTRAINT chk_min_order_audit_action CHECK (action IN ('set_global', 'set_override', 'clear_override', 'set_enabled', 'set_scope_mode', 'set_exempt', 'set_targeted', 'bulk_exempt', 'bulk_targeted', 'bulk_clear')),
          old_amount NUMERIC(14, 2),
          new_amount NUMERIC(14, 2),
          changed_by_user_id VARCHAR(64),
          changed_by_name TEXT NOT NULL DEFAULT '',
          changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_min_order_audit_changed_at
         ON min_order_audit_logs(changed_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_min_order_audit_customer
         ON min_order_audit_logs(customer_id, changed_at DESC)`,
      ];
      for (const stmt of v30Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            throw attachPgErrorDiagnostics(err, stmt, '09h_v30_min_order_limits');
          }
        }
      }
      const v30FkBlock = `
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'customer_min_order_overrides'
              AND constraint_name = 'fk_customer_min_order_overrides_customer_id'
          ) AND NOT EXISTS (
            SELECT 1 FROM customer_min_order_overrides o
            LEFT JOIN customers c ON c.id = o.customer_id
            WHERE c.id IS NULL
          ) THEN
            EXECUTE 'ALTER TABLE customer_min_order_overrides ADD CONSTRAINT fk_customer_min_order_overrides_customer_id FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE';
          END IF;
        END
        $$;
      `;
      await execSchemaSqlFragment(v30FkBlock, '09h_v30_min_order_limits');
    });

    await runTrackedMigrationStep('09i_v31_geo_sales_routes', 'v31', async () => {
      const v31Statements = [
        `CREATE TABLE IF NOT EXISTS geo_governorates (
          id VARCHAR(64) PRIMARY KEY,
          code VARCHAR(64) UNIQUE,
          name TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          is_active BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS geo_cities (
          id VARCHAR(64) PRIMARY KEY,
          governorate_id VARCHAR(64) NOT NULL REFERENCES geo_governorates(id),
          name TEXT NOT NULL,
          is_active BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS geo_neighborhoods (
          id VARCHAR(64) PRIMARY KEY,
          city_id VARCHAR(64) NOT NULL REFERENCES geo_cities(id),
          governorate_id VARCHAR(64) NOT NULL REFERENCES geo_governorates(id),
          name TEXT NOT NULL,
          is_custom BOOLEAN NOT NULL DEFAULT FALSE,
          is_active BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS sales_route_neighborhoods (
          id VARCHAR(64) PRIMARY KEY,
          route_id VARCHAR(64) NOT NULL REFERENCES sales_routes(id) ON DELETE CASCADE,
          governorate_id VARCHAR(64) NOT NULL,
          city_id VARCHAR(64) NOT NULL,
          neighborhood_id VARCHAR(64) NOT NULL,
          neighborhood_name TEXT NOT NULL DEFAULT '',
          is_active_binding BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS governorate_id VARCHAR(64)`,
        `ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS governorate_name TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS city_id VARCHAR(64)`,
        `ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS city_name TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS governorate_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS city_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS neighborhood_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS neighborhood_name TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS route_assignment_status VARCHAR(32) NOT NULL DEFAULT 'unassigned'`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS sales_route_id VARCHAR(64)`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS sales_route_name TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sales_route_id VARCHAR(64)`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sales_route_name TEXT NOT NULL DEFAULT ''`,
        `CREATE INDEX IF NOT EXISTS idx_geo_cities_gov ON geo_cities(governorate_id, is_active)`,
        `CREATE INDEX IF NOT EXISTS idx_geo_neighborhoods_city ON geo_neighborhoods(city_id, is_active)`,
        `CREATE INDEX IF NOT EXISTS idx_geo_neighborhoods_gov ON geo_neighborhoods(governorate_id)`,
        `CREATE INDEX IF NOT EXISTS idx_srn_route ON sales_route_neighborhoods(route_id)`,
        `CREATE INDEX IF NOT EXISTS idx_srn_geo_lookup ON sales_route_neighborhoods(governorate_id, city_id, neighborhood_id)`,
        `CREATE INDEX IF NOT EXISTS idx_sales_routes_geo ON sales_routes(governorate_id, city_id)`,
        `CREATE INDEX IF NOT EXISTS idx_customers_geo_ids ON customers(governorate_id, city_id, neighborhood_id)`,
        `CREATE INDEX IF NOT EXISTS idx_orders_sales_route ON customer_item_orders(sales_route_id)`,
        `CREATE INDEX IF NOT EXISTS idx_invoices_sales_route ON invoices(sales_route_id)`,
      ];
      for (const stmt of v31Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            throw attachPgErrorDiagnostics(err, stmt, '09i_v31_geo_sales_routes');
          }
        }
      }
      // Partial unique index prevents two active routes from binding the same neighborhood in the same governorate+city
      try {
        await currentPool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS uq_active_route_neighborhood ON sales_route_neighborhoods(governorate_id, city_id, neighborhood_id) WHERE is_active_binding = TRUE`
        );
      } catch {
        // Fallback enforced transactionally on engines with partial-index syntax limits (e.g. pg-mem)
      }

      // Idempotent seed of Egypt governorates, cities, and neighborhoods (preserves custom admin entries)
      const govCountRes = await currentPool.query('SELECT COUNT(*)::int AS c FROM geo_governorates');
      if (Number(govCountRes.rows[0]?.c || 0) < GEO_GOVERNORATES.length) {
        for (const g of GEO_GOVERNORATES) {
          await currentPool.query(
            `INSERT INTO geo_governorates (id, code, name, sort_order, is_active) VALUES ($1,$2,$3,$4,TRUE) ON CONFLICT (id) DO NOTHING`,
            [g.id, g.code, g.name, g.sortOrder]
          );
        }
      }
      const cityCountRes = await currentPool.query('SELECT COUNT(*)::int AS c FROM geo_cities');
      if (Number(cityCountRes.rows[0]?.c || 0) < GEO_CITIES.length) {
        const batchSize = 50;
        for (let i = 0; i < GEO_CITIES.length; i += batchSize) {
          const chunk = GEO_CITIES.slice(i, i + batchSize);
          const vals = [];
          const placeholders = chunk
            .map((c, idx) => {
              const b = idx * 3;
              vals.push(c.id, c.governorateId, c.name);
              return `($${b + 1},$${b + 2},$${b + 3},TRUE)`;
            })
            .join(',');
          await currentPool.query(
            `INSERT INTO geo_cities (id, governorate_id, name, is_active) VALUES ${placeholders} ON CONFLICT (id) DO NOTHING`,
            vals
          );
        }
      }
      const nbCountRes = await currentPool.query('SELECT COUNT(*)::int AS c FROM geo_neighborhoods');
      if (Number(nbCountRes.rows[0]?.c || 0) < GEO_NEIGHBORHOODS.length) {
        const batchSize = 100;
        for (let i = 0; i < GEO_NEIGHBORHOODS.length; i += batchSize) {
          const chunk = GEO_NEIGHBORHOODS.slice(i, i + batchSize);
          const vals = [];
          const placeholders = chunk
            .map((n, idx) => {
              const b = idx * 4;
              vals.push(n.id, n.cityId, n.governorateId, n.name);
              return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},FALSE,TRUE)`;
            })
            .join(',');
          await currentPool.query(
            `INSERT INTO geo_neighborhoods (id, city_id, governorate_id, name, is_custom, is_active) VALUES ${placeholders} ON CONFLICT (id) DO NOTHING`,
            vals
          );
        }
      }

      // Preserve existing customer route assignments cleanly without modifying addresses or financial records
      try {
        await currentPool.query(
          `UPDATE customers SET route_assignment_status = 'manual_assigned' WHERE COALESCE(sales_route_id, '') <> '' AND (route_assignment_status IS NULL OR route_assignment_status = '' OR route_assignment_status = 'unassigned')`
        );
      } catch {
        // Non-fatal
      }
    });

    // Idempotent runtime safety check for critical transfer/invoice link columns & sequences on already-migrated legacy DBs
    const runtimeTransferRepairStmts = [
      "CREATE SEQUENCE IF NOT EXISTS seq_stock_transfer_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_transfer_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_item_transfer_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_custody_op_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_custody_return_req_no",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS invoice_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS invoice_number VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sender_representative_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sender_representative_name TEXT DEFAULT ''",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS transfer_mode VARCHAR(32) NOT NULL DEFAULT 'transfer'",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS dispatched_by TEXT",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_by TEXT",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS duration_ms INT",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS reviewed_by TEXT",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS executed_at TIMESTAMPTZ",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS received_by TEXT",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmed_by_user_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmation_notes TEXT DEFAULT ''",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
      "ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS barcode VARCHAR(64)",
      "ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS approved_qty NUMERIC(12, 3)",
      "ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS executed_qty NUMERIC(12, 3)",
      "ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS received_qty NUMERIC(12, 3)",
      "ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS discrepancy_qty NUMERIC(12, 3)",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS transfer_type VARCHAR(32) NOT NULL DEFAULT 'warehouse_transfer'",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS reason TEXT DEFAULT ''",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT ''",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS rejection_reason TEXT",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS approved_by_user_id VARCHAR(64)",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS approved_by TEXT",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS executed_by_user_id VARCHAR(64)",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS executed_by TEXT",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS executed_at TIMESTAMPTZ",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS product_code VARCHAR(64) DEFAULT ''",
      "ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS product_barcode VARCHAR(64) DEFAULT ''",
      "ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000",
      "ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS available_qty_snapshot NUMERIC(14, 3) NOT NULL DEFAULT 0.000",
      "ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS executed_qty NUMERIC(14, 3)",
      "ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT ''",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS movement_number VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS target_warehouse_id VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS target_warehouse_name TEXT",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit VARCHAR(32) DEFAULT ''",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS balance_before NUMERIC(12, 3)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS balance_after NUMERIC(12, 3) DEFAULT 0.000",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS related_doc_type VARCHAR(32)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS related_doc_id VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS related_doc_number VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_orders_linked_rep_transfer ON customer_item_orders(linked_rep_transfer_id)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS linked_customer_order_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS linked_customer_order_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_rep_item_transfers_customer_order ON rep_item_transfers(linked_customer_order_id)",
      "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_invoice_payments_rep_transfer ON invoice_payments(linked_rep_transfer_id)",
      "ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_invoice_returns_rep_transfer ON invoice_returns(linked_rep_transfer_id)",
      "ALTER TABLE sales_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE sales_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_sales_return_reqs_rep_transfer ON sales_return_requests(linked_rep_transfer_id)",
      "ALTER TABLE purchase_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE purchase_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_purchase_return_reqs_rep_transfer ON purchase_return_requests(linked_rep_transfer_id)",
      "ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_fin_tx_rep_transfer ON financial_transactions(linked_rep_transfer_id)",
      "ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_expenses_incomes_rep_transfer ON expenses_incomes(linked_rep_transfer_id)",
      "ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_rep_transfers_rep_transfer ON rep_transfers(linked_rep_transfer_id)",
      "ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_rep_custody_ops_rep_transfer ON rep_custody_operations(linked_rep_transfer_id)",
      "ALTER TABLE rep_custody_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE rep_custody_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_rep_custody_ret_reqs_rep_transfer ON rep_custody_return_requests(linked_rep_transfer_id)",
      "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_order_adv_pay_rep_transfer ON order_advance_payments(linked_rep_transfer_id)",
      "ALTER TABLE treasury_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE treasury_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_treasury_transfers_rep_transfer ON treasury_transfers(linked_rep_transfer_id)",
      "ALTER TABLE rep_custody_ledger ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE rep_custody_ledger ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_rep_transfer ON rep_custody_ledger(linked_rep_transfer_id)",
      "ALTER TABLE rep_custody_expenses ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE rep_custody_expenses ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_rep_custody_expenses_rep_transfer ON rep_custody_expenses(linked_rep_transfer_id)",
      "ALTER TABLE rep_custody_settlements ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE rep_custody_settlements ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_rep_custody_settlements_rep_transfer ON rep_custody_settlements(linked_rep_transfer_id)",
      "CREATE SEQUENCE IF NOT EXISTS seq_transfer_goods_invoice_no START 1",
      "CREATE SEQUENCE IF NOT EXISTS seq_transfer_fin_voucher_no START 1",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_settlement_batch_no START 1",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS lifecycle_status VARCHAR(16) NOT NULL DEFAULT 'draft'",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS goods_transfer_invoice_number VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS financial_voucher_number VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS goods_total_value NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS attached_cash_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS attached_cash_transfer_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS attached_cash_transfer_number VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS cashbox_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS cashbox_name TEXT DEFAULT ''",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settlement_batch_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settlement_batch_number VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settled_by TEXT",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settled_by_user_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settlement_summary JSONB NOT NULL DEFAULT '{}'::jsonb",
      "CREATE INDEX IF NOT EXISTS idx_rep_item_transfers_lifecycle ON rep_item_transfers(lifecycle_status, created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_rep_item_transfers_settlement ON rep_item_transfers(settlement_batch_id)",
      "ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS reference_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS line_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      `CREATE TABLE IF NOT EXISTS rep_settlement_batches (
        id VARCHAR(64) PRIMARY KEY,
        batch_number VARCHAR(64) UNIQUE NOT NULL,
        idempotency_key VARCHAR(128) UNIQUE NOT NULL,
        representative_id VARCHAR(64) NOT NULL REFERENCES representatives(id) ON DELETE RESTRICT,
        representative_name TEXT NOT NULL DEFAULT '',
        transfer_order_id VARCHAR(64),
        transfer_order_number VARCHAR(64),
        sender_user_id VARCHAR(64) NOT NULL,
        sender_name TEXT NOT NULL DEFAULT '',
        lifecycle_status VARCHAR(24) NOT NULL DEFAULT 'sent' CHECK (lifecycle_status IN ('draft', 'sent', 'received', 'settled', 'rejected')),
        total_sales_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        total_purchases_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        total_collections_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        total_returns_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        total_expenses_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        total_transfers_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        goods_value_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        attached_cash_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        cash_owed_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        net_settlement_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        cash_settled_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        main_cashbox_id VARCHAR(64),
        main_cashbox_name TEXT DEFAULT '',
        operations_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
        operation_keys JSONB NOT NULL DEFAULT '[]'::jsonb,
        remaining_goods_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
        summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        rep_copy_retained BOOLEAN NOT NULL DEFAULT TRUE,
        notes TEXT DEFAULT '',
        settlement_notes TEXT DEFAULT '',
        sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        received_by_user_id VARCHAR(64),
        received_by_name TEXT DEFAULT '',
        received_at TIMESTAMPTZ,
        settled_by_user_id VARCHAR(64),
        settled_by_name TEXT DEFAULT '',
        settled_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      "CREATE INDEX IF NOT EXISTS idx_rep_settlement_batches_rep ON rep_settlement_batches(representative_id, created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_rep_settlement_batches_transfer ON rep_settlement_batches(transfer_order_id)",
      "CREATE INDEX IF NOT EXISTS idx_rep_settlement_batches_status ON rep_settlement_batches(lifecycle_status, created_at DESC)",
    ];
    for (const stmt of runtimeTransferRepairStmts) {
      try {
        await currentPool.query(stmt);
      } catch (repairErr) {
        if (!isIdempotentDdlError(repairErr, stmt)) {
          throw attachPgErrorDiagnostics(repairErr, stmt, '10_pre_verify_transfer_safety');
        }
      }
    }

    await runTrackedMigrationStep('09j_v32_min_order_modes', 'v32', async () => {
      const v32Statements = [
        `ALTER TABLE store_order_settings ADD COLUMN IF NOT EXISTS is_enabled BOOLEAN NOT NULL DEFAULT TRUE`,
        `ALTER TABLE store_order_settings ADD COLUMN IF NOT EXISTS scope_mode VARCHAR(32) NOT NULL DEFAULT 'all'`,
        `ALTER TABLE customer_min_order_overrides ADD COLUMN IF NOT EXISTS is_exempt BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE customer_min_order_overrides ADD COLUMN IF NOT EXISTS is_targeted BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE customer_min_order_overrides ALTER COLUMN min_order_amount DROP NOT NULL`,
      ];
      for (const stmt of v32Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            throw attachPgErrorDiagnostics(err, stmt, '09j_v32_min_order_modes');
          }
        }
      }
      try {
        const scopeChecks = await currentPool.query(`
          SELECT c.conname AS name
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = current_schema()
            AND t.relname = 'store_order_settings'
            AND c.contype = 'c'
            AND c.conname = 'chk_store_order_settings_scope_mode'
        `);
        if (!scopeChecks.rows || scopeChecks.rows.length === 0) {
          await currentPool.query(
            `ALTER TABLE store_order_settings ADD CONSTRAINT chk_store_order_settings_scope_mode CHECK (scope_mode IN ('all', 'selected_only', 'all_except_excluded'))`
          );
        }
      } catch (err) {
        if (!isIdempotentDdlError(err, 'chk_store_order_settings_scope_mode')) {
          const v32ConstraintBlock = `
            DO $$
            BEGIN
              IF NOT EXISTS (
                SELECT 1 FROM information_schema.table_constraints
                WHERE constraint_schema = current_schema()
                  AND table_name = 'store_order_settings'
                  AND constraint_name = 'chk_store_order_settings_scope_mode'
              ) THEN
                EXECUTE 'ALTER TABLE store_order_settings ADD CONSTRAINT chk_store_order_settings_scope_mode CHECK (scope_mode IN (''all'', ''selected_only'', ''all_except_excluded''))';
              END IF;
            EXCEPTION WHEN duplicate_object THEN
              NULL;
            END
            $$;
          `;
          await execSchemaSqlFragment(v32ConstraintBlock, '09j_v32_min_order_modes');
        }
      }

      try {
        const auditChecks = await currentPool.query(`
          SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS def
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = current_schema()
            AND t.relname = 'min_order_audit_logs'
            AND c.contype = 'c'
        `);
        let hasValidAuditCheck = false;
        for (const r of auditChecks.rows || []) {
          const def = String(r.def || '');
          const name = String(r.name || '');
          if (def.toLowerCase().includes('action')) {
            if (
              name === 'chk_min_order_audit_action' &&
              def.includes('set_enabled') &&
              def.includes('set_scope_mode') &&
              def.includes('set_exempt') &&
              def.includes('bulk_clear')
            ) {
              hasValidAuditCheck = true;
            } else if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
              await currentPool.query(`ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS "${name}"`);
            }
          }
        }
        if (!hasValidAuditCheck) {
          await currentPool.query(`ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS min_order_audit_logs_action_check`);
          await currentPool.query(`ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS chk_min_order_audit_action`);
          await currentPool.query(
            `ALTER TABLE min_order_audit_logs ADD CONSTRAINT chk_min_order_audit_action CHECK (action IN ('set_global', 'set_override', 'clear_override', 'set_enabled', 'set_scope_mode', 'set_exempt', 'set_targeted', 'bulk_exempt', 'bulk_targeted', 'bulk_clear'))`
          );
        }
      } catch (err) {
        if (!isIdempotentDdlError(err, 'chk_min_order_audit_action')) {
          const v32AuditBlock = `
            DO $$
            DECLARE
              r RECORD;
              has_valid_check BOOLEAN := FALSE;
            BEGIN
              FOR r IN
                SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS def
                FROM pg_constraint c
                JOIN pg_class t ON t.oid = c.conrelid
                JOIN pg_namespace n ON n.oid = t.relnamespace
                WHERE n.nspname = current_schema()
                  AND t.relname = 'min_order_audit_logs'
                  AND c.contype = 'c'
              LOOP
                IF r.def ILIKE '%action%' THEN
                  IF r.name = 'chk_min_order_audit_action'
                    AND r.def ILIKE '%set_enabled%'
                    AND r.def ILIKE '%set_scope_mode%'
                    AND r.def ILIKE '%set_exempt%'
                    AND r.def ILIKE '%bulk_clear%'
                  THEN
                    has_valid_check := TRUE;
                  ELSE
                    EXECUTE format('ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS %I', r.name);
                  END IF;
                END IF;
              END LOOP;
              IF NOT has_valid_check THEN
                EXECUTE 'ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS min_order_audit_logs_action_check';
                EXECUTE 'ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS chk_min_order_audit_action';
                EXECUTE 'ALTER TABLE min_order_audit_logs ADD CONSTRAINT chk_min_order_audit_action CHECK (action IN (''set_global'', ''set_override'', ''clear_override'', ''set_enabled'', ''set_scope_mode'', ''set_exempt'', ''set_targeted'', ''bulk_exempt'', ''bulk_targeted'', ''bulk_clear''))';
              END IF;
            EXCEPTION WHEN duplicate_object OR undefined_object THEN
              NULL;
            END
            $$;
          `;
          await execSchemaSqlFragment(v32AuditBlock, '09j_v32_min_order_modes');
        }
      }
    });

    await runTrackedMigrationStep('09k_v33_treasury_custody_system', 'v33', async () => {
      const v33Statements = [
        `CREATE SEQUENCE IF NOT EXISTS seq_treasury_account_code START 1`,
        `CREATE SEQUENCE IF NOT EXISTS seq_treasury_transfer_no START 1`,
        `CREATE SEQUENCE IF NOT EXISTS seq_custody_entry_no START 1`,
        `CREATE SEQUENCE IF NOT EXISTS seq_custody_expense_no START 1`,
        `CREATE SEQUENCE IF NOT EXISTS seq_custody_settlement_no START 1`,
        `CREATE SEQUENCE IF NOT EXISTS seq_treasury_reconciliation_no START 1`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS type VARCHAR(16) NOT NULL DEFAULT 'cashbox'`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS account_code VARCHAR(64)`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS subtype VARCHAR(32) NOT NULL DEFAULT 'main_cashbox'`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS account_number VARCHAR(128) DEFAULT ''`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64)`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS representative_id VARCHAR(64)`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS employee_id VARCHAR(64)`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS responsible_user_id VARCHAR(64)`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS responsible_user_name TEXT DEFAULT ''`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'active'`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS allowed_user_ids JSONB NOT NULL DEFAULT '[]'::jsonb`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT ''`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_system BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_account_code_unique ON cashboxes(account_code)`,
        `CREATE INDEX IF NOT EXISTS idx_cashboxes_subtype_status ON cashboxes(subtype, status)`,
        `CREATE INDEX IF NOT EXISTS idx_cashboxes_rep ON cashboxes(representative_id)`,
        `CREATE INDEX IF NOT EXISTS idx_cashboxes_employee ON cashboxes(employee_id)`,
        `CREATE INDEX IF NOT EXISTS idx_cashboxes_branch ON cashboxes(branch_id)`,
        `UPDATE cashboxes SET subtype = 'bank' WHERE type = 'bank' AND (subtype IS NULL OR subtype = '' OR subtype = 'main_cashbox')`,
        `UPDATE cashboxes SET is_system = TRUE, status = 'suspended', subtype = 'in_transit' WHERE id = 'cb-in-transit' AND (COALESCE(is_system, FALSE) = FALSE OR status <> 'suspended' OR subtype <> 'in_transit')`,
        `CREATE TABLE IF NOT EXISTS treasury_transfers (
          id VARCHAR(64) PRIMARY KEY,
          transfer_number VARCHAR(64) UNIQUE NOT NULL,
          client_uuid VARCHAR(128) UNIQUE,
          idempotency_key VARCHAR(128) UNIQUE,
          transfer_type VARCHAR(32) NOT NULL CHECK (transfer_type IN ('cashbox_to_cashbox','cashbox_to_bank','bank_to_cashbox','custody_handover','custody_return','rep_to_rep','branch_to_branch')),
          source_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
          source_cashbox_name TEXT NOT NULL DEFAULT '',
          target_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
          target_cashbox_name TEXT NOT NULL DEFAULT '',
          source_rep_id VARCHAR(64),
          source_rep_name TEXT DEFAULT '',
          target_rep_id VARCHAR(64),
          target_rep_name TEXT DEFAULT '',
          branch_from_id VARCHAR(64),
          branch_to_id VARCHAR(64),
          amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
          fee_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (fee_amount >= 0),
          in_transit_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (in_transit_amount >= 0),
          transfer_date DATE NOT NULL,
          status VARCHAR(24) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_send','sent','pending_receipt','completed','rejected','cancelled')),
          executed_by_user_id VARCHAR(64),
          executed_by_name TEXT NOT NULL DEFAULT '',
          receiver_user_id VARCHAR(64),
          receiver_name TEXT DEFAULT '',
          approved_by_user_id VARCHAR(64),
          approved_by_name TEXT DEFAULT '',
          sent_at TIMESTAMPTZ,
          approved_at TIMESTAMPTZ,
          received_at TIMESTAMPTZ,
          rejected_by_user_id VARCHAR(64),
          rejected_by_name TEXT DEFAULT '',
          rejected_at TIMESTAMPTZ,
          rejection_reason TEXT DEFAULT '',
          cancelled_by_user_id VARCHAR(64),
          cancelled_by_name TEXT DEFAULT '',
          cancelled_at TIMESTAMPTZ,
          cancel_reason TEXT DEFAULT '',
          reversal_of_transfer_id VARCHAR(64),
          is_reversal BOOLEAN NOT NULL DEFAULT FALSE,
          affects_pnl BOOLEAN NOT NULL DEFAULT FALSE,
          notes TEXT DEFAULT '',
          attachment_name TEXT DEFAULT '',
          attachment_data_ref TEXT DEFAULT '',
          audit_trail JSONB NOT NULL DEFAULT '[]'::jsonb,
          origin_device_id VARCHAR(64),
          sync_status VARCHAR(24) NOT NULL DEFAULT 'synced',
          version INT NOT NULL DEFAULT 1,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_status ON treasury_transfers(status, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_type ON treasury_transfers(transfer_type, transfer_date DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_source ON treasury_transfers(source_cashbox_id)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_target ON treasury_transfers(target_cashbox_id)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_source_rep ON treasury_transfers(source_rep_id)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_target_rep ON treasury_transfers(target_rep_id)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_date ON treasury_transfers(transfer_date DESC)`,
        `CREATE TABLE IF NOT EXISTS treasury_ledger_entries (
          id VARCHAR(64) PRIMARY KEY,
          entry_number VARCHAR(64) NOT NULL,
          journal_group_id VARCHAR(64) NOT NULL,
          source_key VARCHAR(160) UNIQUE,
          cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
          cashbox_name TEXT NOT NULL DEFAULT '',
          debit NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (debit >= 0),
          credit NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (credit >= 0),
          balance_after NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          entry_type VARCHAR(48) NOT NULL,
          affects_pnl BOOLEAN NOT NULL DEFAULT FALSE,
          related_doc_type VARCHAR(48) DEFAULT '',
          related_doc_id VARCHAR(64) DEFAULT '',
          related_doc_number VARCHAR(64) DEFAULT '',
          representative_id VARCHAR(64),
          is_reversal BOOLEAN NOT NULL DEFAULT FALSE,
          reversal_of_entry_id VARCHAR(64),
          description TEXT NOT NULL DEFAULT '',
          created_by_user_id VARCHAR(64),
          created_by_name TEXT NOT NULL DEFAULT '',
          entry_date DATE NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_ledger_cashbox ON treasury_ledger_entries(cashbox_id, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_ledger_journal ON treasury_ledger_entries(journal_group_id)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_ledger_doc ON treasury_ledger_entries(related_doc_type, related_doc_id)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_ledger_date ON treasury_ledger_entries(entry_date DESC)`,
        `CREATE TABLE IF NOT EXISTS rep_custody_ledger (
          id VARCHAR(64) PRIMARY KEY,
          entry_number VARCHAR(64) UNIQUE NOT NULL,
          source_key VARCHAR(160) UNIQUE,
          client_uuid VARCHAR(128) UNIQUE,
          representative_id VARCHAR(64) NOT NULL,
          representative_name TEXT NOT NULL DEFAULT '',
          custody_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
          entry_type VARCHAR(40) NOT NULL CHECK (entry_type IN ('opening_balance','handover_in','collection_in','transfer_in','deposit_out','transfer_out','expense_out','settlement_in','settlement_out','return_out','reversal')),
          direction VARCHAR(8) NOT NULL CHECK (direction IN ('in','out')),
          amount NUMERIC(14, 2) NOT NULL CHECK (amount >= 0),
          balance_after NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          status VARCHAR(24) NOT NULL DEFAULT 'posted',
          affects_pnl BOOLEAN NOT NULL DEFAULT FALSE,
          related_transfer_id VARCHAR(64),
          related_transfer_number VARCHAR(64) DEFAULT '',
          related_invoice_id VARCHAR(64),
          related_invoice_number VARCHAR(64) DEFAULT '',
          related_customer_id VARCHAR(64),
          related_customer_name TEXT DEFAULT '',
          related_expense_id VARCHAR(64),
          related_settlement_id VARCHAR(64),
          entry_date DATE NOT NULL,
          notes TEXT DEFAULT '',
          created_by_user_id VARCHAR(64),
          created_by_name TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_rep ON rep_custody_ledger(representative_id, entry_date, created_at)`,
        `CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_cashbox ON rep_custody_ledger(custody_cashbox_id)`,
        `CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_type ON rep_custody_ledger(entry_type, status)`,
        `CREATE TABLE IF NOT EXISTS rep_custody_expenses (
          id VARCHAR(64) PRIMARY KEY,
          expense_number VARCHAR(64) UNIQUE NOT NULL,
          client_uuid VARCHAR(128) UNIQUE,
          idempotency_key VARCHAR(128) UNIQUE,
          representative_id VARCHAR(64) NOT NULL,
          representative_name TEXT NOT NULL DEFAULT '',
          custody_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
          category TEXT NOT NULL DEFAULT 'مصروف ميداني',
          amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
          expense_date DATE NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          attachment_name TEXT DEFAULT '',
          attachment_data_ref TEXT DEFAULT '',
          status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
          linked_expense_income_id VARCHAR(64),
          requested_by_user_id VARCHAR(64),
          requested_by_name TEXT NOT NULL DEFAULT '',
          reviewed_by_user_id VARCHAR(64),
          reviewed_by_name TEXT DEFAULT '',
          reviewed_at TIMESTAMPTZ,
          rejection_reason TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_rep_custody_expenses_rep ON rep_custody_expenses(representative_id, status)`,
        `CREATE INDEX IF NOT EXISTS idx_rep_custody_expenses_status ON rep_custody_expenses(status, created_at DESC)`,
        `CREATE TABLE IF NOT EXISTS rep_custody_settlements (
          id VARCHAR(64) PRIMARY KEY,
          settlement_number VARCHAR(64) UNIQUE NOT NULL,
          client_uuid VARCHAR(128) UNIQUE,
          idempotency_key VARCHAR(128) UNIQUE,
          representative_id VARCHAR(64) NOT NULL,
          representative_name TEXT NOT NULL DEFAULT '',
          custody_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
          counterparty_cashbox_id VARCHAR(64),
          settlement_type VARCHAR(24) NOT NULL CHECK (settlement_type IN ('return_to_cashbox','adjustment_in','adjustment_out','shortage_settlement')),
          amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
          settlement_date DATE NOT NULL,
          related_doc_type VARCHAR(48) DEFAULT '',
          related_doc_id VARCHAR(64) DEFAULT '',
          related_doc_number VARCHAR(64) DEFAULT '',
          reason TEXT NOT NULL DEFAULT '',
          notes TEXT DEFAULT '',
          status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
          requested_by_user_id VARCHAR(64),
          requested_by_name TEXT NOT NULL DEFAULT '',
          reviewed_by_user_id VARCHAR(64),
          reviewed_by_name TEXT DEFAULT '',
          reviewed_at TIMESTAMPTZ,
          rejection_reason TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_rep_custody_settlements_rep ON rep_custody_settlements(representative_id, status)`,
        `CREATE INDEX IF NOT EXISTS idx_rep_custody_settlements_status ON rep_custody_settlements(status, created_at DESC)`,
        `CREATE TABLE IF NOT EXISTS treasury_reconciliations (
          id VARCHAR(64) PRIMARY KEY,
          reconciliation_number VARCHAR(64) UNIQUE NOT NULL,
          cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
          cashbox_name TEXT NOT NULL DEFAULT '',
          book_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          physical_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          variance_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          variance_type VARCHAR(16) NOT NULL CHECK (variance_type IN ('matched','surplus','shortage')),
          reconciliation_date DATE NOT NULL,
          status VARCHAR(24) NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded','reviewed','resolved')),
          notes TEXT DEFAULT '',
          counted_by_user_id VARCHAR(64),
          counted_by_name TEXT NOT NULL DEFAULT '',
          reviewed_by_user_id VARCHAR(64),
          reviewed_by_name TEXT DEFAULT '',
          reviewed_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_recon_cashbox ON treasury_reconciliations(cashbox_id, reconciliation_date DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_recon_status ON treasury_reconciliations(status)`,
      ];
      for (const stmt of v33Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            throw attachPgErrorDiagnostics(err, stmt, '09k_v33_treasury_custody_system');
          }
        }
      }
      // Safe deterministic backfill for legacy cashboxes lacking account_code
      const allCbRows = await currentPool.query(
        `SELECT id, type, subtype, account_code FROM cashboxes ORDER BY created_at ASC, id ASC`
      );
      const usedCodes = new Set();
      let maxSeqNum = 0;
      for (const r of allCbRows.rows || []) {
        const existingCode = String(r.account_code || '').trim();
        if (existingCode) {
          usedCodes.add(existingCode);
          const m = existingCode.match(/-(\d+)$/);
          if (m) {
            const num = Number(m[1]);
            if (Number.isFinite(num) && num > maxSeqNum) maxSeqNum = num;
          }
        }
      }
      const missingCodeRows = (allCbRows.rows || []).filter((r) => !String(r.account_code || '').trim());
      let backfillIdx = maxSeqNum + 1;
      for (const row of missingCodeRows) {
        const prefix = row.id === 'cb-in-transit'
          ? 'INTRANSIT'
          : row.type === 'bank' || row.subtype === 'bank'
          ? 'BNK'
          : row.subtype === 'ewallet'
          ? 'EW'
          : row.subtype === 'rep_cashbox'
          ? 'REP'
          : 'CB';
        let candidate = `${prefix}-${String(backfillIdx++).padStart(4, '0')}`;
        while (usedCodes.has(candidate)) {
          candidate = `${prefix}-${String(backfillIdx++).padStart(4, '0')}`;
        }
        try {
          await currentPool.query(
            `UPDATE cashboxes SET account_code = $1 WHERE id = $2 AND (account_code IS NULL OR account_code = '')`,
            [candidate, row.id]
          );
          usedCodes.add(candidate);
          maxSeqNum = Math.max(maxSeqNum, backfillIdx - 1);
        } catch {
          const fallbackCode = `${prefix}-${String(row.id).slice(-6).toUpperCase()}`;
          await currentPool.query(
            `UPDATE cashboxes SET account_code = $1 WHERE id = $2 AND (account_code IS NULL OR account_code = '')`,
            [fallbackCode, row.id]
          );
          usedCodes.add(fallbackCode);
        }
      }
      if (maxSeqNum > 0) {
        await currentPool.query(
          `SELECT setval('seq_treasury_account_code', $1, true)`,
          [maxSeqNum]
        );
      }
    });

    await runTrackedMigrationStep('09l_v31_customer_activation_notifications', 'v31', async () => {
      const v31Statements = [
        // Ensure legacy customers tables have created_at & activation columns BEFORE index creation
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS contact_request_count INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS last_contact_requested_at TIMESTAMPTZ`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS rejection_reason TEXT DEFAULT ''`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS rejected_by_user_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_by_user_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS account_status VARCHAR(32) NOT NULL DEFAULT 'active'`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
        `CREATE INDEX IF NOT EXISTS idx_customers_account_status_created_at ON customers(account_status, created_at DESC)`,
        `CREATE TABLE IF NOT EXISTS customer_activation_logs (
          id VARCHAR(64) PRIMARY KEY,
          customer_id VARCHAR(64) NOT NULL,
          user_id VARCHAR(64),
          action VARCHAR(32) NOT NULL CHECK (action IN ('registered', 'contact_requested', 'activated', 'rejected', 'suspended', 'reactivated')),
          previous_status VARCHAR(32),
          new_status VARCHAR(32),
          reason TEXT DEFAULT '',
          actor_user_id VARCHAR(64),
          actor_name TEXT DEFAULT '',
          metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_customer_activation_logs_customer ON customer_activation_logs(customer_id, created_at DESC)`,
        `CREATE TABLE IF NOT EXISTS customer_contact_requests (
          id VARCHAR(64) PRIMARY KEY,
          customer_id VARCHAR(64) NOT NULL,
          user_id VARCHAR(64),
          customer_name TEXT NOT NULL DEFAULT '',
          customer_phone VARCHAR(64) DEFAULT '',
          channel VARCHAR(32) NOT NULL DEFAULT 'in_app',
          message TEXT DEFAULT '',
          status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'handled', 'dismissed')),
          handled_by_user_id VARCHAR(64),
          handled_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_customer_contact_requests_customer ON customer_contact_requests(customer_id, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_customer_contact_requests_status ON customer_contact_requests(status, created_at DESC)`,
        `CREATE TABLE IF NOT EXISTS user_notifications (
          id VARCHAR(64) PRIMARY KEY,
          recipient_user_id VARCHAR(64),
          recipient_customer_id VARCHAR(64),
          recipient_role VARCHAR(32) NOT NULL DEFAULT 'customer',
          type VARCHAR(64) NOT NULL,
          severity VARCHAR(16) NOT NULL DEFAULT 'info',
          title TEXT NOT NULL,
          body TEXT NOT NULL DEFAULT '',
          entity_type VARCHAR(48) DEFAULT '',
          entity_id VARCHAR(64) DEFAULT '',
          action_route VARCHAR(64) DEFAULT '',
          dedup_key VARCHAR(180) UNIQUE,
          metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
          is_read BOOLEAN NOT NULL DEFAULT FALSE,
          read_at TIMESTAMPTZ,
          push_status VARCHAR(32) NOT NULL DEFAULT 'pending',
          push_sent_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_user_notifications_recipient ON user_notifications(recipient_user_id, is_read, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_user_notifications_customer ON user_notifications(recipient_customer_id, is_read, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_user_notifications_role ON user_notifications(recipient_role, is_read, created_at DESC)`,
        `CREATE TABLE IF NOT EXISTS push_devices (
          id VARCHAR(64) PRIMARY KEY,
          user_id VARCHAR(64) NOT NULL,
          role VARCHAR(32) NOT NULL DEFAULT 'customer',
          device_id VARCHAR(128) NOT NULL,
          platform VARCHAR(24) NOT NULL DEFAULT 'web' CHECK (platform IN ('android', 'ios', 'web', 'windows')),
          push_provider VARCHAR(24) NOT NULL DEFAULT 'fcm' CHECK (push_provider IN ('fcm', 'webpush', 'local')),
          push_token TEXT NOT NULL,
          device_name TEXT DEFAULT '',
          app_version VARCHAR(40) DEFAULT '',
          is_active BOOLEAN NOT NULL DEFAULT TRUE,
          last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (user_id, device_id, platform)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_push_devices_user_active ON push_devices(user_id, is_active)`,
        `CREATE INDEX IF NOT EXISTS idx_push_devices_role_active ON push_devices(role, is_active)`,
        `CREATE TABLE IF NOT EXISTS notification_deliveries (
          id VARCHAR(64) PRIMARY KEY,
          notification_id VARCHAR(64) NOT NULL,
          recipient_user_id VARCHAR(64),
          device_id VARCHAR(128) DEFAULT '',
          channel VARCHAR(32) NOT NULL CHECK (channel IN ('in_app_sse', 'push_fcm', 'push_web', 'push_local')),
          status VARCHAR(32) NOT NULL CHECK (status IN ('queued', 'sent', 'skipped_not_configured', 'skipped_no_devices', 'failed')),
          error_message TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_notification_deliveries_notif ON notification_deliveries(notification_id, created_at DESC)`,
      ];
      for (const stmt of v31Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            throw attachPgErrorDiagnostics(err, stmt, '09l_v31_customer_activation_notifications');
          }
        }
      }
    });

    await runTrackedMigrationStep('09m_v34_rep_personal_cashbox_unique', 'v34', async () => {
      const dupRes = await currentPool.query(
        `SELECT representative_id, COUNT(*)::int AS cnt
         FROM cashboxes
         WHERE subtype = 'rep_cashbox' AND representative_id IS NOT NULL
         GROUP BY representative_id`
      );
      const dupRows = (dupRes.rows || []).filter((r) => Number(r.cnt || 0) > 1);
      if (dupRows.length > 0) {
        console.warn(
          '[postgres] Skipped idx_cashboxes_rep_personal_unique due to pre-existing duplicate rep_cashbox rows:',
          dupRows
        );
      } else {
        try {
          await currentPool.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_rep_personal_unique ON cashboxes(representative_id) WHERE subtype = 'rep_cashbox' AND representative_id IS NOT NULL`
          );
        } catch (err) {
          const msg = String(err?.message || '');
          const isInMemoryPartialIndexLimit = !err?.code && /pg-mem|partial index|not supported|where/i.test(msg);
          if (!isInMemoryPartialIndexLimit && !isIdempotentDdlError(err, 'CREATE UNIQUE INDEX IF NOT EXISTS')) {
            console.error('[postgres] Failed to create idx_cashboxes_rep_personal_unique:', err);
            throw err;
          }
        }
      }
    });

    await runTrackedMigrationStep('09n_v35_flexible_primary_cashboxes', 'v35', async () => {
      // Ensure columns exist even on pre-v35 databases upgraded partially
      for (const ddl of [
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`,
      ]) {
        try {
          await currentPool.query(ddl);
        } catch (err) {
          if (!isIdempotentDdlError(err, ddl)) {
            throw attachPgErrorDiagnostics(err, ddl, '09n_v35_flexible_primary_cashboxes');
          }
        }
      }
      // Retire legacy in-transit cashboxes without deleting or changing historical balances or ledger entries.
      // Keep them system-protected, non-primary, and suspended so they cannot be used operationally.
      try {
        await currentPool.query(
          `UPDATE cashboxes
           SET is_system = TRUE,
               is_primary = FALSE,
               is_default = FALSE,
               status = 'suspended',
               subtype = 'in_transit'
           WHERE (id = 'cb-in-transit' OR subtype = 'in_transit')`
        );
      } catch {
        // non-fatal on minimal schemas
      }
      // Ensure at most one eligible operational primary cashbox exists, synchronized with is_default
      const cbRes = await currentPool.query(
        `SELECT id, subtype, status, is_primary, is_default, is_archived, created_at FROM cashboxes ORDER BY created_at ASC, id ASC`
      );
      const rows = cbRes.rows || [];
      if (rows.length > 0) {
        const isEligiblePrimary = (r) =>
          !r.is_archived &&
          (r.status || 'active') === 'active' &&
          r.id !== 'cb-in-transit' &&
          !['in_transit', 'rep_cashbox', 'employee_cashbox'].includes(String(r.subtype || '').toLowerCase());
        const currentPrimaries = rows.filter((r) => Boolean(r.is_primary) && isEligiblePrimary(r));
        let chosen = currentPrimaries[0] || null;
        if (!chosen) {
          const eligible = rows.filter(isEligiblePrimary);
          chosen = eligible.find((r) => Boolean(r.is_default)) || eligible[0] || null;
        }
        if (chosen) {
          await currentPool.query(
            `UPDATE cashboxes SET is_primary = FALSE, is_default = FALSE WHERE id <> $1 AND (COALESCE(is_primary, FALSE) = TRUE OR COALESCE(is_default, FALSE) = TRUE)`,
            [chosen.id]
          );
          await currentPool.query(
            `UPDATE cashboxes SET is_primary = TRUE, is_default = TRUE WHERE id = $1 AND (COALESCE(is_primary, FALSE) = FALSE OR COALESCE(is_default, FALSE) = FALSE)`,
            [chosen.id]
          );
        } else {
          await currentPool.query(
            `UPDATE cashboxes SET is_primary = FALSE, is_default = FALSE WHERE (COALESCE(is_archived, FALSE) = TRUE OR COALESCE(status, 'active') <> 'active' OR id = 'cb-in-transit' OR subtype IN ('in_transit', 'rep_cashbox', 'employee_cashbox')) AND (COALESCE(is_primary, FALSE) = TRUE OR COALESCE(is_default, FALSE) = TRUE)`
          );
        }
      }
      // Guarded partial unique indexes (safe on both real PostgreSQL and pg-mem)
      for (const idxSql of [
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_single_primary ON cashboxes(is_primary) WHERE is_primary = TRUE`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_emp_personal_unique ON cashboxes(employee_id) WHERE subtype = 'employee_cashbox' AND employee_id IS NOT NULL`,
      ]) {
        try {
          await currentPool.query(idxSql);
        } catch (err) {
          const msg = String(err?.message || '');
          const isInMemoryPartialIndexLimit = !err?.code && /pg-mem|partial index|not supported|where/i.test(msg);
          if (!isInMemoryPartialIndexLimit && !isIdempotentDdlError(err, 'CREATE UNIQUE INDEX IF NOT EXISTS')) {
            console.warn('[postgres] Skipped partial index in v35:', idxSql, msg);
          }
        }
      }
    });

    await runTrackedMigrationStep('09o_v36_customer_carts_versioning', 'v36', async () => {
      const ddlStatements = [
        `CREATE TABLE IF NOT EXISTS customer_carts (
          customer_id VARCHAR(64) PRIMARY KEY,
          items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          notes TEXT NOT NULL DEFAULT '',
          revision BIGINT NOT NULL DEFAULT 0,
          last_mutation_id VARCHAR(128) NOT NULL DEFAULT '',
          is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
          deleted_at TIMESTAMPTZ,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `ALTER TABLE customer_carts ADD COLUMN IF NOT EXISTS items_json JSONB NOT NULL DEFAULT '[]'::jsonb`,
        `ALTER TABLE customer_carts ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE customer_carts ADD COLUMN IF NOT EXISTS revision BIGINT NOT NULL DEFAULT 0`,
        `ALTER TABLE customer_carts ADD COLUMN IF NOT EXISTS last_mutation_id VARCHAR(128) NOT NULL DEFAULT ''`,
        `ALTER TABLE customer_carts ADD COLUMN IF NOT EXISTS is_deleted BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE customer_carts ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`,
        `ALTER TABLE customer_carts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
        `CREATE INDEX IF NOT EXISTS idx_customer_carts_updated_at ON customer_carts(updated_at DESC)`,
      ];
      for (const stmt of ddlStatements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            throw attachPgErrorDiagnostics(err, stmt, '09o_v36_customer_carts_versioning');
          }
        }
      }
    });

    const verifiedTableSet = await runTrackedMigrationStep('10_final_schema_completeness_verification', 'verify', async () => {
      const tableSet = await listSchemaTables(currentPool, activeSchema);
      const missingTables = CORE_REQUIRED_TABLES.filter((t) => !tableSet.has(t));
      if (missingTables.length > 0) {
        const tblErr = new Error(`جداول أساسية مفقودة بعد إتمام الترحيلات (${activeSchema}): ${missingTables.join(', ')}`);
        tblErr.code = 'DB_SCHEMA_TABLE_MISSING';
        tblErr.failedTable = missingTables[0];
        throw tblErr;
      }
      const retiredFound = ['advances_deductions', 'attendance', 'payrolls'].filter((t) => tableSet.has(t));
      if (retiredFound.length > 0) {
        const retErr = new Error(`تعارض في المخطط: الجداول الملغاة ما زالت موجودة (${retiredFound.join(', ')}).`);
        retErr.code = 'DB_SCHEMA_RETIRED_TABLE_PRESENT';
        retErr.failedTable = retiredFound[0];
        throw retErr;
      }
      const colsRes = await currentPool.query(
        `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1`,
        [activeSchema]
      );
      const colMap = new Map();
      for (const row of colsRes.rows || []) {
        if (!colMap.has(row.table_name)) colMap.set(row.table_name, new Set());
        colMap.get(row.table_name).add(row.column_name);
      }
      for (const [tblName, requiredCols] of Object.entries(CORE_REQUIRED_COLUMNS)) {
        const present = colMap.get(tblName) || new Set();
        const missingCols = requiredCols.filter((c) => !present.has(c));
        if (missingCols.length > 0) {
          const colErr = new Error(
            `أعمدة أساسية مفقودة في الجدول "${tblName}" بعد الترحيل: ${missingCols.join(', ')}`
          );
          colErr.code = 'DB_SCHEMA_COLUMN_MISSING';
          colErr.failedTable = tblName;
          colErr.failedColumn = missingCols[0];
          throw colErr;
        }
      }
      return tableSet;
    });

    return {
      success: true,
      activeSchema,
      verifiedTableCount: verifiedTableSet.size,
      migrationSteps,
      message: 'تم تطبيق والتحقق من جميع الجداول والفهارس والتسلسلات وسجل الترحيلات في PostgreSQL بنجاح.',
    };
  } catch (err) {
    const diag = attachPgErrorDiagnostics(err, err?.failedStatement || '', err?.migrationStep || 'initialize_schema');
    const safeError = sanitizePgErrorMessage(err?.message || String(err));
    const failedMigrationStep = diag?.migrationStep || 'initialize_schema';
    const failedTable = diag?.failedTable || null;
    const failedColumn = diag?.failedColumn || null;
    const failedConstraint = diag?.failedConstraint || null;
    console.error(
      `[postgres] initializeSchema error at step [${failedMigrationStep}]${failedTable ? ` table=${failedTable}` : ''}${failedColumn ? ` column=${failedColumn}` : ''}:`,
      safeError
    );
    return {
      success: false,
      code: err?.code || 'DB_MIGRATION_FAILED',
      error: safeError,
      failedMigrationStep,
      failedTable,
      failedColumn,
      failedConstraint,
    };
  }
}

export async function closePostgresPool() {
  if (pool) {
    try {
      await pool.end();
    } catch {
      // ignore pool close errors during shutdown
    } finally {
      pool = null;
      poolConfigSignature = '';
    }
  }
}
 THEN
            RAISE EXCEPTION 'رقم الهاتف يجب أن يتكون من 11 رقمًا ويبدأ بـ 01'
              USING ERRCODE = '23514', CONSTRAINT = 'users_egyptian_mobile_format';
          END IF;
          PERFORM pg_advisory_xact_lock(hashtextextended('tejarty-user-phone:' || normalized, 0));
          IF EXISTS (
            SELECT 1 FROM users u
            WHERE u.normalized_phone = normalized
              AND u.id <> NEW.id
              AND COALESCE(u.normalized_phone, '') <> ''
          ) THEN
            RAISE EXCEPTION 'رقم الهاتف مسجل مسبقًا لحساب آخر'
              USING ERRCODE = '23505', CONSTRAINT = 'users_normalized_phone_unique';
          END IF;
          NEW.normalized_phone := normalized;
          RETURN NEW;
        END;
        $tejarty_phone_guardimport pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { normalizePhoneDigits } from '../utils/errors.js';
import { autoBackupBeforeMigration } from './pgBackup.js';
import {
  BASE_SCHEMA_TABLES,
  CORE_REQUIRED_TABLES,
  CORE_REQUIRED_COLUMNS,
} from './postgresSchemaSpec.js';
import {
  GEO_GOVERNORATES,
  GEO_CITIES,
  GEO_NEIGHBORHOODS,
} from '../utils/egyptLocations.js';

export { BASE_SCHEMA_TABLES, CORE_REQUIRED_TABLES, CORE_REQUIRED_COLUMNS };

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

let dpapiVaultHelpers = null;
try {
  dpapiVaultHelpers = require('../../electron/smartSetup/dpapiVault.cjs');
} catch {
  dpapiVaultHelpers = null;
}

let pool = null;
let poolConfigSignature = '';
let injectedPool = null;
let poolErrorNotifier = null;

export function setPgConnectionFailureListener(listener) {
  poolErrorNotifier = typeof listener === 'function' ? listener : null;
}

function notifyPgConnectionFailure(reason) {
  if (poolErrorNotifier) {
    try {
      poolErrorNotifier(reason);
    } catch {
      // ignore listener errors
    }
  }
}

export function parseStrictBoolFlag(raw) {
  if (raw === undefined || raw === null) return null;
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return null;
}

export function readPriorityBoolEnv(names, env = process.env) {
  for (const name of names) {
    const parsed = parseStrictBoolFlag(env?.[name]);
    if (parsed !== null) return parsed;
  }
  return null;
}

export function readMonotonicStrictBoolEnv(names, env = process.env) {
  let sawFalse = false;
  for (const name of names) {
    const parsed = parseStrictBoolFlag(env?.[name]);
    if (parsed === true) return true;
    if (parsed === false) sawFalse = true;
  }
  return sawFalse ? false : null;
}

export function readPositivePortEnv(names, fallback = 3000, env = process.env) {
  for (const name of names) {
    const raw = env?.[name];
    if (raw === undefined || raw === null) continue;
    const cleaned = String(raw).trim();
    if (!/^\d+$/.test(cleaned)) continue;
    const parsed = Number.parseInt(cleaned, 10);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
      return parsed;
    }
  }
  return fallback;
}

export function readNonNegNumberEnv(names, fallback = 1000, env = process.env) {
  for (const name of names) {
    const raw = env?.[name];
    if (raw === undefined || raw === null) continue;
    const cleaned = String(raw).trim();
    if (!/^\d+(?:\.\d+)?$/.test(cleaned)) continue;
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return fallback;
}

export function readPriorityStringEnv(names, env = process.env) {
  for (const name of names) {
    const raw = env?.[name];
    if (typeof raw !== 'string') continue;
    const cleaned = raw.trim();
    if (cleaned.length > 0) return cleaned;
  }
  return '';
}

export function isStrictPostgresMode() {
  if (readMonotonicStrictBoolEnv(['TEJARTY_REQUIRE_POSTGRES', 'AWLAD_REQUIRE_POSTGRES']) === true) {
    return true;
  }
  if (
    readMonotonicStrictBoolEnv(['TEJARTY_ELECTRON', 'AWLAD_ELECTRON']) === true &&
    readMonotonicStrictBoolEnv(['TEJARTY_IS_PACKAGED', 'AWLAD_IS_PACKAGED']) === true
  ) {
    return true;
  }
  return process.env.NODE_ENV === 'production';
}

export function sanitizePgErrorMessage(rawMessage) {
  const msg = String(rawMessage || '');
  if (!msg) return '';
  return msg
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, 'postgresql://***:***@***')
    .replace(/(password\s*[=:]\s*)([^\s,;]+)/gi, '$1***');
}

export function normalizePgPassword(rawValue, options = {}) {
  if (dpapiVaultHelpers && typeof dpapiVaultHelpers.normalizePgPasswordValue === 'function') {
    return dpapiVaultHelpers.normalizePgPasswordValue(rawValue, options);
  }
  const allowPasswordless = Boolean(options?.allowPasswordless);
  if (rawValue === undefined || rawValue === null) {
    if (allowPasswordless) {
      return { valid: true, code: 'PG_PASSWORDLESS_ALLOWED', value: '', passwordless: true };
    }
    return {
      valid: false,
      code: 'PG_PASSWORD_MISSING',
      message: 'كلمة مرور PostgreSQL غير موجودة في إعدادات التشغيل (PGPASSWORD / DB_PASSWORD).',
      value: undefined,
    };
  }
  if (typeof rawValue !== 'string') {
    return {
      valid: false,
      code: 'PG_PASSWORD_INVALID_TYPE',
      message: 'صيغة كلمة مرور PostgreSQL غير صالحة (يجب أن تكون نصًا صحيحًا String لتجاوز مصادقة SCRAM).',
      value: undefined,
    };
  }
  let candidate = rawValue.replace(/[\r\n]+$/g, '');
  if (
    candidate.length >= 2 &&
    ((candidate.startsWith('"') && candidate.endsWith('"')) ||
      (candidate.startsWith("'") && candidate.endsWith("'")))
  ) {
    candidate = candidate.slice(1, -1);
  }
  if (candidate.length === 0 || candidate.trim().length === 0) {
    if (allowPasswordless) {
      return { valid: true, code: 'PG_PASSWORDLESS_ALLOWED', value: '', passwordless: true };
    }
    return {
      valid: false,
      code: candidate.length === 0 ? 'PG_PASSWORD_MISSING' : 'PG_PASSWORD_EMPTY',
      message: 'كلمة مرور PostgreSQL فارغة. لا يمكن إتمام مصادقة SCRAM-SHA-256 بدون كلمة مرور صالحة.',
      value: undefined,
    };
  }
  return { valid: true, code: 'OK', value: candidate, passwordless: false };
}

function unquoteSimpleEnv(raw) {
  if (typeof raw !== 'string') return '';
  let val = raw.replace(/[\r\n]+$/g, '').trim();
  if (
    val.length >= 2 &&
    ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
  ) {
    val = val.slice(1, -1);
  }
  return val.trim();
}

function resolveEnvPgPassword(allowPasswordless = false) {
  const hasPgPass = process.env.PGPASSWORD !== undefined;
  const hasDbPass = process.env.DB_PASSWORD !== undefined;

  if (hasPgPass && typeof process.env.PGPASSWORD !== 'string') {
    return normalizePgPassword(process.env.PGPASSWORD, { allowPasswordless });
  }
  const pgPassCheck = hasPgPass ? normalizePgPassword(process.env.PGPASSWORD, { allowPasswordless: false }) : null;
  if (pgPassCheck && pgPassCheck.valid) {
    return pgPassCheck;
  }

  if (hasDbPass) {
    if (typeof process.env.DB_PASSWORD !== 'string') {
      return normalizePgPassword(process.env.DB_PASSWORD, { allowPasswordless });
    }
    const dbPassCheck = normalizePgPassword(process.env.DB_PASSWORD, { allowPasswordless: false });
    if (dbPassCheck.valid) {
      return dbPassCheck;
    }
    // Preserve PG_PASSWORD_EMPTY when whitespace-only was supplied without valid fallback
    if (pgPassCheck && pgPassCheck.code === 'PG_PASSWORD_EMPTY') {
      return pgPassCheck;
    }
    return normalizePgPassword(process.env.DB_PASSWORD, { allowPasswordless });
  }

  return normalizePgPassword(process.env.PGPASSWORD, { allowPasswordless });
}

function buildPoolConfigSignature(config) {
  if (!config || config.injected) return '';
  const secretMaterial = config.connectionString || config.password || '';
  const secretHash = crypto.createHash('sha256').update(String(secretMaterial)).digest('hex').slice(0, 16);
  return JSON.stringify({
    mode: config.connectionString ? 'url' : 'discrete',
    host: config.host || '',
    port: config.port || '',
    user: config.user || '',
    database: config.database || '',
    ssl: Boolean(config.ssl),
    passwordValid: Boolean(config.passwordValid),
    secretHash,
  });
}

const PG_CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '08007',
  '08P01',
  '57P01',
  '57P02',
  '57P03',
  '57P04',
  '53300',
  'DATABASE_UNAVAILABLE',
]);

const PG_CONNECTION_ERROR_PATTERNS = [
  'connection terminated',
  'terminating connection',
  'connect econnrefused',
  'connection refused',
  'timeout exceeded',
  'client has encountered a connection error',
  'cannot use a pool after calling end',
  'pool is ending',
  'remaining connection slots',
  'server closed the connection unexpectedly',
  'the database system is starting up',
  'the database system is shutting down',
  'getaddrinfo enotfound',
  'socket hang up',
  'قاعدة بيانات postgresql غير متصلة',
];

export function isPgConnectionError(err, seen = new Set()) {
  if (!err || typeof err !== 'object' || seen.has(err)) return false;
  seen.add(err);

  const code = String(err.code || '').trim().toUpperCase();
  if (code && PG_CONNECTION_ERROR_CODES.has(code)) {
    return true;
  }

  const msg = String(err.message || '').toLowerCase();
  if (msg && PG_CONNECTION_ERROR_PATTERNS.some((pat) => msg.includes(pat))) {
    return true;
  }

  if (err.cause && isPgConnectionError(err.cause, seen)) {
    return true;
  }

  if (Array.isArray(err.errors)) {
    for (const inner of err.errors) {
      if (isPgConnectionError(inner, seen)) return true;
    }
  }

  return false;
}

export function setInjectedPool(customPool) {
  injectedPool = customPool || null;
}

export function isUsingInjectedPool() {
  return Boolean(injectedPool);
}

export function resolveDefaultPgBackupsDir() {
  if (process.env.TEJARTY_PG_BACKUPS_DIR || process.env.AWLAD_PG_BACKUPS_DIR) {
    return path.resolve(process.env.TEJARTY_PG_BACKUPS_DIR || process.env.AWLAD_PG_BACKUPS_DIR);
  }
  if (process.env.TEJARTY_DATA_DIR || process.env.AWLAD_DATA_DIR) {
    return path.join(path.resolve(process.env.TEJARTY_DATA_DIR || process.env.AWLAD_DATA_DIR), 'pg-backups');
  }
  return path.join(__dirname, '..', 'data', 'pg-backups');
}

export function getPostgresConfig() {
  if (injectedPool) {
    return { injected: true, passwordValid: true };
  }

  const allowPasswordless = String(process.env.PG_ALLOW_PASSWORDLESS || '').trim().toLowerCase() === 'true';
  const ssl = process.env.PG_SSL === 'true' ? { rejectUnauthorized: false } : false;
  const rawConnStr = process.env.DATABASE_URL ?? process.env.PG_CONNECTION_STRING;

  if (rawConnStr !== undefined && rawConnStr !== null && String(rawConnStr).trim() !== '') {
    if (typeof rawConnStr !== 'string') {
      return {
        ssl,
        passwordValid: false,
        passwordErrorCode: 'DATABASE_URL_INVALID',
        passwordErrorMessage: 'صيغة متغير DATABASE_URL غير صالحة (يجب أن يكون نصًا).',
      };
    }
    const connectionString = unquoteSimpleEnv(rawConnStr);
    try {
      const parsedUrl = new URL(connectionString);
      let urlPassword = '';
      try {
        urlPassword = parsedUrl.password ? decodeURIComponent(parsedUrl.password) : '';
      } catch {
        urlPassword = parsedUrl.password || '';
      }
      const envPass = resolveEnvPgPassword(allowPasswordless);
      const urlPassCheck = normalizePgPassword(urlPassword || undefined, { allowPasswordless: false });

      if (!urlPassCheck.valid && !(envPass.valid && !envPass.passwordless) && !allowPasswordless) {
        return {
          host: parsedUrl.hostname || '127.0.0.1',
          port: parsedUrl.port ? Number(parsedUrl.port) : 5432,
          user: parsedUrl.username ? decodeURIComponent(parsedUrl.username) : 'postgres',
          database: parsedUrl.pathname ? parsedUrl.pathname.replace(/^\/+/, '') : 'tejarty_store',
          ssl,
          application_name: process.env.PGAPPNAME || 'TEJARTY STORE',
          max: 20,
          idleTimeoutMillis: 30000,
          connectionTimeoutMillis: 5000,
          passwordValid: false,
          passwordErrorCode: 'DATABASE_URL_MISSING_PASSWORD',
          passwordErrorMessage:
            'رابط اتصال DATABASE_URL لا يحتوي على كلمة مرور صالحة لإتمام مصادقة SCRAM-SHA-256.',
        };
      }

      if (!urlPassCheck.valid && envPass.valid && !envPass.passwordless) {
        parsedUrl.password = encodeURIComponent(envPass.value);
      }

      return {
        connectionString: parsedUrl.toString(),
        host: parsedUrl.hostname || undefined,
        port: parsedUrl.port ? Number(parsedUrl.port) : 5432,
        user: parsedUrl.username ? decodeURIComponent(parsedUrl.username) : undefined,
        database: parsedUrl.pathname ? parsedUrl.pathname.replace(/^\/+/, '') : undefined,
        ssl,
        application_name: process.env.PGAPPNAME || 'TEJARTY STORE',
        max: 20,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000,
        passwordValid: true,
        passwordless: allowPasswordless && !urlPassCheck.valid && !(envPass.valid && !envPass.passwordless),
      };
    } catch {
      return {
        ssl,
        passwordValid: false,
        passwordErrorCode: 'DATABASE_URL_INVALID',
        passwordErrorMessage: 'صيغة رابط الاتصال DATABASE_URL غير صالحة ولا يمكن تحليلها.',
      };
    }
  }

  const normalizeIdent = (rawVal, fallback) => {
    const cleaned = unquoteSimpleEnv(String(rawVal ?? ''));
    return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned) ? cleaned : fallback;
  };

  const host = unquoteSimpleEnv(String(process.env.PGHOST ?? process.env.DB_HOST ?? ''));
  if (host) {
    const rawPort = Number(unquoteSimpleEnv(String(process.env.PGPORT ?? process.env.DB_PORT ?? '5432')));
    const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 5432;
    const user = normalizeIdent(process.env.PGUSER ?? process.env.DB_USER, 'tejarty_store_app');
    const database = normalizeIdent(process.env.PGDATABASE ?? process.env.DB_NAME, 'tejarty_store');
    const passCheck = resolveEnvPgPassword(allowPasswordless);

    const cfg = {
      host,
      port,
      user,
      database,
      ssl,
      application_name: process.env.PGAPPNAME || 'TEJARTY STORE',
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      passwordValid: passCheck.valid,
      passwordless: Boolean(passCheck.passwordless),
    };

    if (passCheck.valid && !passCheck.passwordless) {
      cfg.password = passCheck.value;
    } else if (!passCheck.valid) {
      cfg.passwordErrorCode = passCheck.code;
      cfg.passwordErrorMessage = passCheck.message;
    }
    return cfg;
  }

  return null;
}

function resetStalePoolReference(targetPool = null) {
  if (!pool) return;
  if (targetPool && pool !== targetPool) return;
  const stale = pool;
  pool = null;
  poolConfigSignature = '';
  stale.end().catch(() => {});
}

function resolveConfiguredPgSchema() {
  const raw = unquoteSimpleEnv(String(process.env.PGSCHEMA ?? process.env.PG_SCHEMA ?? 'public'));
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(raw) ? raw : 'public';
}

export function getPool() {
  if (injectedPool) return injectedPool;
  const config = getPostgresConfig();
  if (!config || config.passwordValid === false) {
    if (pool) {
      resetStalePoolReference();
    }
    return null;
  }

  const nextSignature = buildPoolConfigSignature(config);
  if (pool && poolConfigSignature === nextSignature) {
    return pool;
  }

  if (pool) {
    resetStalePoolReference();
  }

  const poolOpts = {
    max: config.max || 20,
    idleTimeoutMillis: config.idleTimeoutMillis || 30000,
    connectionTimeoutMillis: config.connectionTimeoutMillis || 5000,
    ssl: config.ssl ?? false,
  };
  if (config.connectionString) {
    poolOpts.connectionString = config.connectionString;
  } else {
    poolOpts.host = config.host;
    poolOpts.port = config.port;
    poolOpts.user = config.user;
    poolOpts.database = config.database;
    if (typeof config.password === 'string' && config.password.length > 0) {
      poolOpts.password = config.password;
    }
  }

  try {
    const createdPool = new Pool(poolOpts);
    const activeSchema = resolveConfiguredPgSchema();
    if (typeof createdPool.on === 'function') {
      createdPool.on('connect', (client) => {
        if (client && typeof client.query === 'function') {
          client.query(`SET search_path TO "${activeSchema}"`).catch(() => {});
        }
      });
      createdPool.on('error', (err) => {
        notifyPgConnectionFailure(err?.code || 'pool_error');
        console.error('[PostgreSQL Pool Error]:', sanitizePgErrorMessage(err?.message));
        if (isPgConnectionError(err)) {
          resetStalePoolReference(createdPool);
        }
      });
    }
    pool = createdPool;
    poolConfigSignature = nextSignature;
    return pool;
  } catch (error) {
    poolConfigSignature = '';
    notifyPgConnectionFailure(error?.code || 'pool_init_error');
    console.error('[PostgreSQL Init Error]:', sanitizePgErrorMessage(error?.message));
    return null;
  }
}

function resolveCredentialFailureDiagnostics(config) {
  let diagCode = config?.passwordErrorCode || 'PG_PASSWORD_MISSING';
  let diagMessage =
    config?.passwordErrorMessage ||
    'تعذر مصادقة الاتصال بـ PostgreSQL: كلمة مرور الاتصال مفقودة أو ليست نصًا صالحًا.';

  const pgCredDiagRaw = process.env.TEJARTY_PG_CREDENTIAL_DIAGNOSTIC || process.env.AWLAD_PG_CREDENTIAL_DIAGNOSTIC;
  if (pgCredDiagRaw) {
    try {
      const parsed = JSON.parse(pgCredDiagRaw);
      if (parsed?.code && parsed?.message) {
        diagCode = parsed.code;
        diagMessage = parsed.message;
      }
    } catch {
      // ignore malformed env diagnostic note
    }
  }

  if (dpapiVaultHelpers && typeof dpapiVaultHelpers.inspectRuntimeCredentialState === 'function') {
    try {
      const inspected = dpapiVaultHelpers.inspectRuntimeCredentialState({ env: process.env });
      if (inspected && inspected.diagnosticCode && inspected.diagnosticCode !== 'OK') {
        if (
          inspected.diagnosticCode === 'DPAPI_VAULT_ACL_RESTRICTED' ||
          inspected.diagnosticCode === 'DPAPI_VAULT_UNREADABLE' ||
          diagCode === 'PG_PASSWORD_MISSING'
        ) {
          diagCode = inspected.diagnosticCode;
          diagMessage = inspected.diagnosticMessage || diagMessage;
        }
      }
    } catch {
      // ignore fs inspection failures
    }
  }

  return { code: diagCode, message: diagMessage };
}

export async function checkPostgresHealth() {
  const config = getPostgresConfig();
  if (!config) {
    return {
      configured: false,
      status: 'not_configured',
      message: isStrictPostgresMode()
        ? 'لم يتم ضبط إعدادات PostgreSQL المطلوبة لتشغيل وضع الإنتاج الصارم.'
        : 'لم يتم ضبط إعدادات PostgreSQL بعد. يعمل الخادم بقاعدة السجلات التسلسلية المؤمنة.',
    };
  }

  if (config.passwordValid === false) {
    const diag = resolveCredentialFailureDiagnostics(config);
    return {
      configured: true,
      status: 'connection_failed',
      code: diag.code,
      latencyMs: 0,
      error: diag.message,
      message: diag.message,
    };
  }

  const currentPool = getPool();
  if (!currentPool) {
    return {
      configured: true,
      status: 'pool_failed',
      message: 'تعذر إنشاء حوض اتصال PostgreSQL.',
    };
  }

  const start = Date.now();
  try {
    const client = await currentPool.connect();
    try {
      const res = await client.query('SELECT NOW() AS server_time');
      let dbName = 'tejarty_store';
      let pgVersion = 'PostgreSQL';
      try {
        const metaRes = await client.query('SELECT current_database() AS db_name, version() AS pg_version');
        dbName = metaRes.rows[0]?.db_name || dbName;
        pgVersion = metaRes.rows[0]?.pg_version || pgVersion;
      } catch {
        // Lightweight PG-compatible engines (e.g., pg-mem) may omit current_database()/version()
      }
      const latency = Date.now() - start;
      return {
        configured: true,
        status: 'online',
        databaseName: dbName,
        timestamp: res.rows[0]?.server_time,
        version: pgVersion,
        latencyMs: latency,
        message: `متصل بقاعدة بيانات ${dbName} بنجاح (${latency}ms)`,
      };
    } finally {
      client.release();
    }
  } catch (err) {
    if (!injectedPool && isPgConnectionError(err)) {
      resetStalePoolReference(currentPool);
      notifyPgConnectionFailure(err?.code || 'health_check_error');
    }
    const rawSafe = sanitizePgErrorMessage(err?.message);
    const isScramTypeErr = /client password must be a string|scram-server-first-message/i.test(rawSafe);
    const isAuthFail = String(err?.code || '') === '28P01' || /password authentication failed/i.test(rawSafe);
    let finalMsg = `فشل الاتصال بـ PostgreSQL: ${rawSafe}`;
    let errCode = err?.code || 'CONNECTION_FAILED';

    if (isScramTypeErr) {
      const diag = resolveCredentialFailureDiagnostics(config);
      errCode = diag.code || 'PG_PASSWORD_MISSING';
      finalMsg = diag.message;
    } else if (isAuthFail) {
      errCode = '28P01';
      finalMsg = `فشل مصادقة PostgreSQL (SCRAM / كلمة المرور غير متطابقة للمستخدم ${config.user || 'المحدد'}). يرجى إعادة مزامنة بيانات الاتصال عبر Smart Setup.`;
    }

    return {
      configured: true,
      status: 'connection_failed',
      code: errCode,
      latencyMs: Date.now() - start,
      error: isScramTypeErr || isAuthFail ? finalMsg : rawSafe,
      message: finalMsg,
    };
  }
}

export async function withTransaction(callback, customPool = null) {
  let activePool = customPool || getPool();
  if (!activePool) {
    const err = new Error('قاعدة بيانات PostgreSQL غير متصلة.');
    err.code = 'DATABASE_UNAVAILABLE';
    throw err;
  }

  let client;
  const canRetryConnect = !customPool && !injectedPool;
  try {
    client = await activePool.connect();
    await client.query('BEGIN');
  } catch (error) {
    if (client) {
      try {
        client.release();
      } catch {
        // ignore release error on dead socket
      }
      client = null;
    }
    if (canRetryConnect && isPgConnectionError(error)) {
      resetStalePoolReference(activePool);
      activePool = getPool();
      if (activePool) {
        try {
          client = await activePool.connect();
          await client.query('BEGIN');
        } catch (retryErr) {
          if (client) {
            try {
              client.release();
            } catch {
              // ignore release error
            }
            client = null;
          }
          if (isPgConnectionError(retryErr)) {
            notifyPgConnectionFailure(retryErr?.code || 'connect_error');
          }
          throw retryErr;
        }
      } else {
        notifyPgConnectionFailure(error?.code || 'connect_error');
        throw error;
      }
    } else {
      if (isPgConnectionError(error)) {
        notifyPgConnectionFailure(error?.code || 'connect_error');
      }
      throw error;
    }
  }

  try {
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    if (isPgConnectionError(error)) {
      notifyPgConnectionFailure(error?.code || 'transaction_error');
      if (!customPool && !injectedPool) {
        resetStalePoolReference(activePool);
      }
    }
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      console.error('[postgres] ROLLBACK failed after transaction error:', {
        rollbackCode: rollbackErr?.code || rollbackErr?.name || 'ROLLBACK_ERROR',
        rollbackMessage: sanitizePgErrorMessage(rollbackErr?.message) || 'Unknown rollback failure',
        originalCode: error?.code || error?.name || 'TX_ERROR',
        originalMessage: sanitizePgErrorMessage(error?.message) || 'Unknown transaction failure',
      });
    }
    throw error;
  } finally {
    client.release();
  }
}

// Schema table/column specifications live in ./postgresSchemaSpec.js and are re-exported above.

function splitTopLevelSqlStatementsWithSpans(sqlText) {
  const statements = [];
  let start = 0;
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag = null;

  while (i < sqlText.length) {
    const ch = sqlText[i];
    const next = sqlText[i + 1] || '';

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      i += 1;
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    if (dollarTag !== null) {
      if (sqlText.startsWith(dollarTag, i)) {
        i += dollarTag.length;
        dollarTag = null;
        continue;
      }
      i += 1;
      continue;
    }

    if (inSingle) {
      if (ch === "'" && next === "'") {
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i += 1;
      continue;
    }

    if (inDouble) {
      if (ch === '"' && next === '"') {
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i += 1;
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 2;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 2;
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      i += 1;
      continue;
    }

    if (ch === '$') {
      const rest = sqlText.slice(i);
      const tagMatch = rest.match(/^(\$[a-zA-Z0-9_]*\$)/);
      if (tagMatch) {
        dollarTag = tagMatch[1];
        i += dollarTag.length;
        continue;
      }
    }

    if (ch === ';') {
      const raw = sqlText.slice(start, i);
      const trimmed = raw.trim();
      if (trimmed) {
        statements.push({ sql: trimmed, start, end: i + 1 });
      }
      start = i + 1;
      i += 1;
      continue;
    }

    i += 1;
  }

  const tail = sqlText.slice(start).trim();
  if (tail) {
    statements.push({ sql: tail, start, end: sqlText.length });
  }
  return statements;
}

function splitTopLevelSqlStatements(sqlText) {
  return splitTopLevelSqlStatementsWithSpans(sqlText).map((item) => item.sql);
}

function extractPgErrorDiagnostics(err, stmt = '', fallbackStep = '') {
  const msg = String(err?.message || '');
  const rawStmt = String(stmt || '');
  const isMultiStatement = splitTopLevelSqlStatements(rawStmt).length > 1;
  const cleanStmt = isMultiStatement ? '' : rawStmt.replace(/\s+/g, ' ').trim();
  let failedTable = err?.table ? String(err.table).trim() : null;
  const rawErrColumn = typeof err?.column === 'string' ? err.column.trim() : '';
  let failedColumn = rawErrColumn && !/^\d+$/.test(rawErrColumn) ? rawErrColumn : null;
  const failedConstraint = err?.constraint ? String(err.constraint).trim() : null;

  if (!failedColumn) {
    const colMsgMatch =
      msg.match(/column\s+"([^"]+)"/i) ||
      msg.match(/column\s+([a-zA-Z_][a-zA-Z0-9_]*)\s+does not exist/i);
    if (colMsgMatch) failedColumn = colMsgMatch[1];
  }
  if (!failedTable) {
    const tblMsgMatch =
      msg.match(/of relation\s+"([^"]+)"/i) ||
      msg.match(/relation\s+"([^"]+)"/i) ||
      msg.match(/on table\s+"([^"]+)"/i);
    if (tblMsgMatch) failedTable = tblMsgMatch[1];
  }
  if (!failedTable && cleanStmt) {
    const stmtTblMatch =
      cleanStmt.match(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?[a-zA-Z0-9_"]+\s+ON\s+"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i) ||
      cleanStmt.match(/ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i) ||
      cleanStmt.match(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i) ||
      cleanStmt.match(/UPDATE\s+"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i);
    if (stmtTblMatch) failedTable = stmtTblMatch[1];
  }
  if (!failedColumn && cleanStmt) {
    const stmtColMatch =
      cleanStmt.match(/ALTER\s+TABLE\s+[^\s]+\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i) ||
      cleanStmt.match(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+[^\(]+\(\s*"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i) ||
      cleanStmt.match(/FOREIGN\s+KEY\s*\(\s*"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i);
    if (stmtColMatch) failedColumn = stmtColMatch[1];
  }

  return {
    migrationStep: err?.migrationStep || fallbackStep || null,
    failedTable,
    failedColumn,
    failedConstraint,
    failedStatement: cleanStmt ? cleanStmt.slice(0, 260) : null,
  };
}

function attachPgErrorDiagnostics(err, stmt = '', fallbackStep = '') {
  if (!err || typeof err !== 'object') return err;
  const diag = extractPgErrorDiagnostics(err, stmt, fallbackStep);
  if (!err.migrationStep && diag.migrationStep) err.migrationStep = diag.migrationStep;
  if (!err.failedTable && diag.failedTable) err.failedTable = diag.failedTable;
  if (!err.failedColumn && diag.failedColumn) err.failedColumn = diag.failedColumn;
  if (!err.failedConstraint && diag.failedConstraint) err.failedConstraint = diag.failedConstraint;
  if (!err.failedStatement && diag.failedStatement) err.failedStatement = diag.failedStatement;
  return err;
}

// Legacy splitTopLevelSqlStatements helper replaced by splitTopLevelSqlStatementsWithSpans above

async function resolveActiveSchema(queryable) {
  try {
    const res = await queryable.query('SELECT current_schema() AS schema_name');
    const name = String(res?.rows?.[0]?.schema_name || '').trim();
    if (name) return name;
  } catch {
    // Lightweight PG engines may omit current_schema()
  }
  return 'public';
}

async function listSchemaTables(queryable, activeSchema) {
  const res = await queryable.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
    [activeSchema]
  );
  return new Set((res.rows || []).map((r) => r.table_name));
}

function isIdempotentDdlError(err, stmt = '') {
  const code = String(err?.code || '');
  if (['42701', '42P07', '42710'].includes(code)) return true;
  if (code === '42704' && /DROP\s+CONSTRAINT\s+IF\s+EXISTS/i.test(stmt)) return true;
  const msg = String(err?.message || '');
  if (!code && /already exists/i.test(msg) && /IF\s+NOT\s+EXISTS/i.test(stmt)) return true;
  // pg-mem throws NotSupported AST coverage errors when re-running IF NOT EXISTS DDL on existing objects
  if (!code && /pg-mem/i.test(msg) && /IF\s+NOT\s+EXISTS/i.test(stmt)) return true;
  return false;
}

async function ensureSchemaMigrationsTable(currentPool) {
  try {
    await currentPool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id VARCHAR(64) PRIMARY KEY,
        migration_name TEXT UNIQUE NOT NULL,
        version VARCHAR(32) NOT NULL DEFAULT '3.0.0',
        checksum VARCHAR(64) NOT NULL DEFAULT '',
        status VARCHAR(24) NOT NULL DEFAULT 'running',
        error_message TEXT NOT NULL DEFAULT '',
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        completed_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
  } catch (err) {
    if (!isIdempotentDdlError(err, 'CREATE TABLE IF NOT EXISTS schema_migrations')) {
      throw err;
    }
  }
}

async function getAppliedMigrationMap(currentPool) {
  try {
    const res = await currentPool.query(
      `SELECT migration_name, checksum, status FROM schema_migrations`
    );
    const map = new Map();
    for (const r of res.rows || []) {
      map.set(r.migration_name, {
        checksum: String(r.checksum || ''),
        status: String(r.status || ''),
      });
    }
    return map;
  } catch {
    return new Map();
  }
}

async function recordMigrationState(currentPool, { stepName, version = '3.0.0', checksum = '', status, errorMessage = '' }) {
  const safeError = sanitizePgErrorMessage(errorMessage);
  const existing = await currentPool.query(
    `SELECT id FROM schema_migrations WHERE migration_name = $1 LIMIT 1`,
    [stepName]
  );
  if (existing.rows && existing.rows.length > 0) {
    if (status === 'applied') {
      await currentPool.query(
        `UPDATE schema_migrations
         SET version = $1, checksum = $2, status = $3, error_message = '', completed_at = NOW(), updated_at = NOW()
         WHERE migration_name = $4`,
        [version, checksum, status, stepName]
      );
    } else if (status === 'running') {
      await currentPool.query(
        `UPDATE schema_migrations
         SET version = $1, checksum = $2, status = 'running', error_message = '', started_at = NOW(), updated_at = NOW()
         WHERE migration_name = $3`,
        [version, checksum, stepName]
      );
    } else {
      await currentPool.query(
        `UPDATE schema_migrations
         SET version = $1, checksum = $2, status = $3, error_message = $4, updated_at = NOW()
         WHERE migration_name = $5`,
        [version, checksum, status, safeError, stepName]
      );
    }
  } else {
    const id = `MIG_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    await currentPool.query(
      `INSERT INTO schema_migrations (id, migration_name, version, checksum, status, error_message, started_at, completed_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW(), ${status === 'applied' ? 'NOW()' : 'NULL'}, NOW())`,
      [id, stepName, version, checksum, status, safeError]
    );
  }
}

export async function initializeSchema(customPool = null, options = {}) {
  const currentPool = customPool || getPool();
  if (!currentPool) return { success: false, error: 'قاعدة بيانات PostgreSQL غير مهيأة', failedMigrationStep: 'pool_init' };

  const schemaPath = path.join(__dirname, 'schema.sql');
  if (!fs.existsSync(schemaPath)) {
    return { success: false, error: 'ملف schema.sql غير موجود', failedMigrationStep: 'read_schema_sql' };
  }

  const sql = fs.readFileSync(schemaPath, 'utf8');
  const schemaChecksum = crypto.createHash('sha256').update(sql).digest('hex').slice(0, 16);
  const beforeStepHook = typeof options?.beforeStep === 'function' ? options.beforeStep : null;
  const migrationSteps = [];

  try {
    const activeSchema = await resolveActiveSchema(currentPool);

    const shouldRunPreMigrationBackup =
      options?.preMigrationBackup !== false &&
      (Boolean(options?.backupsDir) ||
        typeof options?.backupRunner === 'function' ||
        options?.requireBackupOnExistingData === true ||
        Boolean(process.env.TEJARTY_PG_BACKUPS_DIR || process.env.AWLAD_PG_BACKUPS_DIR) ||
        (!customPool && !injectedPool && isStrictPostgresMode()));

    if (shouldRunPreMigrationBackup) {
      const backupsDir = options?.backupsDir || resolveDefaultPgBackupsDir();
      try {
        const backupRes =
          typeof options?.backupRunner === 'function'
            ? await options.backupRunner({
                pool: currentPool,
                backupsDir,
                schema: activeSchema,
                reason: options?.backupReason || 'pre_migration',
              })
            : await autoBackupBeforeMigration({
                pool: currentPool,
                backupsDir,
                pgConfig: getPostgresConfig(),
                reason: options?.backupReason || 'pre_migration',
                schema: activeSchema,
                requireBackupsDir: true,
              });
        if (!backupRes?.ok) {
          throw new Error(backupRes?.error || 'فشل إنشاء أو التحقق من النسخة الاحتياطية قبل الترحيل.');
        }
      } catch (backupErr) {
        const err = new Error(
          `تم إيقاف الترحيل لحماية البيانات — فشل النسخ الاحتياطي قبل الترحيل: ${backupErr?.message || backupErr}`
        );
        err.code = 'DB_PRE_MIGRATION_BACKUP_FAILED';
        err.migrationStep = 'pre_migration_backup';
        throw err;
      }
    }

    await ensureSchemaMigrationsTable(currentPool);
    const appliedMap = await getAppliedMigrationMap(currentPool);

    const runTrackedMigrationStep = async (stepName, checksum, fn) => {
      await recordMigrationState(currentPool, { stepName, checksum, status: 'running' });
      try {
        if (beforeStepHook) {
          await beforeStepHook(stepName, currentPool);
        }
        const detail = await fn();
        await recordMigrationState(currentPool, { stepName, checksum, status: 'applied' });
        migrationSteps.push({ step: stepName, status: 'applied', detail: detail || 'ok' });
        return detail;
      } catch (stepErr) {
        if (stepErr && typeof stepErr === 'object' && !stepErr.migrationStep) {
          stepErr.migrationStep = stepName;
        }
        try {
          await recordMigrationState(currentPool, {
            stepName,
            checksum,
            status: 'failed',
            errorMessage: stepErr?.message || String(stepErr),
          });
        } catch {
          // Never mask original DB/permission failure if schema_migrations write itself fails
        }
        throw stepErr;
      }
    };

    const execSchemaSqlFragment = async (sqlFragment, stepName = '01_base_schema_sql') => {
      const stmts = splitTopLevelSqlStatements(sqlFragment);
      for (const stmt of stmts) {
        const trimmedNoComments = stmt.replace(/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/g, '').trim();
        if (!trimmedNoComments) {
          continue;
        }
        if (/^DO\s+\$[a-zA-Z0-9_]*\$/i.test(trimmedNoComments)) {
          try {
            await currentPool.query(stmt);
          } catch (doErr) {
            const doMsg = String(doErr?.message || '');
            if (!doErr?.code && /plpgsql|Unkonwn language|Unknown language/i.test(doMsg)) {
              continue;
            }
            if (isIdempotentDdlError(doErr, stmt)) {
              continue;
            }
            throw attachPgErrorDiagnostics(doErr, stmt, stepName);
          }
          continue;
        }
        try {
          await currentPool.query(stmt);
        } catch (stmtErr) {
          if (!isIdempotentDdlError(stmtErr, stmt)) {
            throw attachPgErrorDiagnostics(stmtErr, stmt, stepName);
          }
        }
      }
    };

    await runTrackedMigrationStep('01_base_schema_sql', schemaChecksum, async () => {
      const initialTableSet = await listSchemaTables(currentPool, activeSchema);
      const missingBaseTables = BASE_SCHEMA_TABLES.filter((t) => !initialTableSet.has(t));
      const missingCoreTables = CORE_REQUIRED_TABLES.filter((t) => !initialTableSet.has(t));
      const baseMarker = appliedMap.get('01_base_schema_sql');
      let hasBrandColumns = false;
      if (
        missingCoreTables.length === 0 &&
        initialTableSet.has('products') &&
        initialTableSet.has('marketing_brands') &&
        initialTableSet.has('marketing_section_brands')
      ) {
        try {
          const brandColRes = await currentPool.query(
            `SELECT table_name, column_name
             FROM information_schema.columns
             WHERE table_schema = $1
               AND ((table_name = 'products' AND column_name = 'brand_id')
                 OR (table_name = 'marketing_section_brands' AND column_name = 'brand_id')
                 OR (table_name = 'marketing_brands' AND column_name = 'normalized_name'))`,
            [activeSchema]
          );
          const foundKeys = new Set((brandColRes.rows || []).map((r) => `${r.table_name}.${r.column_name}`));
          hasBrandColumns =
            foundKeys.has('products.brand_id') &&
            foundKeys.has('marketing_section_brands.brand_id') &&
            foundKeys.has('marketing_brands.normalized_name');
        } catch {
          hasBrandColumns = false;
        }
      }
      const alreadyAppliedCleanly =
        missingBaseTables.length === 0 &&
        missingCoreTables.length === 0 &&
        hasBrandColumns &&
        baseMarker &&
        baseMarker.status === 'applied' &&
        baseMarker.checksum === schemaChecksum;
      if (!alreadyAppliedCleanly) {
        await execSchemaSqlFragment(sql, '01_base_schema_sql');
        return missingBaseTables.length > 0
          ? `repaired_missing_tables:${missingBaseTables.join(',')}`
          : 'applied_full_schema_sql';
      }
      return 'verified_existing_base_schema';
    });

    // Non-destructive column and v4 table upgrades for pre-existing PostgreSQL databases
    const alterStatements = [
      "CREATE SEQUENCE IF NOT EXISTS seq_owner_tx_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_stock_count_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_stock_transfer_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_cash_op_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_customer_order_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_order_advance_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_quote_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_custody_op_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_purchase_return_req_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_sales_return_req_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_custody_return_req_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_fin_tx_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_transfer_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_item_transfer_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_stock_availability_req_no",
      "ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS extra_settings JSONB NOT NULL DEFAULT '{}'::jsonb",
      "ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS branch_number VARCHAR(64)",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS password_algo VARCHAR(24) NOT NULL DEFAULT 'bcrypt'",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS address TEXT DEFAULT ''",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT ''",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login TIMESTAMPTZ",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS shortcuts JSONB NOT NULL DEFAULT '[]'::jsonb",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE employees ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS user_id VARCHAR(64)",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS secondary_phone VARCHAR(32)",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS address TEXT",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS geo_coordinates TEXT",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS photo TEXT",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS shop_photo TEXT",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS description TEXT",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS category_id VARCHAR(64)",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id VARCHAR(64)",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS reorder_level NUMERIC(12, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS image TEXT",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS import_batch_id VARCHAR(64)",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS imported_from_file BOOLEAN NOT NULL DEFAULT FALSE",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS source_file_name TEXT",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1",
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS applied_advance_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_customer_order_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS returned_quantity_by_item JSONB NOT NULL DEFAULT '{}'::jsonb",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS origin_device_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sync_status VARCHAR(24) NOT NULL DEFAULT 'synced'",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE invoice_return_items ADD COLUMN IF NOT EXISTS unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS user_id VARCHAR(64)",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS vehicle_number VARCHAR(64)",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS current_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS commission_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS notes TEXT",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS assigned_rep_id VARCHAR(64)",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS allowed_rep_ids JSONB NOT NULL DEFAULT '[]'::jsonb",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS received_by VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_method VARCHAR(32) NOT NULL DEFAULT 'cash'",
      "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS payment_method VARCHAR(32) NOT NULL DEFAULT 'cash'",
      "ALTER TABLE invoices ALTER COLUMN payment_method TYPE VARCHAR(32)",
      "ALTER TABLE invoice_payments ALTER COLUMN payment_method TYPE VARCHAR(32)",
      "ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS device_id VARCHAR(64)",
      "ALTER TABLE pairing_tokens ADD COLUMN IF NOT EXISTS server_base_url TEXT DEFAULT ''",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS requester_type VARCHAR(24) NOT NULL DEFAULT 'customer'",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS submitted_by_name TEXT DEFAULT ''",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS representative_id VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS representative_name TEXT DEFAULT ''",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS total_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS advance_paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS remaining_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS delivery_rep_id VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS delivery_rep_name TEXT DEFAULT ''",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS delivery_notes TEXT DEFAULT ''",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS delivery_proof TEXT",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS collected_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS source_platform VARCHAR(24) NOT NULL DEFAULT 'web'",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS origin_device_id VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS sync_status VARCHAR(24) NOT NULL DEFAULT 'synced'",
      "ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS product_image TEXT",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS review_status VARCHAR(24) NOT NULL DEFAULT 'not_required'",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS reviewed_by VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS review_notes TEXT DEFAULT ''",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS edited_by VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS edit_history JSONB NOT NULL DEFAULT '[]'::jsonb",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cancelled_by VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cancel_reason TEXT DEFAULT ''",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS print_count INT NOT NULL DEFAULT 0",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS last_printed_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS last_printed_by TEXT",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS balance_before NUMERIC(12, 3)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS transfer_mode VARCHAR(32) NOT NULL DEFAULT 'transfer'",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS dispatched_by TEXT",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS governorate TEXT DEFAULT ''",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS phones JSONB NOT NULL DEFAULT '[]'::jsonb",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS dispatch_status VARCHAR(24) NOT NULL DEFAULT 'draft'",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sent_by TEXT",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sent_by_user_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS recipient_user_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS recipient_name TEXT",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS received_by TEXT",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS received_by_user_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS rejected_by TEXT",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS rejected_by_user_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS rejection_reason TEXT DEFAULT ''",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS dispatch_history JSONB NOT NULL DEFAULT '[]'::jsonb",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(32)",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS phone VARCHAR(32)",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT ''",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT ''",
      "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT ''",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS reviewed_by VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS reviewed_by_user_id VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS invoice_id VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS invoice_number VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE order_status_history ADD COLUMN IF NOT EXISTS changed_by_user_id VARCHAR(64)",
      "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS applied_invoice_id VARCHAR(64)",
      "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)",
      "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS origin_device_id VARCHAR(64)",
      "ALTER TABLE customer_item_orders DROP CONSTRAINT IF EXISTS customer_item_orders_status_check",
      "ALTER TABLE customer_item_orders ADD CONSTRAINT customer_item_orders_status_check CHECK (status IN ('pending', 'under_review', 'approved', 'rejected', 'preparing', 'rep_assigned', 'out_for_delivery', 'delivered', 'needs_review', 'invoiced', 'collected', 'closed', 'cancelled'))",
      "ALTER TABLE order_advance_payments DROP CONSTRAINT IF EXISTS order_advance_payments_status_check",
      "ALTER TABLE order_advance_payments ADD CONSTRAINT order_advance_payments_status_check CHECK (status IN ('active', 'applied', 'credited', 'refunded'))",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS credit_limit NUMERIC(14, 2)",
      "ALTER TABLE customers ADD COLUMN IF NOT EXISTS allow_credit BOOLEAN NOT NULL DEFAULT TRUE",
    ];
    await runTrackedMigrationStep('02_core_alter_and_sequences', 'v2', async () => {
      for (const stmt of alterStatements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] Migration ALTER statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '02_core_alter_and_sequences');
          }
        }
      }
    });

    await runTrackedMigrationStep('03_v4_to_v7_legacy_upgrades', 'v7', async () => {
      const existingSet = await listSchemaTables(currentPool, activeSchema);
      const sliceBetween = (startMarker, endMarker) => {
        const startIdx = sql.indexOf(startMarker);
        if (startIdx === -1) return '';
        const endIdx = endMarker ? sql.indexOf(endMarker, startIdx + startMarker.length) : -1;
        return endIdx !== -1 ? sql.slice(startIdx, endIdx) : sql.slice(startIdx);
      };

      const hasV4Tables = [
        'owner_accounts',
        'owner_transactions',
        'stock_counts',
        'stock_transfer_requests',
        'stock_transfer_request_items',
      ].every((t) => existingSet.has(t));
      if (!hasV4Tables) {
        const frag4 = sliceBetween('-- 34. الحسابات الشخصية', '-- 40. روابط الربط الذكي');
        if (frag4) {
          await execSchemaSqlFragment(frag4, '03_v4_to_v7_legacy_upgrades');
        }
      }

      const hasV5PairingTables = ['pairing_tokens', 'paired_devices'].every((t) => existingSet.has(t));
      if (!hasV5PairingTables) {
        const frag5 = sliceBetween('-- 40. روابط الربط الذكي', '-- 41. الدفعات المقدمة لطلبات العملاء');
        if (frag5) {
          await execSchemaSqlFragment(frag5, '03_v4_to_v7_legacy_upgrades');
        }
      }

      const hasV6SyncTables = [
        'order_advance_payments',
        'idempotency_keys',
        'sync_conflicts',
        'sync_operation_logs',
        'user_sync_states',
      ].every((t) => existingSet.has(t));
      if (!hasV6SyncTables) {
        const frag6 = sliceBetween('-- 41. الدفعات المقدمة لطلبات العملاء', '-- 44. سجل عمليات عهدة المندوب');
        if (frag6) {
          await execSchemaSqlFragment(frag6, '03_v4_to_v7_legacy_upgrades');
        }
      }

      const hasV7CustodyTable = existingSet.has('rep_custody_operations');
      if (!hasV7CustodyTable) {
        const frag7 = sliceBetween('-- 44. سجل عمليات عهدة المندوب', '-- 45. قفل التهيئة الذرية');
        if (frag7) {
          await execSchemaSqlFragment(frag7, '03_v4_to_v7_legacy_upgrades');
        }
      }
    });

    await runTrackedMigrationStep('04_v8_bootstrap_lock_and_phone_indexes', 'v8', async () => {
      const v8Statements = [
        `CREATE TABLE IF NOT EXISTS system_bootstrap_lock (
          id VARCHAR(32) PRIMARY KEY,
          admin_user_id VARCHAR(64) NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        'CREATE INDEX IF NOT EXISTS idx_invoices_date_type ON invoices(date DESC, type)',
        'CREATE INDEX IF NOT EXISTS idx_invoices_rep_date ON invoices(representative_id, date DESC)',
        'CREATE INDEX IF NOT EXISTS idx_invoices_cashbox_date ON invoices(cashbox_id, date DESC)',
        'CREATE INDEX IF NOT EXISTS idx_invoices_number ON invoices(invoice_number)',
        'CREATE INDEX IF NOT EXISTS idx_invoice_returns_party_date ON invoice_returns(party_id, date DESC)',
        'CREATE INDEX IF NOT EXISTS idx_fin_tx_cashbox_date ON financial_transactions(cashbox_id, date DESC)',
        'CREATE INDEX IF NOT EXISTS idx_stock_movements_prod_date ON stock_movements(product_id, date DESC)',
        'CREATE INDEX IF NOT EXISTS idx_rep_custody_ops_date_prod ON rep_custody_operations(date DESC, product_id)',
        'CREATE INDEX IF NOT EXISTS idx_users_role_norm_phone ON users(role, normalized_phone)',
        'CREATE INDEX IF NOT EXISTS idx_customers_norm_phone ON customers(normalized_phone)',
        'CREATE INDEX IF NOT EXISTS idx_reps_norm_phone ON representatives(normalized_phone)',
      ];
      for (const stmt of v8Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v8 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '04_v8_bootstrap_lock_and_phone_indexes');
          }
        }
      }

      // Non-destructive normalized_phone backfill for pre-existing databases
      for (const tbl of ['users', 'customers', 'representatives']) {
        const pending = await currentPool.query(
          `SELECT id, phone FROM ${tbl} WHERE (normalized_phone IS NULL OR normalized_phone = '') AND phone IS NOT NULL AND phone <> ''`
        );
        for (const row of pending.rows || []) {
          const norm = normalizePhoneDigits(row.phone);
          if (norm) {
            await currentPool.query(`UPDATE ${tbl} SET normalized_phone = $1 WHERE id = $2`, [norm, row.id]);
          }
        }
      }

      // Check legacy duplicate phone entries before creating strict partial unique index
      const dupRes = await currentPool.query(
        `SELECT role, normalized_phone, COUNT(*) AS cnt
         FROM users
         WHERE role IN ('customer', 'representative') AND normalized_phone IS NOT NULL AND normalized_phone <> ''
         GROUP BY role, normalized_phone`
      );
      const dupRows = (dupRes.rows || []).filter((r) => Number(r.cnt || 0) > 1);
      if (dupRows.length > 0) {
        console.warn(
          '[postgres] Skipped idx_users_role_norm_phone_unique due to pre-existing duplicate role+normalized_phone rows:',
          dupRows
        );
      } else {
        try {
          await currentPool.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_role_norm_phone_unique ON users(role, normalized_phone) WHERE role IN ('customer', 'representative') AND normalized_phone <> ''`
          );
        } catch (err) {
          // pg-mem does not support WHERE clauses on CREATE UNIQUE INDEX in all versions; genuine PG errors must still throw
          const msg = String(err?.message || '');
          const isInMemoryPartialIndexLimit = !err?.code && /pg-mem|partial index|not supported|where/i.test(msg);
          if (!isInMemoryPartialIndexLimit && !isIdempotentDdlError(err, 'CREATE UNIQUE INDEX IF NOT EXISTS')) {
            console.error('[postgres] Failed to create idx_users_role_norm_phone_unique:', err);
            throw err;
          }
        }
      }
    });

;
      await currentPool.query(phoneGuardSql);
      await currentPool.query('DROP TRIGGER IF EXISTS trg_tejarty_guard_user_phone ON users');
      await currentPool.query(`CREATE TRIGGER trg_tejarty_guard_user_phone
        BEFORE INSERT OR UPDATE OF phone, normalized_phone ON users
        FOR EACH ROW EXECUTE FUNCTION tejarty_guard_user_phone()`);
    });

    await runTrackedMigrationStep('05_v9_purchase_returns_and_ownership_backfill', 'v9', async () => {
      const v9Statements = [
        `CREATE TABLE IF NOT EXISTS purchase_return_requests (
          id VARCHAR(64) PRIMARY KEY,
          request_number VARCHAR(64) UNIQUE NOT NULL,
          date DATE NOT NULL,
          original_invoice_id VARCHAR(64) NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
          original_invoice_number VARCHAR(64) NOT NULL,
          supplier_id VARCHAR(64) NOT NULL,
          supplier_name TEXT NOT NULL DEFAULT '',
          warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
          warehouse_name TEXT NOT NULL DEFAULT '',
          representative_id VARCHAR(64),
          representative_name TEXT DEFAULT '',
          requested_by_user_id VARCHAR(64) NOT NULL,
          requested_by_name TEXT NOT NULL,
          grand_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          refund_type VARCHAR(16) NOT NULL DEFAULT 'credit',
          cashbox_id VARCHAR(64),
          reason TEXT NOT NULL,
          notes TEXT DEFAULT '',
          status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
          reviewed_by_user_id VARCHAR(64),
          reviewed_by_name TEXT DEFAULT '',
          reviewed_at TIMESTAMPTZ,
          rejection_reason TEXT DEFAULT '',
          approved_return_id VARCHAR(64),
          approved_return_number VARCHAR(64),
          idempotency_key VARCHAR(128) UNIQUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS purchase_return_request_items (
          id VARCHAR(64) PRIMARY KEY,
          request_id VARCHAR(64) NOT NULL REFERENCES purchase_return_requests(id) ON DELETE CASCADE,
          product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
          product_name TEXT NOT NULL,
          unit VARCHAR(32) NOT NULL,
          unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
          quantity NUMERIC(12, 3) NOT NULL CHECK (quantity > 0),
          unit_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          total NUMERIC(14, 2) NOT NULL DEFAULT 0.00
        )`,
        'CREATE INDEX IF NOT EXISTS idx_invoices_created_by_uid ON invoices(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_invoices_cust_type_status_date ON invoices(customer_id, type, status, date DESC, created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_invoice_payments_created_by_uid ON invoice_payments(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_invoice_returns_created_by_uid ON invoice_returns(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_fin_tx_created_by_uid ON financial_transactions(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_stock_movements_created_by_uid ON stock_movements(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_rep_custody_created_by_uid ON rep_custody_operations(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_order_adv_created_by_uid ON order_advance_payments(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_expenses_incomes_created_by_uid ON expenses_incomes(created_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_pr_req_status ON purchase_return_requests(status, created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_pr_req_rep ON purchase_return_requests(representative_id)',
        'CREATE INDEX IF NOT EXISTS idx_pr_req_user ON purchase_return_requests(requested_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_pr_req_inv ON purchase_return_requests(original_invoice_id)',
        'CREATE INDEX IF NOT EXISTS idx_pr_req_items_req ON purchase_return_request_items(request_id)',
      ];
      for (const stmt of v9Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v9 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '05_v9_purchase_returns_and_ownership_backfill');
          }
        }
      }

      // Conservative non-destructive backfill for created_by_user_id on pre-existing PG DBs
      const allUsersRes = await currentPool.query('SELECT id, full_name, username FROM users');
      const fullNameCounts = new Map();
      const uniqueUserByFullName = new Map();
      const userById = new Set();
      const userByUsername = new Map();
      for (const u of allUsersRes.rows || []) {
        userById.add(u.id);
        if (u.username) userByUsername.set(String(u.username).trim(), u.id);
        const fn = String(u.full_name || '').trim();
        if (fn) {
          fullNameCounts.set(fn, (fullNameCounts.get(fn) || 0) + 1);
          uniqueUserByFullName.set(fn, u.id);
        }
      }
      for (const [fn, cnt] of fullNameCounts.entries()) {
        if (cnt > 1) uniqueUserByFullName.delete(fn);
      }

      await currentPool.query(
        `UPDATE invoices SET created_by_user_id = sent_by_user_id
         WHERE created_by_user_id IS NULL AND sent_by_user_id IS NOT NULL`
      );
      const invRepBackfill = await currentPool.query(
        `SELECT i.id, r.user_id
         FROM invoices i
         JOIN representatives r ON r.id = i.representative_id
         WHERE i.created_by_user_id IS NULL
           AND r.user_id IS NOT NULL
           AND (i.created_by = r.name OR i.created_by = r.user_id)`
      );
      for (const row of invRepBackfill.rows || []) {
        await currentPool.query(
          `UPDATE invoices SET created_by_user_id = $1 WHERE id = $2 AND created_by_user_id IS NULL`,
          [row.user_id, row.id]
        );
      }

      const ownershipTables = [
        'invoices',
        'invoice_payments',
        'invoice_returns',
        'financial_transactions',
        'stock_movements',
        'expenses_incomes',
        'order_advance_payments',
        'rep_custody_operations',
      ];
      for (const tbl of ownershipTables) {
        const nullRes = await currentPool.query(
          `SELECT DISTINCT created_by FROM ${tbl} WHERE created_by_user_id IS NULL AND created_by IS NOT NULL AND created_by <> ''`
        );
        for (const row of nullRes.rows || []) {
          const cb = String(row.created_by || '').trim();
          let resolvedUserId = null;
          if (userById.has(cb)) {
            resolvedUserId = cb;
          } else if (uniqueUserByFullName.has(cb)) {
            resolvedUserId = uniqueUserByFullName.get(cb);
          } else if (userByUsername.has(cb)) {
            resolvedUserId = userByUsername.get(cb);
          }
          if (resolvedUserId) {
            await currentPool.query(
              `UPDATE ${tbl} SET created_by_user_id = $1 WHERE created_by_user_id IS NULL AND created_by = $2`,
              [resolvedUserId, row.created_by]
            );
          }
        }
      }

      const colCheck = await currentPool.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'invoices' AND column_name = 'created_by_user_id'`,
        [activeSchema]
      );
      if (!colCheck.rows || colCheck.rows.length === 0) {
        throw new Error('Verification failed: invoices.created_by_user_id column missing after schema init');
      }
      const tblCheck = await currentPool.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = $1 AND table_name = 'purchase_return_requests'`,
        [activeSchema]
      );
      if (!tblCheck.rows || tblCheck.rows.length === 0) {
        throw new Error('Verification failed: purchase_return_requests table missing after schema init');
      }
    });

    await runTrackedMigrationStep('06_v10_sales_returns', 'v10', async () => {
      const v10Statements = [
        `CREATE SEQUENCE IF NOT EXISTS seq_sales_return_req_no`,
        `CREATE TABLE IF NOT EXISTS sales_return_requests (
          id VARCHAR(64) PRIMARY KEY,
          request_number VARCHAR(64) UNIQUE NOT NULL,
          date DATE NOT NULL,
          original_invoice_id VARCHAR(64) NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
          original_invoice_number VARCHAR(64) NOT NULL,
          customer_id VARCHAR(64) NOT NULL,
          customer_name TEXT NOT NULL DEFAULT '',
          warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
          warehouse_name TEXT NOT NULL DEFAULT '',
          representative_id VARCHAR(64),
          representative_name TEXT DEFAULT '',
          requested_by_user_id VARCHAR(64) NOT NULL,
          requested_by_name TEXT NOT NULL,
          grand_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          refund_type VARCHAR(16) NOT NULL DEFAULT 'cash',
          cashbox_id VARCHAR(64),
          reason TEXT NOT NULL,
          notes TEXT DEFAULT '',
          status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
          reviewed_by_user_id VARCHAR(64),
          reviewed_by_name TEXT DEFAULT '',
          reviewed_at TIMESTAMPTZ,
          rejection_reason TEXT DEFAULT '',
          approved_return_id VARCHAR(64),
          approved_return_number VARCHAR(64),
          idempotency_key VARCHAR(128) UNIQUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS sales_return_request_items (
          id VARCHAR(64) PRIMARY KEY,
          request_id VARCHAR(64) NOT NULL REFERENCES sales_return_requests(id) ON DELETE CASCADE,
          product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
          product_name TEXT NOT NULL,
          unit VARCHAR(32) NOT NULL,
          unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
          quantity NUMERIC(12, 3) NOT NULL CHECK (quantity > 0),
          unit_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          total NUMERIC(14, 2) NOT NULL DEFAULT 0.00
        )`,
        'CREATE INDEX IF NOT EXISTS idx_sr_req_status ON sales_return_requests(status, created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_sr_req_rep ON sales_return_requests(representative_id)',
        'CREATE INDEX IF NOT EXISTS idx_sr_req_user ON sales_return_requests(requested_by_user_id)',
        'CREATE INDEX IF NOT EXISTS idx_sr_req_inv ON sales_return_requests(original_invoice_id)',
        'CREATE INDEX IF NOT EXISTS idx_sr_req_items_req ON sales_return_request_items(request_id)',
      ];
      for (const stmt of v10Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v10 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '06_v10_sales_returns');
          }
        }
      }

      const srTblCheck = await currentPool.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = $1 AND table_name = 'sales_return_requests'`,
        [activeSchema]
      );
      if (!srTblCheck.rows || srTblCheck.rows.length === 0) {
        throw new Error('Verification failed: sales_return_requests table missing after schema init');
      }
    });

    await runTrackedMigrationStep('07_v11_v12_unified_identity_and_geo', 'v12', async () => {
      const v11Statements = [
        `CREATE TABLE IF NOT EXISTS identities (
          id VARCHAR(64) PRIMARY KEY,
          identity_type VARCHAR(24) NOT NULL DEFAULT 'person' CHECK (identity_type IN ('person', 'organization')),
          full_name TEXT NOT NULL,
          primary_phone VARCHAR(32) DEFAULT '',
          normalized_phone VARCHAR(32) DEFAULT '',
          secondary_phone VARCHAR(32) DEFAULT '',
          national_id VARCHAR(64) DEFAULT '',
          commercial_reg VARCHAR(64) DEFAULT '',
          address TEXT DEFAULT '',
          status VARCHAR(24) NOT NULL DEFAULT 'active',
          notes TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS identity_roles (
          id VARCHAR(64) PRIMARY KEY,
          identity_id VARCHAR(64) NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
          role_key VARCHAR(32) NOT NULL,
          linked_record_type VARCHAR(32) NOT NULL CHECK (linked_record_type IN ('user', 'employee', 'representative', 'customer', 'supplier')),
          linked_record_id VARCHAR(64) NOT NULL,
          is_primary BOOLEAN NOT NULL DEFAULT FALSE,
          status VARCHAR(24) NOT NULL DEFAULT 'active',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE(linked_record_type, linked_record_id),
          UNIQUE(identity_id, role_key)
        )`,
        `CREATE TABLE IF NOT EXISTS identity_conflicts (
          id VARCHAR(64) PRIMARY KEY,
          conflict_type VARCHAR(64) NOT NULL,
          severity VARCHAR(24) NOT NULL DEFAULT 'warning',
          identifier_key VARCHAR(128) DEFAULT '',
          candidate_records JSONB NOT NULL DEFAULT '[]'::jsonb,
          status VARCHAR(24) NOT NULL DEFAULT 'pending_review',
          resolution_notes TEXT DEFAULT '',
          resolved_by VARCHAR(64),
          resolved_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64)",
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS employee_id VARCHAR(64)",
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS active_role VARCHAR(32)",
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS additional_roles JSONB NOT NULL DEFAULT '[]'::jsonb",
        "ALTER TABLE employees ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64)",
        "ALTER TABLE employees ADD COLUMN IF NOT EXISTS user_id VARCHAR(64)",
        "ALTER TABLE employees ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT ''",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64)",
        "ALTER TABLE representatives ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64)",
        "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64)",
        "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS user_id VARCHAR(64)",
        "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS phone VARCHAR(32)",
        "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT ''",
        "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS collection_location VARCHAR(24)",
        "ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        "ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
        "ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
        "ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
        'CREATE INDEX IF NOT EXISTS idx_identities_norm_phone ON identities(normalized_phone)',
        'CREATE INDEX IF NOT EXISTS idx_identities_national_id ON identities(national_id)',
        'CREATE INDEX IF NOT EXISTS idx_identity_roles_identity ON identity_roles(identity_id)',
        'CREATE INDEX IF NOT EXISTS idx_identity_conflicts_status ON identity_conflicts(status, created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_users_identity ON users(identity_id)',
        'CREATE INDEX IF NOT EXISTS idx_users_employee ON users(employee_id)',
        'CREATE INDEX IF NOT EXISTS idx_employees_identity ON employees(identity_id)',
        'CREATE INDEX IF NOT EXISTS idx_employees_norm_phone ON employees(normalized_phone)',
        'CREATE INDEX IF NOT EXISTS idx_customers_identity ON customers(identity_id)',
        'CREATE INDEX IF NOT EXISTS idx_reps_identity ON representatives(identity_id)',
        'CREATE INDEX IF NOT EXISTS idx_suppliers_identity ON suppliers(identity_id)',
        'CREATE INDEX IF NOT EXISTS idx_suppliers_norm_phone ON suppliers(normalized_phone)',
      ];
      for (const stmt of v11Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v11 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '07_v11_v12_unified_identity_and_geo');
          }
        }
      }

      for (const tbl of ['employees', 'suppliers']) {
        const pending = await currentPool.query(
          `SELECT id, phone FROM ${tbl} WHERE (normalized_phone IS NULL OR normalized_phone = '') AND phone IS NOT NULL AND phone <> ''`
        );
        for (const row of pending.rows || []) {
          const norm = normalizePhoneDigits(row.phone);
          if (norm) {
            await currentPool.query(`UPDATE ${tbl} SET normalized_phone = $1 WHERE id = $2`, [norm, row.id]);
          }
        }
      }

      const v12Statements = [
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS latitude NUMERIC(10, 7)",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS longitude NUMERIC(10, 7)",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS city TEXT DEFAULT ''",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS location_captured_at TIMESTAMPTZ",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS favorite_product_ids JSONB NOT NULL DEFAULT '[]'::jsonb",
      ];
      for (const stmt of v12Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v12 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '07_v11_v12_unified_identity_and_geo');
          }
        }
      }
    });

    await runTrackedMigrationStep('08_v13_sync_dispatch_batches', 'v13', async () => {
      const v13Statements = [
        'CREATE SEQUENCE IF NOT EXISTS seq_sync_dispatch_no START 1',
        `CREATE TABLE IF NOT EXISTS sync_dispatch_batches (
          id VARCHAR(64) PRIMARY KEY,
          batch_number VARCHAR(64) UNIQUE NOT NULL,
          client_batch_uuid VARCHAR(128) UNIQUE NOT NULL,
          idempotency_key VARCHAR(128) UNIQUE NOT NULL,
          device_id VARCHAR(64),
          sender_user_id VARCHAR(64) NOT NULL,
          sender_name TEXT NOT NULL,
          representative_id VARCHAR(64),
          representative_name TEXT DEFAULT '',
          recipient_user_id VARCHAR(64) NOT NULL,
          recipient_name TEXT NOT NULL,
          recipient_role VARCHAR(32) DEFAULT '',
          send_status VARCHAR(48) NOT NULL DEFAULT 'تم الإرسال',
          receipt_status VARCHAR(48) NOT NULL DEFAULT 'في انتظار الاستلام',
          sales_count INT NOT NULL DEFAULT 0,
          purchases_count INT NOT NULL DEFAULT 0,
          returns_count INT NOT NULL DEFAULT 0,
          collections_count INT NOT NULL DEFAULT 0,
          orders_count INT NOT NULL DEFAULT 0,
          customers_count INT NOT NULL DEFAULT 0,
          custody_ops_count INT NOT NULL DEFAULT 0,
          total_sales_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          total_cash_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          operation_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
          operations_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
          doc_summary JSONB NOT NULL DEFAULT '[]'::jsonb,
          notes TEXT DEFAULT '',
          receipt_notes TEXT DEFAULT '',
          error_message TEXT DEFAULT '',
          sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          received_by_user_id VARCHAR(64),
          received_by_name TEXT DEFAULT '',
          received_at TIMESTAMPTZ,
          received_device_id VARCHAR(64),
          discrepancy_details JSONB NOT NULL DEFAULT '{}'::jsonb,
          rejection_reason TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        "ALTER TABLE sync_dispatch_batches ADD COLUMN IF NOT EXISTS received_device_id VARCHAR(64)",
        "ALTER TABLE sync_dispatch_batches ADD COLUMN IF NOT EXISTS discrepancy_details JSONB NOT NULL DEFAULT '{}'::jsonb",
        "ALTER TABLE sync_dispatch_batches ADD COLUMN IF NOT EXISTS rejection_reason TEXT DEFAULT ''",
        'CREATE INDEX IF NOT EXISTS idx_sync_dispatch_sender ON sync_dispatch_batches(sender_user_id, created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_sync_dispatch_rep ON sync_dispatch_batches(representative_id, created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_sync_dispatch_recipient ON sync_dispatch_batches(recipient_user_id, receipt_status)',
        'CREATE INDEX IF NOT EXISTS idx_sync_dispatch_status ON sync_dispatch_batches(receipt_status, created_at DESC)',
      ];
      for (const stmt of v13Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v13 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '08_v13_sync_dispatch_batches');
          }
        }
      }
    });

    let existingConstraintKeys = new Set();
    try {
      const tcRes = await currentPool.query(
        `SELECT table_name, constraint_name
         FROM information_schema.table_constraints
         WHERE constraint_schema = $1`,
        [activeSchema]
      );
      existingConstraintKeys = new Set((tcRes.rows || []).map((r) => `${r.table_name}:${r.constraint_name}`));
    } catch {
      try {
        const tcFallback = await currentPool.query(
          `SELECT table_name, constraint_name FROM information_schema.table_constraints WHERE table_schema = $1`,
          [activeSchema]
        );
        existingConstraintKeys = new Set((tcFallback.rows || []).map((r) => `${r.table_name}:${r.constraint_name}`));
      } catch {
        existingConstraintKeys = new Set();
      }
    }

    let existingIndexNames = new Set();
    try {
      const idxRes = await currentPool.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = $1`,
        [activeSchema]
      );
      existingIndexNames = new Set((idxRes.rows || []).map((r) => r.indexname));
    } catch {
      try {
        const idxFallback = await currentPool.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`);
        existingIndexNames = new Set((idxFallback.rows || []).map((r) => r.indexname));
      } catch {
        existingIndexNames = new Set();
      }
    }

    await runTrackedMigrationStep('09_v14_to_v23_relational_upgrades', 'v23', async () => {
      await withTransaction(async (txClient) => {
      await txClient.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
      await txClient.query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
      const usersEmpRows = await txClient.query(
        `SELECT id, full_name, username, phone, employee_id, created_at FROM users ORDER BY created_at ASC, id ASC`
      );
      const empUserRows = await txClient.query(
        `SELECT id, full_name, code, phone, user_id, created_at FROM employees ORDER BY created_at ASC, id ASC`
      );

      for (const u of usersEmpRows.rows || []) {
        if (u.employee_id !== null && u.employee_id !== undefined && String(u.employee_id).trim() === '') {
          await txClient.query(`UPDATE users SET employee_id = NULL WHERE id = $1`, [u.id]);
          u.employee_id = null;
        }
      }
      for (const e of empUserRows.rows || []) {
        if (e.user_id !== null && e.user_id !== undefined && String(e.user_id).trim() === '') {
          await txClient.query(`UPDATE employees SET user_id = NULL WHERE id = $1`, [e.id]);
          e.user_id = null;
        }
      }

      const userRowById = new Map((usersEmpRows.rows || []).map((u) => [u.id, u]));
      const empRowById = new Map((empUserRows.rows || []).map((e) => [e.id, e]));
      const usersByEmpId = new Map();
      const empsByUserId = new Map();

      for (const u of usersEmpRows.rows || []) {
        if (u.employee_id) {
          const list = usersByEmpId.get(u.employee_id) || [];
          list.push(u);
          usersByEmpId.set(u.employee_id, list);
        }
      }
      for (const e of empUserRows.rows || []) {
        if (e.user_id) {
          const list = empsByUserId.get(e.user_id) || [];
          list.push(e);
          empsByUserId.set(e.user_id, list);
        }
      }

      let hasUserEmpDup = false;
      let hasEmpUserDup = false;
      let hasUserEmpOrphan = false;
      let hasEmpUserOrphan = false;
      const v14Conflicts = [];

      for (const [empId, uList] of usersByEmpId.entries()) {
        if (uList.length > 1) {
          hasUserEmpDup = true;
          v14Conflicts.push({
            conflictType: 'employee_user_link_conflict',
            severity: 'high',
            identifierKey: `employee:${empId}:multiple_users`,
            candidates: [
              ...(empRowById.has(empId)
                ? [{ recordType: 'employee', recordId: empId, name: empRowById.get(empId).full_name, phone: empRowById.get(empId).phone || '' }]
                : []),
              ...uList.map((u) => ({ recordType: 'user', recordId: u.id, name: u.full_name, username: u.username, phone: u.phone || '' })),
            ],
          });
        }
        if (!empRowById.has(empId)) {
          hasUserEmpOrphan = true;
          v14Conflicts.push({
            conflictType: 'employee_user_link_conflict',
            severity: 'high',
            identifierKey: `user_orphan_employee:${empId}`,
            candidates: uList.map((u) => ({
              recordType: 'user',
              recordId: u.id,
              name: u.full_name,
              username: u.username,
              missingEmployeeId: empId,
            })),
          });
        }
      }

      for (const [usrId, eList] of empsByUserId.entries()) {
        if (eList.length > 1) {
          hasEmpUserDup = true;
          v14Conflicts.push({
            conflictType: 'employee_user_link_conflict',
            severity: 'high',
            identifierKey: `user:${usrId}:multiple_employees`,
            candidates: [
              ...(userRowById.has(usrId)
                ? [{ recordType: 'user', recordId: usrId, name: userRowById.get(usrId).full_name, username: userRowById.get(usrId).username }]
                : []),
              ...eList.map((e) => ({ recordType: 'employee', recordId: e.id, name: e.full_name, phone: e.phone || '' })),
            ],
          });
        }
        if (!userRowById.has(usrId)) {
          hasEmpUserOrphan = true;
          v14Conflicts.push({
            conflictType: 'employee_user_link_conflict',
            severity: 'high',
            identifierKey: `employee_orphan_user:${usrId}`,
            candidates: eList.map((e) => ({
              recordType: 'employee',
              recordId: e.id,
              name: e.full_name,
              missingUserId: usrId,
            })),
          });
        }
      }

      // Detect asymmetric cross-links before symmetrical backfill
      for (const u of usersEmpRows.rows || []) {
        if (!u.employee_id) continue;
        const emp = empRowById.get(u.employee_id);
        if (emp && emp.user_id && emp.user_id !== u.id) {
          v14Conflicts.push({
            conflictType: 'employee_user_link_conflict',
            severity: 'high',
            identifierKey: `asymmetric_user_emp:${u.id}:${emp.id}`,
            candidates: [
              { recordType: 'user', recordId: u.id, name: u.full_name, username: u.username },
              { recordType: 'employee', recordId: emp.id, name: emp.full_name },
              ...(userRowById.has(emp.user_id)
                ? [{ recordType: 'user', recordId: emp.user_id, name: userRowById.get(emp.user_id).full_name, username: userRowById.get(emp.user_id).username }]
                : []),
            ],
          });
        }
      }

      // Non-destructive symmetrical backfill ONLY for strictly unambiguous 1:1 pairs
      for (const u of usersEmpRows.rows || []) {
        if (!u.employee_id) continue;
        const emp = empRowById.get(u.employee_id);
        if (
          emp &&
          !emp.user_id &&
          (usersByEmpId.get(emp.id) || []).length === 1 &&
          (empsByUserId.get(u.id) || []).length === 0
        ) {
          await txClient.query(`UPDATE employees SET user_id = $1 WHERE id = $2 AND user_id IS NULL`, [u.id, emp.id]);
          emp.user_id = u.id;
          empsByUserId.set(u.id, [emp]);
        }
      }
      for (const e of empUserRows.rows || []) {
        if (!e.user_id) continue;
        const usr = userRowById.get(e.user_id);
        if (
          usr &&
          !usr.employee_id &&
          (empsByUserId.get(usr.id) || []).length === 1 &&
          (usersByEmpId.get(e.id) || []).length === 0
        ) {
          await txClient.query(`UPDATE users SET employee_id = $1 WHERE id = $2 AND employee_id IS NULL`, [e.id, usr.id]);
          usr.employee_id = e.id;
          usersByEmpId.set(e.id, [usr]);
        }
      }

      // Record detected legacy conflicts into identity_conflicts without deleting any records
      for (const cf of v14Conflicts) {
        const existingCf = await txClient.query(
          `SELECT id FROM identity_conflicts WHERE conflict_type = $1 AND identifier_key = $2 AND status = 'pending_review' LIMIT 1`,
          [cf.conflictType, cf.identifierKey]
        );
        if (!existingCf.rows[0]) {
          const cfId = `IDCF_V14_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
          await txClient.query(
            `INSERT INTO identity_conflicts (id, conflict_type, severity, identifier_key, candidate_records, status, created_at)
             VALUES ($1, $2, $3, $4, $5, 'pending_review', NOW())`,
            [cfId, cf.conflictType, cf.severity, cf.identifierKey, JSON.stringify(cf.candidates)]
          );
        }
        console.warn('[postgres] Detected Employee<->User 1:1 legacy link conflict:', cf.identifierKey);
      }

      // Re-evaluate post-backfill counts cleanly before creating unique indexes & foreign keys
      const postUsersDupCheck = await txClient.query(
        `SELECT employee_id, COUNT(*) AS cnt FROM users WHERE employee_id IS NOT NULL GROUP BY employee_id`
      );
      const postEmpsDupCheck = await txClient.query(
        `SELECT user_id, COUNT(*) AS cnt FROM employees WHERE user_id IS NOT NULL GROUP BY user_id`
      );
      hasUserEmpDup = hasUserEmpDup || (postUsersDupCheck.rows || []).some((r) => Number(r.cnt || 0) > 1);
      hasEmpUserDup = hasEmpUserDup || (postEmpsDupCheck.rows || []).some((r) => Number(r.cnt || 0) > 1);

      const v14Statements = [];
      if (!hasUserEmpDup && !existingIndexNames.has('idx_users_employee_id_unique')) {
        v14Statements.push('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_employee_id_unique ON users(employee_id)');
      } else if (hasUserEmpDup) {
        console.warn('[postgres] Skipped idx_users_employee_id_unique until duplicate users.employee_id conflicts are resolved.');
      }
      if (!hasEmpUserDup && !existingIndexNames.has('idx_employees_user_id_unique')) {
        v14Statements.push('CREATE UNIQUE INDEX IF NOT EXISTS idx_employees_user_id_unique ON employees(user_id)');
      } else if (hasEmpUserDup) {
        console.warn('[postgres] Skipped idx_employees_user_id_unique until duplicate employees.user_id conflicts are resolved.');
      }
      if (!hasUserEmpOrphan && !existingConstraintKeys.has('users:fk_users_employee_id')) {
        v14Statements.push(
          'ALTER TABLE users ADD CONSTRAINT fk_users_employee_id FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL'
        );
      }
      if (!hasEmpUserOrphan && !existingConstraintKeys.has('employees:fk_employees_user_id')) {
        v14Statements.push(
          'ALTER TABLE employees ADD CONSTRAINT fk_employees_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL'
        );
      }

      for (const stmt of v14Statements) {
        await txClient.query(stmt);
      }

      // Product images are persisted under data/media/products via /api/products/:id/image?v=...; do not clear them on startup.

      // Ensure v15 safe non-destructive archival & removal of retired employee HR systems (advances_deductions, attendance, payrolls, employees.basic_salary)
      const retiredTablesRes = await txClient.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = $1 AND table_name IN ('payrolls', 'attendance', 'advances_deductions')`,
        [activeSchema]
      );
      const retiredTables = new Set((retiredTablesRes.rows || []).map((r) => r.table_name));
      const retiredSalaryColRes = await txClient.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'employees' AND column_name = 'basic_salary'`,
        [activeSchema]
      );
      const hasBasicSalaryCol = Boolean(retiredSalaryColRes.rows && retiredSalaryColRes.rows.length > 0);

      if (retiredTables.size > 0 || hasBasicSalaryCol) {
        const archivedPayrolls = retiredTables.has('payrolls')
          ? (await txClient.query('SELECT * FROM payrolls')).rows || []
          : [];
        const archivedAdvances = retiredTables.has('advances_deductions')
          ? (await txClient.query('SELECT * FROM advances_deductions')).rows || []
          : [];
        const archivedAttendance = retiredTables.has('attendance')
          ? (await txClient.query('SELECT * FROM attendance')).rows || []
          : [];
        const archivedSalaries = hasBasicSalaryCol
          ? (await txClient.query(
              'SELECT id, code, full_name, basic_salary FROM employees WHERE basic_salary IS NOT NULL AND basic_salary <> 0'
            )).rows || []
          : [];

        if (
          archivedPayrolls.length > 0 ||
          archivedAdvances.length > 0 ||
          archivedAttendance.length > 0 ||
          archivedSalaries.length > 0
        ) {
          const archiveId = `AUD_V15_HR_ARCHIVE_${Date.now().toString(36).toUpperCase()}`;
          await txClient.query(
            `INSERT INTO audit_logs (id, timestamp, user_id, user_name, action, module, record_id, old_values, notes)
             VALUES ($1, NOW(), NULL, 'النظام (ترقية المخطط)', $2, 'الموظفون', 'schema-v15-hr-cleanup', $3::jsonb, $4)`,
            [
              archiveId,
              'أرشفة وإزالة جداول الحضور والرواتب والسلف القديمة مع الحفاظ الكامل على الحركات المالية التاريخية والموظفين',
              JSON.stringify({
                payrollsCount: archivedPayrolls.length,
                advancesDeductionsCount: archivedAdvances.length,
                attendanceCount: archivedAttendance.length,
                employeesWithBasicSalaryCount: archivedSalaries.length,
                payrolls: archivedPayrolls,
                advancesDeductions: archivedAdvances,
                attendance: archivedAttendance,
                employeeSalaries: archivedSalaries,
              }),
              `أرشفة v15: رواتب (${archivedPayrolls.length})، سلف/خصومات (${archivedAdvances.length})، حضور (${archivedAttendance.length})، رواتب أساسية (${archivedSalaries.length}). لم يتم تعديل أو حذف أي قيود في financial_transactions أو cashboxes أو order_advance_payments.`,
            ]
          );
        }

        // Drop in FK-safe order without touching financial_transactions, cashboxes, employees, or customer order_advance_payments
        if (retiredTables.has('payrolls')) {
          await txClient.query('DROP TABLE payrolls');
        }
        if (retiredTables.has('attendance')) {
          await txClient.query('DROP TABLE attendance');
        }
        if (retiredTables.has('advances_deductions')) {
          await txClient.query('DROP TABLE advances_deductions');
        }
        if (hasBasicSalaryCol) {
          await txClient.query('ALTER TABLE employees DROP COLUMN basic_salary');
        }
      }

      // Query existing tables and columns first so pg-mem and PostgreSQL skip already-applied v16/v17 DDL cleanly inside txClient
      const existingTablesRes = await txClient.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
        [activeSchema]
      );
      const existingTableSet = new Set((existingTablesRes.rows || []).map((r) => r.table_name));

      const existingColumnsRes = await txClient.query(
        `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1`,
        [activeSchema]
      );
      const hasColumn = (tableName, columnName) =>
        (existingColumnsRes.rows || []).some((r) => r.table_name === tableName && r.column_name === columnName);

      // v16 non-destructive transfer enhancements (idempotency + rep-to-rep sender metadata)
      const v16ColumnDefs = [
        { table: 'rep_transfers', column: 'idempotency_key', sql: 'ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)' },
        { table: 'rep_item_transfers', column: 'idempotency_key', sql: 'ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)' },
        { table: 'rep_item_transfers', column: 'sender_representative_id', sql: 'ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sender_representative_id VARCHAR(64)' },
        { table: 'rep_item_transfers', column: 'sender_representative_name', sql: "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sender_representative_name TEXT DEFAULT ''" },
      ];
      for (const def of v16ColumnDefs) {
        if (!hasColumn(def.table, def.column)) {
          await txClient.query(def.sql);
        }
      }

      // v17 linked Product Groups -> Categories & historical item category/group snapshots
      if (!existingTableSet.has('product_groups')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS product_groups (
            id VARCHAR(64) PRIMARY KEY,
            name TEXT NOT NULL,
            normalized_name TEXT UNIQUE NOT NULL,
            description TEXT DEFAULT '',
            status VARCHAR(16) NOT NULL DEFAULT 'active',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      }

      const v17ColumnDefs = [
        { table: 'product_categories', column: 'normalized_name', sql: "ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS normalized_name TEXT NOT NULL DEFAULT ''" },
        { table: 'product_categories', column: 'group_id', sql: "ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS group_id VARCHAR(64) NOT NULL DEFAULT ''" },
        { table: 'product_categories', column: 'group_name', sql: "ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS group_name TEXT NOT NULL DEFAULT ''" },
        { table: 'products', column: 'group_id', sql: "ALTER TABLE products ADD COLUMN IF NOT EXISTS group_id VARCHAR(64)" },
        { table: 'products', column: 'group_name', sql: "ALTER TABLE products ADD COLUMN IF NOT EXISTS group_name TEXT NOT NULL DEFAULT ''" },
        { table: 'invoice_items', column: 'group_id', sql: "ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS group_id VARCHAR(64)" },
        { table: 'invoice_items', column: 'group_name', sql: "ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS group_name TEXT DEFAULT ''" },
        { table: 'invoice_items', column: 'category_id', sql: "ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS category_id VARCHAR(64)" },
        { table: 'invoice_items', column: 'category_name', sql: "ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS category_name TEXT DEFAULT ''" },
        { table: 'invoice_return_items', column: 'group_id', sql: "ALTER TABLE invoice_return_items ADD COLUMN IF NOT EXISTS group_id VARCHAR(64)" },
        { table: 'invoice_return_items', column: 'group_name', sql: "ALTER TABLE invoice_return_items ADD COLUMN IF NOT EXISTS group_name TEXT DEFAULT ''" },
        { table: 'invoice_return_items', column: 'category_id', sql: "ALTER TABLE invoice_return_items ADD COLUMN IF NOT EXISTS category_id VARCHAR(64)" },
        { table: 'invoice_return_items', column: 'category_name', sql: "ALTER TABLE invoice_return_items ADD COLUMN IF NOT EXISTS category_name TEXT DEFAULT ''" },
      ];
      for (const def of v17ColumnDefs) {
        if (!hasColumn(def.table, def.column)) {
          await txClient.query(def.sql);
        }
      }

      // Drop legacy global UNIQUE(name) constraint on product_categories so category names are scoped per group
      try {
        const legacyUniqueRes = await txClient.query(
          `SELECT tc.constraint_name
           FROM information_schema.table_constraints tc
           WHERE tc.table_name = 'product_categories'
             AND tc.constraint_type = 'UNIQUE'`
        );
        for (const r of legacyUniqueRes.rows || []) {
          const cName = String(r.constraint_name || '');
          if (cName === 'product_categories_name_key') {
            await txClient.query(`ALTER TABLE product_categories DROP CONSTRAINT IF EXISTS ${cName}`);
          }
        }
      } catch {
        // Ignore constraint inspection gaps on lightweight engines when schema.sql was already applied
      }

      // Backfill normalized_name on existing product_categories
      if (!hasColumn('product_categories', 'created_at')) {
        await txClient.query('ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()');
      }
      const existingCatsRes = await txClient.query('SELECT id, name, group_id, normalized_name FROM product_categories ORDER BY created_at ASC');
      const seenGroupNormKeys = new Set();
      for (const c of existingCatsRes.rows || []) {
        let norm = String(c.normalized_name || '').trim();
        if (!norm) {
          norm = String(c.name || '')
            .trim()
            .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
            .replace(/[أإآ]/g, 'ا')
            .replace(/ة/g, 'ه')
            .replace(/ى/g, 'ي')
            .replace(/\s+/g, ' ')
            .toLowerCase();
        }
        const gid = String(c.group_id || '').trim();
        let compositeKey = `${gid}::${norm}`;
        if (seenGroupNormKeys.has(compositeKey)) {
          norm = `${norm}__${c.id}`;
          compositeKey = `${gid}::${norm}`;
        }
        seenGroupNormKeys.add(compositeKey);
        if (norm !== String(c.normalized_name || '')) {
          await txClient.query('UPDATE product_categories SET normalized_name = $1 WHERE id = $2', [norm, c.id]);
        }
      }
      if (!existingIndexNames.has('idx_product_categories_group_norm_name')) {
        await txClient.query(
          'CREATE UNIQUE INDEX IF NOT EXISTS idx_product_categories_group_norm_name ON product_categories (group_id, normalized_name)'
        );
      }

      // v18: Product units catalog entity + optional unit_id link on products
      if (!existingTableSet.has('product_units_catalog')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS product_units_catalog (
            id VARCHAR(64) PRIMARY KEY,
            name TEXT NOT NULL,
            normalized_name TEXT UNIQUE NOT NULL,
            short_code VARCHAR(32) DEFAULT '',
            notes TEXT DEFAULT '',
            status VARCHAR(16) NOT NULL DEFAULT 'active',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      }
      if (!hasColumn('products', 'unit_id')) {
        await txClient.query('ALTER TABLE products ADD COLUMN IF NOT EXISTS unit_id VARCHAR(64)');
      }

      // v19: Independent product classifications (class1, class2), rep custody return requests, & transfer tracking fields
      if (!hasColumn('products', 'class1')) {
        await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS class1 TEXT DEFAULT ''`);
      }
      if (!hasColumn('products', 'class2')) {
        await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS class2 TEXT DEFAULT ''`);
      }
      if (!hasColumn('rep_item_transfers', 'sent_by')) {
        await txClient.query(`ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_by TEXT`);
      }
      if (!hasColumn('rep_item_transfers', 'sent_at')) {
        await txClient.query(`ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ`);
      }
      if (!hasColumn('rep_item_transfers', 'duration_ms')) {
        await txClient.query(`ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS duration_ms INT`);
      }
      if (!hasColumn('rep_item_transfers', 'confirmed_by_user_id')) {
        await txClient.query(`ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmed_by_user_id VARCHAR(64)`);
      }
      if (!hasColumn('rep_item_transfers', 'confirmation_notes')) {
        await txClient.query(`ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmation_notes TEXT DEFAULT ''`);
      }
      if (!existingTableSet.has('rep_custody_return_requests')) {
        await txClient.query('CREATE SEQUENCE IF NOT EXISTS seq_rep_custody_return_req_no');
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS rep_custody_return_requests (
            id VARCHAR(64) PRIMARY KEY,
            request_number VARCHAR(64) UNIQUE NOT NULL,
            date DATE NOT NULL,
            representative_id VARCHAR(64) NOT NULL REFERENCES representatives(id) ON DELETE RESTRICT,
            representative_name TEXT NOT NULL,
            van_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
            van_warehouse_name TEXT NOT NULL DEFAULT '',
            target_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
            target_warehouse_name TEXT NOT NULL DEFAULT '',
            requested_by_user_id VARCHAR(64) NOT NULL,
            requested_by_name TEXT NOT NULL,
            notes TEXT DEFAULT '',
            status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'partially_approved', 'approved', 'rejected', 'cancelled')),
            sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            reviewed_by_user_id VARCHAR(64),
            reviewed_by_name TEXT DEFAULT '',
            reviewed_at TIMESTAMPTZ,
            approved_at TIMESTAMPTZ,
            rejection_reason TEXT DEFAULT '',
            review_notes TEXT DEFAULT '',
            idempotency_key VARCHAR(128) UNIQUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      }
      if (!existingTableSet.has('rep_custody_return_request_items')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS rep_custody_return_request_items (
            id VARCHAR(64) PRIMARY KEY,
            request_id VARCHAR(64) NOT NULL REFERENCES rep_custody_return_requests(id) ON DELETE CASCADE,
            product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
            product_name TEXT NOT NULL,
            barcode VARCHAR(64) DEFAULT '',
            unit VARCHAR(32) NOT NULL,
            unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
            requested_qty NUMERIC(12, 3) NOT NULL CHECK (requested_qty > 0),
            actual_received_qty NUMERIC(12, 3),
            approved_qty NUMERIC(12, 3),
            rejected_qty NUMERIC(12, 3),
            remaining_custody_qty NUMERIC(12, 3),
            notes TEXT DEFAULT ''
          )
        `);
      }
      if (!existingIndexNames.has('idx_rcr_req_status')) {
        await txClient.query('CREATE INDEX IF NOT EXISTS idx_rcr_req_status ON rep_custody_return_requests(status, created_at DESC)');
      }
      if (!existingIndexNames.has('idx_rcr_req_rep')) {
        await txClient.query('CREATE INDEX IF NOT EXISTS idx_rcr_req_rep ON rep_custody_return_requests(representative_id)');
      }
      if (!existingIndexNames.has('idx_rcr_req_items_req')) {
        await txClient.query('CREATE INDEX IF NOT EXISTS idx_rcr_req_items_req ON rep_custody_return_request_items(request_id)');
      }

      // v20: Idempotency on stock transfers and receipt discrepancy tracking (sequences ensured in alterStatements above)
      if (!hasColumn('stock_transfer_requests', 'idempotency_key')) {
        await txClient.query('ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)');
      }
      if (!hasColumn('rep_item_transfer_items', 'received_qty')) {
        await txClient.query('ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS received_qty NUMERIC(12, 3)');
      }
      if (!hasColumn('rep_item_transfer_items', 'discrepancy_qty')) {
        await txClient.query('ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS discrepancy_qty NUMERIC(12, 3)');
      }
      // v21: Non-destructive upgrade of any legacy/system-named CHECK constraints on orders & advance payments
      try {
        await txClient.query(`UPDATE customer_item_orders SET status = 'pending' WHERE LOWER(TRIM(COALESCE(status, ''))) IN ('', 'new')`);
        await txClient.query(`UPDATE customer_item_orders SET status = 'cancelled' WHERE LOWER(TRIM(status)) = 'canceled'`);
        await txClient.query(`UPDATE customer_item_orders SET status = 'under_review' WHERE LOWER(TRIM(status)) IN ('reviewed', 'in_review')`);
        await txClient.query(`UPDATE customer_item_orders SET status = 'collected' WHERE LOWER(TRIM(status)) IN ('partially_collected', 'partial_collected')`);

        const orderChecks = await txClient.query(`
          SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS def
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = current_schema()
            AND t.relname = 'customer_item_orders'
            AND c.contype = 'c'
        `);
        let hasValidOrderCheck = false;
        for (const r of orderChecks.rows || []) {
          const def = String(r.def || '');
          const name = String(r.name || '');
          if (def.includes('status')) {
            if (name === 'customer_item_orders_status_check' && def.includes('preparing') && def.includes('closed') && def.includes('cancelled')) {
              hasValidOrderCheck = true;
            } else if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
              await txClient.query(`ALTER TABLE customer_item_orders DROP CONSTRAINT IF EXISTS "${name}"`);
            }
          }
        }
        if (!hasValidOrderCheck) {
          await txClient.query(`ALTER TABLE customer_item_orders DROP CONSTRAINT IF EXISTS customer_item_orders_status_check`);
          await txClient.query(
            `ALTER TABLE customer_item_orders ADD CONSTRAINT customer_item_orders_status_check CHECK (status IN ('pending', 'under_review', 'approved', 'rejected', 'preparing', 'rep_assigned', 'out_for_delivery', 'delivered', 'needs_review', 'invoiced', 'collected', 'closed', 'cancelled'))`
          );
        }

        const advChecks = await txClient.query(`
          SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS def
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = current_schema()
            AND t.relname = 'order_advance_payments'
            AND c.contype = 'c'
        `);
        let hasValidAdvCheck = false;
        for (const r of advChecks.rows || []) {
          const def = String(r.def || '');
          const name = String(r.name || '');
          if (def.includes('status')) {
            if (name === 'order_advance_payments_status_check' && def.includes('credited')) {
              hasValidAdvCheck = true;
            } else if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
              await txClient.query(`ALTER TABLE order_advance_payments DROP CONSTRAINT IF EXISTS "${name}"`);
            }
          }
        }
        if (!hasValidAdvCheck) {
          await txClient.query(`ALTER TABLE order_advance_payments DROP CONSTRAINT IF EXISTS order_advance_payments_status_check`);
          await txClient.query(
            `ALTER TABLE order_advance_payments ADD CONSTRAINT order_advance_payments_status_check CHECK (status IN ('active', 'applied', 'credited', 'refunded'))`
          );
        }
      } catch {
        // Lightweight engines (e.g., pg-mem) may omit pg_get_constraintdef; alterStatements above already handles named constraints
      }

      // v22: Relational Marketing Offers, Banners & Unlimited-Depth Collections Tree
      if (!existingTableSet.has('marketing_collections')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS marketing_collections (
            id VARCHAR(64) PRIMARY KEY,
            parent_id VARCHAR(64),
            name TEXT NOT NULL,
            slug TEXT DEFAULT '',
            description TEXT DEFAULT '',
            image_url TEXT DEFAULT '',
            sort_order INT NOT NULL DEFAULT 0,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_by VARCHAR(64),
            updated_by VARCHAR(64),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      }
      if (!existingTableSet.has('marketing_collection_products')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS marketing_collection_products (
            id VARCHAR(64) PRIMARY KEY,
            collection_id VARCHAR(64) NOT NULL REFERENCES marketing_collections(id) ON DELETE CASCADE,
            product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE CASCADE,
            sort_order INT NOT NULL DEFAULT 0,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (collection_id, product_id)
          )
        `);
      }
      if (!existingTableSet.has('marketing_offers')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS marketing_offers (
            id VARCHAR(64) PRIMARY KEY,
            title TEXT NOT NULL,
            description TEXT DEFAULT '',
            offer_type VARCHAR(32) NOT NULL DEFAULT 'single_product',
            badge_text TEXT DEFAULT 'عرض خاص',
            collection_id VARCHAR(64),
            discount_type VARCHAR(24) NOT NULL DEFAULT 'none',
            discount_value NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
            offer_price NUMERIC(12, 2),
            apply_to_pricing BOOLEAN NOT NULL DEFAULT FALSE,
            unit VARCHAR(32) DEFAULT '',
            target_product_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
            target_collection_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
            target_customer_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
            starts_at TIMESTAMPTZ,
            ends_at TIMESTAMPTZ,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            is_published BOOLEAN NOT NULL DEFAULT TRUE,
            sort_order INT NOT NULL DEFAULT 0,
            created_by VARCHAR(64),
            updated_by VARCHAR(64),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      }
      if (!existingTableSet.has('marketing_offer_images')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS marketing_offer_images (
            id VARCHAR(64) PRIMARY KEY,
            offer_id VARCHAR(64) NOT NULL REFERENCES marketing_offers(id) ON DELETE CASCADE,
            image_url TEXT NOT NULL,
            alt_text TEXT DEFAULT '',
            sort_order INT NOT NULL DEFAULT 0,
            is_primary BOOLEAN NOT NULL DEFAULT FALSE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      }
      if (!existingTableSet.has('marketing_banners')) {
        await txClient.query(`
          CREATE TABLE IF NOT EXISTS marketing_banners (
            id VARCHAR(64) PRIMARY KEY,
            offer_id VARCHAR(64),
            title TEXT DEFAULT '',
            subtitle TEXT DEFAULT '',
            image_url TEXT DEFAULT '',
            target_type VARCHAR(32) NOT NULL DEFAULT 'none',
            target_id VARCHAR(64) DEFAULT '',
            target_label TEXT DEFAULT '',
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            is_static BOOLEAN NOT NULL DEFAULT FALSE,
            duration_ms INT NOT NULL DEFAULT 4500,
            sort_order INT NOT NULL DEFAULT 0,
            starts_at TIMESTAMPTZ,
            ends_at TIMESTAMPTZ,
            created_by VARCHAR(64),
            updated_by VARCHAR(64),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      }
      const mktIndexes = [
        ['idx_mkt_collections_parent', 'CREATE INDEX IF NOT EXISTS idx_mkt_collections_parent ON marketing_collections(parent_id, sort_order ASC)'],
        ['idx_mkt_col_prods_col', 'CREATE INDEX IF NOT EXISTS idx_mkt_col_prods_col ON marketing_collection_products(collection_id, sort_order ASC)'],
        ['idx_mkt_col_prods_prod', 'CREATE INDEX IF NOT EXISTS idx_mkt_col_prods_prod ON marketing_collection_products(product_id)'],
        ['idx_mkt_offers_active', 'CREATE INDEX IF NOT EXISTS idx_mkt_offers_active ON marketing_offers(is_active, is_published, sort_order ASC)'],
        ['idx_mkt_offer_images_offer', 'CREATE INDEX IF NOT EXISTS idx_mkt_offer_images_offer ON marketing_offer_images(offer_id, sort_order ASC)'],
        ['idx_mkt_banners_active', 'CREATE INDEX IF NOT EXISTS idx_mkt_banners_active ON marketing_banners(is_active, sort_order ASC)'],
      ];
      for (const [idxName, idxSql] of mktIndexes) {
        if (!existingIndexNames.has(idxName)) {
          await txClient.query(idxSql);
        }
      }

      // v23: Enhanced Product fields (brand, short_description, wholesale_tiers), Customer group, and Marketing Offer rules/statuses
      if (!hasColumn('products', 'brand')) {
        await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS brand TEXT DEFAULT ''`);
      }
      if (!hasColumn('products', 'short_description')) {
        await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS short_description TEXT DEFAULT ''`);
      }
      if (!hasColumn('products', 'wholesale_tiers')) {
        await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_tiers JSONB NOT NULL DEFAULT '[]'::jsonb`);
      }
      if (!hasColumn('customers', 'customer_group')) {
        await txClient.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS customer_group TEXT DEFAULT ''`);
      }
      if (!hasColumn('marketing_offers', 'internal_name')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS internal_name TEXT DEFAULT ''`);
      }
      if (!hasColumn('marketing_offers', 'status')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'published'`);
      }
      if (!hasColumn('marketing_offers', 'min_quantity')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS min_quantity NUMERIC(12, 3) NOT NULL DEFAULT 1.000`);
      }
      if (!hasColumn('marketing_offers', 'buy_qty')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS buy_qty INT NOT NULL DEFAULT 0`);
      }
      if (!hasColumn('marketing_offers', 'get_qty')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS get_qty INT NOT NULL DEFAULT 0`);
      }
      if (!hasColumn('marketing_offers', 'terms')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS terms TEXT DEFAULT ''`);
      }
      if (!hasColumn('marketing_offers', 'allow_stacking')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS allow_stacking BOOLEAN NOT NULL DEFAULT FALSE`);
      }
      if (!hasColumn('marketing_offers', 'target_customer_groups')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_customer_groups JSONB NOT NULL DEFAULT '[]'::jsonb`);
      }
      if (!hasColumn('marketing_offers', 'target_brand_ids')) {
        await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_brand_ids JSONB NOT NULL DEFAULT '[]'::jsonb`);
      }
    }, currentPool);
    });

    await runTrackedMigrationStep('09b_v24_brands_availability_notifications', 'v24', async () => {
      await withTransaction(async (txClient) => {
        const existingTableSet = await listSchemaTables(txClient, activeSchema);
        const colRes = await txClient.query(
          `SELECT table_name, column_name
           FROM information_schema.columns
           WHERE table_schema = $1`,
          [activeSchema]
        );
        const colsByTable = new Map();
        for (const r of colRes.rows) {
          if (!colsByTable.has(r.table_name)) colsByTable.set(r.table_name, new Set());
          colsByTable.get(r.table_name).add(r.column_name);
        }
        const hasCol = (tbl, col) => Boolean(colsByTable.get(tbl)?.has(col));
        let existingIndexNames = new Set();
        try {
          const idxRes = await txClient.query(
            `SELECT indexname FROM pg_indexes WHERE schemaname = $1`,
            [activeSchema]
          );
          existingIndexNames = new Set(idxRes.rows.map((r) => r.indexname));
        } catch {
          existingIndexNames = new Set();
        }

        if (!hasCol('products', 'brand_id')) {
          await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id VARCHAR(64)`);
        }
        if (!hasCol('products', 'brand')) {
          await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS brand TEXT DEFAULT ''`);
        }
        if (!hasCol('products', 'reorder_level')) {
          await txClient.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS reorder_level NUMERIC(12, 2) NOT NULL DEFAULT 0.00`);
        }
        if (!hasCol('customers', 'customer_group')) {
          await txClient.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS customer_group TEXT DEFAULT ''`);
        }
        if (!hasCol('marketing_offers', 'target_brand_ids')) {
          await txClient.query(`ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_brand_ids JSONB NOT NULL DEFAULT '[]'::jsonb`);
        }

        if (!existingTableSet.has('marketing_brands')) {
          await txClient.query(`
            CREATE TABLE IF NOT EXISTS marketing_brands (
              id VARCHAR(64) PRIMARY KEY,
              name TEXT NOT NULL,
              normalized_name TEXT UNIQUE NOT NULL,
              slug TEXT DEFAULT '',
              description TEXT DEFAULT '',
              logo_url TEXT DEFAULT '',
              sort_order INT NOT NULL DEFAULT 0,
              is_active BOOLEAN NOT NULL DEFAULT TRUE,
              created_by VARCHAR(64),
              updated_by VARCHAR(64),
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
          `);
        } else {
          if (!hasCol('marketing_brands', 'normalized_name')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS normalized_name TEXT DEFAULT ''`);
          }
          if (!hasCol('marketing_brands', 'slug')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS slug TEXT DEFAULT ''`);
          }
          if (!hasCol('marketing_brands', 'description')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS description TEXT DEFAULT ''`);
          }
          if (!hasCol('marketing_brands', 'logo_url')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS logo_url TEXT DEFAULT ''`);
          }
          if (!hasCol('marketing_brands', 'sort_order')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0`);
          }
          if (!hasCol('marketing_brands', 'is_active')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE`);
          }
          if (!hasCol('marketing_brands', 'created_at')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
          }
          if (!hasCol('marketing_brands', 'updated_at')) {
            await txClient.query(`ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
          }
          const brandNormRows = await txClient.query(
            `SELECT id, name, normalized_name FROM marketing_brands`
          );
          for (const br of brandNormRows.rows || []) {
            if (String(br.normalized_name || '').trim() !== '') continue;
            const norm = String(br.name || br.id)
              .trim()
              .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
              .replace(/[أإآ]/g, 'ا')
              .replace(/ة/g, 'ه')
              .replace(/ى/g, 'ي')
              .replace(/\s+/g, ' ')
              .toLowerCase() || br.id;
            await txClient.query(`UPDATE marketing_brands SET normalized_name = $1 WHERE id = $2`, [norm, br.id]);
          }
        }
        if (!existingTableSet.has('marketing_section_brands')) {
          await txClient.query(`
            CREATE TABLE IF NOT EXISTS marketing_section_brands (
              id VARCHAR(64) PRIMARY KEY,
              collection_id VARCHAR(64) NOT NULL REFERENCES marketing_collections(id) ON DELETE CASCADE,
              brand_id VARCHAR(64) NOT NULL REFERENCES marketing_brands(id) ON DELETE CASCADE,
              sort_order INT NOT NULL DEFAULT 0,
              is_active BOOLEAN NOT NULL DEFAULT TRUE,
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              UNIQUE (collection_id, brand_id)
            )
          `);
        } else {
          if (!hasCol('marketing_section_brands', 'collection_id')) {
            await txClient.query(`ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS collection_id VARCHAR(64)`);
          }
          if (!hasCol('marketing_section_brands', 'brand_id')) {
            await txClient.query(`ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS brand_id VARCHAR(64)`);
          }
          if (!hasCol('marketing_section_brands', 'sort_order')) {
            await txClient.query(`ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0`);
          }
          if (!hasCol('marketing_section_brands', 'is_active')) {
            await txClient.query(`ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE`);
          }
          if (!hasCol('marketing_section_brands', 'created_at')) {
            await txClient.query(`ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
          }
        }
        if (!existingTableSet.has('stock_availability_requests')) {
          await txClient.query(`
            CREATE TABLE IF NOT EXISTS stock_availability_requests (
              id VARCHAR(64) PRIMARY KEY,
              request_number VARCHAR(64) UNIQUE NOT NULL,
              customer_id VARCHAR(64) NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
              customer_name TEXT NOT NULL DEFAULT '',
              customer_phone VARCHAR(32) DEFAULT '',
              user_id VARCHAR(64),
              product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE CASCADE,
              product_code VARCHAR(64) DEFAULT '',
              product_name TEXT NOT NULL DEFAULT '',
              product_unit VARCHAR(32) DEFAULT '',
              requested_qty NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
              notes TEXT DEFAULT '',
              stock_at_request NUMERIC(12, 3) NOT NULL DEFAULT 0.000,
              min_stock_at_request NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
              status VARCHAR(32) NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'waiting_restock', 'back_in_stock', 'reviewed', 'customer_notified', 'closed', 'cancelled')),
              status_history JSONB NOT NULL DEFAULT '[]'::jsonb,
              became_available_at TIMESTAMPTZ,
              reviewed_by_user_id VARCHAR(64),
              reviewed_by_name TEXT DEFAULT '',
              reviewed_at TIMESTAMPTZ,
              notified_customer_at TIMESTAMPTZ,
              closed_at TIMESTAMPTZ,
              idempotency_key VARCHAR(128) UNIQUE,
              origin_device_id VARCHAR(64),
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
          `);
        } else {
          if (!hasCol('stock_availability_requests', 'request_number')) {
            await txClient.query(`ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS request_number VARCHAR(64)`);
          }
          if (!hasCol('stock_availability_requests', 'customer_id')) {
            await txClient.query(`ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS customer_id VARCHAR(64)`);
          }
          if (!hasCol('stock_availability_requests', 'product_id')) {
            await txClient.query(`ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS product_id VARCHAR(64)`);
          }
          if (!hasCol('stock_availability_requests', 'requested_qty')) {
            await txClient.query(`ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS requested_qty NUMERIC(12, 3) NOT NULL DEFAULT 1.000`);
          }
          if (!hasCol('stock_availability_requests', 'status')) {
            await txClient.query(`ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS status VARCHAR(32) NOT NULL DEFAULT 'new'`);
          }
          if (!hasCol('stock_availability_requests', 'created_at')) {
            await txClient.query(`ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
          }
        }
        if (!existingTableSet.has('admin_notifications')) {
          await txClient.query(`
            CREATE TABLE IF NOT EXISTS admin_notifications (
              id VARCHAR(64) PRIMARY KEY,
              type VARCHAR(48) NOT NULL DEFAULT 'product_back_in_stock',
              title TEXT NOT NULL,
              message TEXT NOT NULL DEFAULT '',
              entity_type VARCHAR(48) DEFAULT '',
              entity_id VARCHAR(64) DEFAULT '',
              dedup_key VARCHAR(160),
              metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
              is_read BOOLEAN NOT NULL DEFAULT FALSE,
              read_by_user_id VARCHAR(64),
              read_at TIMESTAMPTZ,
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
          `);
        } else {
          if (!hasCol('admin_notifications', 'type')) {
            await txClient.query(`ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS type VARCHAR(48) NOT NULL DEFAULT 'product_back_in_stock'`);
          }
          if (!hasCol('admin_notifications', 'title')) {
            await txClient.query(`ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS title TEXT DEFAULT ''`);
          }
          if (!hasCol('admin_notifications', 'entity_id')) {
            await txClient.query(`ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS entity_id VARCHAR(64) DEFAULT ''`);
          }
          if (!hasCol('admin_notifications', 'dedup_key')) {
            await txClient.query(`ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS dedup_key VARCHAR(160)`);
          }
          if (!hasCol('admin_notifications', 'is_read')) {
            await txClient.query(`ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS is_read BOOLEAN NOT NULL DEFAULT FALSE`);
          }
          if (!hasCol('admin_notifications', 'created_at')) {
            await txClient.query(`ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
          }
        }

        // Safely clean empty/whitespace string brand_id and add fk_products_brand_id when no orphan brand_id exists
        const brandValRows = await txClient.query(`SELECT id, brand_id FROM products WHERE brand_id IS NOT NULL`);
        const blankBrandIds = (brandValRows.rows || [])
          .filter((r) => String(r.brand_id || '').trim() === '')
          .map((r) => r.id);
        for (const pid of blankBrandIds) {
          await txClient.query(`UPDATE products SET brand_id = NULL WHERE id = $1`, [pid]);
        }
        const fkRes = await txClient.query(
          `SELECT constraint_name
           FROM information_schema.table_constraints
           WHERE table_schema = $1
             AND table_name = 'products'
             AND constraint_name = 'fk_products_brand_id'`,
          [activeSchema]
        );
        if ((fkRes.rows || []).length === 0) {
          const orphanBrandRes = await txClient.query(
            `SELECT p.id, p.brand_id
             FROM products p
             LEFT JOIN marketing_brands b ON b.id = p.brand_id
             WHERE p.brand_id IS NOT NULL
               AND b.id IS NULL
             LIMIT 1`
          );
          if ((orphanBrandRes.rows || []).length === 0) {
            await txClient.query(
              `ALTER TABLE products ADD CONSTRAINT fk_products_brand_id FOREIGN KEY (brand_id) REFERENCES marketing_brands(id) ON DELETE SET NULL`
            );
          } else {
            console.warn(
              '[postgres] Skipped fk_products_brand_id due to existing non-matching products.brand_id (preserved data):',
              orphanBrandRes.rows[0]
            );
          }
        }

        const v24Indexes = [
          ['idx_products_brand', 'CREATE INDEX IF NOT EXISTS idx_products_brand ON products(brand_id)'],
          ['idx_mkt_brands_active', 'CREATE INDEX IF NOT EXISTS idx_mkt_brands_active ON marketing_brands(is_active, sort_order ASC)'],
          ['idx_mkt_sec_brands_col', 'CREATE INDEX IF NOT EXISTS idx_mkt_sec_brands_col ON marketing_section_brands(collection_id, sort_order ASC)'],
          ['idx_mkt_sec_brands_brand', 'CREATE INDEX IF NOT EXISTS idx_mkt_sec_brands_brand ON marketing_section_brands(brand_id)'],
          ['idx_stock_avail_req_prod', 'CREATE INDEX IF NOT EXISTS idx_stock_avail_req_prod ON stock_availability_requests(product_id, status)'],
          ['idx_stock_avail_req_cust', 'CREATE INDEX IF NOT EXISTS idx_stock_avail_req_cust ON stock_availability_requests(customer_id, created_at DESC)'],
          ['idx_admin_notif_read', 'CREATE INDEX IF NOT EXISTS idx_admin_notif_read ON admin_notifications(is_read, created_at DESC)'],
          ['idx_admin_notif_dedup', 'CREATE INDEX IF NOT EXISTS idx_admin_notif_dedup ON admin_notifications(dedup_key)'],
        ];
        for (const [idxName, idxSql] of v24Indexes) {
          if (!existingIndexNames.has(idxName)) {
            await txClient.query(idxSql);
          }
        }
      }, currentPool);
    });

    await runTrackedMigrationStep('09c_v25_transfer_schema_hardening', 'v25', async () => {
      const transferSeqs = [
        'seq_stock_transfer_no',
        'seq_rep_transfer_no',
        'seq_rep_item_transfer_no',
        'seq_rep_custody_op_no',
        'seq_rep_custody_return_req_no',
        'seq_fin_tx_no',
      ];
      for (const seqName of transferSeqs) {
        const seqStmt = `CREATE SEQUENCE IF NOT EXISTS ${seqName}`;
        try {
          await currentPool.query(seqStmt);
        } catch (seqErr) {
          if (!isIdempotentDdlError(seqErr, seqStmt)) {
            throw attachPgErrorDiagnostics(seqErr, seqStmt, '09c_v25_transfer_schema_hardening');
          }
        }
      }

      await withTransaction(async (txClient) => {
        const tblRes = await txClient.query(
          `SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
          [activeSchema]
        );
        const existingTblSet = new Set((tblRes.rows || []).map((r) => r.table_name));
        const colRes = await txClient.query(
          `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1`,
          [activeSchema]
        );
        const colMap = new Map();
        for (const r of colRes.rows || []) {
          if (!colMap.has(r.table_name)) colMap.set(r.table_name, new Set());
          colMap.get(r.table_name).add(r.column_name);
        }
        const hasCol = (tbl, col) => colMap.get(tbl)?.has(col) || false;
        let existingIndexNames = new Set();
        try {
          const idxRes = await txClient.query(
            `SELECT indexname FROM pg_indexes WHERE schemaname = $1`,
            [activeSchema]
          );
          existingIndexNames = new Set((idxRes.rows || []).map((r) => r.indexname));
        } catch {
          existingIndexNames = new Set();
        }

        if (!existingTblSet.has('stock_transfer_requests')) {
          await txClient.query(`
            CREATE TABLE IF NOT EXISTS stock_transfer_requests (
              id VARCHAR(64) PRIMARY KEY,
              transfer_number VARCHAR(64) UNIQUE NOT NULL,
              date DATE NOT NULL,
              source_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
              source_warehouse_name TEXT NOT NULL,
              target_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
              target_warehouse_name TEXT NOT NULL,
              transfer_type VARCHAR(32) NOT NULL DEFAULT 'warehouse_transfer',
              status VARCHAR(24) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected', 'executed')),
              reason TEXT DEFAULT '',
              notes TEXT DEFAULT '',
              rejection_reason TEXT,
              created_by_user_id VARCHAR(64),
              created_by TEXT NOT NULL,
              submitted_at TIMESTAMPTZ,
              approved_by_user_id VARCHAR(64),
              approved_by TEXT,
              approved_at TIMESTAMPTZ,
              executed_by_user_id VARCHAR(64),
              executed_by TEXT,
              executed_at TIMESTAMPTZ,
              idempotency_key VARCHAR(128),
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
          `);
          existingTblSet.add('stock_transfer_requests');
        }

        if (!existingTblSet.has('stock_transfer_request_items')) {
          await txClient.query(`
            CREATE TABLE IF NOT EXISTS stock_transfer_request_items (
              id VARCHAR(64) PRIMARY KEY,
              transfer_id VARCHAR(64) NOT NULL REFERENCES stock_transfer_requests(id) ON DELETE CASCADE,
              product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
              product_code VARCHAR(64) DEFAULT '',
              product_barcode VARCHAR(64) DEFAULT '',
              product_name TEXT NOT NULL,
              unit VARCHAR(32) NOT NULL,
              unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
              requested_qty NUMERIC(14, 3) NOT NULL CHECK (requested_qty > 0),
              available_qty_snapshot NUMERIC(14, 3) NOT NULL DEFAULT 0.000,
              executed_qty NUMERIC(14, 3),
              notes TEXT DEFAULT ''
            )
          `);
          existingTblSet.add('stock_transfer_request_items');
        }

        const missingColPatches = [
          ['stock_transfer_requests', 'transfer_type', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS transfer_type VARCHAR(32) NOT NULL DEFAULT 'warehouse_transfer'`],
          ['stock_transfer_requests', 'reason', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS reason TEXT DEFAULT ''`],
          ['stock_transfer_requests', 'notes', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT ''`],
          ['stock_transfer_requests', 'rejection_reason', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS rejection_reason TEXT`],
          ['stock_transfer_requests', 'created_by_user_id', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)`],
          ['stock_transfer_requests', 'submitted_at', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ`],
          ['stock_transfer_requests', 'approved_by_user_id', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS approved_by_user_id VARCHAR(64)`],
          ['stock_transfer_requests', 'approved_by', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS approved_by TEXT`],
          ['stock_transfer_requests', 'approved_at', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ`],
          ['stock_transfer_requests', 'executed_by_user_id', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS executed_by_user_id VARCHAR(64)`],
          ['stock_transfer_requests', 'executed_by', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS executed_by TEXT`],
          ['stock_transfer_requests', 'executed_at', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS executed_at TIMESTAMPTZ`],
          ['stock_transfer_requests', 'idempotency_key', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)`],
          ['stock_transfer_requests', 'updated_at', `ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`],
          ['stock_transfer_request_items', 'product_code', `ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS product_code VARCHAR(64) DEFAULT ''`],
          ['stock_transfer_request_items', 'product_barcode', `ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS product_barcode VARCHAR(64) DEFAULT ''`],
          ['stock_transfer_request_items', 'unit_factor', `ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000`],
          ['stock_transfer_request_items', 'available_qty_snapshot', `ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS available_qty_snapshot NUMERIC(14, 3) NOT NULL DEFAULT 0.000`],
          ['stock_transfer_request_items', 'executed_qty', `ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS executed_qty NUMERIC(14, 3)`],
          ['stock_transfer_request_items', 'notes', `ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT ''`],
          ['stock_movements', 'movement_number', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS movement_number VARCHAR(64)`],
          ['stock_movements', 'target_warehouse_id', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS target_warehouse_id VARCHAR(64)`],
          ['stock_movements', 'target_warehouse_name', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS target_warehouse_name TEXT`],
          ['stock_movements', 'unit', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit VARCHAR(32) DEFAULT ''`],
          ['stock_movements', 'unit_factor', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000`],
          ['stock_movements', 'unit_cost', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(14, 2) NOT NULL DEFAULT 0.00`],
          ['stock_movements', 'balance_before', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS balance_before NUMERIC(12, 3)`],
          ['stock_movements', 'balance_after', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS balance_after NUMERIC(12, 3) DEFAULT 0.000`],
          ['stock_movements', 'related_doc_type', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS related_doc_type VARCHAR(32)`],
          ['stock_movements', 'related_doc_id', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS related_doc_id VARCHAR(64)`],
          ['stock_movements', 'related_doc_number', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS related_doc_number VARCHAR(64)`],
          ['stock_movements', 'created_by_user_id', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)`],
          ['stock_movements', 'actor_identity_id', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)`],
          ['stock_movements', 'actor_employee_id', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)`],
          ['stock_movements', 'acting_role', `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)`],
          ['rep_transfers', 'direction', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS direction VARCHAR(32)`],
          ['rep_transfers', 'sender_id', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS sender_id VARCHAR(64)`],
          ['rep_transfers', 'sender_name', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS sender_name TEXT`],
          ['rep_transfers', 'receiver_id', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS receiver_id VARCHAR(64)`],
          ['rep_transfers', 'receiver_name', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS receiver_name TEXT`],
          ['rep_transfers', 'type', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS type VARCHAR(32)`],
          ['rep_transfers', 'rejection_reason', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS rejection_reason TEXT`],
          ['rep_transfers', 'sent_at', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ`],
          ['rep_transfers', 'confirmed_at', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ`],
          ['rep_transfers', 'rejected_at', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ`],
          ['rep_transfers', 'confirmed_by', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS confirmed_by TEXT`],
          ['rep_transfers', 'audit_trail', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS audit_trail JSONB NOT NULL DEFAULT '[]'::jsonb`],
          ['rep_transfers', 'idempotency_key', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)`],
          ['rep_transfers', 'actor_identity_id', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)`],
          ['rep_transfers', 'actor_employee_id', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)`],
          ['rep_transfers', 'acting_role', `ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)`],
          ['invoices', 'linked_rep_transfer_id', `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)`],
          ['invoices', 'linked_rep_transfer_number', `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)`],
          ['rep_item_transfers', 'invoice_id', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS invoice_id VARCHAR(64)`],
          ['rep_item_transfers', 'invoice_number', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS invoice_number VARCHAR(64)`],
          ['rep_item_transfers', 'sender_representative_id', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sender_representative_id VARCHAR(64)`],
          ['rep_item_transfers', 'sender_representative_name', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sender_representative_name TEXT DEFAULT ''`],
          ['rep_item_transfers', 'transfer_mode', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS transfer_mode VARCHAR(32) NOT NULL DEFAULT 'transfer'`],
          ['rep_item_transfers', 'dispatched_by', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS dispatched_by TEXT`],
          ['rep_item_transfers', 'dispatched_at', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ`],
          ['rep_item_transfers', 'sent_by', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_by TEXT`],
          ['rep_item_transfers', 'sent_at', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ`],
          ['rep_item_transfers', 'duration_ms', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS duration_ms INT`],
          ['rep_item_transfers', 'reviewed_by', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS reviewed_by TEXT`],
          ['rep_item_transfers', 'reviewed_at', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ`],
          ['rep_item_transfers', 'executed_at', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS executed_at TIMESTAMPTZ`],
          ['rep_item_transfers', 'received_by', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS received_by TEXT`],
          ['rep_item_transfers', 'received_at', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ`],
          ['rep_item_transfers', 'confirmed_by_user_id', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmed_by_user_id VARCHAR(64)`],
          ['rep_item_transfers', 'confirmation_notes', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmation_notes TEXT DEFAULT ''`],
          ['rep_item_transfers', 'idempotency_key', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)`],
          ['rep_item_transfers', 'actor_identity_id', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)`],
          ['rep_item_transfers', 'actor_employee_id', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)`],
          ['rep_item_transfers', 'acting_role', `ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)`],
          ['rep_item_transfer_items', 'barcode', `ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS barcode VARCHAR(64)`],
          ['rep_item_transfer_items', 'approved_qty', `ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS approved_qty NUMERIC(12, 3)`],
          ['rep_item_transfer_items', 'executed_qty', `ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS executed_qty NUMERIC(12, 3)`],
          ['rep_item_transfer_items', 'received_qty', `ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS received_qty NUMERIC(12, 3)`],
          ['rep_item_transfer_items', 'discrepancy_qty', `ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS discrepancy_qty NUMERIC(12, 3)`],
          ['rep_custody_operations', 'invoice_id', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS invoice_id VARCHAR(64)`],
          ['rep_custody_operations', 'invoice_number', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS invoice_number VARCHAR(64)`],
          ['rep_custody_operations', 'customer_id', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS customer_id VARCHAR(64)`],
          ['rep_custody_operations', 'customer_name', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS customer_name TEXT DEFAULT ''`],
          ['rep_custody_operations', 'created_by_user_id', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)`],
          ['rep_custody_operations', 'actor_identity_id', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)`],
          ['rep_custody_operations', 'actor_employee_id', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)`],
          ['rep_custody_operations', 'acting_role', `ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)`],
        ];
        for (const [tbl, col, ddl] of missingColPatches) {
          if (existingTblSet.has(tbl) && !hasCol(tbl, col)) {
            await txClient.query(ddl);
          }
        }

        if (!existingIndexNames.has('idx_stock_transfers_status')) {
          await txClient.query('CREATE INDEX IF NOT EXISTS idx_stock_transfers_status ON stock_transfer_requests(status)');
        }
        if (!existingIndexNames.has('idx_stock_transfer_items_transfer')) {
          await txClient.query('CREATE INDEX IF NOT EXISTS idx_stock_transfer_items_transfer ON stock_transfer_request_items(transfer_id)');
        }

        // Non-destructively advance transfer/custody sequences ahead of any existing document numbers
        const seqSources = [
          ['seq_stock_transfer_no', 'stock_transfer_requests', 'transfer_number'],
          ['seq_rep_transfer_no', 'rep_transfers', 'transfer_number'],
          ['seq_rep_item_transfer_no', 'rep_item_transfers', 'request_number'],
          ['seq_rep_custody_op_no', 'rep_custody_operations', 'operation_number'],
          ['seq_rep_custody_return_req_no', 'rep_custody_return_requests', 'request_number'],
          ['seq_sync_dispatch_no', 'sync_dispatch_batches', 'batch_number'],
        ];
        for (const [seqName, tblName, colName] of seqSources) {
          try {
            const numRows = await txClient.query(`SELECT ${colName} AS num FROM ${tblName} WHERE ${colName} IS NOT NULL`);
            let maxVal = 0;
            for (const nr of numRows.rows || []) {
              const m = String(nr.num || '').match(/(\d+)$/);
              if (m) {
                const parsed = Number.parseInt(m[1], 10);
                if (Number.isFinite(parsed) && parsed > maxVal) maxVal = parsed;
              }
            }
            if (maxVal > 0) {
              let currentLast = 0;
              try {
                const lvRes = await txClient.query(`SELECT last_value, is_called FROM ${seqName}`);
                if (lvRes.rows?.[0]) {
                  currentLast = lvRes.rows[0].is_called ? Number(lvRes.rows[0].last_value || 0) : 0;
                }
              } catch {
                currentLast = 0;
              }
              if (maxVal > currentLast) {
                await txClient.query(`SELECT setval($1, $2, true)`, [seqName, maxVal]);
              }
            }
          } catch {
            // Skip sequence adjustment if sequence metadata differs (e.g., pg-mem)
          }
        }
      }, currentPool);
    });

    await runTrackedMigrationStep('09d_v26_excel_import_tables', 'v26', async () => {
      const v26Statements = [
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS import_batch_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS imported_from_file BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS source_file_name TEXT`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS company_name TEXT DEFAULT ''`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS secondary_phone VARCHAR(32)`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT ''`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS governorate TEXT DEFAULT ''`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS area TEXT DEFAULT ''`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS contact_info TEXT DEFAULT ''`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS import_batch_id VARCHAR(64)`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS imported_from_file BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS source_file_name TEXT`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1`,
        `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
        `CREATE TABLE IF NOT EXISTS import_batches (
          id VARCHAR(64) PRIMARY KEY,
          entity_type VARCHAR(24) NOT NULL CHECK (entity_type IN ('customers', 'suppliers', 'products')),
          source_program VARCHAR(64) NOT NULL DEFAULT 'excel',
          file_name TEXT NOT NULL DEFAULT '',
          sheet_name TEXT NOT NULL DEFAULT '',
          duplicate_mode VARCHAR(24) NOT NULL DEFAULT 'skip',
          allow_update_balances_and_stock BOOLEAN NOT NULL DEFAULT FALSE,
          default_warehouse_id VARCHAR(64),
          total_rows INT NOT NULL DEFAULT 0,
          created_count INT NOT NULL DEFAULT 0,
          updated_count INT NOT NULL DEFAULT 0,
          skipped_count INT NOT NULL DEFAULT 0,
          error_count INT NOT NULL DEFAULT 0,
          status VARCHAR(32) NOT NULL DEFAULT 'committed' CHECK (status IN ('committed', 'rolled_back', 'partially_rolled_back')),
          mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
          record_ops JSONB NOT NULL DEFAULT '[]'::jsonb,
          summary JSONB NOT NULL DEFAULT '{}'::jsonb,
          idempotency_key VARCHAR(128),
          created_by_user_id VARCHAR(64),
          created_by_name TEXT NOT NULL DEFAULT '',
          rolled_back_by_user_id VARCHAR(64),
          rolled_back_by_name TEXT DEFAULT '',
          rolled_back_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS import_mapping_presets (
          id VARCHAR(64) PRIMARY KEY,
          name TEXT NOT NULL,
          entity_type VARCHAR(24) NOT NULL CHECK (entity_type IN ('customers', 'suppliers', 'products')),
          source_program VARCHAR(64) NOT NULL DEFAULT 'custom',
          mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
          options JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_by_user_id VARCHAR(64),
          created_by_name TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_import_batches_entity ON import_batches(entity_type, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_import_batches_idem ON import_batches(idempotency_key)`,
        `CREATE INDEX IF NOT EXISTS idx_customers_import_batch ON customers(import_batch_id)`,
        `CREATE INDEX IF NOT EXISTS idx_suppliers_import_batch ON suppliers(import_batch_id)`,
        `CREATE INDEX IF NOT EXISTS idx_import_presets_entity ON import_mapping_presets(entity_type, updated_at DESC)`,
      ];
      for (const stmt of v26Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v26 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '09d_v26_excel_import_tables');
          }
        }
      }
    });

    await runTrackedMigrationStep('09e_v27_ecommerce_channels_bundles_gifts', 'v27', async () => {
      const v27Statements = [
        `ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_selling_price NUMERIC(14, 2)`,
        `ALTER TABLE products ADD COLUMN IF NOT EXISTS retail_selling_price NUMERIC(14, 2)`,
        `ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_visible BOOLEAN NOT NULL DEFAULT TRUE`,
        `ALTER TABLE products ADD COLUMN IF NOT EXISTS retail_visible BOOLEAN NOT NULL DEFAULT TRUE`,
        `ALTER TABLE products ADD COLUMN IF NOT EXISTS is_featured BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE product_units ADD COLUMN IF NOT EXISTS wholesale_selling_price NUMERIC(14, 2)`,
        `ALTER TABLE product_units ADD COLUMN IF NOT EXISTS retail_selling_price NUMERIC(14, 2)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS default_sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale'`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS sale_channel VARCHAR(16) NOT NULL DEFAULT 'both'`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS conflict_policy VARCHAR(24) NOT NULL DEFAULT 'highest_discount'`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS min_cart_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS bundle_items JSONB NOT NULL DEFAULT '[]'::jsonb`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS max_total_uses INT`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS max_uses_per_customer INT`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS usage_count INT NOT NULL DEFAULT 0`,
        `ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS priority INT NOT NULL DEFAULT 0`,
        `ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS placement VARCHAR(24) NOT NULL DEFAULT 'hero'`,
        `ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS badge_text TEXT DEFAULT ''`,
        `ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS cta_text TEXT DEFAULT ''`,
        `ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS accent_theme VARCHAR(32) DEFAULT ''`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale'`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS subtotal_before_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS offer_discount_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS cart_offer_id VARCHAR(64)`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS cart_offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS applied_offer_ids JSONB NOT NULL DEFAULT '[]'::jsonb`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS applied_offers_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb`,
        `ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS regular_unit_price NUMERIC(14, 2)`,
        `ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS applied_offer_id VARCHAR(64)`,
        `ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS is_free_gift BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS gift_source_offer_id VARCHAR(64)`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale'`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS offer_discount_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cart_offer_id VARCHAR(64)`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cart_offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS applied_offer_ids JSONB NOT NULL DEFAULT '[]'::jsonb`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS applied_offers_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb`,
        `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS regular_unit_price NUMERIC(14, 2)`,
        `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS applied_offer_id VARCHAR(64)`,
        `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS is_free_gift BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS gift_source_offer_id VARCHAR(64)`,
        `CREATE TABLE IF NOT EXISTS offer_redemptions (
          id VARCHAR(64) PRIMARY KEY,
          offer_id VARCHAR(64) NOT NULL,
          customer_id VARCHAR(64) NOT NULL,
          order_id VARCHAR(64),
          invoice_id VARCHAR(64),
          discount_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          free_gift_cost NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale',
          status VARCHAR(24) NOT NULL DEFAULT 'reserved',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_offer_redemptions_offer ON offer_redemptions(offer_id, status)`,
        `CREATE INDEX IF NOT EXISTS idx_offer_redemptions_customer ON offer_redemptions(offer_id, customer_id, status)`,
        `CREATE INDEX IF NOT EXISTS idx_offer_redemptions_order ON offer_redemptions(order_id)`,
        `CREATE INDEX IF NOT EXISTS idx_offer_redemptions_invoice ON offer_redemptions(invoice_id)`,
      ];
      for (const stmt of v27Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v27 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '09e_v27_ecommerce_channels_bundles_gifts');
          }
        }
      }
    });

    await runTrackedMigrationStep('09f_v28_taxonomy_images_and_sort_order', 'v28', async () => {
      const v28ColumnChecks = [
        { table: 'product_groups', column: 'image', sql: `ALTER TABLE product_groups ADD COLUMN IF NOT EXISTS image TEXT` },
        { table: 'product_groups', column: 'sort_order', sql: `ALTER TABLE product_groups ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0` },
        { table: 'product_categories', column: 'image', sql: `ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS image TEXT` },
        { table: 'product_categories', column: 'sort_order', sql: `ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0` },
        { table: 'product_categories', column: 'updated_at', sql: `ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()` },
      ];
      let existingColSet = null;
      try {
        const colRes = await currentPool.query(
          `SELECT table_name, column_name
           FROM information_schema.columns
           WHERE table_schema = current_schema()
             AND table_name IN ('product_groups', 'product_categories')`
        );
        existingColSet = new Set(colRes.rows.map((r) => `${r.table_name}.${r.column_name}`));
      } catch {
        existingColSet = null;
      }

      const v28Statements = [
        ...v28ColumnChecks
          .filter((item) => !existingColSet || !existingColSet.has(`${item.table}.${item.column}`))
          .map((item) => item.sql),
        `CREATE INDEX IF NOT EXISTS idx_product_groups_sort_order ON product_groups(sort_order, created_at)`,
        `CREATE INDEX IF NOT EXISTS idx_product_categories_group_sort ON product_categories(group_id, sort_order, created_at)`,
      ];
      for (const stmt of v28Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v28 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '09f_v28_taxonomy_images_and_sort_order');
          }
        }
      }
    });

    await runTrackedMigrationStep('09g_v29_sales_routes_and_customer_activation', 'v29', async () => {
      const v29Statements = [
        `ALTER TABLE products ADD COLUMN IF NOT EXISTS show_in_wholesale BOOLEAN NOT NULL DEFAULT TRUE`,
        `ALTER TABLE products ADD COLUMN IF NOT EXISTS show_in_retail BOOLEAN NOT NULL DEFAULT TRUE`,
        `ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS customer_service_phone VARCHAR(64) NOT NULL DEFAULT ''`,
        `ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS customer_service_whatsapp VARCHAR(64) NOT NULL DEFAULT ''`,
        `ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS customer_service_message TEXT NOT NULL DEFAULT ''`,
        `CREATE TABLE IF NOT EXISTS sales_routes (
          id VARCHAR(64) PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
          visible_on_registration BOOLEAN NOT NULL DEFAULT TRUE,
          representative_id VARCHAR(64),
          representative_name TEXT NOT NULL DEFAULT '',
          created_by_user_id VARCHAR(64),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS customer_route_history (
          id VARCHAR(64) PRIMARY KEY,
          customer_id VARCHAR(64) NOT NULL,
          from_route_id VARCHAR(64),
          from_route_name TEXT NOT NULL DEFAULT '',
          to_route_id VARCHAR(64),
          to_route_name TEXT NOT NULL DEFAULT '',
          changed_by_user_id VARCHAR(64),
          changed_by_name TEXT NOT NULL DEFAULT '',
          reason TEXT NOT NULL DEFAULT '',
          changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS account_status VARCHAR(32) NOT NULL DEFAULT 'active'`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS proposed_route_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS sales_route_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS national_id VARCHAR(64) DEFAULT ''`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS activation_notes TEXT DEFAULT ''`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_by_user_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ`,
        `CREATE INDEX IF NOT EXISTS idx_sales_routes_status ON sales_routes(status, visible_on_registration)`,
        `CREATE INDEX IF NOT EXISTS idx_sales_routes_rep ON sales_routes(representative_id)`,
        `CREATE INDEX IF NOT EXISTS idx_customer_route_history_cust ON customer_route_history(customer_id, changed_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_customer_route_history_to_route ON customer_route_history(to_route_id)`,
        `CREATE INDEX IF NOT EXISTS idx_customers_sales_route ON customers(sales_route_id)`,
        `CREATE INDEX IF NOT EXISTS idx_customers_proposed_route ON customers(proposed_route_id)`,
        `CREATE INDEX IF NOT EXISTS idx_customers_account_status ON customers(account_status)`,
      ];
      for (const stmt of v29Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            console.error('[postgres] v29 DDL statement failed:', stmt, err);
            throw attachPgErrorDiagnostics(err, stmt, '09g_v29_sales_routes_and_customer_activation');
          }
        }
      }
      // Preserve existing active status for any legacy rows that had null/empty account_status
      try {
        await currentPool.query(
          `UPDATE customers SET account_status = 'active' WHERE account_status IS NULL OR account_status = ''`
        );
      } catch (updErr) {
        if (!isIdempotentDdlError(updErr, 'UPDATE customers account_status')) {
          throw attachPgErrorDiagnostics(updErr, 'UPDATE customers SET account_status', '09g_v29_sales_routes_and_customer_activation');
        }
      }
      // Preserve existing wholesale/retail visibility flags when adding show_in_wholesale/show_in_retail
      try {
        await currentPool.query(
          `UPDATE products SET show_in_wholesale = FALSE WHERE wholesale_visible = FALSE AND show_in_wholesale = TRUE`
        );
        await currentPool.query(
          `UPDATE products SET show_in_retail = FALSE WHERE retail_visible = FALSE AND show_in_retail = TRUE`
        );
      } catch (visErr) {
        if (!isIdempotentDdlError(visErr, 'UPDATE products show_in_wholesale/show_in_retail')) {
          throw attachPgErrorDiagnostics(visErr, 'UPDATE products show_in_wholesale/show_in_retail', '09g_v29_sales_routes_and_customer_activation');
        }
      }
      // Apply whitespace normalization, unique lower(name) index, guarded foreign keys, and account_status CHECK on real PostgreSQL
      const v29ConstraintBlock = `
        DO $$
        BEGIN
          UPDATE customers
          SET account_status = 'active'
          WHERE account_status IS NULL OR BTRIM(account_status) = '';

          IF NOT EXISTS (
            SELECT 1 FROM pg_indexes
            WHERE schemaname = current_schema()
              AND tablename = 'sales_routes'
              AND indexname = 'idx_sales_routes_name_lower_unique'
          ) AND NOT EXISTS (
            SELECT 1 FROM sales_routes
            GROUP BY LOWER(BTRIM(name))
            HAVING COUNT(*) > 1
          ) THEN
            EXECUTE 'CREATE UNIQUE INDEX idx_sales_routes_name_lower_unique ON sales_routes (LOWER(name))';
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'sales_routes'
              AND constraint_name = 'fk_sales_routes_rep_id'
          ) AND NOT EXISTS (
            SELECT 1 FROM sales_routes sr
            LEFT JOIN representatives r ON r.id = sr.representative_id
            WHERE sr.representative_id IS NOT NULL AND BTRIM(sr.representative_id) <> '' AND r.id IS NULL
          ) THEN
            EXECUTE 'ALTER TABLE sales_routes ADD CONSTRAINT fk_sales_routes_rep_id FOREIGN KEY (representative_id) REFERENCES representatives(id) ON DELETE SET NULL';
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'customer_route_history'
              AND constraint_name = 'fk_customer_route_history_customer_id'
          ) AND NOT EXISTS (
            SELECT 1 FROM customer_route_history h
            LEFT JOIN customers c ON c.id = h.customer_id
            WHERE c.id IS NULL
          ) THEN
            EXECUTE 'ALTER TABLE customer_route_history ADD CONSTRAINT fk_customer_route_history_customer_id FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE';
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'customer_route_history'
              AND constraint_name = 'fk_customer_route_history_from_route_id'
          ) AND NOT EXISTS (
            SELECT 1 FROM customer_route_history h
            LEFT JOIN sales_routes sr ON sr.id = h.from_route_id
            WHERE h.from_route_id IS NOT NULL AND BTRIM(h.from_route_id) <> '' AND sr.id IS NULL
          ) THEN
            EXECUTE 'ALTER TABLE customer_route_history ADD CONSTRAINT fk_customer_route_history_from_route_id FOREIGN KEY (from_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'customer_route_history'
              AND constraint_name = 'fk_customer_route_history_to_route_id'
          ) AND NOT EXISTS (
            SELECT 1 FROM customer_route_history h
            LEFT JOIN sales_routes sr ON sr.id = h.to_route_id
            WHERE h.to_route_id IS NOT NULL AND BTRIM(h.to_route_id) <> '' AND sr.id IS NULL
          ) THEN
            EXECUTE 'ALTER TABLE customer_route_history ADD CONSTRAINT fk_customer_route_history_to_route_id FOREIGN KEY (to_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'customers'
              AND constraint_name = 'fk_customers_sales_route_id'
          ) AND NOT EXISTS (
            SELECT 1 FROM customers c
            LEFT JOIN sales_routes sr ON sr.id = c.sales_route_id
            WHERE c.sales_route_id IS NOT NULL AND BTRIM(c.sales_route_id) <> '' AND sr.id IS NULL
          ) THEN
            EXECUTE 'ALTER TABLE customers ADD CONSTRAINT fk_customers_sales_route_id FOREIGN KEY (sales_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'customers'
              AND constraint_name = 'fk_customers_proposed_route_id'
          ) AND NOT EXISTS (
            SELECT 1 FROM customers c
            LEFT JOIN sales_routes sr ON sr.id = c.proposed_route_id
            WHERE c.proposed_route_id IS NOT NULL AND BTRIM(c.proposed_route_id) <> '' AND sr.id IS NULL
          ) THEN
            EXECUTE 'ALTER TABLE customers ADD CONSTRAINT fk_customers_proposed_route_id FOREIGN KEY (proposed_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'customers'
              AND constraint_name = 'chk_customers_account_status'
          ) AND NOT EXISTS (
            SELECT 1 FROM customers
            WHERE account_status NOT IN ('pending_review', 'pending_activation', 'active', 'suspended', 'rejected')
          ) THEN
            EXECUTE 'ALTER TABLE customers ADD CONSTRAINT chk_customers_account_status CHECK (account_status IN (''pending_review'', ''pending_activation'', ''active'', ''suspended'', ''rejected''))';
          END IF;
        END
        $$;
      `;
      await execSchemaSqlFragment(v29ConstraintBlock, '09g_v29_sales_routes_and_customer_activation');
    });

    await runTrackedMigrationStep('09h_v30_min_order_limits', 'v30', async () => {
      const v30Statements = [
        `CREATE TABLE IF NOT EXISTS store_order_settings (
          id VARCHAR(64) PRIMARY KEY,
          default_min_order_amount NUMERIC(14, 2) NOT NULL DEFAULT 1500.00 CHECK (default_min_order_amount >= 0),
          updated_by_user_id VARCHAR(64),
          updated_by_name TEXT NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `INSERT INTO store_order_settings (id, default_min_order_amount, updated_by_name)
         VALUES ('default', 1500.00, 'system')
         ON CONFLICT (id) DO NOTHING`,
        `CREATE TABLE IF NOT EXISTS customer_min_order_overrides (
          id VARCHAR(64) PRIMARY KEY,
          customer_id VARCHAR(64) NOT NULL UNIQUE,
          min_order_amount NUMERIC(14, 2) NOT NULL CHECK (min_order_amount >= 0),
          notes TEXT NOT NULL DEFAULT '',
          updated_by_user_id VARCHAR(64),
          updated_by_name TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_customer_min_order_overrides_updated_at
         ON customer_min_order_overrides(updated_at DESC)`,
        `CREATE TABLE IF NOT EXISTS min_order_audit_logs (
          id VARCHAR(64) PRIMARY KEY,
          scope VARCHAR(24) NOT NULL CHECK (scope IN ('global', 'customer_override', 'bulk_override')),
          customer_id VARCHAR(64),
          customer_name TEXT NOT NULL DEFAULT '',
          action VARCHAR(32) NOT NULL CONSTRAINT chk_min_order_audit_action CHECK (action IN ('set_global', 'set_override', 'clear_override', 'set_enabled', 'set_scope_mode', 'set_exempt', 'set_targeted', 'bulk_exempt', 'bulk_targeted', 'bulk_clear')),
          old_amount NUMERIC(14, 2),
          new_amount NUMERIC(14, 2),
          changed_by_user_id VARCHAR(64),
          changed_by_name TEXT NOT NULL DEFAULT '',
          changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_min_order_audit_changed_at
         ON min_order_audit_logs(changed_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_min_order_audit_customer
         ON min_order_audit_logs(customer_id, changed_at DESC)`,
      ];
      for (const stmt of v30Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            throw attachPgErrorDiagnostics(err, stmt, '09h_v30_min_order_limits');
          }
        }
      }
      const v30FkBlock = `
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE constraint_schema = current_schema()
              AND table_name = 'customer_min_order_overrides'
              AND constraint_name = 'fk_customer_min_order_overrides_customer_id'
          ) AND NOT EXISTS (
            SELECT 1 FROM customer_min_order_overrides o
            LEFT JOIN customers c ON c.id = o.customer_id
            WHERE c.id IS NULL
          ) THEN
            EXECUTE 'ALTER TABLE customer_min_order_overrides ADD CONSTRAINT fk_customer_min_order_overrides_customer_id FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE';
          END IF;
        END
        $$;
      `;
      await execSchemaSqlFragment(v30FkBlock, '09h_v30_min_order_limits');
    });

    await runTrackedMigrationStep('09i_v31_geo_sales_routes', 'v31', async () => {
      const v31Statements = [
        `CREATE TABLE IF NOT EXISTS geo_governorates (
          id VARCHAR(64) PRIMARY KEY,
          code VARCHAR(64) UNIQUE,
          name TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          is_active BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS geo_cities (
          id VARCHAR(64) PRIMARY KEY,
          governorate_id VARCHAR(64) NOT NULL REFERENCES geo_governorates(id),
          name TEXT NOT NULL,
          is_active BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS geo_neighborhoods (
          id VARCHAR(64) PRIMARY KEY,
          city_id VARCHAR(64) NOT NULL REFERENCES geo_cities(id),
          governorate_id VARCHAR(64) NOT NULL REFERENCES geo_governorates(id),
          name TEXT NOT NULL,
          is_custom BOOLEAN NOT NULL DEFAULT FALSE,
          is_active BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS sales_route_neighborhoods (
          id VARCHAR(64) PRIMARY KEY,
          route_id VARCHAR(64) NOT NULL REFERENCES sales_routes(id) ON DELETE CASCADE,
          governorate_id VARCHAR(64) NOT NULL,
          city_id VARCHAR(64) NOT NULL,
          neighborhood_id VARCHAR(64) NOT NULL,
          neighborhood_name TEXT NOT NULL DEFAULT '',
          is_active_binding BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS governorate_id VARCHAR(64)`,
        `ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS governorate_name TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS city_id VARCHAR(64)`,
        `ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS city_name TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS governorate_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS city_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS neighborhood_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS neighborhood_name TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS route_assignment_status VARCHAR(32) NOT NULL DEFAULT 'unassigned'`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS sales_route_id VARCHAR(64)`,
        `ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS sales_route_name TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sales_route_id VARCHAR(64)`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sales_route_name TEXT NOT NULL DEFAULT ''`,
        `CREATE INDEX IF NOT EXISTS idx_geo_cities_gov ON geo_cities(governorate_id, is_active)`,
        `CREATE INDEX IF NOT EXISTS idx_geo_neighborhoods_city ON geo_neighborhoods(city_id, is_active)`,
        `CREATE INDEX IF NOT EXISTS idx_geo_neighborhoods_gov ON geo_neighborhoods(governorate_id)`,
        `CREATE INDEX IF NOT EXISTS idx_srn_route ON sales_route_neighborhoods(route_id)`,
        `CREATE INDEX IF NOT EXISTS idx_srn_geo_lookup ON sales_route_neighborhoods(governorate_id, city_id, neighborhood_id)`,
        `CREATE INDEX IF NOT EXISTS idx_sales_routes_geo ON sales_routes(governorate_id, city_id)`,
        `CREATE INDEX IF NOT EXISTS idx_customers_geo_ids ON customers(governorate_id, city_id, neighborhood_id)`,
        `CREATE INDEX IF NOT EXISTS idx_orders_sales_route ON customer_item_orders(sales_route_id)`,
        `CREATE INDEX IF NOT EXISTS idx_invoices_sales_route ON invoices(sales_route_id)`,
      ];
      for (const stmt of v31Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            throw attachPgErrorDiagnostics(err, stmt, '09i_v31_geo_sales_routes');
          }
        }
      }
      // Partial unique index prevents two active routes from binding the same neighborhood in the same governorate+city
      try {
        await currentPool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS uq_active_route_neighborhood ON sales_route_neighborhoods(governorate_id, city_id, neighborhood_id) WHERE is_active_binding = TRUE`
        );
      } catch {
        // Fallback enforced transactionally on engines with partial-index syntax limits (e.g. pg-mem)
      }

      // Idempotent seed of Egypt governorates, cities, and neighborhoods (preserves custom admin entries)
      const govCountRes = await currentPool.query('SELECT COUNT(*)::int AS c FROM geo_governorates');
      if (Number(govCountRes.rows[0]?.c || 0) < GEO_GOVERNORATES.length) {
        for (const g of GEO_GOVERNORATES) {
          await currentPool.query(
            `INSERT INTO geo_governorates (id, code, name, sort_order, is_active) VALUES ($1,$2,$3,$4,TRUE) ON CONFLICT (id) DO NOTHING`,
            [g.id, g.code, g.name, g.sortOrder]
          );
        }
      }
      const cityCountRes = await currentPool.query('SELECT COUNT(*)::int AS c FROM geo_cities');
      if (Number(cityCountRes.rows[0]?.c || 0) < GEO_CITIES.length) {
        const batchSize = 50;
        for (let i = 0; i < GEO_CITIES.length; i += batchSize) {
          const chunk = GEO_CITIES.slice(i, i + batchSize);
          const vals = [];
          const placeholders = chunk
            .map((c, idx) => {
              const b = idx * 3;
              vals.push(c.id, c.governorateId, c.name);
              return `($${b + 1},$${b + 2},$${b + 3},TRUE)`;
            })
            .join(',');
          await currentPool.query(
            `INSERT INTO geo_cities (id, governorate_id, name, is_active) VALUES ${placeholders} ON CONFLICT (id) DO NOTHING`,
            vals
          );
        }
      }
      const nbCountRes = await currentPool.query('SELECT COUNT(*)::int AS c FROM geo_neighborhoods');
      if (Number(nbCountRes.rows[0]?.c || 0) < GEO_NEIGHBORHOODS.length) {
        const batchSize = 100;
        for (let i = 0; i < GEO_NEIGHBORHOODS.length; i += batchSize) {
          const chunk = GEO_NEIGHBORHOODS.slice(i, i + batchSize);
          const vals = [];
          const placeholders = chunk
            .map((n, idx) => {
              const b = idx * 4;
              vals.push(n.id, n.cityId, n.governorateId, n.name);
              return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},FALSE,TRUE)`;
            })
            .join(',');
          await currentPool.query(
            `INSERT INTO geo_neighborhoods (id, city_id, governorate_id, name, is_custom, is_active) VALUES ${placeholders} ON CONFLICT (id) DO NOTHING`,
            vals
          );
        }
      }

      // Preserve existing customer route assignments cleanly without modifying addresses or financial records
      try {
        await currentPool.query(
          `UPDATE customers SET route_assignment_status = 'manual_assigned' WHERE COALESCE(sales_route_id, '') <> '' AND (route_assignment_status IS NULL OR route_assignment_status = '' OR route_assignment_status = 'unassigned')`
        );
      } catch {
        // Non-fatal
      }
    });

    // Idempotent runtime safety check for critical transfer/invoice link columns & sequences on already-migrated legacy DBs
    const runtimeTransferRepairStmts = [
      "CREATE SEQUENCE IF NOT EXISTS seq_stock_transfer_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_transfer_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_item_transfer_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_custody_op_no",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_custody_return_req_no",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS invoice_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS invoice_number VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sender_representative_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sender_representative_name TEXT DEFAULT ''",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS transfer_mode VARCHAR(32) NOT NULL DEFAULT 'transfer'",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS dispatched_by TEXT",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_by TEXT",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS duration_ms INT",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS reviewed_by TEXT",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS executed_at TIMESTAMPTZ",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS received_by TEXT",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmed_by_user_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmation_notes TEXT DEFAULT ''",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
      "ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS barcode VARCHAR(64)",
      "ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS approved_qty NUMERIC(12, 3)",
      "ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS executed_qty NUMERIC(12, 3)",
      "ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS received_qty NUMERIC(12, 3)",
      "ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS discrepancy_qty NUMERIC(12, 3)",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS transfer_type VARCHAR(32) NOT NULL DEFAULT 'warehouse_transfer'",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS reason TEXT DEFAULT ''",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT ''",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS rejection_reason TEXT",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS approved_by_user_id VARCHAR(64)",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS approved_by TEXT",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS executed_by_user_id VARCHAR(64)",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS executed_by TEXT",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS executed_at TIMESTAMPTZ",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)",
      "ALTER TABLE stock_transfer_requests ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
      "ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS product_code VARCHAR(64) DEFAULT ''",
      "ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS product_barcode VARCHAR(64) DEFAULT ''",
      "ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000",
      "ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS available_qty_snapshot NUMERIC(14, 3) NOT NULL DEFAULT 0.000",
      "ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS executed_qty NUMERIC(14, 3)",
      "ALTER TABLE stock_transfer_request_items ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT ''",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS movement_number VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS target_warehouse_id VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS target_warehouse_name TEXT",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit VARCHAR(32) DEFAULT ''",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS balance_before NUMERIC(12, 3)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS balance_after NUMERIC(12, 3) DEFAULT 0.000",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS related_doc_type VARCHAR(32)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS related_doc_id VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS related_doc_number VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64)",
      "ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_orders_linked_rep_transfer ON customer_item_orders(linked_rep_transfer_id)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS linked_customer_order_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS linked_customer_order_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_rep_item_transfers_customer_order ON rep_item_transfers(linked_customer_order_id)",
      "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_invoice_payments_rep_transfer ON invoice_payments(linked_rep_transfer_id)",
      "ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_invoice_returns_rep_transfer ON invoice_returns(linked_rep_transfer_id)",
      "ALTER TABLE sales_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE sales_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_sales_return_reqs_rep_transfer ON sales_return_requests(linked_rep_transfer_id)",
      "ALTER TABLE purchase_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE purchase_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_purchase_return_reqs_rep_transfer ON purchase_return_requests(linked_rep_transfer_id)",
      "ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_fin_tx_rep_transfer ON financial_transactions(linked_rep_transfer_id)",
      "ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_expenses_incomes_rep_transfer ON expenses_incomes(linked_rep_transfer_id)",
      "ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_rep_transfers_rep_transfer ON rep_transfers(linked_rep_transfer_id)",
      "ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_rep_custody_ops_rep_transfer ON rep_custody_operations(linked_rep_transfer_id)",
      "ALTER TABLE rep_custody_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE rep_custody_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_rep_custody_ret_reqs_rep_transfer ON rep_custody_return_requests(linked_rep_transfer_id)",
      "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_order_adv_pay_rep_transfer ON order_advance_payments(linked_rep_transfer_id)",
      "ALTER TABLE treasury_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE treasury_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_treasury_transfers_rep_transfer ON treasury_transfers(linked_rep_transfer_id)",
      "ALTER TABLE rep_custody_ledger ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE rep_custody_ledger ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_rep_transfer ON rep_custody_ledger(linked_rep_transfer_id)",
      "ALTER TABLE rep_custody_expenses ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE rep_custody_expenses ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_rep_custody_expenses_rep_transfer ON rep_custody_expenses(linked_rep_transfer_id)",
      "ALTER TABLE rep_custody_settlements ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64)",
      "ALTER TABLE rep_custody_settlements ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64)",
      "CREATE INDEX IF NOT EXISTS idx_rep_custody_settlements_rep_transfer ON rep_custody_settlements(linked_rep_transfer_id)",
      "CREATE SEQUENCE IF NOT EXISTS seq_transfer_goods_invoice_no START 1",
      "CREATE SEQUENCE IF NOT EXISTS seq_transfer_fin_voucher_no START 1",
      "CREATE SEQUENCE IF NOT EXISTS seq_rep_settlement_batch_no START 1",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS lifecycle_status VARCHAR(16) NOT NULL DEFAULT 'draft'",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS goods_transfer_invoice_number VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS financial_voucher_number VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS goods_total_value NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS attached_cash_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS attached_cash_transfer_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS attached_cash_transfer_number VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS cashbox_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS cashbox_name TEXT DEFAULT ''",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settlement_batch_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settlement_batch_number VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settled_by TEXT",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settled_by_user_id VARCHAR(64)",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ",
      "ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settlement_summary JSONB NOT NULL DEFAULT '{}'::jsonb",
      "CREATE INDEX IF NOT EXISTS idx_rep_item_transfers_lifecycle ON rep_item_transfers(lifecycle_status, created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_rep_item_transfers_settlement ON rep_item_transfers(settlement_batch_id)",
      "ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS reference_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      "ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS line_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00",
      `CREATE TABLE IF NOT EXISTS rep_settlement_batches (
        id VARCHAR(64) PRIMARY KEY,
        batch_number VARCHAR(64) UNIQUE NOT NULL,
        idempotency_key VARCHAR(128) UNIQUE NOT NULL,
        representative_id VARCHAR(64) NOT NULL REFERENCES representatives(id) ON DELETE RESTRICT,
        representative_name TEXT NOT NULL DEFAULT '',
        transfer_order_id VARCHAR(64),
        transfer_order_number VARCHAR(64),
        sender_user_id VARCHAR(64) NOT NULL,
        sender_name TEXT NOT NULL DEFAULT '',
        lifecycle_status VARCHAR(24) NOT NULL DEFAULT 'sent' CHECK (lifecycle_status IN ('draft', 'sent', 'received', 'settled', 'rejected')),
        total_sales_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        total_purchases_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        total_collections_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        total_returns_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        total_expenses_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        total_transfers_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        goods_value_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        attached_cash_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        cash_owed_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        net_settlement_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        cash_settled_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
        main_cashbox_id VARCHAR(64),
        main_cashbox_name TEXT DEFAULT '',
        operations_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
        operation_keys JSONB NOT NULL DEFAULT '[]'::jsonb,
        remaining_goods_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
        summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        rep_copy_retained BOOLEAN NOT NULL DEFAULT TRUE,
        notes TEXT DEFAULT '',
        settlement_notes TEXT DEFAULT '',
        sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        received_by_user_id VARCHAR(64),
        received_by_name TEXT DEFAULT '',
        received_at TIMESTAMPTZ,
        settled_by_user_id VARCHAR(64),
        settled_by_name TEXT DEFAULT '',
        settled_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      "CREATE INDEX IF NOT EXISTS idx_rep_settlement_batches_rep ON rep_settlement_batches(representative_id, created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_rep_settlement_batches_transfer ON rep_settlement_batches(transfer_order_id)",
      "CREATE INDEX IF NOT EXISTS idx_rep_settlement_batches_status ON rep_settlement_batches(lifecycle_status, created_at DESC)",
    ];
    for (const stmt of runtimeTransferRepairStmts) {
      try {
        await currentPool.query(stmt);
      } catch (repairErr) {
        if (!isIdempotentDdlError(repairErr, stmt)) {
          throw attachPgErrorDiagnostics(repairErr, stmt, '10_pre_verify_transfer_safety');
        }
      }
    }

    await runTrackedMigrationStep('09j_v32_min_order_modes', 'v32', async () => {
      const v32Statements = [
        `ALTER TABLE store_order_settings ADD COLUMN IF NOT EXISTS is_enabled BOOLEAN NOT NULL DEFAULT TRUE`,
        `ALTER TABLE store_order_settings ADD COLUMN IF NOT EXISTS scope_mode VARCHAR(32) NOT NULL DEFAULT 'all'`,
        `ALTER TABLE customer_min_order_overrides ADD COLUMN IF NOT EXISTS is_exempt BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE customer_min_order_overrides ADD COLUMN IF NOT EXISTS is_targeted BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE customer_min_order_overrides ALTER COLUMN min_order_amount DROP NOT NULL`,
      ];
      for (const stmt of v32Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            throw attachPgErrorDiagnostics(err, stmt, '09j_v32_min_order_modes');
          }
        }
      }
      try {
        const scopeChecks = await currentPool.query(`
          SELECT c.conname AS name
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = current_schema()
            AND t.relname = 'store_order_settings'
            AND c.contype = 'c'
            AND c.conname = 'chk_store_order_settings_scope_mode'
        `);
        if (!scopeChecks.rows || scopeChecks.rows.length === 0) {
          await currentPool.query(
            `ALTER TABLE store_order_settings ADD CONSTRAINT chk_store_order_settings_scope_mode CHECK (scope_mode IN ('all', 'selected_only', 'all_except_excluded'))`
          );
        }
      } catch (err) {
        if (!isIdempotentDdlError(err, 'chk_store_order_settings_scope_mode')) {
          const v32ConstraintBlock = `
            DO $$
            BEGIN
              IF NOT EXISTS (
                SELECT 1 FROM information_schema.table_constraints
                WHERE constraint_schema = current_schema()
                  AND table_name = 'store_order_settings'
                  AND constraint_name = 'chk_store_order_settings_scope_mode'
              ) THEN
                EXECUTE 'ALTER TABLE store_order_settings ADD CONSTRAINT chk_store_order_settings_scope_mode CHECK (scope_mode IN (''all'', ''selected_only'', ''all_except_excluded''))';
              END IF;
            EXCEPTION WHEN duplicate_object THEN
              NULL;
            END
            $$;
          `;
          await execSchemaSqlFragment(v32ConstraintBlock, '09j_v32_min_order_modes');
        }
      }

      try {
        const auditChecks = await currentPool.query(`
          SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS def
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = current_schema()
            AND t.relname = 'min_order_audit_logs'
            AND c.contype = 'c'
        `);
        let hasValidAuditCheck = false;
        for (const r of auditChecks.rows || []) {
          const def = String(r.def || '');
          const name = String(r.name || '');
          if (def.toLowerCase().includes('action')) {
            if (
              name === 'chk_min_order_audit_action' &&
              def.includes('set_enabled') &&
              def.includes('set_scope_mode') &&
              def.includes('set_exempt') &&
              def.includes('bulk_clear')
            ) {
              hasValidAuditCheck = true;
            } else if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
              await currentPool.query(`ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS "${name}"`);
            }
          }
        }
        if (!hasValidAuditCheck) {
          await currentPool.query(`ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS min_order_audit_logs_action_check`);
          await currentPool.query(`ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS chk_min_order_audit_action`);
          await currentPool.query(
            `ALTER TABLE min_order_audit_logs ADD CONSTRAINT chk_min_order_audit_action CHECK (action IN ('set_global', 'set_override', 'clear_override', 'set_enabled', 'set_scope_mode', 'set_exempt', 'set_targeted', 'bulk_exempt', 'bulk_targeted', 'bulk_clear'))`
          );
        }
      } catch (err) {
        if (!isIdempotentDdlError(err, 'chk_min_order_audit_action')) {
          const v32AuditBlock = `
            DO $$
            DECLARE
              r RECORD;
              has_valid_check BOOLEAN := FALSE;
            BEGIN
              FOR r IN
                SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS def
                FROM pg_constraint c
                JOIN pg_class t ON t.oid = c.conrelid
                JOIN pg_namespace n ON n.oid = t.relnamespace
                WHERE n.nspname = current_schema()
                  AND t.relname = 'min_order_audit_logs'
                  AND c.contype = 'c'
              LOOP
                IF r.def ILIKE '%action%' THEN
                  IF r.name = 'chk_min_order_audit_action'
                    AND r.def ILIKE '%set_enabled%'
                    AND r.def ILIKE '%set_scope_mode%'
                    AND r.def ILIKE '%set_exempt%'
                    AND r.def ILIKE '%bulk_clear%'
                  THEN
                    has_valid_check := TRUE;
                  ELSE
                    EXECUTE format('ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS %I', r.name);
                  END IF;
                END IF;
              END LOOP;
              IF NOT has_valid_check THEN
                EXECUTE 'ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS min_order_audit_logs_action_check';
                EXECUTE 'ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS chk_min_order_audit_action';
                EXECUTE 'ALTER TABLE min_order_audit_logs ADD CONSTRAINT chk_min_order_audit_action CHECK (action IN (''set_global'', ''set_override'', ''clear_override'', ''set_enabled'', ''set_scope_mode'', ''set_exempt'', ''set_targeted'', ''bulk_exempt'', ''bulk_targeted'', ''bulk_clear''))';
              END IF;
            EXCEPTION WHEN duplicate_object OR undefined_object THEN
              NULL;
            END
            $$;
          `;
          await execSchemaSqlFragment(v32AuditBlock, '09j_v32_min_order_modes');
        }
      }
    });

    await runTrackedMigrationStep('09k_v33_treasury_custody_system', 'v33', async () => {
      const v33Statements = [
        `CREATE SEQUENCE IF NOT EXISTS seq_treasury_account_code START 1`,
        `CREATE SEQUENCE IF NOT EXISTS seq_treasury_transfer_no START 1`,
        `CREATE SEQUENCE IF NOT EXISTS seq_custody_entry_no START 1`,
        `CREATE SEQUENCE IF NOT EXISTS seq_custody_expense_no START 1`,
        `CREATE SEQUENCE IF NOT EXISTS seq_custody_settlement_no START 1`,
        `CREATE SEQUENCE IF NOT EXISTS seq_treasury_reconciliation_no START 1`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS type VARCHAR(16) NOT NULL DEFAULT 'cashbox'`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS account_code VARCHAR(64)`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS subtype VARCHAR(32) NOT NULL DEFAULT 'main_cashbox'`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS account_number VARCHAR(128) DEFAULT ''`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64)`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS representative_id VARCHAR(64)`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS employee_id VARCHAR(64)`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS responsible_user_id VARCHAR(64)`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS responsible_user_name TEXT DEFAULT ''`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'active'`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS allowed_user_ids JSONB NOT NULL DEFAULT '[]'::jsonb`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT ''`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_system BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_account_code_unique ON cashboxes(account_code)`,
        `CREATE INDEX IF NOT EXISTS idx_cashboxes_subtype_status ON cashboxes(subtype, status)`,
        `CREATE INDEX IF NOT EXISTS idx_cashboxes_rep ON cashboxes(representative_id)`,
        `CREATE INDEX IF NOT EXISTS idx_cashboxes_employee ON cashboxes(employee_id)`,
        `CREATE INDEX IF NOT EXISTS idx_cashboxes_branch ON cashboxes(branch_id)`,
        `UPDATE cashboxes SET subtype = 'bank' WHERE type = 'bank' AND (subtype IS NULL OR subtype = '' OR subtype = 'main_cashbox')`,
        `UPDATE cashboxes SET is_system = TRUE, status = 'suspended', subtype = 'in_transit' WHERE id = 'cb-in-transit' AND (COALESCE(is_system, FALSE) = FALSE OR status <> 'suspended' OR subtype <> 'in_transit')`,
        `CREATE TABLE IF NOT EXISTS treasury_transfers (
          id VARCHAR(64) PRIMARY KEY,
          transfer_number VARCHAR(64) UNIQUE NOT NULL,
          client_uuid VARCHAR(128) UNIQUE,
          idempotency_key VARCHAR(128) UNIQUE,
          transfer_type VARCHAR(32) NOT NULL CHECK (transfer_type IN ('cashbox_to_cashbox','cashbox_to_bank','bank_to_cashbox','custody_handover','custody_return','rep_to_rep','branch_to_branch')),
          source_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
          source_cashbox_name TEXT NOT NULL DEFAULT '',
          target_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
          target_cashbox_name TEXT NOT NULL DEFAULT '',
          source_rep_id VARCHAR(64),
          source_rep_name TEXT DEFAULT '',
          target_rep_id VARCHAR(64),
          target_rep_name TEXT DEFAULT '',
          branch_from_id VARCHAR(64),
          branch_to_id VARCHAR(64),
          amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
          fee_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (fee_amount >= 0),
          in_transit_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (in_transit_amount >= 0),
          transfer_date DATE NOT NULL,
          status VARCHAR(24) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_send','sent','pending_receipt','completed','rejected','cancelled')),
          executed_by_user_id VARCHAR(64),
          executed_by_name TEXT NOT NULL DEFAULT '',
          receiver_user_id VARCHAR(64),
          receiver_name TEXT DEFAULT '',
          approved_by_user_id VARCHAR(64),
          approved_by_name TEXT DEFAULT '',
          sent_at TIMESTAMPTZ,
          approved_at TIMESTAMPTZ,
          received_at TIMESTAMPTZ,
          rejected_by_user_id VARCHAR(64),
          rejected_by_name TEXT DEFAULT '',
          rejected_at TIMESTAMPTZ,
          rejection_reason TEXT DEFAULT '',
          cancelled_by_user_id VARCHAR(64),
          cancelled_by_name TEXT DEFAULT '',
          cancelled_at TIMESTAMPTZ,
          cancel_reason TEXT DEFAULT '',
          reversal_of_transfer_id VARCHAR(64),
          is_reversal BOOLEAN NOT NULL DEFAULT FALSE,
          affects_pnl BOOLEAN NOT NULL DEFAULT FALSE,
          notes TEXT DEFAULT '',
          attachment_name TEXT DEFAULT '',
          attachment_data_ref TEXT DEFAULT '',
          audit_trail JSONB NOT NULL DEFAULT '[]'::jsonb,
          origin_device_id VARCHAR(64),
          sync_status VARCHAR(24) NOT NULL DEFAULT 'synced',
          version INT NOT NULL DEFAULT 1,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_status ON treasury_transfers(status, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_type ON treasury_transfers(transfer_type, transfer_date DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_source ON treasury_transfers(source_cashbox_id)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_target ON treasury_transfers(target_cashbox_id)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_source_rep ON treasury_transfers(source_rep_id)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_target_rep ON treasury_transfers(target_rep_id)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_date ON treasury_transfers(transfer_date DESC)`,
        `CREATE TABLE IF NOT EXISTS treasury_ledger_entries (
          id VARCHAR(64) PRIMARY KEY,
          entry_number VARCHAR(64) NOT NULL,
          journal_group_id VARCHAR(64) NOT NULL,
          source_key VARCHAR(160) UNIQUE,
          cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
          cashbox_name TEXT NOT NULL DEFAULT '',
          debit NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (debit >= 0),
          credit NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (credit >= 0),
          balance_after NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          entry_type VARCHAR(48) NOT NULL,
          affects_pnl BOOLEAN NOT NULL DEFAULT FALSE,
          related_doc_type VARCHAR(48) DEFAULT '',
          related_doc_id VARCHAR(64) DEFAULT '',
          related_doc_number VARCHAR(64) DEFAULT '',
          representative_id VARCHAR(64),
          is_reversal BOOLEAN NOT NULL DEFAULT FALSE,
          reversal_of_entry_id VARCHAR(64),
          description TEXT NOT NULL DEFAULT '',
          created_by_user_id VARCHAR(64),
          created_by_name TEXT NOT NULL DEFAULT '',
          entry_date DATE NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_ledger_cashbox ON treasury_ledger_entries(cashbox_id, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_ledger_journal ON treasury_ledger_entries(journal_group_id)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_ledger_doc ON treasury_ledger_entries(related_doc_type, related_doc_id)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_ledger_date ON treasury_ledger_entries(entry_date DESC)`,
        `CREATE TABLE IF NOT EXISTS rep_custody_ledger (
          id VARCHAR(64) PRIMARY KEY,
          entry_number VARCHAR(64) UNIQUE NOT NULL,
          source_key VARCHAR(160) UNIQUE,
          client_uuid VARCHAR(128) UNIQUE,
          representative_id VARCHAR(64) NOT NULL,
          representative_name TEXT NOT NULL DEFAULT '',
          custody_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
          entry_type VARCHAR(40) NOT NULL CHECK (entry_type IN ('opening_balance','handover_in','collection_in','transfer_in','deposit_out','transfer_out','expense_out','settlement_in','settlement_out','return_out','reversal')),
          direction VARCHAR(8) NOT NULL CHECK (direction IN ('in','out')),
          amount NUMERIC(14, 2) NOT NULL CHECK (amount >= 0),
          balance_after NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          status VARCHAR(24) NOT NULL DEFAULT 'posted',
          affects_pnl BOOLEAN NOT NULL DEFAULT FALSE,
          related_transfer_id VARCHAR(64),
          related_transfer_number VARCHAR(64) DEFAULT '',
          related_invoice_id VARCHAR(64),
          related_invoice_number VARCHAR(64) DEFAULT '',
          related_customer_id VARCHAR(64),
          related_customer_name TEXT DEFAULT '',
          related_expense_id VARCHAR(64),
          related_settlement_id VARCHAR(64),
          entry_date DATE NOT NULL,
          notes TEXT DEFAULT '',
          created_by_user_id VARCHAR(64),
          created_by_name TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_rep ON rep_custody_ledger(representative_id, entry_date, created_at)`,
        `CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_cashbox ON rep_custody_ledger(custody_cashbox_id)`,
        `CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_type ON rep_custody_ledger(entry_type, status)`,
        `CREATE TABLE IF NOT EXISTS rep_custody_expenses (
          id VARCHAR(64) PRIMARY KEY,
          expense_number VARCHAR(64) UNIQUE NOT NULL,
          client_uuid VARCHAR(128) UNIQUE,
          idempotency_key VARCHAR(128) UNIQUE,
          representative_id VARCHAR(64) NOT NULL,
          representative_name TEXT NOT NULL DEFAULT '',
          custody_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
          category TEXT NOT NULL DEFAULT 'مصروف ميداني',
          amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
          expense_date DATE NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          attachment_name TEXT DEFAULT '',
          attachment_data_ref TEXT DEFAULT '',
          status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
          linked_expense_income_id VARCHAR(64),
          requested_by_user_id VARCHAR(64),
          requested_by_name TEXT NOT NULL DEFAULT '',
          reviewed_by_user_id VARCHAR(64),
          reviewed_by_name TEXT DEFAULT '',
          reviewed_at TIMESTAMPTZ,
          rejection_reason TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_rep_custody_expenses_rep ON rep_custody_expenses(representative_id, status)`,
        `CREATE INDEX IF NOT EXISTS idx_rep_custody_expenses_status ON rep_custody_expenses(status, created_at DESC)`,
        `CREATE TABLE IF NOT EXISTS rep_custody_settlements (
          id VARCHAR(64) PRIMARY KEY,
          settlement_number VARCHAR(64) UNIQUE NOT NULL,
          client_uuid VARCHAR(128) UNIQUE,
          idempotency_key VARCHAR(128) UNIQUE,
          representative_id VARCHAR(64) NOT NULL,
          representative_name TEXT NOT NULL DEFAULT '',
          custody_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
          counterparty_cashbox_id VARCHAR(64),
          settlement_type VARCHAR(24) NOT NULL CHECK (settlement_type IN ('return_to_cashbox','adjustment_in','adjustment_out','shortage_settlement')),
          amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
          settlement_date DATE NOT NULL,
          related_doc_type VARCHAR(48) DEFAULT '',
          related_doc_id VARCHAR(64) DEFAULT '',
          related_doc_number VARCHAR(64) DEFAULT '',
          reason TEXT NOT NULL DEFAULT '',
          notes TEXT DEFAULT '',
          status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
          requested_by_user_id VARCHAR(64),
          requested_by_name TEXT NOT NULL DEFAULT '',
          reviewed_by_user_id VARCHAR(64),
          reviewed_by_name TEXT DEFAULT '',
          reviewed_at TIMESTAMPTZ,
          rejection_reason TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_rep_custody_settlements_rep ON rep_custody_settlements(representative_id, status)`,
        `CREATE INDEX IF NOT EXISTS idx_rep_custody_settlements_status ON rep_custody_settlements(status, created_at DESC)`,
        `CREATE TABLE IF NOT EXISTS treasury_reconciliations (
          id VARCHAR(64) PRIMARY KEY,
          reconciliation_number VARCHAR(64) UNIQUE NOT NULL,
          cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
          cashbox_name TEXT NOT NULL DEFAULT '',
          book_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          physical_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          variance_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          variance_type VARCHAR(16) NOT NULL CHECK (variance_type IN ('matched','surplus','shortage')),
          reconciliation_date DATE NOT NULL,
          status VARCHAR(24) NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded','reviewed','resolved')),
          notes TEXT DEFAULT '',
          counted_by_user_id VARCHAR(64),
          counted_by_name TEXT NOT NULL DEFAULT '',
          reviewed_by_user_id VARCHAR(64),
          reviewed_by_name TEXT DEFAULT '',
          reviewed_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_recon_cashbox ON treasury_reconciliations(cashbox_id, reconciliation_date DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_treasury_recon_status ON treasury_reconciliations(status)`,
      ];
      for (const stmt of v33Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            throw attachPgErrorDiagnostics(err, stmt, '09k_v33_treasury_custody_system');
          }
        }
      }
      // Safe deterministic backfill for legacy cashboxes lacking account_code
      const allCbRows = await currentPool.query(
        `SELECT id, type, subtype, account_code FROM cashboxes ORDER BY created_at ASC, id ASC`
      );
      const usedCodes = new Set();
      let maxSeqNum = 0;
      for (const r of allCbRows.rows || []) {
        const existingCode = String(r.account_code || '').trim();
        if (existingCode) {
          usedCodes.add(existingCode);
          const m = existingCode.match(/-(\d+)$/);
          if (m) {
            const num = Number(m[1]);
            if (Number.isFinite(num) && num > maxSeqNum) maxSeqNum = num;
          }
        }
      }
      const missingCodeRows = (allCbRows.rows || []).filter((r) => !String(r.account_code || '').trim());
      let backfillIdx = maxSeqNum + 1;
      for (const row of missingCodeRows) {
        const prefix = row.id === 'cb-in-transit'
          ? 'INTRANSIT'
          : row.type === 'bank' || row.subtype === 'bank'
          ? 'BNK'
          : row.subtype === 'ewallet'
          ? 'EW'
          : row.subtype === 'rep_cashbox'
          ? 'REP'
          : 'CB';
        let candidate = `${prefix}-${String(backfillIdx++).padStart(4, '0')}`;
        while (usedCodes.has(candidate)) {
          candidate = `${prefix}-${String(backfillIdx++).padStart(4, '0')}`;
        }
        try {
          await currentPool.query(
            `UPDATE cashboxes SET account_code = $1 WHERE id = $2 AND (account_code IS NULL OR account_code = '')`,
            [candidate, row.id]
          );
          usedCodes.add(candidate);
          maxSeqNum = Math.max(maxSeqNum, backfillIdx - 1);
        } catch {
          const fallbackCode = `${prefix}-${String(row.id).slice(-6).toUpperCase()}`;
          await currentPool.query(
            `UPDATE cashboxes SET account_code = $1 WHERE id = $2 AND (account_code IS NULL OR account_code = '')`,
            [fallbackCode, row.id]
          );
          usedCodes.add(fallbackCode);
        }
      }
      if (maxSeqNum > 0) {
        await currentPool.query(
          `SELECT setval('seq_treasury_account_code', $1, true)`,
          [maxSeqNum]
        );
      }
    });

    await runTrackedMigrationStep('09l_v31_customer_activation_notifications', 'v31', async () => {
      const v31Statements = [
        // Ensure legacy customers tables have created_at & activation columns BEFORE index creation
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS contact_request_count INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS last_contact_requested_at TIMESTAMPTZ`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS rejection_reason TEXT DEFAULT ''`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS rejected_by_user_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_by_user_id VARCHAR(64)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS account_status VARCHAR(32) NOT NULL DEFAULT 'active'`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
        `CREATE INDEX IF NOT EXISTS idx_customers_account_status_created_at ON customers(account_status, created_at DESC)`,
        `CREATE TABLE IF NOT EXISTS customer_activation_logs (
          id VARCHAR(64) PRIMARY KEY,
          customer_id VARCHAR(64) NOT NULL,
          user_id VARCHAR(64),
          action VARCHAR(32) NOT NULL CHECK (action IN ('registered', 'contact_requested', 'activated', 'rejected', 'suspended', 'reactivated')),
          previous_status VARCHAR(32),
          new_status VARCHAR(32),
          reason TEXT DEFAULT '',
          actor_user_id VARCHAR(64),
          actor_name TEXT DEFAULT '',
          metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_customer_activation_logs_customer ON customer_activation_logs(customer_id, created_at DESC)`,
        `CREATE TABLE IF NOT EXISTS customer_contact_requests (
          id VARCHAR(64) PRIMARY KEY,
          customer_id VARCHAR(64) NOT NULL,
          user_id VARCHAR(64),
          customer_name TEXT NOT NULL DEFAULT '',
          customer_phone VARCHAR(64) DEFAULT '',
          channel VARCHAR(32) NOT NULL DEFAULT 'in_app',
          message TEXT DEFAULT '',
          status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'handled', 'dismissed')),
          handled_by_user_id VARCHAR(64),
          handled_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_customer_contact_requests_customer ON customer_contact_requests(customer_id, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_customer_contact_requests_status ON customer_contact_requests(status, created_at DESC)`,
        `CREATE TABLE IF NOT EXISTS user_notifications (
          id VARCHAR(64) PRIMARY KEY,
          recipient_user_id VARCHAR(64),
          recipient_customer_id VARCHAR(64),
          recipient_role VARCHAR(32) NOT NULL DEFAULT 'customer',
          type VARCHAR(64) NOT NULL,
          severity VARCHAR(16) NOT NULL DEFAULT 'info',
          title TEXT NOT NULL,
          body TEXT NOT NULL DEFAULT '',
          entity_type VARCHAR(48) DEFAULT '',
          entity_id VARCHAR(64) DEFAULT '',
          action_route VARCHAR(64) DEFAULT '',
          dedup_key VARCHAR(180) UNIQUE,
          metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
          is_read BOOLEAN NOT NULL DEFAULT FALSE,
          read_at TIMESTAMPTZ,
          push_status VARCHAR(32) NOT NULL DEFAULT 'pending',
          push_sent_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_user_notifications_recipient ON user_notifications(recipient_user_id, is_read, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_user_notifications_customer ON user_notifications(recipient_customer_id, is_read, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_user_notifications_role ON user_notifications(recipient_role, is_read, created_at DESC)`,
        `CREATE TABLE IF NOT EXISTS push_devices (
          id VARCHAR(64) PRIMARY KEY,
          user_id VARCHAR(64) NOT NULL,
          role VARCHAR(32) NOT NULL DEFAULT 'customer',
          device_id VARCHAR(128) NOT NULL,
          platform VARCHAR(24) NOT NULL DEFAULT 'web' CHECK (platform IN ('android', 'ios', 'web', 'windows')),
          push_provider VARCHAR(24) NOT NULL DEFAULT 'fcm' CHECK (push_provider IN ('fcm', 'webpush', 'local')),
          push_token TEXT NOT NULL,
          device_name TEXT DEFAULT '',
          app_version VARCHAR(40) DEFAULT '',
          is_active BOOLEAN NOT NULL DEFAULT TRUE,
          last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (user_id, device_id, platform)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_push_devices_user_active ON push_devices(user_id, is_active)`,
        `CREATE INDEX IF NOT EXISTS idx_push_devices_role_active ON push_devices(role, is_active)`,
        `CREATE TABLE IF NOT EXISTS notification_deliveries (
          id VARCHAR(64) PRIMARY KEY,
          notification_id VARCHAR(64) NOT NULL,
          recipient_user_id VARCHAR(64),
          device_id VARCHAR(128) DEFAULT '',
          channel VARCHAR(32) NOT NULL CHECK (channel IN ('in_app_sse', 'push_fcm', 'push_web', 'push_local')),
          status VARCHAR(32) NOT NULL CHECK (status IN ('queued', 'sent', 'skipped_not_configured', 'skipped_no_devices', 'failed')),
          error_message TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_notification_deliveries_notif ON notification_deliveries(notification_id, created_at DESC)`,
      ];
      for (const stmt of v31Statements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            throw attachPgErrorDiagnostics(err, stmt, '09l_v31_customer_activation_notifications');
          }
        }
      }
    });

    await runTrackedMigrationStep('09m_v34_rep_personal_cashbox_unique', 'v34', async () => {
      const dupRes = await currentPool.query(
        `SELECT representative_id, COUNT(*)::int AS cnt
         FROM cashboxes
         WHERE subtype = 'rep_cashbox' AND representative_id IS NOT NULL
         GROUP BY representative_id`
      );
      const dupRows = (dupRes.rows || []).filter((r) => Number(r.cnt || 0) > 1);
      if (dupRows.length > 0) {
        console.warn(
          '[postgres] Skipped idx_cashboxes_rep_personal_unique due to pre-existing duplicate rep_cashbox rows:',
          dupRows
        );
      } else {
        try {
          await currentPool.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_rep_personal_unique ON cashboxes(representative_id) WHERE subtype = 'rep_cashbox' AND representative_id IS NOT NULL`
          );
        } catch (err) {
          const msg = String(err?.message || '');
          const isInMemoryPartialIndexLimit = !err?.code && /pg-mem|partial index|not supported|where/i.test(msg);
          if (!isInMemoryPartialIndexLimit && !isIdempotentDdlError(err, 'CREATE UNIQUE INDEX IF NOT EXISTS')) {
            console.error('[postgres] Failed to create idx_cashboxes_rep_personal_unique:', err);
            throw err;
          }
        }
      }
    });

    await runTrackedMigrationStep('09n_v35_flexible_primary_cashboxes', 'v35', async () => {
      // Ensure columns exist even on pre-v35 databases upgraded partially
      for (const ddl of [
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`,
      ]) {
        try {
          await currentPool.query(ddl);
        } catch (err) {
          if (!isIdempotentDdlError(err, ddl)) {
            throw attachPgErrorDiagnostics(err, ddl, '09n_v35_flexible_primary_cashboxes');
          }
        }
      }
      // Retire legacy in-transit cashboxes without deleting or changing historical balances or ledger entries.
      // Keep them system-protected, non-primary, and suspended so they cannot be used operationally.
      try {
        await currentPool.query(
          `UPDATE cashboxes
           SET is_system = TRUE,
               is_primary = FALSE,
               is_default = FALSE,
               status = 'suspended',
               subtype = 'in_transit'
           WHERE (id = 'cb-in-transit' OR subtype = 'in_transit')`
        );
      } catch {
        // non-fatal on minimal schemas
      }
      // Ensure at most one eligible operational primary cashbox exists, synchronized with is_default
      const cbRes = await currentPool.query(
        `SELECT id, subtype, status, is_primary, is_default, is_archived, created_at FROM cashboxes ORDER BY created_at ASC, id ASC`
      );
      const rows = cbRes.rows || [];
      if (rows.length > 0) {
        const isEligiblePrimary = (r) =>
          !r.is_archived &&
          (r.status || 'active') === 'active' &&
          r.id !== 'cb-in-transit' &&
          !['in_transit', 'rep_cashbox', 'employee_cashbox'].includes(String(r.subtype || '').toLowerCase());
        const currentPrimaries = rows.filter((r) => Boolean(r.is_primary) && isEligiblePrimary(r));
        let chosen = currentPrimaries[0] || null;
        if (!chosen) {
          const eligible = rows.filter(isEligiblePrimary);
          chosen = eligible.find((r) => Boolean(r.is_default)) || eligible[0] || null;
        }
        if (chosen) {
          await currentPool.query(
            `UPDATE cashboxes SET is_primary = FALSE, is_default = FALSE WHERE id <> $1 AND (COALESCE(is_primary, FALSE) = TRUE OR COALESCE(is_default, FALSE) = TRUE)`,
            [chosen.id]
          );
          await currentPool.query(
            `UPDATE cashboxes SET is_primary = TRUE, is_default = TRUE WHERE id = $1 AND (COALESCE(is_primary, FALSE) = FALSE OR COALESCE(is_default, FALSE) = FALSE)`,
            [chosen.id]
          );
        } else {
          await currentPool.query(
            `UPDATE cashboxes SET is_primary = FALSE, is_default = FALSE WHERE (COALESCE(is_archived, FALSE) = TRUE OR COALESCE(status, 'active') <> 'active' OR id = 'cb-in-transit' OR subtype IN ('in_transit', 'rep_cashbox', 'employee_cashbox')) AND (COALESCE(is_primary, FALSE) = TRUE OR COALESCE(is_default, FALSE) = TRUE)`
          );
        }
      }
      // Guarded partial unique indexes (safe on both real PostgreSQL and pg-mem)
      for (const idxSql of [
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_single_primary ON cashboxes(is_primary) WHERE is_primary = TRUE`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_emp_personal_unique ON cashboxes(employee_id) WHERE subtype = 'employee_cashbox' AND employee_id IS NOT NULL`,
      ]) {
        try {
          await currentPool.query(idxSql);
        } catch (err) {
          const msg = String(err?.message || '');
          const isInMemoryPartialIndexLimit = !err?.code && /pg-mem|partial index|not supported|where/i.test(msg);
          if (!isInMemoryPartialIndexLimit && !isIdempotentDdlError(err, 'CREATE UNIQUE INDEX IF NOT EXISTS')) {
            console.warn('[postgres] Skipped partial index in v35:', idxSql, msg);
          }
        }
      }
    });

    await runTrackedMigrationStep('09o_v36_customer_carts_versioning', 'v36', async () => {
      const ddlStatements = [
        `CREATE TABLE IF NOT EXISTS customer_carts (
          customer_id VARCHAR(64) PRIMARY KEY,
          items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          notes TEXT NOT NULL DEFAULT '',
          revision BIGINT NOT NULL DEFAULT 0,
          last_mutation_id VARCHAR(128) NOT NULL DEFAULT '',
          is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
          deleted_at TIMESTAMPTZ,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `ALTER TABLE customer_carts ADD COLUMN IF NOT EXISTS items_json JSONB NOT NULL DEFAULT '[]'::jsonb`,
        `ALTER TABLE customer_carts ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE customer_carts ADD COLUMN IF NOT EXISTS revision BIGINT NOT NULL DEFAULT 0`,
        `ALTER TABLE customer_carts ADD COLUMN IF NOT EXISTS last_mutation_id VARCHAR(128) NOT NULL DEFAULT ''`,
        `ALTER TABLE customer_carts ADD COLUMN IF NOT EXISTS is_deleted BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE customer_carts ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`,
        `ALTER TABLE customer_carts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
        `CREATE INDEX IF NOT EXISTS idx_customer_carts_updated_at ON customer_carts(updated_at DESC)`,
      ];
      for (const stmt of ddlStatements) {
        try {
          await currentPool.query(stmt);
        } catch (err) {
          if (!isIdempotentDdlError(err, stmt)) {
            throw attachPgErrorDiagnostics(err, stmt, '09o_v36_customer_carts_versioning');
          }
        }
      }
    });

    const verifiedTableSet = await runTrackedMigrationStep('10_final_schema_completeness_verification', 'verify', async () => {
      const tableSet = await listSchemaTables(currentPool, activeSchema);
      const missingTables = CORE_REQUIRED_TABLES.filter((t) => !tableSet.has(t));
      if (missingTables.length > 0) {
        const tblErr = new Error(`جداول أساسية مفقودة بعد إتمام الترحيلات (${activeSchema}): ${missingTables.join(', ')}`);
        tblErr.code = 'DB_SCHEMA_TABLE_MISSING';
        tblErr.failedTable = missingTables[0];
        throw tblErr;
      }
      const retiredFound = ['advances_deductions', 'attendance', 'payrolls'].filter((t) => tableSet.has(t));
      if (retiredFound.length > 0) {
        const retErr = new Error(`تعارض في المخطط: الجداول الملغاة ما زالت موجودة (${retiredFound.join(', ')}).`);
        retErr.code = 'DB_SCHEMA_RETIRED_TABLE_PRESENT';
        retErr.failedTable = retiredFound[0];
        throw retErr;
      }
      const colsRes = await currentPool.query(
        `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1`,
        [activeSchema]
      );
      const colMap = new Map();
      for (const row of colsRes.rows || []) {
        if (!colMap.has(row.table_name)) colMap.set(row.table_name, new Set());
        colMap.get(row.table_name).add(row.column_name);
      }
      for (const [tblName, requiredCols] of Object.entries(CORE_REQUIRED_COLUMNS)) {
        const present = colMap.get(tblName) || new Set();
        const missingCols = requiredCols.filter((c) => !present.has(c));
        if (missingCols.length > 0) {
          const colErr = new Error(
            `أعمدة أساسية مفقودة في الجدول "${tblName}" بعد الترحيل: ${missingCols.join(', ')}`
          );
          colErr.code = 'DB_SCHEMA_COLUMN_MISSING';
          colErr.failedTable = tblName;
          colErr.failedColumn = missingCols[0];
          throw colErr;
        }
      }
      return tableSet;
    });

    return {
      success: true,
      activeSchema,
      verifiedTableCount: verifiedTableSet.size,
      migrationSteps,
      message: 'تم تطبيق والتحقق من جميع الجداول والفهارس والتسلسلات وسجل الترحيلات في PostgreSQL بنجاح.',
    };
  } catch (err) {
    const diag = attachPgErrorDiagnostics(err, err?.failedStatement || '', err?.migrationStep || 'initialize_schema');
    const safeError = sanitizePgErrorMessage(err?.message || String(err));
    const failedMigrationStep = diag?.migrationStep || 'initialize_schema';
    const failedTable = diag?.failedTable || null;
    const failedColumn = diag?.failedColumn || null;
    const failedConstraint = diag?.failedConstraint || null;
    console.error(
      `[postgres] initializeSchema error at step [${failedMigrationStep}]${failedTable ? ` table=${failedTable}` : ''}${failedColumn ? ` column=${failedColumn}` : ''}:`,
      safeError
    );
    return {
      success: false,
      code: err?.code || 'DB_MIGRATION_FAILED',
      error: safeError,
      failedMigrationStep,
      failedTable,
      failedColumn,
      failedConstraint,
    };
  }
}

export async function closePostgresPool() {
  if (pool) {
    try {
      await pool.end();
    } catch {
      // ignore pool close errors during shutdown
    } finally {
      pool = null;
      poolConfigSignature = '';
    }
  }
}
