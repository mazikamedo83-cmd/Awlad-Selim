const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const MACHINE_ENTROPY_LABEL = 'AWLAD_SELIM_ENTERPRISE_DPAPI_V1';

function resolveProgramDataPaths(options = {}) {
  const baseRoot = path.resolve(
    options.programDataRoot ||
      process.env.TEJARTY_PROGRAM_DATA_ROOT ||
      process.env.AWLAD_PROGRAM_DATA_ROOT ||
      process.env.ProgramData ||
      (process.platform === 'win32' ? 'C:\\ProgramData' : path.join('/tmp', 'tejarty-programdata'))
  );
  const newContainerDir = path.join(baseRoot, 'TEJARTY STORE');
  const legacyContainerDir = path.join(baseRoot, 'AWLAD SELIM');
  const containerDir =
    !fs.existsSync(newContainerDir) && fs.existsSync(legacyContainerDir)
      ? legacyContainerDir
      : newContainerDir;
  const configDir = path.join(containerDir, 'config');
  const secretsDir = path.join(containerDir, 'secrets');
  const logsDir = path.join(containerDir, 'logs');
  const cacheDir = path.join(containerDir, 'cache');

  return {
    baseRoot,
    containerDir,
    configDir,
    secretsDir,
    logsDir,
    cacheDir,
    runtimeEnvPath: path.join(configDir, 'runtime.env'),
    networkStatusPath: path.join(configDir, 'network-status.json'),
    desktopBootstrapTokenPath: path.join(configDir, 'desktop-bootstrap.token'),
    credentialsVaultPath: path.join(secretsDir, 'db.credentials.dpapi'),
    installManifestPath: path.join(containerDir, 'install-manifest.json'),
  };
}

function generateStrongSecret(bytes = 24, urlSafe = true) {
  const raw = crypto.randomBytes(bytes);
  if (urlSafe) {
    // Alphanumeric + safe symbols without shell/URI quoting hazards
    return raw.toString('base64url');
  }
  return raw.toString('hex');
}

