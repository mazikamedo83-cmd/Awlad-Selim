const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const MACHINE_ENTROPY_LABEL = 'AWLAD_SELIM_ENTERPRISE_DPAPI_V1';

function resolveProgramDataPaths(options = {}) {
  const baseRoot = path.resolve(
    options.programDataRoot ||
      process.env.AWLAD_PROGRAM_DATA_ROOT ||
      process.env.ProgramData ||
      (process.platform === 'win32' ? 'C:\\ProgramData' : path.join('/tmp', 'awlad-programdata'))
  );
  const containerDir = path.join(baseRoot, 'AWLAD SELIM');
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

function defaultWindowsDpapiProtect(plainBuffer) {
  if (process.platform !== 'win32') {
    throw new Error('Windows DPAPI is only available on Windows hosts.');
  }
  const b64Input = Buffer.from(plainBuffer).toString('base64');
  const entropyB64 = Buffer.from(MACHINE_ENTROPY_LABEL, 'utf8').toString('base64');
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$inB64 = [Console]::In.ReadToEnd().Trim()',
    '$bytes = [Convert]::FromBase64String($inB64)',
    `$entropy = [Convert]::FromBase64String('${entropyB64}')`,
    '$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, [System.Security.Cryptography.DataProtectionScope]::LocalMachine)',
    '[Console]::Out.Write([Convert]::ToBase64String($enc))',
  ].join('; ');

  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
    {
      input: b64Input,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    }
  );
  if (res.status !== 0) {
    throw new Error(`فشل تشفير بيانات الاعتماد عبر Windows DPAPI: ${(res.stderr || res.stdout || '').trim()}`);
  }
  return Buffer.from(String(res.stdout || '').trim(), 'base64');
}

function defaultWindowsDpapiUnprotect(cipherBuffer) {
  if (process.platform !== 'win32') {
    throw new Error('Windows DPAPI is only available on Windows hosts.');
  }
  const b64Input = Buffer.from(cipherBuffer).toString('base64');
  const entropyB64 = Buffer.from(MACHINE_ENTROPY_LABEL, 'utf8').toString('base64');
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$inB64 = [Console]::In.ReadToEnd().Trim()',
    '$bytes = [Convert]::FromBase64String($inB64)',
    `$entropy = [Convert]::FromBase64String('${entropyB64}')`,
    '$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $entropy, [System.Security.Cryptography.DataProtectionScope]::LocalMachine)',
    '[Console]::Out.Write([Convert]::ToBase64String($dec))',
  ].join('; ');

  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
    {
      input: b64Input,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    }
  );
  if (res.status !== 0) {
    throw new Error(`تعذر فك تشفير خزنة بيانات الاتصال المحمية بـ DPAPI: ${(res.stderr || res.stdout || '').trim()}`);
  }
  return Buffer.from(String(res.stdout || '').trim(), 'base64');
}

function atomicWriteBuffer(targetPath, buffer, mode = 0o600) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, buffer, { mode });
  fs.renameSync(tmp, targetPath);
}

const DEFAULT_PG_HOST = '127.0.0.1';
const DEFAULT_PG_PORT = 5432;
const DEFAULT_PG_DATABASE = 'awlad_selim';
const DEFAULT_PG_USER = 'awlad_selim_app';

