import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..', '..');
const require = createRequire(import.meta.url);

const {
  STRUCTURED_LOG_FILES,
  redactSecrets,
  appendStructuredLog,
  readTailRedacted,
  generateDiagnosticReport,
  createSetupLogger,
} = require(path.join(projectRoot, 'electron', 'smartSetup', 'logger.cjs'));

const {
  CENTRAL_TASK_NAME,
  LEGACY_TASK_NAME,
  buildServiceLauncherScript,
  buildScheduledTaskXml,
  waitForBackendHealth,
  diagnoseBackendStartupFailure,
  configureBackendService,
} = require(path.join(projectRoot, 'electron', 'smartSetup', 'networkService.cjs'));

const {
  resolveProgramDataPaths,
  formatRuntimeEnvContent,
  saveProtectedDatabaseConfig,
} = require(path.join(projectRoot, 'electron', 'smartSetup', 'dpapiVault.cjs'));

function makeTempRoot(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function listenOnEphemeral(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    try {
      server.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✔ ${name}`);
}

console.log('\n=== TEJARTY STORE Windows Server Startup & Diagnostics Test Suite ===\n');

// 1. Launcher script safety: spaces, parentheses, Arabic, UTF-8, Windows backslashes, pre-flight checks, redirection, exit code
await test('buildServiceLauncherScript handles spaces/parentheses/Arabic paths, backslashes, pre-flight checks, logging & exit codes', async () => {
  const root = 'C:\\Program Files (x86)\\تجارتي ستور\\TEJARTY STORE';
  const script = buildServiceLauncherScript({
    exePath: `${root}\\TEJARTY STORE.exe`,
    appRoot: `${root}\\resources\\app`,
    port: 3000,
    paths: {
      baseRoot: 'C:\\ProgramData',
      logsDir: 'C:\\ProgramData\\TEJARTY STORE\\logs',
      runtimeEnvPath: 'C:\\ProgramData\\TEJARTY STORE\\config\\runtime.env',
    },
  });

  assert.match(script, /chcp 65001 >nul/i, 'Must set UTF-8 codepage');
  assert.match(script, /setlocal enableextensions disabledelayedexpansion/i, 'Must guard special characters');
  assert.match(script, /set ELECTRON_RUN_AS_NODE=1/, 'Must preserve ELECTRON_RUN_AS_NODE=1');
  assert.match(script, /set AWLAD_REQUIRE_POSTGRES=true/, 'Must preserve AWLAD_REQUIRE_POSTGRES=true');
  assert.match(script, /set TEJARTY_REQUIRE_POSTGRES=true/, 'Must set TEJARTY_REQUIRE_POSTGRES=true');
  assert.match(script, /set "TEJARTY_PROGRAM_DATA_ROOT=C:\\ProgramData"/, 'Must quote ProgramData root');
  assert.match(script, /set "TEJARTY_ENV_FILE=C:\\ProgramData\\TEJARTY STORE\\config\\runtime\.env"/, 'Must set TEJARTY_ENV_FILE');
  assert.match(script, /set "AWLAD_ENV_FILE=C:\\ProgramData\\TEJARTY STORE\\config\\runtime\.env"/, 'Must set AWLAD_ENV_FILE');
  assert.equal(script.includes('app/electron/serviceHost.cjs'), false, 'Must use Windows backslashes, never forward slashes');
  assert.equal(script.includes('logs/server-startup.log'), false, 'Must use Windows backslashes for log path');
  assert.match(script, /exit \/b 101/, 'Must fail fast with 101 when exe is missing');
  assert.match(script, /exit \/b 102/, 'Must fail fast with 102 when serviceHost.cjs is missing');
  assert.match(script, /exit \/b 100/, 'Must fail fast with 100 when cd /d fails');
  assert.match(script, />> "%STARTUP_LOG%" 2>&1/, 'Must redirect stdout/stderr to server-startup.log');
  assert.match(script, /exit \/b %RC%/, 'Must propagate service exit code');
});

// 2. Scheduled Task XML boot delay, SYSTEM user, IgnoreNew, RestartOnFailure
await test('buildScheduledTaskXml includes BootTrigger delay, SYSTEM user, IgnoreNew & RestartOnFailure', async () => {
  const xml = buildScheduledTaskXml({
    launcherPath: 'C:\\ProgramData\\TEJARTY STORE\\bin\\start-backend-service.cmd',
    appRoot: 'C:\\Program Files\\TEJARTY STORE\\resources\\app',
  });
  assert.match(xml, /<BootTrigger>[\s\S]*?<Delay>PT10S<\/Delay>[\s\S]*?<\/BootTrigger>/);
  assert.match(xml, /<UserId>S-1-5-18<\/UserId>/);
  assert.match(xml, /<MultipleInstancesPolicy>IgnoreNew<\/MultipleInstancesPolicy>/);
  assert.match(xml, /<RestartOnFailure>/);
  assert.equal(CENTRAL_TASK_NAME, 'TEJARTY_STORE_Central_Server');
  assert.equal(LEGACY_TASK_NAME, 'AWLAD_SELIM_Central_Server');
});

// 3. Structured logs & strict secret redaction + diagnostic report export
await test('Structured logs write cleanly, redact all secrets, and generate redacted diagnostic report', async () => {
  const tmp = makeTempRoot('tejarty-logs-');
  try {
    const paths = resolveProgramDataPaths({ programDataRoot: tmp });
    fs.mkdirSync(paths.logsDir, { recursive: true });
    fs.mkdirSync(paths.configDir, { recursive: true });
    fs.writeFileSync(
      paths.runtimeEnvPath,
      'NODE_ENV=production\nPORT=3000\nPGHOST=127.0.0.1\nPGPORT=5432\nPGDATABASE=tejarty_store\nPGUSER=tejarty_user\nPGPASSWORD=SHOULD_NOT_APPEAR\n',
      'utf8'
    );

    const secretPw = 'UltraSecretPgPass_9988!';
    const secretJwt = 'eyJhbGciOiJIUzI1NiJ9.SuperSecretToken';
    const dsn = `postgresql://tejarty_user:${secretPw}@127.0.0.1:5432/tejarty_store`;

    const setupLogger = createSetupLogger({ logsDir: paths.logsDir });
    setupLogger.info(`Testing DB connect ${dsn}`);
    setupLogger.error(`db_password=${secretPw} authorization: Bearer ${secretJwt} --superpassword ${secretPw}`);

    appendStructuredLog(paths.logsDir, STRUCTURED_LOG_FILES.serverStartup, 'INFO', `Boot OK; jwt_secret=${secretJwt}`);
    appendStructuredLog(paths.logsDir, STRUCTURED_LOG_FILES.database, 'WARN', `Retry DB pgpassword=${secretPw}`);
    appendStructuredLog(paths.logsDir, STRUCTURED_LOG_FILES.healthCheck, 'INFO', 'Probe 127.0.0.1:3000 -> 200');
    appendStructuredLog(paths.logsDir, STRUCTURED_LOG_FILES.service, 'INFO', 'Task started');

    for (const fileName of Object.values(STRUCTURED_LOG_FILES)) {
      const fullPath = path.join(paths.logsDir, fileName);
      assert.equal(fs.existsSync(fullPath), true, `Expected structured log file ${fileName}`);
      const content = fs.readFileSync(fullPath, 'utf8');
      assert.equal(content.includes(secretPw), false, `Secret password leaked in ${fileName}`);
      assert.equal(content.includes(secretJwt), false, `Secret JWT leaked in ${fileName}`);
    }

    const tail = readTailRedacted(path.join(paths.logsDir, STRUCTURED_LOG_FILES.installer), 20);
    assert.equal(tail.includes(secretPw), false);
    assert.equal(tail.includes('SHOULD_NOT_APPEAR'), false);

    const redactedSample = redactSecrets(`PGPASSWORD=${secretPw}\npostgresql://u:${secretPw}@h/db\nBearer ${secretJwt}`);
    assert.equal(redactedSample.includes(secretPw), false);
    assert.equal(redactedSample.includes(secretJwt), false);

    const report = generateDiagnosticReport({
      paths,
      port: 3000,
      extra: { errorCode: 'DATABASE_UNAVAILABLE', errorMessage: `Failed with password=${secretPw}` },
    });
    assert.equal(fs.existsSync(report.reportPath), true, 'Diagnostic report must be written to disk');
    const reportText = fs.readFileSync(report.reportPath, 'utf8');
    assert.equal(reportText.includes(secretPw), false, 'Password leaked in diagnostic report');
    assert.equal(reportText.includes(secretJwt), false, 'JWT leaked in diagnostic report');
    assert.equal(reportText.includes('SHOULD_NOT_APPEAR'), false, 'runtime.env password leaked in diagnostic report');
    assert.match(reportText, /PGHOST=127\.0\.0\.1/);
    assert.match(reportText, /PGDATABASE=tejarty_store/);
    assert.match(reportText, /\*\*\*/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 4. runtime.env preservation across upgrades while blocking secret keys
await test('saveProtectedDatabaseConfig preserves non-secret custom keys in runtime.env and strips secret keys', async () => {
  const tmp = makeTempRoot('tejarty-env-');
  try {
    const paths = resolveProgramDataPaths({ programDataRoot: tmp });
    fs.mkdirSync(paths.configDir, { recursive: true });
    fs.writeFileSync(
      paths.runtimeEnvPath,
      [
        'NODE_ENV=production',
        'PORT=3000',
        'PGHOST=192.168.1.50',
        'CUSTOM_SHOP_BRANCH=cairo-main',
        'SYNC_TIMEOUT_MS=15000',
        'PGPASSWORD=LEAKED_LEGACY_SECRET',
        'JWT_SECRET=LEAKED_LEGACY_JWT',
        'DATABASE_URL=postgres://user:pass@host/db',
        '',
      ].join('\n'),
      'utf8'
    );

    const fakeDpapi = {
      dpapiProtect: (buf) => Buffer.from(buf).reverse(),
      dpapiUnprotect: (buf) => Buffer.from(buf).reverse(),
    };

    saveProtectedDatabaseConfig({
      paths,
      pgHost: '192.168.1.50',
      pgPort: 5432,
      pgDatabase: 'tejarty_store',
      pgUser: 'tejarty_user',
      pgPassword: 'NewStrongPassword!123',
      jwtSecret: 'NewStrongJwtSecret_1234567890_abcdefghijklmnop',
      port: 3000,
      appVersion: '3.0.1',
      ...fakeDpapi,
    });

    const updatedEnv = fs.readFileSync(paths.runtimeEnvPath, 'utf8');
    assert.match(updatedEnv, /CUSTOM_SHOP_BRANCH=cairo-main/, 'Must preserve custom non-secret key');
    assert.match(updatedEnv, /SYNC_TIMEOUT_MS=15000/, 'Must preserve custom non-secret numeric key');
    assert.match(updatedEnv, /PGHOST=192\.168\.1\.50/, 'Must keep configured PGHOST');
    assert.equal(updatedEnv.includes('LEAKED_LEGACY_SECRET'), false, 'Must strip legacy PGPASSWORD');
    assert.equal(updatedEnv.includes('LEAKED_LEGACY_JWT'), false, 'Must strip legacy JWT_SECRET');
    assert.equal(updatedEnv.includes('DATABASE_URL='), false, 'Must strip legacy DATABASE_URL');
    assert.equal(updatedEnv.includes('NewStrongPassword!123'), false, 'Must never write new secret to runtime.env');

    const cleanText = formatRuntimeEnvContent({
      pgHost: '127.0.0.1',
      pgPort: 5432,
      pgDatabase: 'tejarty_store',
      pgUser: 'tejarty_user',
      existingEnvText: 'PORT=3000\n# comment\nINVALID_LINE_NO_EQUALS\n',
    });
    assert.match(cleanText, /TEJARTY_REQUIRE_POSTGRES=true/);
    assert.match(cleanText, /PGDATABASE=tejarty_store/);
    assert.equal(cleanText.includes('INVALID_LINE_NO_EQUALS'), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 5. waitForBackendHealth: progressive retry succeeds after transient 503 startup responses
await test('waitForBackendHealth succeeds with progressive retry after transient startup errors', async () => {
  const tmp = makeTempRoot('tejarty-retry-');
  let hits = 0;
  const { server, port } = await listenOnEphemeral((_req, res) => {
    hits += 1;
    if (hits < 3) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, service: 'TEJARTY STORE Enterprise Server', error: 'starting' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        service: 'TEJARTY STORE Enterprise Server',
        databaseAvailable: true,
        mode: 'postgres',
      })
    );
  });

  try {
    const res = await waitForBackendHealth(port, 8000, { logsDir: tmp });
    assert.equal(res.ok, true);
    assert.equal(res.payload.service, 'TEJARTY STORE Enterprise Server');
    assert.ok(hits >= 3, `Expected at least 3 probes, got ${hits}`);
    const logContent = fs.readFileSync(path.join(tmp, STRUCTURED_LOG_FILES.healthCheck), 'utf8');
    assert.match(logContent, /503/);
    assert.match(logContent, /200/);
  } finally {
    await closeServer(server);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 6. waitForBackendHealth: fails fast on foreign non-TEJARTY HTTP service holding port
await test('waitForBackendHealth fails fast with PORT_IN_USE_FOREIGN when another app occupies port', async () => {
  const tmp = makeTempRoot('tejarty-foreign-');
  const { server, port } = await listenOnEphemeral((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'SOME_OTHER_APP' }));
  });

  try {
    const started = Date.now();
    const res = await waitForBackendHealth(port, 15000, { logsDir: tmp });
    const elapsed = Date.now() - started;
    assert.equal(res.ok, false);
    assert.equal(res.code, 'PORT_IN_USE_FOREIGN');
    assert.ok(elapsed < 4000, `Should fail fast instead of waiting full timeout (${elapsed}ms)`);
  } finally {
    await closeServer(server);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 7. waitForBackendHealth: fails fast when scheduled task already exited with crash code
await test('waitForBackendHealth detects early Task Scheduler exit code and stops waiting immediately', async () => {
  const tmp = makeTempRoot('tejarty-exit-');
  const { server, port } = await listenOnEphemeral((_req, res) => {
    res.writeHead(200);
    res.end('{}');
  });
  await closeServer(server);

  try {
    let calls = 0;
    const res = await waitForBackendHealth(port, 20000, {
      logsDir: tmp,
      taskName: CENTRAL_TASK_NAME,
      taskStatusInspector: () => {
        calls += 1;
        return { exists: true, state: 'Ready', lastTaskResult: '107' };
      },
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'TASK_EXITED_WITH_ERROR');
    assert.equal(String(res.taskStatus.lastTaskResult), '107');
    assert.ok(calls >= 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 8. waitForBackendHealth returns DATABASE_UNAVAILABLE when server keeps returning HTTP 503
await test('waitForBackendHealth distinguishes persistent HTTP 503 as DATABASE_UNAVAILABLE', async () => {
  const tmp = makeTempRoot('tejarty-503-');
  const { server, port } = await listenOnEphemeral((_req, res) => {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, service: 'TEJARTY STORE Enterprise Server', databaseAvailable: false }));
  });

  try {
    const res = await waitForBackendHealth(port, 1200, { logsDir: tmp });
    assert.equal(res.ok, false);
    assert.equal(res.status, 503);
    assert.equal(res.code, 'DATABASE_UNAVAILABLE');
  } finally {
    await closeServer(server);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 9. diagnoseBackendStartupFailure identifies PG unreachable and creates redacted diagnostic report
await test('diagnoseBackendStartupFailure identifies POSTGRES_UNREACHABLE and writes diagnostic report', async () => {
  const tmp = makeTempRoot('tejarty-diag-');
  const paths = resolveProgramDataPaths({ programDataRoot: tmp });
  fs.mkdirSync(paths.logsDir, { recursive: true });
  fs.mkdirSync(paths.configDir, { recursive: true });
  fs.writeFileSync(
    paths.runtimeEnvPath,
    'PGHOST=127.0.0.1\nPGPORT=39992\nPGDATABASE=tejarty_store\nPGUSER=tejarty_user\n',
    'utf8'
  );

  try {
    const diag = await diagnoseBackendStartupFailure({
      port: 39991,
      paths,
      taskName: CENTRAL_TASK_NAME,
      pgHost: '127.0.0.1',
      pgPort: 39992,
    });
    assert.equal(diag.primaryCauseCode, 'POSTGRES_UNREACHABLE');
    assert.equal(diag.pgReachable, false);
    assert.equal(fs.existsSync(diag.diagnosticReportPath), true);
    assert.match(diag.summaryAr, /PostgreSQL/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 10. configureBackendService rejects missing serviceHost.cjs and writes launcher + task XML when present
await test('configureBackendService rejects missing serviceHost.cjs and writes launcher + task XML cleanly', async () => {
  const tmp = makeTempRoot('tejarty-cfg-');
  const appRoot = path.join(tmp, 'app');
  fs.mkdirSync(path.join(appRoot, 'electron'), { recursive: true });
  fs.mkdirSync(path.join(appRoot, 'server'), { recursive: true });
  const fakeExe = path.join(tmp, 'TEJARTY STORE.exe');
  fs.writeFileSync(fakeExe, 'stub', 'utf8');
  fs.writeFileSync(path.join(appRoot, 'server', 'index.js'), '// stub\n', 'utf8');

  try {
    const paths = resolveProgramDataPaths({ programDataRoot: path.join(tmp, 'pd') });
    await assert.rejects(
      () =>
        configureBackendService({
          installDir: tmp,
          appRoot,
          exePath: fakeExe,
          paths,
          port: 3000,
          skipWindowsCommands: true,
        }),
      (err) => err && err.code === 'MISSING_SERVER_FILES'
    );

    fs.writeFileSync(path.join(appRoot, 'electron', 'serviceHost.cjs'), '// stub\n', 'utf8');
    const result = await configureBackendService({
      installDir: tmp,
      appRoot,
      exePath: fakeExe,
      paths,
      port: 3000,
      skipWindowsCommands: true,
    });
    assert.equal(result.ok, true);
    assert.equal(result.taskName, 'TEJARTY_STORE_Central_Server');
    assert.equal(fs.existsSync(result.launcherPath), true);
    assert.equal(fs.existsSync(result.taskXmlPath), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 11. Static safety checks on serviceHost.cjs, server/index.js, installer.nsh, Setup UI & no blunt taskkill / SQLite fallback
await test('serviceHost, server/index.js, installer.nsh & Setup UI enforce safe startup, non-destructive upgrades & no fallbacks', async () => {
  const serviceHostSrc = fs.readFileSync(path.join(projectRoot, 'electron', 'serviceHost.cjs'), 'utf8');
  assert.match(serviceHostSrc, /process\.chdir\(appRoot\)/, 'serviceHost must chdir to appRoot');
  assert.match(serviceHostSrc, /backend-service\.pid/, 'serviceHost must use single-instance PID lock');
  assert.match(serviceHostSrc, /TEJARTY_ENV_FILE/, 'serviceHost must honor TEJARTY_ENV_FILE');
  assert.match(serviceHostSrc, /uncaughtException/, 'serviceHost must log uncaughtException');
  assert.match(serviceHostSrc, /unhandledRejection/, 'serviceHost must log unhandledRejection');
  assert.match(serviceHostSrc, /EADDRINUSE/, 'serviceHost must handle EADDRINUSE explicitly');
  assert.match(serviceHostSrc, /107/, 'serviceHost must exit 107 when PostgreSQL is unreachable');
  assert.match(serviceHostSrc, /108/, 'serviceHost must exit 108 on port conflict');
  assert.equal(/sqlite|better-sqlite3/i.test(serviceHostSrc), false, 'serviceHost must never fall back to SQLite');

  const serverIndexSrc = fs.readFileSync(path.join(projectRoot, 'server', 'index.js'), 'utf8');
  assert.match(serverIndexSrc, /env\.TEJARTY_ENV_FILE/, 'server/index.js must load TEJARTY_ENV_FILE');

  const networkSrc = fs.readFileSync(path.join(projectRoot, 'electron', 'smartSetup', 'networkService.cjs'), 'utf8');
  assert.equal(/taskkill/i.test(networkSrc), false, 'networkService must never use blunt taskkill');

  const installerSrc = fs.readFileSync(path.join(projectRoot, 'build', 'installer.nsh'), 'utf8');
  assert.match(installerSrc, /TEJARTY_STORE_Central_Server/, 'installer must stop current task');
  assert.match(installerSrc, /AWLAD_SELIM_Central_Server/, 'installer must stop legacy task during upgrade');
  assert.equal(/RMDir\s+\/r\s+"\$APPDATA\\TEJARTY STORE"/i.test(installerSrc), false, 'installer must never wipe ProgramData');
  assert.equal(/taskkill\s+\/F/i.test(installerSrc), false, 'installer must never blindly taskkill processes');

  const setupPreloadSrc = fs.readFileSync(path.join(projectRoot, 'electron', 'smartSetup', 'setupPreload.cjs'), 'utf8');
  const setupWindowSrc = fs.readFileSync(path.join(projectRoot, 'electron', 'smartSetup', 'setupWindow.cjs'), 'utf8');
  const setupUiSrc = fs.readFileSync(path.join(projectRoot, 'electron', 'smartSetup', 'setupUi.html'), 'utf8');
  assert.match(setupPreloadSrc, /exportDiagnostics/);
  assert.match(setupWindowSrc, /awlad-setup:export-diagnostics/);
  assert.match(setupUiSrc, /exportDiagBtn/);
});

console.log(`\nALL ${passed}/11 WINDOWS SERVER STARTUP & DIAGNOSTICS TESTS PASSED!\n`);