function resolveWindowsPowerShellExe() {
  const candidates = [
    process.env.SystemRoot
      ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : '',
    process.env.WINDIR
      ? path.join(process.env.WINDIR, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : '',
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  ].filter(Boolean);
  for (const exe of candidates) {
    try {
      if (fs.existsSync(exe)) return exe;
    } catch {
      // ignore probe failure
    }
  }
  return 'powershell.exe';
}

function unquoteEnvValue(rawVal) {
  if (typeof rawVal !== 'string') return '';
  let val = rawVal.replace(/[\r\n]+$/g, '').trim();
  if (
    val.length >= 2 &&
    ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
  ) {
    val = val.slice(1, -1);
  }
  return val;
}

function normalizePgPasswordValue(rawValue, { allowPasswordless = false, fromEnvFile = false } = {}) {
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
  if (fromEnvFile) {
    candidate = unquoteEnvValue(candidate);
  } else if (
    candidate.length >= 2 &&
    ((candidate.startsWith('"') && candidate.endsWith('"')) ||
      (candidate.startsWith("'") && candidate.endsWith("'")))
  ) {
    const inner = candidate.slice(1, -1);
    candidate = inner;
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

  return {
    valid: true,
    code: 'OK',
    value: candidate,
    passwordless: false,
  };
}

function hardenSecretsDirectoryWindows(secretsDir) {
  if (process.platform !== 'win32') return { ok: true, skipped: true };
  fs.mkdirSync(secretsDir, { recursive: true });
  // Use well-known Windows SIDs (*S-1-5-18 = SYSTEM, *S-1-5-32-544 = Administrators)
  // so ACL hardening succeeds regardless of Windows UI language.
  const res = spawnSync(
    'icacls.exe',
    [
      secretsDir,
      '/inheritance:r',
      '/grant:r',
      '*S-1-5-18:(OI)(CI)F',
      '/grant:r',
      '*S-1-5-32-544:(OI)(CI)F',
    ],
    { encoding: 'utf8', windowsHide: true }
  );
  return {
    ok: res.status === 0,
    status: res.status,
    stderr: res.stderr || '',
  };
}

function hardenConfigDirectoryWindows(configDir, runtimeEnvPath = '') {
  if (process.platform !== 'win32') return { ok: true, skipped: true };
  try {
    fs.mkdirSync(configDir, { recursive: true });
    spawnSync(
      'icacls.exe',
      [
        configDir,
        '/grant',
        '*S-1-5-32-545:(OI)(CI)(RX)',
        '/grant',
        '*S-1-5-18:(OI)(CI)F',
        '/grant',
        '*S-1-5-32-544:(OI)(CI)F',
      ],
      { encoding: 'utf8', windowsHide: true }
    );
    if (runtimeEnvPath && fs.existsSync(runtimeEnvPath)) {
      spawnSync(
        'icacls.exe',
        [
          runtimeEnvPath,
          '/grant',
          '*S-1-5-32-545:(R)',
          '/grant',
          '*S-1-5-18:(F)',
          '/grant',
          '*S-1-5-32-544:(F)',
        ],
        { encoding: 'utf8', windowsHide: true }
      );
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, stderr: err?.message || String(err) };
  }
}

function defaultWindowsDpapiProtect(plainBuffer) {
  if (process.platform !== 'win32') {
    throw new Error('Windows DPAPI is only available on Windows hosts.');
  }
  const b64Input = Buffer.from(plainBuffer).toString('base64');
  const entropyB64 = Buffer.from(MACHINE_ENTROPY_LABEL, 'utf8').toString('base64');
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::InputEncoding = [System.Text.Encoding]::UTF8',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Security',
    '$inB64 = [Console]::In.ReadToEnd().Trim()',
    '$bytes = [Convert]::FromBase64String($inB64)',
    `$entropy = [Convert]::FromBase64String('${entropyB64}')`,
    '$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, [System.Security.Cryptography.DataProtectionScope]::LocalMachine)',
    '[Console]::Out.Write([Convert]::ToBase64String($enc))',
  ].join('; ');

  const res = spawnSync(
    resolveWindowsPowerShellExe(),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
    {
      input: b64Input,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    }
  );
  if (res.error || res.status !== 0) {
    const detail = (res.error?.message || res.stderr || res.stdout || '').trim();
    const err = new Error(`فشل تشفير بيانات الاعتماد عبر Windows DPAPI: ${detail || `exit ${res.status}`}`);
    err.code = 'DPAPI_PROTECT_FAILED';
    throw err;
  }
  const cleanB64 = String(res.stdout || '').replace(/^\uFEFF/, '').trim();
  if (!cleanB64 || !/^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
    const err = new Error('فشل تشفير بيانات الاعتماد عبر Windows DPAPI: مخرجات التشفير فارغة أو غير صالحة.');
    err.code = 'DPAPI_PROTECT_FAILED';
    throw err;
  }
  return Buffer.from(cleanB64, 'base64');
}

function defaultWindowsDpapiUnprotect(cipherBuffer) {
  if (process.platform !== 'win32') {
    throw new Error('Windows DPAPI is only available on Windows hosts.');
  }
  const b64Input = Buffer.from(cipherBuffer).toString('base64');
  const entropyB64 = Buffer.from(MACHINE_ENTROPY_LABEL, 'utf8').toString('base64');
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::InputEncoding = [System.Text.Encoding]::UTF8',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Security',
    '$inB64 = [Console]::In.ReadToEnd().Trim()',
    '$bytes = [Convert]::FromBase64String($inB64)',
    `$entropy = [Convert]::FromBase64String('${entropyB64}')`,
    '$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $entropy, [System.Security.Cryptography.DataProtectionScope]::LocalMachine)',
    '[Console]::Out.Write([Convert]::ToBase64String($dec))',
  ].join('; ');

  const res = spawnSync(
    resolveWindowsPowerShellExe(),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
    {
      input: b64Input,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    }
  );
  if (res.error || res.status !== 0) {
    const detail = (res.error?.message || res.stderr || res.stdout || '').trim();
    const err = new Error(`تعذر فك تشفير خزنة بيانات الاتصال المحمية بـ DPAPI: ${detail || `exit ${res.status}`}`);
    err.code = 'DPAPI_UNPROTECT_FAILED';
    throw err;
  }
  const cleanB64 = String(res.stdout || '').replace(/^\uFEFF/, '').trim();
  if (!cleanB64 || !/^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
    const err = new Error('تعذر فك تشفير خزنة بيانات الاتصال المحمية بـ DPAPI: المخرجات المفكوكة فارغة أو تالفة.');
    err.code = 'DPAPI_UNPROTECT_FAILED';
    throw err;
  }
  return Buffer.from(cleanB64, 'base64');
}

