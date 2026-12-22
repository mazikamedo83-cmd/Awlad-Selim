const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const {
  resolveProgramDataPaths,
  readEnvFileIntoEnv,
  applyProtectedRuntimeToEnv,
  inspectRuntimeCredentialState,
  writeDesktopBootstrapTokenFile,
  clearDesktopBootstrapTokenFile,
} = require('./smartSetup/dpapiVault.cjs');
const { waitForPostgresTcp, ensureLocalPostgresRunning } = require('./smartSetup/postgresProvisioner.cjs');
const { writeNetworkStatusSnapshot, probeLocalHealth } = require('./smartSetup/networkService.cjs');
const {
  STRUCTURED_LOG_FILES,
  appendStructuredLog,
  redactSecrets,
  generateDiagnosticReport,
} = require('./smartSetup/logger.cjs');

const paths = resolveProgramDataPaths();
fs.mkdirSync(paths.logsDir, { recursive: true });
const serviceLogPath = path.join(paths.logsDir, 'backend-service.log');
const runDir = path.join(paths.containerDir, 'run');
const pidFilePath = path.join(runDir, 'backend-service.pid');

function writeServiceLog(level, message, channel = null) {
  const clean = redactSecrets(message);
  const line = `[${new Date().toISOString()}] [${level}] ${clean}`;
  try {
    if (fs.existsSync(serviceLogPath) && fs.statSync(serviceLogPath).size > 5 * 1024 * 1024) {
      const prevLog = path.join(paths.logsDir, 'backend-service.prev.log');
      if (fs.existsSync(prevLog)) fs.unlinkSync(prevLog);
      fs.renameSync(serviceLogPath, prevLog);
    }
    fs.appendFileSync(serviceLogPath, line + '\n', 'utf8');
  } catch {
    // ignore log write failure
  }
  appendStructuredLog(paths.logsDir, STRUCTURED_LOG_FILES.serverStartup, level, clean);
  if (channel && STRUCTURED_LOG_FILES[channel] && channel !== 'serverStartup') {
    appendStructuredLog(paths.logsDir, STRUCTURED_LOG_FILES[channel], level, clean);
  }
  if (level === 'ERROR') {
    console.error(line);
  } else {
    console.log(line);
  }
}

function isProcessAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function acquireServicePidLock() {
  fs.mkdirSync(runDir, { recursive: true });
  if (fs.existsSync(pidFilePath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(pidFilePath, 'utf8'));
      const existingPid = Number(existing?.pid || 0);
      if (existingPid > 0 && existingPid !== process.pid && isProcessAlive(existingPid)) {
        return { acquired: false, existingPid, startedAt: existing?.startedAt || null };
      }
    } catch {
      // Stale/corrupted PID file — reclaim cleanly
    }
  }
  const tmp = `${pidFilePath}.${process.pid}.tmp`;
  fs.writeFileSync(
    tmp,
    JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), port: Number(process.env.PORT || process.env.API_PORT || 3000) }),
    'utf8'
  );
  fs.renameSync(tmp, pidFilePath);
  return { acquired: true, existingPid: process.pid };
}

function releaseServicePidLock() {
  try {
    if (!fs.existsSync(pidFilePath)) return;
    const existing = JSON.parse(fs.readFileSync(pidFilePath, 'utf8'));
    if (Number(existing?.pid) === process.pid) {
      fs.unlinkSync(pidFilePath);
    }
  } catch {
    // ignore cleanup errors
  }
}

function safeWriteFatalReport(exitCode, primaryCauseCode, err) {
  try {
    const appRoot = path.resolve(__dirname, '..');
    const port = Number(process.env.PORT || process.env.API_PORT || 3000);
    generateDiagnosticReport({
      paths,
      port,
      extra: {
        failedStageId: 'server_runtime',
        failedAt: new Date().toISOString(),
        serviceName: 'TEJARTY_STORE_Central_Server',
        exitCode,
        primaryCauseCode,
        errorCode: err?.code || primaryCauseCode,
        errorMessage: err?.message || String(err),
        stackTrace: err?.stack || null,
        exePath: process.execPath,
        appRoot,
        workingDirectory: process.cwd(),
        serviceHostPath: __filename,
        serverEntryPath: path.join(appRoot, 'server', 'index.js'),
        pgHost: process.env.PGHOST || '127.0.0.1',
        pgPort: Number(process.env.PGPORT || 5432),
        pgDatabase: process.env.PGDATABASE || 'tejarty_store',
        pgUser: process.env.PGUSER || 'postgres',
      },
    });
  } catch {
    // never mask the original fatal error
  }
}

