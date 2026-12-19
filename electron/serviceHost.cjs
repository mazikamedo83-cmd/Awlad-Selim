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
const { writeNetworkStatusSnapshot } = require('./smartSetup/networkService.cjs');
const { redactSecrets } = require('./smartSetup/logger.cjs');

const paths = resolveProgramDataPaths();
fs.mkdirSync(paths.logsDir, { recursive: true });
const serviceLogPath = path.join(paths.logsDir, 'backend-service.log');

function writeServiceLog(level, message) {
  const clean = redactSecrets(message);
  const line = `[${new Date().toISOString()}] [${level}] ${clean}`;
  try {
    // Rotate log if over 5 MB so disk never fills up
    if (fs.existsSync(serviceLogPath) && fs.statSync(serviceLogPath).size > 5 * 1024 * 1024) {
      const prevLog = path.join(paths.logsDir, 'backend-service.prev.log');
      if (fs.existsSync(prevLog)) fs.unlinkSync(prevLog);
      fs.renameSync(serviceLogPath, prevLog);
    }
    fs.appendFileSync(serviceLogPath, line + '\n', 'utf8');
  } catch {
    // ignore log write failure
  }
  if (level === 'ERROR') {
    console.error(line);
  } else {
    console.log(line);
  }
}

async function startServiceHost() {
  process.env.NODE_ENV = 'production';
  process.env.TEJARTY_REQUIRE_POSTGRES = 'true';
  process.env.AWLAD_REQUIRE_POSTGRES = 'true';
  process.env.TEJARTY_IS_PACKAGED = 'true';
  process.env.AWLAD_IS_PACKAGED = 'true';
  process.env.TEJARTY_ELECTRON = 'true';
  process.env.AWLAD_ELECTRON = 'true';
  process.env.TEJARTY_BACKGROUND_SERVICE = 'true';
  process.env.AWLAD_BACKGROUND_SERVICE = 'true';

  try {
    const envFilePath = process.env.TEJARTY_ENV_FILE || process.env.AWLAD_ENV_FILE;
    if (envFilePath && fs.existsSync(envFilePath)) {
      readEnvFileIntoEnv({ filePath: envFilePath, env: process.env, allowSecrets: true });
    }
    applyProtectedRuntimeToEnv({ paths, env: process.env });
    if (process.env.ALLOW_MOBILE_LAN_HTTP === undefined) {
      process.env.ALLOW_MOBILE_LAN_HTTP = 'true';
    }
  } catch (err) {
    writeServiceLog('ERROR', `Failed to load runtime config / DPAPI secrets: ${err.message}`);
    process.exit(1);
  }

  const credState = inspectRuntimeCredentialState({ paths, env: process.env });
  if (!credState.hasDatabaseUrl && (!credState.hasPgHost || !credState.passwordValid)) {
    writeServiceLog(
      'ERROR',
      `PostgreSQL credentials unavailable (${credState.diagnosticCode}): ${credState.diagnosticMessage || 'Missing DPAPI vault or PGPASSWORD'}`
    );
    process.exit(1);
  }

  const port = Number(process.env.PORT || process.env.API_PORT || 3000);
  const pgHost = process.env.PGHOST || '127.0.0.1';
  const pgPort = Number(process.env.PGPORT || 5432);
  const appRoot = path.resolve(__dirname, '..');
  const distDir = path.join(appRoot, 'dist');

  writeServiceLog(
    'INFO',
    `Starting TEJARTY STORE Central Service Host (port=${port}, pg=${pgHost}:${pgPort}, db=${process.env.PGDATABASE || 'tejarty_store'})`
  );

  // Power-outage / boot-race guard: ensure local PostgreSQL Windows service is started, then wait up to 90s
  await ensureLocalPostgresRunning({
    host: pgHost,
    port: pgPort,
    logger: {
      info: (m) => writeServiceLog('INFO', m),
      warn: (m) => writeServiceLog('WARN', m),
      error: (m) => writeServiceLog('ERROR', m),
    },
  }).catch(() => {});

  const pgReady = await waitForPostgresTcp({ host: pgHost, port: pgPort, timeoutMs: 90000 });
  if (!pgReady) {
    writeServiceLog('ERROR', `PostgreSQL did not become reachable on ${pgHost}:${pgPort} within 90 seconds.`);
    process.exit(1);
  }

  if (!process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN || process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN.trim().length < 32) {
    process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN = crypto.randomBytes(32).toString('base64url');
  }
  writeDesktopBootstrapTokenFile({ paths, token: process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN.trim() });

  writeNetworkStatusSnapshot({ paths, port });

  const serverEntryUrl = pathToFileURL(path.join(appRoot, 'server', 'index.js')).href;
  const { startStandaloneServer } = await import(serverEntryUrl);

  const serverInstance = await startStandaloneServer({
    host: '0.0.0.0',
    port,
    distDir,
    envFiles: [process.env.AWLAD_ENV_FILE, paths.runtimeEnvPath].filter(Boolean),
    allowPortFallback: false,
  });

  try {
    const authStatusRes = await fetch(`http://127.0.0.1:${serverInstance.port}/api/auth/status`);
    const authStatusJson = await authStatusRes.json().catch(() => null);
    if (authStatusJson?.ok && authStatusJson.needsAdminSetup === false) {
      clearDesktopBootstrapTokenFile({ paths });
    }
  } catch {
    // Non-fatal check
  }

  writeServiceLog(
    'INFO',
    `TEJARTY STORE Central Server online on port ${serverInstance.port}. Primary LAN: ${writeNetworkStatusSnapshot({ paths, port: serverInstance.port }).primaryLanUrl}`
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
    writeServiceLog('INFO', `Received ${signal} — shutting down TEJARTY STORE Central Service cleanly...`);
    clearInterval(lanMonitor);
    try {
      await serverInstance.close();
    } catch (err) {
      writeServiceLog('ERROR', `Error during server shutdown: ${err.message}`);
    }
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServiceHost().catch((err) => {
  writeServiceLog('ERROR', `Fatal background service error: ${err?.stack || err?.message || String(err)}`);
  process.exit(1);
});