function atomicWriteBuffer(targetPath, buffer, mode = 0o600) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, buffer, { mode });
  fs.renameSync(tmp, targetPath);
}

const DEFAULT_PG_HOST = '127.0.0.1';
const DEFAULT_PG_PORT = 5432;
const DEFAULT_PG_DATABASE = 'tejarty_store';
const DEFAULT_PG_USER = 'tejarty_store_app';

function normalizePgIdentifier(rawValue, fallback = DEFAULT_PG_DATABASE) {
  const cleaned = String(rawValue ?? '').trim();
  if (!cleaned) return fallback;
  if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned)) {
    return cleaned;
  }
  return fallback;
}

function normalizePgPort(rawPort, fallback = DEFAULT_PG_PORT) {
  const n = Number(rawPort);
  if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
  return fallback;
}

function resolveUnifiedPgConfig({
  env = process.env,
  vaultSecrets = null,
  pgHost = null,
  pgPort = null,
  pgDatabase = null,
  pgUser = null,
} = {}) {
  const connStr = String(env?.DATABASE_URL || env?.PG_CONNECTION_STRING || '').trim();
  let urlConfig = {};
  if (connStr) {
    try {
      const parsedUrl = new URL(connStr);
      urlConfig = {
        pgHost: parsedUrl.hostname || undefined,
        pgPort: parsedUrl.port ? Number(parsedUrl.port) : undefined,
        pgDatabase: parsedUrl.pathname ? parsedUrl.pathname.replace(/^\/+/, '') : undefined,
        pgUser: parsedUrl.username ? decodeURIComponent(parsedUrl.username) : undefined,
      };
    } catch {
      urlConfig = {};
    }
  }

  const rawHost =
    pgHost ||
    env?.PGHOST ||
    env?.DB_HOST ||
    urlConfig.pgHost ||
    vaultSecrets?.pgHost ||
    DEFAULT_PG_HOST;
  const rawPort =
    pgPort ??
    env?.PGPORT ??
    env?.DB_PORT ??
    urlConfig.pgPort ??
    vaultSecrets?.pgPort ??
    DEFAULT_PG_PORT;
  const rawDb =
    pgDatabase ||
    env?.PGDATABASE ||
    env?.DB_NAME ||
    urlConfig.pgDatabase ||
    vaultSecrets?.pgDatabase ||
    DEFAULT_PG_DATABASE;
  const rawUser =
    pgUser ||
    env?.PGUSER ||
    env?.DB_USER ||
    urlConfig.pgUser ||
    vaultSecrets?.pgUser ||
    DEFAULT_PG_USER;

  return {
    pgHost: String(rawHost || DEFAULT_PG_HOST).trim() || DEFAULT_PG_HOST,
    pgPort: normalizePgPort(rawPort, DEFAULT_PG_PORT),
    pgDatabase: normalizePgIdentifier(rawDb, DEFAULT_PG_DATABASE),
    pgUser: normalizePgIdentifier(rawUser, DEFAULT_PG_USER),
  };
}

function formatRuntimeEnvContent(config = {}) {
  const resolved = resolveUnifiedPgConfig({
    env: {},
    pgHost: config.pgHost,
    pgPort: config.pgPort,
    pgDatabase: config.pgDatabase,
    pgUser: config.pgUser,
  });
  const lines = [
    '# TEJARTY STORE Production PostgreSQL Runtime Configuration (Non-Secret)',
    '# Secrets (PGPASSWORD / JWT_SECRET) are sealed separately inside Windows DPAPI vault.',
    '# You can safely update PGHOST here later for LAN or VPS server switching.',
    `NODE_ENV=production`,
    `TEJARTY_REQUIRE_POSTGRES=true`,
    `AWLAD_REQUIRE_POSTGRES=true`,
    `ALLOW_MOBILE_LAN_HTTP=${config.allowMobileLanHttp === false ? 'false' : 'true'}`,
    `PORT=${Number(config.port || 3000)}`,
    `API_PORT=${Number(config.port || 3000)}`,
    `HOST=${String(config.host || '0.0.0.0').trim() || '0.0.0.0'}`,
    `PGHOST=${resolved.pgHost}`,
    `PGPORT=${resolved.pgPort}`,
    `PGDATABASE=${resolved.pgDatabase}`,
    `PGUSER=${resolved.pgUser}`,
  `AWLAD_INSTALL_VERSION=${String(config.appVersion || '3.0.0').trim()}`,
  ];
  const managedKeys = new Set([
    'NODE_ENV',
    'TEJARTY_REQUIRE_POSTGRES',
    'AWLAD_REQUIRE_POSTGRES',
    'ALLOW_MOBILE_LAN_HTTP',
    'PORT',
    'API_PORT',
    'HOST',
    'PGHOST',
    'PGPORT',
    'PGDATABASE',
    'PGUSER',
    'AWLAD_INSTALL_VERSION',
  ]);
  const existingExtras = [];
  if (config.existingEnvText && typeof config.existingEnvText === 'string') {
    for (const rawLine of config.existingEnvText.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      if (!key || managedKeys.has(key.toUpperCase())) continue;
      if (RUNTIME_ENV_BLOCKED_SECRET_RE.test(key)) continue;
      if (/^(DATABASE_URL|POSTGRES_URL)$/i.test(key)) continue;
      existingExtras.push(trimmed);
    }
  }
  if (existingExtras.length > 0) {
    lines.push('# Preserved non-secret custom settings');
    lines.push(...existingExtras);
  }
  return lines.join('\n') + '\n';
}