function normalizePgIdentifier(rawValue, fallback = DEFAULT_PG_DATABASE) {
  const cleaned = String(rawValue ?? '').trim().toLowerCase();
  if (!cleaned) return fallback;
  if (/^[a-z_][a-z0-9_]*$/.test(cleaned)) {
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
    '# AWLAD SELIM Production PostgreSQL Runtime Configuration (Non-Secret)',
    '# Secrets (PGPASSWORD / JWT_SECRET) are sealed separately inside Windows DPAPI vault.',
    '# You can safely update PGHOST here later for LAN or VPS server switching.',
    `NODE_ENV=production`,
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
  dpapiProtect = defaultWindowsDpapiProtect,
  dpapiUnprotect = defaultWindowsDpapiUnprotect,
} = {}) {
  if (!pgPassword || !jwtSecret) {
    throw new Error('pgPassword and jwtSecret are required to seal the protected database vault.');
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
  if (parsed.pgPassword !== pgPassword || parsed.jwtSecret !== jwtSecret || parsed.pgUser !== unified.pgUser) {
    throw new Error('DPAPI roundtrip verification mismatch.');
  }

  // Write non-secret runtime.env
  const envText = formatRuntimeEnvContent({
    port,
    pgHost: unified.pgHost,
    pgPort: unified.pgPort,
    pgDatabase: unified.pgDatabase,
    pgUser: unified.pgUser,
    appVersion,
    allowMobileLanHttp,
  });
  atomicWriteBuffer(paths.runtimeEnvPath, Buffer.from(envText, 'utf8'), 0o644);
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
  if (!parsed || typeof parsed !== 'object' || !parsed.pgUser || !parsed.pgPassword) {
    throw new Error('بنية بيانات الاتصال المفكوكة غير مكتملة.');
  }
  return parsed;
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

function readNonSecretRuntimeEnv({
  paths = resolveProgramDataPaths(),
  env = process.env,
} = {}) {
  if (paths.runtimeEnvPath && fs.existsSync(paths.runtimeEnvPath)) {
    try {
      const content = fs.readFileSync(paths.runtimeEnvPath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        const val = line.slice(eq + 1).trim();
        // Never allow runtime.env to inject secrets even if manually edited
        if (key && !/^(PGPASSWORD|DB_PASSWORD|JWT_SECRET|BOOTSTRAP_ADMIN_SECRET|AWLAD_INTERNAL_BOOTSTRAP_TOKEN)$/i.test(key) && env[key] === undefined) {
          env[key] = val;
        }
      }
    } catch {
      // Non-fatal if runtime.env cannot be read by current user
    }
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

  // Only attempt Windows DPAPI unlock if credentials vault is readable and caller did not override DATABASE_URL / PGPASSWORD
  const hasExplicitConn = Boolean((env.DATABASE_URL || env.PG_CONNECTION_STRING || '').trim());
  const hasExplicitPass = Boolean((env.PGPASSWORD || env.DB_PASSWORD || '').trim());
  if (!hasExplicitConn && (!hasExplicitPass || !env.JWT_SECRET)) {
    if (isVaultReadable(paths.credentialsVaultPath)) {
      const secrets = readProtectedDatabaseSecrets({ paths, dpapiUnprotect });
      if (secrets) {
        if (!env.PGHOST && secrets.pgHost) env.PGHOST = String(secrets.pgHost).trim();
        if (!env.PGPORT && secrets.pgPort) env.PGPORT = String(normalizePgPort(secrets.pgPort));
        if (!env.PGDATABASE && secrets.pgDatabase) env.PGDATABASE = normalizePgIdentifier(secrets.pgDatabase, DEFAULT_PG_DATABASE);
        if (!env.PGUSER && secrets.pgUser) env.PGUSER = normalizePgIdentifier(secrets.pgUser, DEFAULT_PG_USER);
        if (!hasExplicitPass && secrets.pgPassword) env.PGPASSWORD = String(secrets.pgPassword);
        if (!env.JWT_SECRET && secrets.jwtSecret) env.JWT_SECRET = String(secrets.jwtSecret);
        if (!env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN && secrets.internalBootstrapToken) {
          env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN = String(secrets.internalBootstrapToken);
        }
      }
    }
  }
  return env;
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
  normalizePgIdentifier,
  normalizePgPort,
  resolveUnifiedPgConfig,
  resolveProgramDataPaths,
  generateStrongSecret,
  hardenSecretsDirectoryWindows,
  defaultWindowsDpapiProtect,
  defaultWindowsDpapiUnprotect,
  saveProtectedDatabaseConfig,
  readProtectedDatabaseSecrets,
  readNonSecretRuntimeEnv,
  isVaultReadable,
  applyProtectedRuntimeToEnv,
  writeDesktopBootstrapTokenFile,
  readDesktopBootstrapTokenFile,
  clearDesktopBootstrapTokenFile,
};