process.on('uncaughtException', (err) => {
  writeServiceLog('ERROR', `Uncaught exception in serviceHost: ${err?.stack || err?.message || String(err)}`, 'service');
  safeWriteFatalReport(1, 'SERVICE_UNCAUGHT_EXCEPTION', err);
  releaseServicePidLock();
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  writeServiceLog('ERROR', `Unhandled rejection in serviceHost: ${reason?.stack || reason?.message || String(reason)}`, 'service');
  safeWriteFatalReport(1, 'SERVICE_UNHANDLED_REJECTION', reason);
  releaseServicePidLock();
  process.exit(1);
});

process.on('exit', () => {
  releaseServicePidLock();
});

async function startServiceHost() {
  const appRoot = path.resolve(__dirname, '..');
  const distDir = path.join(appRoot, 'dist');
  const serverEntryPath = path.join(appRoot, 'server', 'index.js');

  try {
    if (fs.existsSync(appRoot)) {
      process.chdir(appRoot);
    }
  } catch (err) {
    writeServiceLog('WARN', `Unable to change working directory to ${appRoot}: ${err?.message || String(err)}`, 'service');
  }

  process.env.NODE_ENV = 'production';
  process.env.TEJARTY_REQUIRE_POSTGRES = 'true';
  process.env.AWLAD_REQUIRE_POSTGRES = 'true';
  process.env.TEJARTY_IS_PACKAGED = 'true';
  process.env.AWLAD_IS_PACKAGED = 'true';
  process.env.TEJARTY_ELECTRON = 'true';
  process.env.AWLAD_ELECTRON = 'true';
  process.env.TEJARTY_BACKGROUND_SERVICE = 'true';
  process.env.AWLAD_BACKGROUND_SERVICE = 'true';

  if (!fs.existsSync(serverEntryPath)) {
    writeServiceLog('ERROR', `Server entry missing: ${serverEntryPath}`, 'service');
    process.exit(103);
  }

  try {
    for (const envFilePath of [process.env.TEJARTY_ENV_FILE, process.env.AWLAD_ENV_FILE].filter(Boolean)) {
      if (fs.existsSync(envFilePath)) {
        readEnvFileIntoEnv({ filePath: envFilePath, env: process.env, allowSecrets: true });
      }
    }
    applyProtectedRuntimeToEnv({ paths, env: process.env });
    if (process.env.ALLOW_MOBILE_LAN_HTTP === undefined) {
      process.env.ALLOW_MOBILE_LAN_HTTP = 'true';
    }
  } catch (err) {
    writeServiceLog('ERROR', `Failed to load runtime config / DPAPI secrets: ${err.message}`, 'database');
    process.exit(104);
  }

  const credState = inspectRuntimeCredentialState({ paths, env: process.env });
  if (!credState.hasDatabaseUrl && (!credState.hasPgHost || !credState.passwordValid)) {
    writeServiceLog(
      'ERROR',
      `PostgreSQL credentials unavailable (${credState.diagnosticCode}): ${credState.diagnosticMessage || 'Missing DPAPI vault or PGPASSWORD'}`,
      'database'
    );
    process.exit(105);
  }

  const port = Number(process.env.PORT || process.env.API_PORT || 3000);
  const pgHost = process.env.PGHOST || '127.0.0.1';
  const pgPort = Number(process.env.PGPORT || 5432);

  // Single-instance guard: prevent conflicting duplicate backend processes
  const lock = acquireServicePidLock();
  if (!lock.acquired) {
    const existingHealth = await probeLocalHealth(port, 2000);
    if (existingHealth.ok) {
      writeServiceLog(
        'INFO',
        `Existing TEJARTY STORE service instance (PID=${lock.existingPid}) is already healthy on port ${port}; skipping duplicate start.`,
        'service'
      );
      process.exit(0);
    }
    writeServiceLog(
      'WARN',
      `PID lock held by PID=${lock.existingPid} (startedAt=${lock.startedAt}), but port ${port} did not answer health check; aborting duplicate spawn to avoid conflict.`,
      'service'
    );
    process.exit(106);
  }

  writeServiceLog(
    'INFO',
    `Starting TEJARTY STORE Central Service Host (pid=${process.pid}, cwd=${process.cwd()}, port=${port}, pg=${pgHost}:${pgPort}, db=${process.env.PGDATABASE || 'tejarty_store'})`,
    'service'
  );

  // Power-outage / boot-race guard: ensure local PostgreSQL Windows service is started, then wait up to 90s
  await ensureLocalPostgresRunning({
    host: pgHost,
    port: pgPort,
    logger: {
      info: (m) => writeServiceLog('INFO', m, 'database'),
      warn: (m) => writeServiceLog('WARN', m, 'database'),
      error: (m) => writeServiceLog('ERROR', m, 'database'),
    },
  }).catch(() => {});

  const pgReady = await waitForPostgresTcp({ host: pgHost, port: pgPort, timeoutMs: 90000 });
  if (!pgReady) {
    writeServiceLog('ERROR', `PostgreSQL did not become reachable on ${pgHost}:${pgPort} within 90 seconds.`, 'database');
    releaseServicePidLock();
    process.exit(107);
  }
  writeServiceLog('INFO', `PostgreSQL TCP reachable on ${pgHost}:${pgPort}.`, 'database');

  if (!process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN || process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN.trim().length < 32) {
    process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN = crypto.randomBytes(32).toString('base64url');
  }
  writeDesktopBootstrapTokenFile({ paths, token: process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN.trim() });

  writeNetworkStatusSnapshot({ paths, port });

  const serverEntryUrl = pathToFileURL(serverEntryPath).href;
  const { startStandaloneServer } = await import(serverEntryUrl);

  let serverInstance;
  try {
    serverInstance = await startStandaloneServer({
      host: '0.0.0.0',
      port,
      distDir,
      envFiles: [process.env.TEJARTY_ENV_FILE, process.env.AWLAD_ENV_FILE, paths.runtimeEnvPath].filter(Boolean),
      allowPortFallback: false,
    });
  } catch (err) {
    if (err?.code === 'EADDRINUSE') {
      writeServiceLog(
        'ERROR',
        `Port ${port} is already in use (EADDRINUSE). Refusing to kill unknown process or shift port automatically.`,
        'service'
      );
      releaseServicePidLock();
      process.exit(108);
    }
    throw err;
  }

  try {
    const authStatusRes = await fetch(`http://127.0.0.1:${serverInstance.port}/api/auth/status`);
    const authStatusJson = await authStatusRes.json().catch(() => null);
    if (authStatusJson?.ok && authStatusJson.needsAdminSetup === false) {
      clearDesktopBootstrapTokenFile({ paths });
    }
  } catch {
    // Non-fatal check
  }

  const postHealth = await probeLocalHealth(serverInstance.port, 3000);
  writeServiceLog(
    postHealth.ok ? 'INFO' : 'WARN',
    `Self health check on 127.0.0.1:${serverInstance.port}/api/health -> ok=${postHealth.ok}, status=${postHealth.status}, dbAvailable=${postHealth.payload?.databaseAvailable}`,
    'healthCheck'
  );

  writeServiceLog(
    'INFO',
    `TEJARTY STORE Central Server online on port ${serverInstance.port}. Primary LAN: ${writeNetworkStatusSnapshot({ paths, port: serverInstance.port }).primaryLanUrl}`,
    'service'
  );

  // Refresh LAN IP snapshot periodically (15s) to adapt cleanly to router/Wi-Fi DHCP changes
  const lanMonitor = setInterval(() => {
    try {
      writeNetworkStatusSnapshot({ paths, port: serverInstance.port });
    } catch {
      // ignore non-fatal snapshot refresh failure
    }
  }, 15000);
  lanMonitor.unref?.();

  const shutdown = async (signal) => {
    writeServiceLog('INFO', `Received ${signal} — shutting down TEJARTY STORE Central Service cleanly...`, 'service');
    clearInterval(lanMonitor);
    try {
      await serverInstance.close();
    } catch (err) {
      writeServiceLog('ERROR', `Error during server shutdown: ${err.message}`, 'service');
    }
    releaseServicePidLock();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServiceHost().catch((err) => {
  writeServiceLog('ERROR', `Fatal background service error: ${err?.stack || err?.message || String(err)}`, 'service');
  safeWriteFatalReport(1, err?.code || 'SERVICE_FATAL_STARTUP_ERROR', err);
  releaseServicePidLock();
  process.exit(1);
});