function saveProtectedDatabaseConfig({
  paths = resolveProgramDataPaths(),
  pgHost = null,
  pgPort = null,
  pgDatabase = null,
  pgUser = null,
  pgPassword,
  jwtSecret,
  port = 3000,
  appVersion = '3.0.0',
  allowMobileLanHttp = true,
  internalBootstrapToken = '',
  googleMapsApiKey = process.env.GOOGLE_MAPS_API_KEY || '',
  dpapiProtect = defaultWindowsDpapiProtect,
  dpapiUnprotect = defaultWindowsDpapiUnprotect,
} = {}) {
  if (typeof pgPassword !== 'string' || pgPassword.trim().length === 0) {
    const err = new Error('كلمة مرور PostgreSQL (pgPassword) مطلوبة كـ String غير فارغ لتأمين خزنة الاعتماد.');
    err.code = typeof pgPassword !== 'string' && pgPassword !== undefined && pgPassword !== null ? 'PG_PASSWORD_INVALID_TYPE' : 'PG_PASSWORD_MISSING';
    throw err;
  }
  if (typeof jwtSecret !== 'string' || jwtSecret.trim().length === 0) {
    throw new Error('jwtSecret must be a non-empty string to seal the protected database vault.');
  }
  const unified = resolveUnifiedPgConfig({
    env: {},
    pgHost,
    pgPort,
    pgDatabase,
    pgUser,
  });
  const cleanInternalToken =
    typeof internalBootstrapToken === 'string' && internalBootstrapToken.trim().length >= 32
      ? internalBootstrapToken.trim()
      : generateStrongSecret(32, true);

  fs.mkdirSync(paths.containerDir, { recursive: true });
  fs.mkdirSync(paths.configDir, { recursive: true });
  hardenSecretsDirectoryWindows(paths.secretsDir);

  const secretEnvelope = {
    v: 1,
    createdAt: new Date().toISOString(),
    pgHost: unified.pgHost,
    pgPort: unified.pgPort,
    pgDatabase: unified.pgDatabase,
    pgUser: unified.pgUser,
    pgPassword,
    jwtSecret,
    internalBootstrapToken: cleanInternalToken,
    googleMapsApiKey: typeof googleMapsApiKey === 'string' ? googleMapsApiKey.trim() : '',
  };

  const plainBuf = Buffer.from(JSON.stringify(secretEnvelope), 'utf8');
  const protectedBuf = dpapiProtect(plainBuf);
  const envelopeBuffer = Buffer.concat([Buffer.from('AWLDP1', 'ascii'), protectedBuf]);
  atomicWriteBuffer(paths.credentialsVaultPath, envelopeBuffer, 0o600);

  // Verify round-trip decrypt immediately before continuing
  const readBackRaw = fs.readFileSync(paths.credentialsVaultPath);
  if (readBackRaw.subarray(0, 6).toString('ascii') !== 'AWLDP1') {
    throw new Error('Credential vault header verification failed.');
  }
  const verifiedPlain = dpapiUnprotect(readBackRaw.subarray(6));
  const parsed = JSON.parse(verifiedPlain.toString('utf8'));
  if (
    typeof parsed.pgPassword !== 'string' ||
    parsed.pgPassword !== pgPassword ||
    typeof parsed.jwtSecret !== 'string' ||
    parsed.jwtSecret !== jwtSecret ||
    parsed.pgUser !== unified.pgUser
  ) {
    throw new Error('DPAPI roundtrip verification mismatch.');
  }

  // Write non-secret runtime.env (preserving any non-secret custom keys) and explicitly grant standard Users read access
  let existingEnvText = '';
  try {
    if (paths.runtimeEnvPath && fs.existsSync(paths.runtimeEnvPath)) {
      existingEnvText = fs.readFileSync(paths.runtimeEnvPath, 'utf8');
    }
  } catch {
    existingEnvText = '';
  }
  const envText = formatRuntimeEnvContent({
    port,
    pgHost: unified.pgHost,
    pgPort: unified.pgPort,
    pgDatabase: unified.pgDatabase,
    pgUser: unified.pgUser,
    appVersion,
    allowMobileLanHttp,
    existingEnvText,
  });
  atomicWriteBuffer(paths.runtimeEnvPath, Buffer.from(envText, 'utf8'), 0o644);
  hardenConfigDirectoryWindows(paths.configDir, paths.runtimeEnvPath);
  writeDesktopBootstrapTokenFile({ paths, token: cleanInternalToken });

  return {
    ok: true,
    credentialsVaultPath: paths.credentialsVaultPath,
    runtimeEnvPath: paths.runtimeEnvPath,
    desktopBootstrapTokenPath: paths.desktopBootstrapTokenPath,
    config: unified,
  };
}

function readProtectedDatabaseSecrets({
  paths = resolveProgramDataPaths(),
  dpapiUnprotect = defaultWindowsDpapiUnprotect,
} = {}) {
  if (!paths.credentialsVaultPath || !fs.existsSync(paths.credentialsVaultPath)) {
    return null;
  }
  const raw = fs.readFileSync(paths.credentialsVaultPath);
  if (raw.length < 16 || raw.subarray(0, 6).toString('ascii') !== 'AWLDP1') {
    throw new Error('ملف بيانات اتصال قاعدة البيانات المحمي تالف أو غير صالح.');
  }
  const plainBuf = dpapiUnprotect(raw.subarray(6));
  const parsed = JSON.parse(plainBuf.toString('utf8'));
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    typeof parsed.pgUser !== 'string' ||
    !parsed.pgUser.trim() ||
    typeof parsed.pgPassword !== 'string' ||
    parsed.pgPassword.trim().length === 0
  ) {
    throw new Error('بنية بيانات الاتصال المفكوكة غير مكتملة أو كلمة المرور غير صالحة.');
  }
  return parsed;
}


function updateProtectedGoogleMapsApiKey({ apiKey = '', paths = resolveProgramDataPaths(), dpapiProtect = defaultWindowsDpapiProtect, dpapiUnprotect = defaultWindowsDpapiUnprotect } = {}) {
  const cleanKey = String(apiKey || '').trim();
  if (cleanKey.length > 512 || /[\\r\\n\\0]/.test(cleanKey)) {
    const err = new Error('مفتاح خرائط Google غير صالح.'); err.code = 'MAPS_API_KEY_INVALID'; throw err;
  }
  const existing = readProtectedDatabaseSecrets({ paths, dpapiUnprotect });
  if (!existing) { const err = new Error('يجب إكمال إعداد PostgreSQL أولاً قبل حفظ مفتاح الخرائط.'); err.code = 'DPAPI_VAULT_MISSING'; throw err; }
  return saveProtectedDatabaseConfig({
    paths, pgHost: existing.pgHost, pgPort: existing.pgPort, pgDatabase: existing.pgDatabase,
    pgUser: existing.pgUser, pgPassword: existing.pgPassword, jwtSecret: existing.jwtSecret,
    internalBootstrapToken: existing.internalBootstrapToken, googleMapsApiKey: cleanKey,
    port: Number(process.env.PORT || process.env.API_PORT || 3000),
    appVersion: process.env.AWLAD_INSTALL_VERSION || '3.0.0', dpapiProtect, dpapiUnprotect,
  });
}

function isVaultReadable(filePath) {
  if (!filePath) return false;
  let fd = null;
  try {
    if (!fs.existsSync(filePath)) return false;
    fd = fs.openSync(filePath, 'r');
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
  }
}

const RUNTIME_ENV_BLOCKED_SECRET_RE =
  /^(PGPASSWORD|DB_PASSWORD|JWT_SECRET|BOOTSTRAP_ADMIN_SECRET|AWLAD_INTERNAL_BOOTSTRAP_TOKEN|TEJARTY_INTERNAL_BOOTSTRAP_TOKEN)$/i;

function parseStrictBoolFlag(raw) {
  if (raw === undefined || raw === null) return null;
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return null;
}

function readPriorityBoolEnv(names, env = process.env) {
  for (const name of names) {
    const parsed = parseStrictBoolFlag(env?.[name]);
    if (parsed !== null) return parsed;
  }
  return null;
}

function readMonotonicStrictBoolEnv(names, env = process.env) {
  let sawFalse = false;
  for (const name of names) {
    const parsed = parseStrictBoolFlag(env?.[name]);
    if (parsed === true) return true;
    if (parsed === false) sawFalse = true;
  }
  return sawFalse ? false : null;
}

function readPriorityStringEnv(names, env = process.env) {
  for (const name of names) {
    const raw = env?.[name];
    if (typeof raw !== 'string') continue;
    const cleaned = raw.trim();
    if (cleaned.length > 0) return cleaned;
  }
  return '';
}

function readEnvFileIntoEnv({
  filePath = '',
  env = process.env,
  allowSecrets = true,
} = {}) {
  if (!filePath || !fs.existsSync(filePath)) return env;
  try {
    const content = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    for (const rawLine of content.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const normalizedLine = trimmed.replace(/^export\s+/i, '');
      const eq = normalizedLine.indexOf('=');
      if (eq <= 0) continue;
      const key = normalizedLine.slice(0, eq).trim();
      const val = unquoteEnvValue(normalizedLine.slice(eq + 1));
      if (!key || val === '') continue;
      if (!allowSecrets && RUNTIME_ENV_BLOCKED_SECRET_RE.test(key)) continue;
      if (env[key] === undefined || (typeof env[key] === 'string' && env[key].trim() === '')) {
        env[key] = val;
      }
    }
  } catch {
    // Non-fatal if env file cannot be read
  }
  return env;
}

function readNonSecretRuntimeEnv({
  paths = resolveProgramDataPaths(),
  env = process.env,
} = {}) {
  if (paths.runtimeEnvPath && fs.existsSync(paths.runtimeEnvPath)) {
    // Never allow runtime.env to inject secrets even if manually edited
    readEnvFileIntoEnv({ filePath: paths.runtimeEnvPath, env, allowSecrets: false });
  }
  return env;
}

function applyProtectedRuntimeToEnv({
  paths = resolveProgramDataPaths(),
  env = process.env,
  dpapiUnprotect = defaultWindowsDpapiUnprotect,
} = {}) {
  // Parse non-secret runtime.env without overriding explicitly configured env vars
  readNonSecretRuntimeEnv({ paths, env });

  const allowPasswordless = String(env.PG_ALLOW_PASSWORDLESS || '').trim().toLowerCase() === 'true';
  const hasExplicitConn =
    typeof (env.DATABASE_URL ?? env.PG_CONNECTION_STRING) === 'string' &&
    Boolean(String(env.DATABASE_URL || env.PG_CONNECTION_STRING || '').trim());

  const rawExplicitPass = env.PGPASSWORD !== undefined ? env.PGPASSWORD : env.DB_PASSWORD;
  const explicitPassCheck = normalizePgPasswordValue(rawExplicitPass, { allowPasswordless });
  const hasExplicitPass = explicitPassCheck.valid && !explicitPassCheck.passwordless;

  // Normalize valid quoted string in env; purge blank placeholder so DPAPI vault can populate it
  if (explicitPassCheck.valid && !explicitPassCheck.passwordless && env.PGPASSWORD !== undefined) {
    env.PGPASSWORD = explicitPassCheck.value;
  } else if (typeof env.PGPASSWORD === 'string' && env.PGPASSWORD.trim() === '') {
    delete env.PGPASSWORD;
  }
  if (typeof env.DB_PASSWORD === 'string' && env.DB_PASSWORD.trim() === '') {
    delete env.DB_PASSWORD;
  }

  const hasExplicitJwt = typeof env.JWT_SECRET === 'string' && env.JWT_SECRET.trim().length > 0;

  // Maps server credentials are independent from PostgreSQL credential precedence.
  if (!String(env.GOOGLE_MAPS_API_KEY || '').trim() && isVaultReadable(paths.credentialsVaultPath)) {
    const mapsVault = readProtectedDatabaseSecrets({ paths, dpapiUnprotect });
    if (typeof mapsVault?.googleMapsApiKey === 'string' && mapsVault.googleMapsApiKey.trim()) {
      env.GOOGLE_MAPS_API_KEY = mapsVault.googleMapsApiKey.trim();
    }
  }

  if (!hasExplicitConn && (!hasExplicitPass || !hasExplicitJwt)) {
    if (isVaultReadable(paths.credentialsVaultPath)) {
      const secrets = readProtectedDatabaseSecrets({ paths, dpapiUnprotect });
      if (secrets) {
        if ((!env.PGHOST || String(env.PGHOST).trim() === '') && secrets.pgHost) {
          env.PGHOST = String(secrets.pgHost).trim();
        }
        if ((!env.PGPORT || String(env.PGPORT).trim() === '') && secrets.pgPort) {
          env.PGPORT = String(normalizePgPort(secrets.pgPort));
        }
        if ((!env.PGDATABASE || String(env.PGDATABASE).trim() === '') && secrets.pgDatabase) {
          env.PGDATABASE = normalizePgIdentifier(secrets.pgDatabase, DEFAULT_PG_DATABASE);
        }
        if ((!env.PGUSER || String(env.PGUSER).trim() === '') && secrets.pgUser) {
          env.PGUSER = normalizePgIdentifier(secrets.pgUser, DEFAULT_PG_USER);
        }
        if (!hasExplicitPass && typeof secrets.pgPassword === 'string' && secrets.pgPassword.trim().length > 0) {
          env.PGPASSWORD = secrets.pgPassword;
        }
        if (!hasExplicitJwt && typeof secrets.jwtSecret === 'string' && secrets.jwtSecret.trim().length > 0) {
          env.JWT_SECRET = secrets.jwtSecret;
        }
        if (!String(env.GOOGLE_MAPS_API_KEY || '').trim() && typeof secrets.googleMapsApiKey === 'string' && secrets.googleMapsApiKey.trim()) {
          env.GOOGLE_MAPS_API_KEY = secrets.googleMapsApiKey.trim();
        }
        if (
          (!env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN || String(env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN).trim() === '') &&
          secrets.internalBootstrapToken
        ) {
          env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN = String(secrets.internalBootstrapToken);
        }
      }
    }
  }
  return env;
}

function inspectRuntimeCredentialState({
  paths = resolveProgramDataPaths(),
  env = process.env,
} = {}) {
  const hasRuntimeEnv = Boolean(paths?.runtimeEnvPath && fs.existsSync(paths.runtimeEnvPath));
  const hasVaultFile = Boolean(paths?.credentialsVaultPath && fs.existsSync(paths.credentialsVaultPath));
  let vaultReadable = false;
  let vaultAccessCode = hasVaultFile ? null : 'ENOENT';
  if (hasVaultFile) {
    let fd = null;
    try {
      fd = fs.openSync(paths.credentialsVaultPath, 'r');
      vaultReadable = true;
      vaultAccessCode = null;
    } catch (err) {
      vaultReadable = false;
      vaultAccessCode = err?.code || 'UNREADABLE';
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore close error
        }
      }
    }
  }

  const allowPasswordless = String(env?.PG_ALLOW_PASSWORDLESS || '').trim().toLowerCase() === 'true';
  const hasDatabaseUrl = Boolean(String(env?.DATABASE_URL || env?.PG_CONNECTION_STRING || '').trim());
  const hasPgHost = Boolean(String(env?.PGHOST || env?.DB_HOST || '').trim());
  const rawPass = env?.PGPASSWORD !== undefined ? env.PGPASSWORD : env?.DB_PASSWORD;
  const passCheck = normalizePgPasswordValue(rawPass, { allowPasswordless });

  let diagnosticCode = 'OK';
  let diagnosticMessage = '';

  if (!hasDatabaseUrl && hasPgHost && !passCheck.valid) {
    if (hasVaultFile && !vaultReadable && (vaultAccessCode === 'EACCES' || vaultAccessCode === 'EPERM')) {
      diagnosticCode = 'DPAPI_VAULT_ACL_RESTRICTED';
      diagnosticMessage =
        'ملف إعدادات PostgreSQL محمّل من runtime.env بدون كلمة مرور لأن خزنة DPAPI محمية بصلاحيات SYSTEM/Administrator. يرجى تشغيل خدمة الخادم المركزية (TEJARTY_STORE_Central_Server أو AWLAD_SELIM_Central_Server) أو فتح البرنامج كمسؤول (Run as Administrator).';
    } else if (hasVaultFile && !vaultReadable) {
      diagnosticCode = 'DPAPI_VAULT_UNREADABLE';
      diagnosticMessage =
        'تعذر قراءة خزنة بيانات اتصال PostgreSQL المحمية (db.credentials.dpapi). يرجى إعادة تشغيل Smart Setup كمسؤول للتحقق من الاتصال.';
    } else {
      diagnosticCode = passCheck.code || 'PG_PASSWORD_MISSING';
      diagnosticMessage = passCheck.message || 'كلمة مرور PostgreSQL غير متوفرة أو غير صالحة.';
    }
  }

  return {
    hasRuntimeEnv,
    hasVaultFile,
    vaultReadable,
    vaultAccessCode,
    hasDatabaseUrl,
    hasPgHost,
    passwordValid: hasDatabaseUrl ? true : passCheck.valid,
    diagnosticCode,
    diagnosticMessage,
  };
}

function writeDesktopBootstrapTokenFile({ paths = resolveProgramDataPaths(), token = '' } = {}) {
  const clean = String(token || '').trim();
  if (!paths?.desktopBootstrapTokenPath || clean.length < 32) return false;
  try {
    fs.mkdirSync(path.dirname(paths.desktopBootstrapTokenPath), { recursive: true });
    atomicWriteBuffer(paths.desktopBootstrapTokenPath, Buffer.from(clean + '\n', 'utf8'), 0o644);
    if (process.platform === 'win32') {
      spawnSync(
        'icacls.exe',
        [paths.desktopBootstrapTokenPath, '/grant', '*S-1-5-32-545:(R)', '/grant', '*S-1-5-18:(F)', '/grant', '*S-1-5-32-544:(F)'],
        { encoding: 'utf8', windowsHide: true }
      );
    }
    return true;
  } catch {
    return false;
  }
}

function readDesktopBootstrapTokenFile({ paths = resolveProgramDataPaths() } = {}) {
  try {
    if (!paths?.desktopBootstrapTokenPath || !fs.existsSync(paths.desktopBootstrapTokenPath)) return '';
    const val = fs.readFileSync(paths.desktopBootstrapTokenPath, 'utf8').trim();
    return val.length >= 32 ? val : '';
  } catch {
    return '';
  }
}

function clearDesktopBootstrapTokenFile({ paths = resolveProgramDataPaths() } = {}) {
  try {
    if (paths?.desktopBootstrapTokenPath && fs.existsSync(paths.desktopBootstrapTokenPath)) {
      fs.unlinkSync(paths.desktopBootstrapTokenPath);
    }
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  DEFAULT_PG_HOST,
  DEFAULT_PG_PORT,
  DEFAULT_PG_DATABASE,
  DEFAULT_PG_USER,
  resolveWindowsPowerShellExe,
  unquoteEnvValue,
  normalizePgPasswordValue,
  normalizePgIdentifier,
  normalizePgPort,
  resolveUnifiedPgConfig,
  resolveProgramDataPaths,
  generateStrongSecret,
  hardenSecretsDirectoryWindows,
  hardenConfigDirectoryWindows,
  defaultWindowsDpapiProtect,
  defaultWindowsDpapiUnprotect,
  formatRuntimeEnvContent,
  saveProtectedDatabaseConfig,
  updateProtectedGoogleMapsApiKey,
  readProtectedDatabaseSecrets,
  readEnvFileIntoEnv,
  readNonSecretRuntimeEnv,
  isVaultReadable,
  applyProtectedRuntimeToEnv,
  inspectRuntimeCredentialState,
  writeDesktopBootstrapTokenFile,
  readDesktopBootstrapTokenFile,
  clearDesktopBootstrapTokenFile,
  parseStrictBoolFlag,
  readPriorityBoolEnv,
  readMonotonicStrictBoolEnv,
  readPriorityStringEnv,
};
