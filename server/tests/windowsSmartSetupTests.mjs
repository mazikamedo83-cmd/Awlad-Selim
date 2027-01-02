import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { newDb } from 'pg-mem';
import pgPkg from 'pg';

const require = createRequire(import.meta.url);
const { createSetupLogger, redactSecrets } = require('../../electron/smartSetup/logger.cjs');
const { spawnSync } = await import('node:child_process');
const {
  resolveProgramDataPaths,
  resolveUnifiedPgConfig,
  normalizePgIdentifier,
  normalizePgPasswordValue,
  saveProtectedDatabaseConfig,
  readProtectedDatabaseSecrets,
  readNonSecretRuntimeEnv,
  applyProtectedRuntimeToEnv,
  inspectRuntimeCredentialState,
} = require('../../electron/smartSetup/dpapiVault.cjs');
const {
  selectBestPostgreSqlInstance,
  verifyDownloadedPgInstaller,
  runDatabaseMigrations,
  testPgCredentialsConnection,
  extractJsonFromPowerShellOutput,
  extractBaseDirFromPathName,
  extractDataDirFromPathName,
  extractPortFromPathName,
  readPortFromPostgresqlConf,
} = require('../../electron/smartSetup/postgresProvisioner.cjs');
const {
  detectPrimaryLanIps,
  buildServiceLauncherScript,
  buildScheduledTaskXml,
  buildFirewallCommands,
  verifyLiveConnection,
  finalizeInstallation,
} = require('../../electron/smartSetup/networkService.cjs');
const { runSmartSetupOrchestration } = require('../../electron/smartSetup/orchestrator.cjs');
const { resolveWindowsPackagedStartupPlan, getPackagedWindowsRemoteServerUrl, hasExplicitPgCredentials } = require('../../electron/dataBootstrap.cjs');
const {
  initializeSchema,
  getPostgresConfig,
  getPool,
  closePostgresPool,
  checkPostgresHealth,
  normalizePgPassword,
  setInjectedPool,
  CORE_REQUIRED_TABLES,
  CORE_REQUIRED_COLUMNS,
} = await import('../db/postgres.js');
const { loadEnvCandidates } = await import('../index.js');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_smart_setup_tests_'));
console.log('=== Windows Smart Installer & Provisioning Verification ===');

// Deterministic test cipher simulating Windows DPAPI ProtectedData.Protect/Unprotect
const machineKey = crypto.createHash('sha256').update('test-dpapi-machine-key-v1').digest();
const testDpapiAdapter = {
  dpapiProtect(plainBuf) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', machineKey, iv);
    const enc = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, enc]);
  },
  dpapiUnprotect(cipherBuf) {
    const iv = cipherBuf.subarray(0, 12);
    const tag = cipherBuf.subarray(12, 28);
    const body = cipherBuf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', machineKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  },
};

try {
  // 1. Secret Redaction & Safe Logger
  const logSandboxDir = path.join(sandbox, 'logs');
  const logger = createSetupLogger({
    logsDir: logSandboxDir,
    secretValues: ['MySuperSecretPass_2026!', 'JwtUltraSecretKey_999'],
  });
  const redactedLine = logger.info(
    'Connecting postgresql://awlad_selim_app:MySuperSecretPass_2026!@127.0.0.1:5432/awlad_selim --superpassword TopSecretPG99 jwt_secret=JwtUltraSecretKey_999'
  );
  assert.equal(redactedLine.includes('MySuperSecretPass_2026!'), false);
  assert.equal(redactedLine.includes('TopSecretPG99'), false);
  assert.equal(redactedLine.includes('JwtUltraSecretKey_999'), false);
  assert.equal(redactSecrets('password=Abc123!').includes('Abc123!'), false);
  const diskLog = fs.readFileSync(logger.latestLogPath, 'utf8');
  assert.equal(diskLog.includes('MySuperSecretPass_2026!'), false);
  console.log('  [PASS] 1. Setup logger strictly redacts DB URIs, superpasswords, and JWT secrets');

  // 2. DPAPI Protected Vault & Non-Secret runtime.env
  const pdRoot = path.join(sandbox, 'ProgramData');
  const paths = resolveProgramDataPaths({ programDataRoot: pdRoot });
  saveProtectedDatabaseConfig({
    paths,
    pgHost: '127.0.0.1',
    pgPort: 5432,
    pgDatabase: 'awlad_selim',
    pgUser: 'awlad_selim_app',
    pgPassword: 'DbRoleStrongPassword_2026',
    jwtSecret: 'JwtSealedSecretValue_2026_ABCDEF',
    port: 3000,
    appVersion: '3.0.0',
    ...testDpapiAdapter,
  });

  assert.ok(fs.existsSync(paths.credentialsVaultPath));
  assert.ok(fs.existsSync(paths.runtimeEnvPath));

  const runtimeEnvText = fs.readFileSync(paths.runtimeEnvPath, 'utf8');
  assert.ok(runtimeEnvText.includes('PGHOST=127.0.0.1'));
  assert.ok(runtimeEnvText.includes('PGDATABASE=awlad_selim'));
  assert.ok(runtimeEnvText.includes('AWLAD_REQUIRE_POSTGRES=true'));
  assert.equal(runtimeEnvText.includes('DbRoleStrongPassword_2026'), false, 'runtime.env must NEVER store PGPASSWORD');
  assert.equal(runtimeEnvText.includes('JwtSealedSecretValue_2026_ABCDEF'), false, 'runtime.env must NEVER store JWT_SECRET');

  const decrypted = readProtectedDatabaseSecrets({ paths, dpapiUnprotect: testDpapiAdapter.dpapiUnprotect });
  assert.equal(decrypted.pgUser, 'awlad_selim_app');
  assert.equal(decrypted.pgPassword, 'DbRoleStrongPassword_2026');
  assert.equal(decrypted.jwtSecret, 'JwtSealedSecretValue_2026_ABCDEF');

  const envInjected = {};
  applyProtectedRuntimeToEnv({ paths, env: envInjected, dpapiUnprotect: testDpapiAdapter.dpapiUnprotect });
  assert.equal(envInjected.PGPASSWORD, 'DbRoleStrongPassword_2026');
  assert.equal(envInjected.JWT_SECRET, 'JwtSealedSecretValue_2026_ABCDEF');

  // Explicit PGPASSWORD/DATABASE_URL must never be overwritten
  const explicitEnv = { PGPASSWORD: 'OverridePassword', JWT_SECRET: 'OverrideJwt' };
  applyProtectedRuntimeToEnv({ paths, env: explicitEnv, dpapiUnprotect: testDpapiAdapter.dpapiUnprotect });
  assert.equal(explicitEnv.PGPASSWORD, 'OverridePassword');
  assert.equal(explicitEnv.JWT_SECRET, 'OverrideJwt');

  // Tampered vault must throw immediately
  const tamperedCopy = Buffer.from(fs.readFileSync(paths.credentialsVaultPath));
  tamperedCopy[tamperedCopy.length - 1] ^= 0xff;
  fs.writeFileSync(paths.credentialsVaultPath, tamperedCopy);
  assert.throws(
    () => readProtectedDatabaseSecrets({ paths, dpapiUnprotect: testDpapiAdapter.dpapiUnprotect }),
    /Unsupported state|authenticate|تالف|DPAPI/i
  );
  console.log('  [PASS] 2. DPAPI credential vault seals secrets separately from runtime.env and rejects tampering');

  // 3. LAN Adapter Priority, Scheduled Task XML & Firewall Rules
  const rankedLan = detectPrimaryLanIps(3000, {
    'vEthernet (WSL)': [{ family: 'IPv4', internal: false, address: '172.25.16.1' }],
    'VMware Network Adapter VMnet1': [{ family: 'IPv4', internal: false, address: '192.168.180.1' }],
    'Wi-Fi': [{ family: 'IPv4', internal: false, address: '192.168.1.42' }],
    'Loopback Pseudo-Interface': [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
  });
  assert.equal(rankedLan[0].ip, '192.168.1.42');
  assert.equal(rankedLan[0].url, 'http://192.168.1.42:3000');

  const launcherCmd = buildServiceLauncherScript({
    exePath: 'C:\\Program Files\\AWLAD SELIM\\AWLAD SELIM.exe',
    appRoot: 'C:\\Program Files\\AWLAD SELIM\\resources\\app',
    port: 3000,
    paths,
  });
  assert.ok(launcherCmd.includes('set ELECTRON_RUN_AS_NODE=1'));
  assert.ok(launcherCmd.includes('set AWLAD_REQUIRE_POSTGRES=true'));
  assert.ok(launcherCmd.includes('serviceHost.cjs'));

  const taskXml = buildScheduledTaskXml({
    launcherPath: 'C:\\ProgramData\\AWLAD SELIM\\bin\\start-backend-service.cmd',
    appRoot: 'C:\\Program Files\\AWLAD SELIM\\resources\\app',
  });
  assert.ok(taskXml.includes('<BootTrigger>'));
  assert.ok(taskXml.includes('<UserId>S-1-5-18</UserId>'));
  assert.ok(taskXml.includes('<RestartOnFailure>'));

  const fw = buildFirewallCommands(3000);
  const fwJoined = fw.addArgs.join(' ');
  assert.ok(fwJoined.includes('localport=3000'));
  assert.ok(fwJoined.includes('profile=private,domain'));
  assert.equal(fwJoined.includes('5432'), false, 'Firewall must NEVER open PostgreSQL port 5432');
  console.log('  [PASS] 3. LAN priority ranking, SYSTEM auto-recovery Task XML, and Firewall TCP 3000 rules verified');

  // 4. Scenario 1: Fresh Install 10-Stage Orchestration + Real pg-mem Schema Migration + Live Health Verification
  const scenario1Root = path.join(sandbox, 'Scenario1_PD');
  const scenario1Paths = resolveProgramDataPaths({ programDataRoot: scenario1Root });
  const memDb = newDb({ autoCreateForeignKeyIndices: true });
  const MemPool = memDb.adapters.createPg().Pool;
  const memPool = new MemPool();

  // Start lightweight HTTP probe server simulating newly booted serviceHost
  const mockServer = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/health') {
      res.end(
        JSON.stringify({
          ok: true,
          service: 'AWLAD SELIM Enterprise Server',
          strictMode: true,
          databaseAvailable: true,
          mode: 'postgresql-enterprise',
        })
      );
      return;
    }
    if (req.url === '/api/auth/status') {
      res.end(JSON.stringify({ ok: true, needsAdminSetup: true, usersCount: 0, installationId: 'INST-TEST-1' }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ ok: false }));
  });
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const liveTestPort = mockServer.address().port;

  try {
    const freshStates = [];
    const freshResult = await runSmartSetupOrchestration({
      appRoot: process.cwd(),
      installDir: path.join(sandbox, 'InstallDir'),
      exePath: path.join(sandbox, 'InstallDir', 'AWLAD SELIM.exe'),
      port: liveTestPort,
      programDataRoot: scenario1Root,
      skipWindowsCommands: true,
      dpapiAdapter: testDpapiAdapter,
      onStateChange: (st) => freshStates.push(st),
      handlers: {
        checkSystemRequirements: async () => ({ ok: true, isAdmin: true, freeMb: 12000, hasPrevInstall: false }),
        detectPostgreSQL: async () => ({ installed: false }),
        downloadPostgreSQLIfNeeded: async ({ onProgress }) => {
          onProgress({ downloadedBytes: 150 * 1024 * 1024, totalBytes: 300 * 1024 * 1024, percent: 50 });
          onProgress({ downloadedBytes: 300 * 1024 * 1024, totalBytes: 300 * 1024 * 1024, percent: 100 });
          return { skipped: false, installerPath: 'C:\\temp\\pg16.exe' };
        },
        installPostgreSQLSilently: async () => ({
          skipped: false,
          superPassword: 'PgSuperTempPassword#2026',
          port: 5432,
          serviceName: 'postgresql-x64-16',
        }),
        provisionDatabaseAndRole: async ({ paths: p, dpapiAdapter }) => {
          saveProtectedDatabaseConfig({
            paths: p,
            pgHost: '127.0.0.1',
            pgPort: 5432,
            pgDatabase: 'awlad_selim',
            pgUser: 'awlad_selim_app',
            pgPassword: 'AppRolePass_Scenario1_2026',
            jwtSecret: 'JwtSecret_Scenario1_2026_123456',
            port: liveTestPort,
            ...dpapiAdapter,
          });
          return { ok: true, preservedExisting: false };
        },
        runDatabaseMigrations: async () => {
          const initRes = await initializeSchema(memPool);
          assert.equal(initRes.success, true, `pg-mem schema init failed: ${initRes.error}`);
          const tRes = await memPool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'");
          const tables = new Set(tRes.rows.map((r) => r.table_name));
          assert.ok(tables.has('users') && tables.has('invoices') && tables.has('employees'));
          assert.equal(tables.has('advances_deductions'), false);
          assert.equal(tables.has('attendance'), false);
          assert.equal(tables.has('payrolls'), false);
          return { ok: true, tableCount: tables.size, needsFirstAdminSetup: true };
        },
      },
    });

    assert.equal(freshResult.ok, true);
    assert.equal(freshResult.completed, true);
    assert.equal(freshResult.state.progressPercent, 100);
    assert.equal(freshResult.state.stages.length, 10);
    assert.ok(freshResult.state.stages.every((s) => s.status === 'completed'));
    assert.ok(fs.existsSync(scenario1Paths.installManifestPath));
    assert.ok(fs.existsSync(scenario1Paths.credentialsVaultPath));
    assert.ok(fs.existsSync(scenario1Paths.networkStatusPath));
    console.log('  [PASS] 4. Scenario 1 (Fresh Install): 10 stages + pg-mem migrations + live /api/health verified');
  } finally {
    await new Promise((resolve) => mockServer.close(resolve));
  }

  // 5. Scenario 2 & Stage Failure Isolation + Retry with Pre-Existing PostgreSQL
  const scenario2Root = path.join(sandbox, 'Scenario2_PD');
  let attemptNumber = 0;
  const retryHandlers = {
    checkSystemRequirements: async () => ({ ok: true, isAdmin: true, freeMb: 8000, hasPrevInstall: false }),
    detectPostgreSQL: async () => ({ installed: true, version: '15.4', serviceName: 'postgresql-x64-15', port: 5432 }),
    provisionDatabaseAndRole: async ({ suppliedAdminPassword, paths: p, dpapiAdapter }) => {
      attemptNumber += 1;
      if (!suppliedAdminPassword) {
        const err = new Error('كلمة مرور postgres مطلوبة');
        err.code = 'PG_ADMIN_PASSWORD_REQUIRED';
        throw err;
      }
      assert.equal(suppliedAdminPassword, 'ExistingPgAdminPass!');
      saveProtectedDatabaseConfig({
        paths: p,
        pgHost: '127.0.0.1',
        pgPort: 5432,
        pgDatabase: 'awlad_selim',
        pgUser: 'awlad_selim_app',
        pgPassword: 'AppRolePass_Scenario2_2026',
        jwtSecret: 'JwtSecret_Scenario2_2026_123456',
        ...dpapiAdapter,
      });
      return { ok: true, preservedExisting: false };
    },
    runDatabaseMigrations: async () => ({ ok: true, tableCount: 30, needsFirstAdminSetup: true }),
    configureBackendService: async () => ({ ok: true, taskName: 'AWLAD_SELIM_Central_Server' }),
    configureLocalNetworkAndFirewall: async () => ({
      ok: true,
      networkStatus: { primaryLanUrl: 'http://192.168.1.90:3000', lanUrls: [] },
    }),
    verifyLiveConnection: async () => ({
      ok: true,
      needsFirstAdminSetup: true,
      networkStatus: { primaryLanUrl: 'http://192.168.1.90:3000', lanUrls: [] },
    }),
  };

  const failAttempt = await runSmartSetupOrchestration({
    appRoot: process.cwd(),
    installDir: path.join(sandbox, 'InstallDir'),
    programDataRoot: scenario2Root,
    skipWindowsCommands: true,
    dpapiAdapter: testDpapiAdapter,
    handlers: retryHandlers,
  });
  assert.equal(failAttempt.ok, false);
  assert.equal(failAttempt.failedStageId, 'db_create');
  assert.equal(failAttempt.errorCode, 'PG_ADMIN_PASSWORD_REQUIRED');
  // Ensure later stages did NOT execute past failed stage
  assert.equal(failAttempt.state.stages.find((s) => s.id === 'db_migrate').status, 'pending');
  assert.equal(failAttempt.state.stages.find((s) => s.id === 'pg_download').status, 'skipped');
  assert.equal(failAttempt.state.stages.find((s) => s.id === 'pg_install').status, 'skipped');

  const resumeAttempt = await runSmartSetupOrchestration({
    appRoot: process.cwd(),
    installDir: path.join(sandbox, 'InstallDir'),
    programDataRoot: scenario2Root,
    suppliedAdminPassword: 'ExistingPgAdminPass!',
    skipWindowsCommands: true,
    dpapiAdapter: testDpapiAdapter,
    handlers: retryHandlers,
  });
  assert.equal(resumeAttempt.ok, true);
  assert.equal(attemptNumber, 2);
  assert.equal(resumeAttempt.state.stages.find((s) => s.id === 'pg_download').status, 'skipped');
  assert.equal(resumeAttempt.state.stages.find((s) => s.id === 'pg_install').status, 'skipped');
  assert.equal(resumeAttempt.state.stages.find((s) => s.id === 'db_create').status, 'completed');
  console.log('  [PASS] 5. Scenario 2 (Existing PG): skips PG download/install, halts on auth prompt, resumes cleanly on retry');

  // 6. Scenario 3 & 4: Upgrade / Reinstall Data Preservation
  // Seed a product inside memPool, run upgrade manifest check & verify existing DB + data rows survive untouched
  await memPool.query(
    `INSERT INTO customers (id, code, name, current_balance) VALUES ('cust-preserve-1', 'C999', 'عميل الترقية الآمنة', 4250)`
  );
  const preUpgradeManifest = JSON.parse(fs.readFileSync(scenario1Paths.installManifestPath, 'utf8'));
  await new Promise((r) => setTimeout(r, 15));
  await finalizeInstallation({
    installDir: path.join(sandbox, 'InstallDir'),
    appRoot: process.cwd(),
    paths: scenario1Paths,
    port: 3000,
    appVersion: '3.0.1',
    pgInfo: { serviceName: 'postgresql-x64-16', version: '16.16', port: 5432 },
    migrationResult: { tableCount: 30 },
    liveCheckResult: { needsFirstAdminSetup: false, networkStatus: { primaryLanUrl: 'http://192.168.1.42:3000' } },
    skipWindowsCommands: true,
  });
  const postUpgradeManifest = JSON.parse(fs.readFileSync(scenario1Paths.installManifestPath, 'utf8'));
  assert.equal(postUpgradeManifest.installedAt, preUpgradeManifest.installedAt, 'installedAt must be preserved on upgrade');
  assert.equal(postUpgradeManifest.version, '3.0.1');
  const postMigrateCheck = await initializeSchema(memPool);
  assert.equal(postMigrateCheck.success, true);
  const preservedCust = await memPool.query("SELECT current_balance FROM customers WHERE id = 'cust-preserve-1'");
  assert.equal(Number(preservedCust.rows[0].current_balance), 4250, 'Customer data must survive re-run migrations intact');
  console.log('  [PASS] 6. Scenario 3 & 4 (Reinstall / Upgrade): preserved DB records, credentials, and install metadata');

  // 7. Scenario 5 & Packaging Config / NSIS Installer Safety Checks
  const pkgJson = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
  const windowsGuide = fs.readFileSync(path.join(process.cwd(), 'WINDOWS_SETUP_GUIDE.md'), 'utf8');
  const envExample = fs.readFileSync(path.join(process.cwd(), '.env.example'), 'utf8');
  assert.ok(envExample.includes('PGDATABASE=tejarty_store'), '.env.example must document the current TEJARTY database default');
  assert.ok(envExample.includes('PGUSER=tejarty_store_app'), '.env.example must document the least-privilege TEJARTY application role');
  assert.ok(windowsGuide.includes('`tejarty_store`') && windowsGuide.includes('`tejarty_store_app`'), 'Windows setup guide must describe current TEJARTY PostgreSQL defaults');
  assert.ok(windowsGuide.includes('`awlad_selim`') && windowsGuide.includes('ترحيل'), 'Windows setup guide must explain legacy AWLAD database migration safety');
  assert.ok(windowsGuide.includes('`%ProgramData%\\TEJARTY STORE\\`') && windowsGuide.includes('`%APPDATA%\\TEJARTY STORE\\`'), 'Windows setup guide must document current default data roots');
  assert.ok(windowsGuide.includes('AWLAD SELIM') && windowsGuide.includes('للحفاظ على البيانات'), 'Windows setup guide must preserve and explain legacy data-directory compatibility');
  assert.equal(pkgJson.build.nsis.perMachine, true);
  assert.equal(pkgJson.build.nsis.allowElevation, true);
  assert.equal(pkgJson.build.nsis.deleteAppDataOnUninstall, false);
  assert.equal(pkgJson.build.nsis.include, 'build/installer.nsh');
  assert.equal(pkgJson.build.nsis.runAfterFinish, false);

  const nshSrc = fs.readFileSync(path.join(process.cwd(), 'build', 'installer.nsh'), 'utf8');
  assert.ok(nshSrc.includes('!macro preInit'), 'build/installer.nsh must define !macro preInit');
  assert.ok(nshSrc.includes('!macro customInstall'), 'build/installer.nsh must define !macro customInstall');
  assert.ok(nshSrc.includes('!macro customUnInstall'), 'build/installer.nsh must define !macro customUnInstall');
  assert.ok(nshSrc.includes('central DockHosting API'), 'Windows installer must identify this release as a DockHosting cloud client');
  assert.ok(!nshSrc.includes('--smart-setup'), 'Cloud-client installer must not launch the local PostgreSQL Smart Setup wizard');
  assert.ok(nshSrc.includes('TEJARTY_STORE_Central_Server'), 'Installer must explicitly document that legacy local-server tasks are left untouched');
  assert.ok(nshSrc.includes('AWLAD_SELIM_Central_Server'), 'Installer must document the second legacy task as untouched');
  assert.ok(nshSrc.includes('Existing local services are left'), 'Cloud-client installer must preserve unrelated legacy local services');
  assert.ok(nshSrc.includes('does not modify unrelated Windows configuration'), 'Uninstaller must preserve unrelated Windows configuration');
  assert.ok(!/firewall add rule|firewall delete rule|schtasks\s+\/delete|sc\.exe\s+delete/i.test(nshSrc), 'Cloud-client installer must not modify legacy firewall rules, scheduled tasks, or services');
  assert.equal(/\$COMMONAPPDATA\b/i.test(nshSrc), false, 'NSIS MUST NOT use undefined constant $COMMONAPPDATA (warning 6000)');
  assert.equal(/\$PROGRAMDATA\b/i.test(nshSrc), false, 'NSIS MUST NOT use undefined constant $PROGRAMDATA (warning 6000)');
  assert.equal(/\$COMMONPROGRAMDATA\b/i.test(nshSrc), false, 'NSIS 3.04 bundled by electron-builder MUST NOT use unsupported constant $COMMONPROGRAMDATA (warning 6000)');
  const customInstallMatch = nshSrc.match(/!macro\s+customInstall([\s\S]*?)!macroend/);
  assert.ok(customInstallMatch, 'build/installer.nsh must contain !macro customInstall ... !macroend');
  const customInstallBody = customInstallMatch[1];
  assert.ok(customInstallBody.includes('SetShellVarContext all'), 'customInstall must scope shortcuts consistently for all users');
  assert.equal(/\$APPDATA\\TEJARTY STORE/i.test(customInstallBody), false, 'Per-machine installer must not create shared APPDATA data/cache paths');
  assert.ok(customInstallBody.includes('Electron creates its own localized per-user data/cache directories on first launch'), 'Electron must own localized per-user data directory initialization');
  assert.notEqual(pkgJson.build.nsis.warningsAsErrors, false, 'Treat warnings as errors (-WX) must remain enabled');
  // Validate every $ token in non-comment NSIS lines belongs to built-in NSIS 3.04 variables/registers
  const nshCodeOnly = nshSrc
    .split(/\r?\n/)
    .filter((line) => !/^\s*[;#]/.test(line))
    .join('\n');
  const allowedNsisVars = new Set([
    'INSTDIR',
    'APPDATA',
    'LOCALAPPDATA',
    'PROGRAMFILES',
    'PROGRAMFILES64',
    'DESKTOP',
    'SMPROGRAMS',
    'TEMP',
    'SYSDIR',
    'WINDIR',
    '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
    'R0', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9',
  ]);
  for (const m of nshCodeOnly.matchAll(/\$([A-Za-z0-9_]+)/g)) {
    assert.ok(allowedNsisVars.has(m[1]), `Disallowed or unknown NSIS 3.04 variable/constant in build/installer.nsh: $${m[1]}`);
  }
  assert.equal(/(^|[^$])\$_(?:\.|[A-Za-z0-9_]*)/.test(nshSrc), false, 'NSIS MUST NOT contain unescaped $_ variables (makensis warning 6000 treated as error)');
  assert.equal(/RMDir\s+\/r.*(ProgramData|APPDATA|COMMONPROGRAMDATA|PostgreSQL)/i.test(nshSrc), false, 'NSIS MUST NOT recursively delete ProgramData/AppData/PostgreSQL');

  // If electron-builder NSIS cache is present on this host, compile build/installer.nsh with makensis -WX
  const ebCacheBase = path.join(os.homedir(), '.cache', 'electron-builder');
  if (fs.existsSync(ebCacheBase)) {
    const nsisVerDir = fs.readdirSync(ebCacheBase).find((d) => d.startsWith('nsis-3.'));
    const resVerDir = fs.readdirSync(ebCacheBase).find((d) => d.startsWith('nsis-resources-'));
    if (nsisVerDir && resVerDir) {
      const nsisSub = fs.readdirSync(path.join(ebCacheBase, nsisVerDir))[0];
      const resSub = fs.readdirSync(path.join(ebCacheBase, resVerDir))[0];
      if (nsisSub && resSub) {
        const nsisRoot = path.join(ebCacheBase, nsisVerDir, nsisSub);
        const makensisBin = process.platform === 'win32'
          ? path.join(nsisRoot, 'Bin', 'makensis.exe')
          : path.join(nsisRoot, process.platform === 'darwin' ? 'mac' : 'linux', 'makensis');
        const pluginsDir = path.join(ebCacheBase, resVerDir, resSub, 'plugins', 'x86-unicode');
        const tplDir = path.join(process.cwd(), 'node_modules', 'app-builder-lib', 'templates', 'nsis');
        if (fs.existsSync(makensisBin) && fs.existsSync(pluginsDir) && fs.existsSync(tplDir)) {
          const testNsisExe = path.join(sandbox, 'nsis_wx_check.exe');
          const testScript = [
            'Unicode true',
            `!addincludedir "${path.join(tplDir, 'include')}"`,
            `!addincludedir "${path.join(process.cwd(), 'build')}"`,
            `!addplugindir /x86-unicode "${pluginsDir}"`,
            '!include "MUI2.nsh"',
            '!include "LogicLib.nsh"',
            '!include "StdUtils.nsh"',
            `!include "${path.join(process.cwd(), 'build', 'installer.nsh')}"`,
            '!insertmacro MUI_PAGE_INSTFILES',
            '!insertmacro MUI_UNPAGE_INSTFILES',
            '!insertmacro MUI_LANGUAGE "English"',
            '!insertmacro MUI_LANGUAGE "Arabic"',
            `OutFile "${testNsisExe}"`,
            'InstallDir "$PROGRAMFILES64\\AWLAD SELIM"',
            'Name "AWLAD SELIM"',
            'Function .onInit',
            '  !insertmacro preInit',
            '  !insertmacro customInit',
            'FunctionEnd',
            'Section "Install"',
            '  WriteUninstaller "$INSTDIR\\Uninstall AWLAD SELIM.exe"',
            '  !insertmacro customInstall',
            'SectionEnd',
            'Function un.onInit',
            '  SetShellVarContext all',
            'FunctionEnd',
            'Section "Uninstall"',
            '  !insertmacro customUnInstall',
            'SectionEnd',
          ].join('\n');
          const nsisRes = spawnSync(makensisBin, ['-WX', '-INPUTCHARSET', 'UTF8', '-'], {
            input: testScript,
            cwd: tplDir,
            env: { ...process.env, NSISDIR: nsisRoot },
            encoding: 'utf8',
          });
          assert.equal(
            nsisRes.status,
            0,
            `makensis -WX compile check failed:\n${nsisRes.stdout}\n${nsisRes.stderr}`
          );
          assert.ok(fs.existsSync(testNsisExe) && fs.statSync(testNsisExe).size > 0, 'makensis -WX must emit installer exe cleanly');
        }
      }
    }
  }

  const mainSrc = fs.readFileSync(path.join(process.cwd(), 'electron', 'main.cjs'), 'utf8');
  const apiClientSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'services', 'api.ts'), 'utf8');
  const offlineAuthSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'services', 'offlineAuth.ts'), 'utf8');
  const releaseWorkflow = fs.readFileSync(path.join(process.cwd(), '.github', 'workflows', 'tejarty-test.yml'), 'utf8');
  assert.ok(releaseWorkflow.includes('WINDOWS_SIGNING_CERTIFICATE_BASE64'), 'Windows release workflow must load the Authenticode certificate from protected secrets');
  assert.ok(releaseWorkflow.includes('Get-AuthenticodeSignature'), 'Windows release workflow must verify final Authenticode signatures');
  assert.ok(releaseWorkflow.includes('TEJARTY STORE.exe'), 'Windows release workflow must verify the packaged application executable, not only the installer wrapper');
  assert.ok(releaseWorkflow.includes('TimeStamperCertificate'), 'Windows publication must require trusted timestamps so signatures remain valid after certificate expiry');
  assert.ok(releaseWorkflow.includes('different publisher certificates'), 'All Windows release executables must use one consistent publisher identity');
  assert.ok(mainSrc.includes('probeLocalHealth'), 'electron/main.cjs must probe and attach to running background service');
  assert.ok(mainSrc.includes('attachedToService = true'));
  assert.ok(mainSrc.includes('--smart-setup'));

  // Verify live verifyLiveConnection rejects unhealthy/non-postgres server
  const badHealthSrv = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: true, service: 'AWLAD SELIM Enterprise Server', strictMode: true, databaseAvailable: false, mode: 'postgresql-strict-unavailable' }));
  });
  await new Promise((r) => badHealthSrv.listen(0, '127.0.0.1', r));
  try {
    await assert.rejects(
      () => verifyLiveConnection({ port: badHealthSrv.address().port, paths: scenario1Paths }),
      /فشل فحص اتصال PostgreSQL/
    );
  } finally {
    await new Promise((r) => badHealthSrv.close(r));
  }
  console.log('  [PASS] 7. Packaging config, NSIS safety, Electron main probe, and PostgreSQL strict health verification passed');

  // Cloud-client release must select the DockHosting API before inspecting local PostgreSQL state.
  const cloudClientPlan = resolveWindowsPackagedStartupPlan({
    isPackaged: true,
    platform: 'win32',
    existingHealth: { ok: false, status: 0, payload: null },
    hasCredentialsVault: false,
    hasRuntimeEnv: false,
    hasInstallManifest: false,
    remoteServerUrl: 'https://tejarty-store.dockhosting.cloud',
  });
  assert.equal(cloudClientPlan.action, 'remote_client');
  assert.equal(cloudClientPlan.remoteServerUrl, 'https://tejarty-store.dockhosting.cloud');
  const explicitlyLocalPlan = resolveWindowsPackagedStartupPlan({
    isPackaged: true,
    platform: 'win32',
    existingHealth: null,
    hasCredentialsVault: false,
    hasRuntimeEnv: false,
    hasInstallManifest: false,
    remoteServerUrl: '',
  });
  assert.equal(explicitlyLocalPlan.action, 'open_smart_setup', 'An explicitly blank remote URL must preserve the separate local-server setup path');

  // Packaged cloud clients must ignore legacy installer setup arguments and route to DockHosting.
  assert.equal(
    getPackagedWindowsRemoteServerUrl({ isPackaged: true, platform: 'win32', env: {} }),
    'https://tejarty-store.dockhosting.cloud'
  );
  assert.equal(
    getPackagedWindowsRemoteServerUrl({ isPackaged: true, platform: 'win32', env: { TEJARTY_WINDOWS_MODE: 'local_server' } }),
    'https://tejarty-store.dockhosting.cloud',
    'Local mode alone is insufficient to override the cloud client'
  );
  assert.equal(
    getPackagedWindowsRemoteServerUrl({ isPackaged: true, platform: 'win32', env: { TEJARTY_WINDOWS_MODE: 'local_server', TEJARTY_ALLOW_LOCAL_SERVER: 'true' } }),
    '',
    'Local server requires explicit dual opt-in'
  );
  assert.equal(
    getPackagedWindowsRemoteServerUrl({ isPackaged: false, platform: 'win32', env: {} }),
    '',
    'Development mode must retain existing startup behavior'
  );

  // 8. All 6 Windows startup scenarios (Admin/Standard User, Service Up/Down/DB Down, Fresh Install)
  assert.equal(
    resolveWindowsPackagedStartupPlan({
      isPackaged: true,
      platform: 'win32',
      existingHealth: { ok: true, status: 200, payload: { service: 'AWLAD SELIM Enterprise Server', databaseAvailable: true } },
      hasCredentialsVault: true,
      hasRuntimeEnv: true,
      hasInstallManifest: true,
    }).action,
    'attach_to_service',
    'Scenario 1: Admin + running healthy service must attach directly'
  );

  assert.equal(
    resolveWindowsPackagedStartupPlan({
      isPackaged: true,
      platform: 'win32',
      existingHealth: { ok: true, status: 200, payload: { service: 'AWLAD SELIM Enterprise Server', databaseAvailable: true } },
      hasCredentialsVault: false, // Hidden from Standard Windows User by SYSTEM/Admin ACLs
      hasRuntimeEnv: true,
      hasInstallManifest: true,
    }).action,
    'attach_to_service',
    'Scenario 2: Standard User + running healthy service + unreadable DPAPI vault must attach without opening Smart Setup'
  );

  assert.equal(
    resolveWindowsPackagedStartupPlan({
      isPackaged: true,
      platform: 'win32',
      existingHealth: { ok: false, status: 503, payload: { service: 'AWLAD SELIM Enterprise Server', databaseAvailable: false } },
      hasCredentialsVault: false,
      hasRuntimeEnv: true,
      hasInstallManifest: true,
    }).action,
    'service_db_unavailable',
    'Scenario 3: Running service with DB unavailable must surface DB-unavailable error without attaching or wiping setup'
  );

  assert.equal(
    resolveWindowsPackagedStartupPlan({
      isPackaged: true,
      platform: 'win32',
      existingHealth: { ok: false, status: 0, payload: null },
      hasCredentialsVault: true,
      hasRuntimeEnv: true,
      hasInstallManifest: true,
    }).action,
    'start_embedded_server',
    'Scenario 4: Admin + stopped service + readable vault must start embedded server cleanly'
  );

  assert.equal(
    resolveWindowsPackagedStartupPlan({
      isPackaged: true,
      platform: 'win32',
      existingHealth: { ok: false, status: 0, payload: null },
      hasCredentialsVault: false,
      hasRuntimeEnv: true,
      hasInstallManifest: true,
    }).action,
    'service_stopped_needs_admin',
    'Scenario 5: Standard User + stopped service + existing install manifest must warn about stopped service instead of reopening Smart Setup'
  );

  assert.equal(
    resolveWindowsPackagedStartupPlan({
      isPackaged: true,
      platform: 'win32',
      existingHealth: { ok: false, status: 0, payload: null },
      hasCredentialsVault: false,
      hasRuntimeEnv: true,
      hasInstallManifest: false,
    }).action,
    'service_stopped_needs_admin',
    'Scenario 5b: Standard User + stopped service + runtime.env (even without manifest) must NOT reopen Smart Setup'
  );

  assert.equal(
    resolveWindowsPackagedStartupPlan({
      isPackaged: true,
      platform: 'win32',
      existingHealth: { ok: false, status: 0, payload: null },
      hasCredentialsVault: false,
      hasRuntimeEnv: false,
      hasInstallManifest: false,
      hasExplicitPgConfig: false,
    }).action,
    'open_smart_setup',
    'Scenario 6: Truly unprovisioned machine must open Smart Setup Wizard'
  );

  // Also ensure main.cjs executes probeLocalHealth BEFORE calling isVaultReadable / resolveWindowsPackagedStartupPlan / openSmartSetupWindow
  assert.ok(
    mainSrc.indexOf('probeLocalHealth(') < mainSrc.indexOf('openSmartSetupWindow('),
    'electron/main.cjs must probe live service health BEFORE deciding to open Smart Setup'
  );
  const probeIdx = mainSrc.indexOf('await probeLocalHealth(');
  const vaultCheckIdx = mainSrc.indexOf('isVaultReadable(');
  assert.ok(
    probeIdx > 0 && vaultCheckIdx > probeIdx,
    'electron/main.cjs must probeLocalHealth BEFORE calling isVaultReadable'
  );
  console.log('  [PASS] 8. Standard/Admin Windows startup decision tree verified across all 6 service & provisioning scenarios');

  // 9. Unified PGHOST/PGPORT/PGUSER/PGDATABASE preservation (uppercase/lowercase exact match)
  assert.equal(normalizePgIdentifier('Awlad_Selim'), 'Awlad_Selim');
  assert.equal(normalizePgIdentifier('AWLAD_SELIM_APP'), 'AWLAD_SELIM_APP');
  assert.equal(normalizePgIdentifier('bad-name; DROP TABLE users;'), 'tejarty_store');
  const unifiedCustom = resolveUnifiedPgConfig({
    env: { PGHOST: '127.0.0.1', PGPORT: '5433', DB_NAME: 'Awlad_Branch_1', DB_USER: 'AWLAD_Worker_1' },
  });
  assert.equal(unifiedCustom.pgHost, '127.0.0.1');
  assert.equal(unifiedCustom.pgPort, 5433);
  assert.equal(unifiedCustom.pgDatabase, 'Awlad_Branch_1');
  assert.equal(unifiedCustom.pgUser, 'AWLAD_Worker_1');

  const prevPgEnv = {
    PGHOST: process.env.PGHOST,
    PGPORT: process.env.PGPORT,
    PGUSER: process.env.PGUSER,
    PGDATABASE: process.env.PGDATABASE,
    DATABASE_URL: process.env.DATABASE_URL,
  };
  try {
    delete process.env.DATABASE_URL;
    process.env.PGHOST = '127.0.0.1';
    process.env.PGPORT = '5433';
    process.env.PGUSER = 'AWLAD_SELIM_APP';
    process.env.PGDATABASE = 'Awlad_Selim';
    const runtimePgCfg = getPostgresConfig();
    assert.equal(runtimePgCfg.database, 'Awlad_Selim');
    assert.equal(runtimePgCfg.user, 'AWLAD_SELIM_APP');
    assert.equal(runtimePgCfg.port, 5433);
  } finally {
    for (const [k, v] of Object.entries(prevPgEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  const unifiedManifestRes = await finalizeInstallation({
    installDir: path.join(sandbox, 'InstallDir'),
    appRoot: process.cwd(),
    paths: resolveProgramDataPaths({ programDataRoot: path.join(sandbox, 'UnifiedPD') }),
    port: 3000,
    appVersion: '3.0.0',
    pgInfo: { serviceName: 'postgresql-x64-16', version: '16.16', port: 5433, database: 'Awlad_Branch_1', appUser: 'AWLAD_Worker_1' },
    migrationResult: { tableCount: 40 },
    liveCheckResult: { needsFirstAdminSetup: true, networkStatus: { primaryLanUrl: 'http://192.168.1.42:3000' } },
    skipWindowsCommands: true,
  });
  assert.equal(unifiedManifestRes.manifest.postgres.database, 'Awlad_Branch_1');
  assert.equal(unifiedManifestRes.manifest.postgres.appUser, 'AWLAD_Worker_1');
  assert.equal(unifiedManifestRes.manifest.postgres.port, 5433);
  console.log('  [PASS] 9. Unified PGHOST/PGPORT/PGUSER/PGDATABASE config & exact case preservation verified across vault, manifest & server');

  // 10. Multi-version PostgreSQL detection & old-version compatibility guard (never misparse x64 as version 64)
  const multiVerPick = selectBestPostgreSqlInstance(
    [
      { Name: 'postgresql-x64-11', State: 'Stopped', PathName: '"C:\\Program Files\\PostgreSQL\\11\\bin\\pg_ctl.exe"' },
      { Name: 'postgresql-x64-16', State: 'Running', PathName: '"C:\\Program Files\\PostgreSQL\\16\\bin\\pg_ctl.exe"' },
    ],
    [
      { ServiceId: 'postgresql-x64-11', Version: '11.22', BaseDir: 'C:\\Program Files\\PostgreSQL\\11' },
      { ServiceId: 'postgresql-x64-16', Version: '16.16', BaseDir: 'C:\\Program Files\\PostgreSQL\\16' },
    ]
  );
  assert.equal(multiVerPick.found, true);
  assert.equal(multiVerPick.compatible, true);
  assert.equal(multiVerPick.majorVersion, 16);
  assert.equal(multiVerPick.service.Name, 'postgresql-x64-16');

  const legacyOnlyPick = selectBestPostgreSqlInstance(
    [{ Name: 'postgresql-x64-11', State: 'Stopped', PathName: '"C:\\Program Files\\PostgreSQL\\11\\bin\\pg_ctl.exe"' }],
    []
  );
  assert.equal(legacyOnlyPick.found, true);
  assert.equal(legacyOnlyPick.majorVersion, 11, 'postgresql-x64-11 must parse majorVersion=11, never 64');
  assert.equal(legacyOnlyPick.compatible, false, 'PostgreSQL 11 must be flagged incompatible without overwriting or downgrading');
  console.log('  [PASS] 10. Multi-version PostgreSQL selection prefers running PG >= 12 & rejects incompatible legacy PG safely');

  // 11. Scenario 5: Download failure / SHA-256 mismatch preserves existing setup & cleans partial temp files for safe retry
  const scenario5Root = path.join(sandbox, 'Scenario5_PD');
  const scenario5Paths = resolveProgramDataPaths({ programDataRoot: scenario5Root });
  saveProtectedDatabaseConfig({
    paths: scenario5Paths,
    pgHost: '127.0.0.1',
    pgPort: 5432,
    pgDatabase: 'awlad_selim',
    pgUser: 'awlad_selim_app',
    pgPassword: 'ExistingPass_Scenario5_2026',
    jwtSecret: 'ExistingJwt_Scenario5_2026_123456',
    ...testDpapiAdapter,
  });
  const corruptInstallerPath = path.join(scenario5Paths.cacheDir, 'postgresql-16.16-2-windows-x64.exe');
  fs.mkdirSync(scenario5Paths.cacheDir, { recursive: true });
  fs.writeFileSync(corruptInstallerPath, Buffer.from('CORRUPT-NOT-PE-AND-BAD-SHA'));
  const badVerifyRes = await verifyDownloadedPgInstaller(
    corruptInstallerPath,
    'dd526f2d32c9acc1cb54dee8d7265e7b8e12519934731201df13eb0c2c58e128',
    { minBytes: 1024 }
  );
  assert.equal(badVerifyRes.ok, false);

  const failNetResult = await runSmartSetupOrchestration({
    appRoot: process.cwd(),
    installDir: path.join(sandbox, 'InstallDir'),
    programDataRoot: scenario5Root,
    skipWindowsCommands: true,
    dpapiAdapter: testDpapiAdapter,
    handlers: {
      checkSystemRequirements: async () => ({ ok: true, isAdmin: true, freeMb: 12000, hasPrevInstall: true }),
      detectPostgreSQL: async () => ({ installed: false }),
      downloadPostgreSQLIfNeeded: async () => {
        throw new Error('فشل تحميل PostgreSQL من المصدر الرسمي: انقطاع الاتصال بالإنترنت');
      },
    },
  });
  assert.equal(failNetResult.ok, false);
  assert.equal(failNetResult.failedStageId, 'pg_download');
  assert.ok(fs.existsSync(scenario5Paths.credentialsVaultPath), 'Network failure must preserve existing DPAPI vault');
  assert.ok(fs.existsSync(scenario5Paths.runtimeEnvPath), 'Network failure must preserve existing runtime.env');
  console.log('  [PASS] 11. Scenario 5 (Internet/SHA-256 failure): cleanly aborts stage, rejects corrupt binary & preserves existing vault/env');

  // 12. Scenario 6 & cloud-client installer contract: packaged Windows installs must
  // launch the remote DockHosting client directly and must never invoke legacy local
  // PostgreSQL provisioning through NSIS command-line flags.
  assert.ok(nshSrc.includes('cloud-client installer does not execute shell commands'), 'build/installer.nsh must retain the cloud-client no-shell-execution contract');
  assert.ok(!nshSrc.includes('--smart-setup') && !nshSrc.includes('--installer'), 'build/installer.nsh must not invoke legacy local smart-setup flags');
  const remoteClientGuardIndex = mainSrc.indexOf('if (packagedRemoteUrl) {');
  const legacySetupArgsIndex = mainSrc.indexOf("const isSmartSetupMode = argv.includes('--smart-setup');");
  assert.ok(remoteClientGuardIndex >= 0 && legacySetupArgsIndex > remoteClientGuardIndex, 'electron/main.cjs must route packaged cloud clients before evaluating legacy local setup arguments');
  assert.ok(mainSrc.includes('isInstallerInvocation'), 'electron/main.cjs must retain legacy installer handoff support outside packaged cloud-client mode');
  assert.ok(mainSrc.includes('releaseSingleInstanceLock'), 'electron/main.cjs must release single-instance lock before detached legacy installer handoff');

  const scenario6Root = path.join(sandbox, 'Scenario6_Reboot_PD');
  const scenario6Paths = resolveProgramDataPaths({ programDataRoot: scenario6Root });
  saveProtectedDatabaseConfig({
    paths: scenario6Paths,
    pgHost: '127.0.0.1',
    pgPort: 5432,
    pgDatabase: 'awlad_selim',
    pgUser: 'awlad_selim_app',
    pgPassword: 'RebootPass_Scenario6_2026',
    jwtSecret: 'RebootJwtSecret_Scenario6_2026_123456',
    internalBootstrapToken: 'reboot_internal_bootstrap_token_32_chars_min_2026',
    ...testDpapiAdapter,
  });

  const rebootChildScript = `
    import assert from 'node:assert/strict';
    import { createRequire } from 'node:module';
    import { newDb } from 'pg-mem';
    const require = createRequire(import.meta.url);
    const { applyProtectedRuntimeToEnv, resolveProgramDataPaths } = require('./electron/smartSetup/dpapiVault.cjs');
    const paths = resolveProgramDataPaths({ programDataRoot: ${JSON.stringify(scenario6Root)} });
    applyProtectedRuntimeToEnv({
      paths,
      env: process.env,
      dpapiUnprotect: (buf) => {
        const crypto = require('node:crypto');
        const key = crypto.createHash('sha256').update('test-dpapi-machine-key-v1').digest();
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
        decipher.setAuthTag(buf.subarray(12, 28));
        return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]);
      },
    });
    process.env.AWLAD_ELECTRON = 'true';
    process.env.AWLAD_IS_PACKAGED = 'true';
    process.env.NODE_ENV = 'production';
    process.env.AWLAD_REQUIRE_POSTGRES = 'true';
    const mem = newDb({ autoCreateForeignKeyIndices: true });
    const MemPool = mem.adapters.createPg().Pool;
    const { setInjectedPool } = await import('./server/db/postgres.js');
    setInjectedPool(new MemPool());
    const { startStandaloneServer } = await import('./server/index.js');
    const srv = await startStandaloneServer({ port: 0, host: '0.0.0.0', envFiles: [paths.runtimeEnvPath] });
    const healthRes = await fetch(srv.localUrl + '/api/health');
    const healthJson = await healthRes.json();
    assert.equal(healthRes.status, 200);
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.strictMode, true);
    assert.equal(healthJson.databaseAvailable, true);
    assert.equal(healthJson.mode, 'postgresql-enterprise');
    const bootRes = await fetch(srv.localUrl + '/api/auth/bootstrap-admin', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Electron-Bootstrap-Token': process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN,
      },
      body: JSON.stringify({ companyName: 'أولاد سليم', fullName: 'مدير النظام', username: 'setup_admin_1', password: 'AdminStrong#2026' }),
    });
    assert.equal(bootRes.status, 201);
    const loginRes = await fetch(srv.localUrl + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'setup_admin_1', password: 'AdminStrong#2026' }),
    });
    const loginJson = await loginRes.json();
    assert.equal(loginRes.status, 200);
    assert.equal(loginJson.ok, true);
    assert.ok(loginJson.accessToken);
    await srv.close();
    console.log('SCENARIO_6_REBOOT_LIVE_OK');
  `;
  const rebootRun = spawnSync(process.execPath, ['--input-type=module', '-e', rebootChildScript], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  assert.equal(rebootRun.status, 0, `Scenario 6 reboot live child failed:\n${rebootRun.stderr}\n${rebootRun.stdout}`);
  assert.ok(rebootRun.stdout.includes('SCENARIO_6_REBOOT_LIVE_OK'));
  console.log('  [PASS] 12. Scenario 6 (Reboot simulation): DPAPI unlock + strict PostgreSQL server + /api/health + admin bootstrap + login verified');

  // 13. Provisioner sync_operation_logs verification, schema_migrations ledger & icon generator script
  const provSrc = fs.readFileSync(path.join(process.cwd(), 'electron', 'smartSetup', 'postgresProvisioner.cjs'), 'utf8');
  assert.equal(/['"]sync_operations['"]/.test(provSrc), false, 'postgresProvisioner.cjs MUST NOT look for nonexistent sync_operations table');
  assert.ok(provSrc.includes('sync_operation_logs'), 'postgresProvisioner.cjs must verify sync_operation_logs');
  assert.ok(fs.existsSync(path.join(process.cwd(), 'scripts', 'generate-win-icon.mjs')), 'scripts/generate-win-icon.mjs must exist for Windows CI builds');

  const ledgerMem = newDb({ autoCreateForeignKeyIndices: true });
  const ledgerPool = new (ledgerMem.adapters.createPg().Pool)();
  const ledgerInit = await initializeSchema(ledgerPool);
  assert.equal(ledgerInit.success, true, ledgerInit.error);
  const migRowsRes = await ledgerPool.query('SELECT migration_name, status FROM schema_migrations');
  assert.ok(migRowsRes.rows.length >= 10, 'schema_migrations must record all discrete migration steps');
  assert.equal(migRowsRes.rows.every((r) => r.status === 'applied'), true, 'All schema_migrations steps must be marked applied');
  const tblCheckRes = await ledgerPool.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()`
  );
  const ledgerTableSet = new Set(tblCheckRes.rows.map((r) => r.table_name));
  for (const reqTbl of CORE_REQUIRED_TABLES) {
    assert.ok(ledgerTableSet.has(reqTbl), `Missing required table after initializeSchema: ${reqTbl}`);
  }
  console.log('  [PASS] 13. schema_migrations ledger, sync_operation_logs verification, and icon generator script checks passed');

  // 14. Partial pre-existing DB recovery (idempotency_keys exists while sync_operation_logs / sync_dispatch_batches / order_advance_payments were never created)
  const fullSchemaSql = fs.readFileSync(path.join(process.cwd(), 'server', 'db', 'schema.sql'), 'utf8');
  const cutMarker = '-- 41. الدفعات المقدمة لطلبات العملاء';
  const cutIdx = fullSchemaSql.indexOf(cutMarker);
  assert.ok(cutIdx > 0, 'schema.sql must contain section 41 marker');
  const partialSql = fullSchemaSql.slice(0, cutIdx);
  const partialMem = newDb({ autoCreateForeignKeyIndices: true });
  const partialPool = new (partialMem.adapters.createPg().Pool)();
  await partialPool.query(partialSql);
  const preCheck = await partialPool.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()`
  );
  const preSet = new Set(preCheck.rows.map((r) => r.table_name));
  assert.equal(preSet.has('idempotency_keys'), true, 'Partial schema must already contain idempotency_keys');
  assert.equal(preSet.has('sync_operation_logs'), false, 'Partial schema must initially lack sync_operation_logs');
  await partialPool.query(
    `INSERT INTO customers (id, code, name, phone, current_balance) VALUES ('cust-partial-recover', 'C-PART-1', 'عميل تعافي جزئي', '01099887766', 8900)`
  );
  const partialRecoverInit = await initializeSchema(partialPool);
  assert.equal(partialRecoverInit.success, true, `Partial DB recovery failed: ${partialRecoverInit.error}`);
  const recoveredTablesRes = await partialPool.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()`
  );
  const recoveredTableSet = new Set(recoveredTablesRes.rows.map((r) => r.table_name));
  assert.equal(recoveredTableSet.has('sync_operation_logs'), true, 'Partial recovery must recreate missing sync_operation_logs');
  assert.equal(recoveredTableSet.has('sync_dispatch_batches'), true, 'Partial recovery must recreate missing sync_dispatch_batches');
  assert.equal(recoveredTableSet.has('order_advance_payments'), true, 'Partial recovery must recreate missing order_advance_payments');
  const survivingCustRes = await partialPool.query("SELECT current_balance FROM customers WHERE id = 'cust-partial-recover'");
  assert.equal(Number(survivingCustRes.rows[0]?.current_balance || 0), 8900, 'Partial DB recovery must preserve existing customer rows');
  console.log('  [PASS] 14. Partial pre-existing DB recovery recreated missing tables while preserving existing customer data');

  // 15. Simulated migration failure at specific step surfaces step name cleanly, locks later stages, and recovers safely on retry
  const retryMem = newDb({ autoCreateForeignKeyIndices: true });
  const retryPool = new (retryMem.adapters.createPg().Pool)();
  const failStepRes = await initializeSchema(retryPool, {
    beforeStep: async (stepName) => {
      if (stepName === '08_v13_sync_dispatch_batches') {
        throw new Error('simulated v13 schema failure');
      }
    },
  });
  assert.equal(failStepRes.success, false);
  assert.equal(failStepRes.failedMigrationStep, '08_v13_sync_dispatch_batches');
  assert.ok(String(failStepRes.error || '').includes('simulated v13 schema failure'));

  const failedLedgerRow = await retryPool.query(
    `SELECT status, error_message FROM schema_migrations WHERE migration_name = '08_v13_sync_dispatch_batches'`
  );
  assert.equal(failedLedgerRow.rows[0]?.status, 'failed');
  assert.ok(String(failedLedgerRow.rows[0]?.error_message || '').includes('simulated v13 schema failure'));

  const migFailOrchRes = await runSmartSetupOrchestration({
    appRoot: process.cwd(),
    installDir: path.join(sandbox, 'InstallDir'),
    programDataRoot: path.join(sandbox, 'ScenarioFailMig_PD'),
    skipWindowsCommands: true,
    dpapiAdapter: testDpapiAdapter,
    handlers: {
      checkSystemRequirements: async () => ({ ok: true, isAdmin: true, freeMb: 12000, hasPrevInstall: false }),
      detectPostgreSQL: async () => ({ installed: true, version: '18.6', port: 5432 }),
      downloadPostgreSQLIfNeeded: async () => ({ skipped: true }),
      installPostgreSQLSilently: async () => ({ skipped: true, serviceName: 'postgresql-x64-18', port: 5432 }),
      provisionDatabaseAndRole: async () => ({ ok: true, preservedExisting: true, pgDatabase: 'awlad_selim', pgUser: 'awlad_selim_app' }),
      runDatabaseMigrations: async () => {
        const err = new Error(`فشل عند [${failStepRes.failedMigrationStep}]: ${failStepRes.error}`);
        err.code = 'DB_MIGRATION_FAILED';
        err.migrationStep = failStepRes.failedMigrationStep;
        throw err;
      },
    },
  });
  assert.equal(migFailOrchRes.ok, false);
  assert.equal(migFailOrchRes.failedStageId, 'db_migrate');
  assert.equal(migFailOrchRes.failedMigrationStep, '08_v13_sync_dispatch_batches');
  assert.equal(migFailOrchRes.state.failedMigrationStep, '08_v13_sync_dispatch_batches');
  for (const blockedStageId of ['server_setup', 'network_setup', 'connection_test', 'finish']) {
    const st = migFailOrchRes.state.stages.find((s) => s.id === blockedStageId);
    assert.equal(st?.status, 'pending', `Stage ${blockedStageId} must stay pending when db_migrate fails`);
  }

  // Retry cleanly after failure
  await retryPool.query(`INSERT INTO customers (id, code, name, phone, current_balance) VALUES ('cust-retry-1', 'C-RET-1', 'عميل قبل إعادة المحاولة', '01011223344', 1500)`);
  const cleanRetryRes = await initializeSchema(retryPool);
  assert.equal(cleanRetryRes.success, true, `Retry after failed migration step failed: ${cleanRetryRes.error}`);
  const unresolvedSteps = await retryPool.query(`SELECT migration_name, status FROM schema_migrations WHERE status <> 'applied'`);
  assert.equal(unresolvedSteps.rows.length, 0, 'All schema_migrations steps must become applied after successful retry');
  const retryCustCheck = await retryPool.query(`SELECT current_balance FROM customers WHERE id = 'cust-retry-1'`);
  assert.equal(Number(retryCustCheck.rows[0]?.current_balance || 0), 1500, 'Retry must preserve existing customer rows');
  console.log('  [PASS] 15. Failed migration step tracking, orchestrator stage lock & clean non-destructive retry verified');

  // 16. Exact pre-v24 upgrade reproduction (missing products.brand_id) + data preservation + FK/columns + CRUD
  const preV24Raw = fs.readFileSync(path.join(process.cwd(), 'server', 'db', 'schema.sql'), 'utf8');
  const v24CutIdx = preV24Raw.indexOf('-- 58. الشركات والعلامات التجارية');
  assert.ok(v24CutIdx > 0, 'schema.sql must contain section 58 marker');
  const preV24SeedSql = preV24Raw
    .slice(0, v24CutIdx)
    .replace(/,\s*brand_id VARCHAR\(64\)/g, '')
    .replace(/,\s*reorder_level NUMERIC\(12, 2\) NOT NULL DEFAULT 0\.00/g, '')
    .replace(/,\s*target_brand_ids JSONB NOT NULL DEFAULT '\[\]'::jsonb/g, '')
    .replace(/ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id[^\n]*\n/g, '')
    .replace(/ALTER TABLE products ADD COLUMN IF NOT EXISTS reorder_level[^\n]*\n/g, '')
    .replace(/ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_brand_ids[^\n]*\n/g, '')
    .replace(/DO \$\$[\s\S]*?\$\$;/g, '');

  const upgMem = newDb({ autoCreateForeignKeyIndices: true });
  const upgPool = new (upgMem.adapters.createPg().Pool)();
  await upgPool.query(preV24SeedSql);
  await upgPool.query(`INSERT INTO customers (id, code, name, current_balance) VALUES ('CUST-V24-PRE', 'C24', 'عميل قبل الترقية', 3750.50)`);
  await upgPool.query(`INSERT INTO warehouses (id, code, name) VALUES ('WH-V24-PRE', 'W24', 'مخزن الترقية')`);
  await upgPool.query(`INSERT INTO cashboxes (id, name, current_balance) VALUES ('CB-V24-PRE', 'خزينة الترقية', 9000.00)`);
  await upgPool.query(`INSERT INTO products (id, code, name, category, base_unit, selling_price) VALUES ('PRD-V24-PRE', 'P24', 'منتج قبل v24', 'مقرمشات', 'كرتونة', 85.00)`);
  await upgPool.query(`INSERT INTO invoices (id, invoice_number, type, date, warehouse_id, warehouse_name, customer_id, payment_type, cashbox_id, subtotal, grand_total, created_by) VALUES ('INV-V24-PRE', 'S-240', 'sales', '2026-01-20', 'WH-V24-PRE', 'مخزن الترقية', 'CUST-V24-PRE', 'cash', 'CB-V24-PRE', 850, 850, 'admin')`);

  const preBrandCol = await upgPool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'products' AND column_name = 'brand_id'`);
  assert.equal(preBrandCol.rows.length, 0, 'Pre-v24 fixture must start WITHOUT products.brand_id');

  const upgInit = await initializeSchema(upgPool);
  assert.equal(upgInit.success, true, `Pre-v24 upgrade must succeed cleanly: ${upgInit.error}`);
  const upgRerun = await initializeSchema(upgPool);
  assert.equal(upgRerun.success, true, `Idempotent post-upgrade re-run failed: ${upgRerun.error}`);

  const upgColsRes = await upgPool.query(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema()`);
  const upgColsMap = new Map();
  for (const r of upgColsRes.rows) {
    if (!upgColsMap.has(r.table_name)) upgColsMap.set(r.table_name, new Set());
    upgColsMap.get(r.table_name).add(r.column_name);
  }
  for (const [tbl, reqCols] of Object.entries(CORE_REQUIRED_COLUMNS)) {
    const present = upgColsMap.get(tbl) || new Set();
    for (const col of reqCols) {
      assert.ok(present.has(col), `Missing upgraded column ${tbl}.${col}`);
    }
  }
  assert.equal(Number((await upgPool.query(`SELECT current_balance FROM customers WHERE id = 'CUST-V24-PRE'`)).rows[0].current_balance), 3750.5);
  assert.equal(Number((await upgPool.query(`SELECT grand_total FROM invoices WHERE id = 'INV-V24-PRE'`)).rows[0].grand_total), 850);

  // CRUD across Suppliers, Sections, Brands, Section-Brand links, and Products with FK enforcement
  await upgPool.query(`INSERT INTO suppliers (id, code, name, phone) VALUES ('SUP-T1', 'S-1', 'شركة التوريد الذهبية', '01000011223')`);
  await upgPool.query(`INSERT INTO marketing_collections (id, name, slug, is_active) VALUES ('COL-T1', 'قسم المقرمشات', 'snacks', TRUE)`);
  await upgPool.query(`INSERT INTO marketing_brands (id, name, normalized_name, is_active) VALUES ('BRD-T1', 'شيبسي', 'شيبسي', TRUE)`);
  await upgPool.query(`INSERT INTO marketing_section_brands (id, collection_id, brand_id, sort_order, is_active) VALUES ('MSB-T1', 'COL-T1', 'BRD-T1', 1, TRUE)`);
  await upgPool.query(`INSERT INTO products (id, code, name, category, base_unit, selling_price, brand_id, brand) VALUES ('PRD-T1', 'T1-1', 'شيبسي ملح وخل', 'مقرمشات', 'كرتونة', 95.00, 'BRD-T1', 'شيبسي')`);
  await assert.rejects(
    () => upgPool.query(`INSERT INTO products (id, code, name, category, base_unit, brand_id) VALUES ('PRD-ORPHAN', 'ORPH-1', 'منتج يتيم', 'عام', 'قطعة', 'BRD-MISSING')`),
    /fk_products_brand_id|foreign key/i
  );
  const joinedCrud = await upgPool.query(`
    SELECT p.name AS product_name, b.name AS brand_name, c.name AS section_name
    FROM products p
    JOIN marketing_brands b ON b.id = p.brand_id
    JOIN marketing_section_brands sb ON sb.brand_id = b.id
    JOIN marketing_collections c ON c.id = sb.collection_id
    WHERE p.id = 'PRD-T1'
  `);
  assert.equal(joinedCrud.rows[0]?.brand_name, 'شيبسي');
  assert.equal(joinedCrud.rows[0]?.section_name, 'قسم المقرمشات');
  console.log('  [PASS] 16. Pre-v24 upgrade (missing brand_id), column completeness, data preservation, FK, and CRUD verified');

  // 17. PostgreSQL 18 selection, SQL startup readiness wait, structured error diagnostics, and setupUi LTR isolation
  const pg18Pick = selectBestPostgreSqlInstance(
    [{ Name: 'postgresql-x64-18', State: 'Running', PathName: '"C:\\Program Files\\PostgreSQL\\18\\bin\\pg_ctl.exe"' }],
    [{ ServiceId: 'postgresql-x64-18', Version: '18.1', BaseDir: 'C:\\Program Files\\PostgreSQL\\18' }]
  );
  assert.equal(pg18Pick.found, true);
  assert.equal(pg18Pick.compatible, true);
  assert.equal(pg18Pick.majorVersion, 18);

  const readinessMem = newDb({ autoCreateForeignKeyIndices: true });
  const readinessPool = new (readinessMem.adapters.createPg().Pool)();
  let probeAttempts = 0;
  const origQuery = readinessPool.query.bind(readinessPool);
  readinessPool.query = async (sqlText, params) => {
    if (probeAttempts === 0 && typeof sqlText === 'string' && sqlText.includes('current_database()')) {
      probeAttempts += 1;
      const err = new Error('the database system is starting up');
      err.code = '57P03';
      throw err;
    }
    return origQuery(sqlText, params);
  };
  const readyMigRes = await runDatabaseMigrations({
    paths: resolveProgramDataPaths({ programDataRoot: path.join(sandbox, 'PG18_Ready_PD') }),
    appRoot: process.cwd(),
    pool: readinessPool,
    readyTimeoutMs: 6000,
    backupRunner: async () => ({ ok: true, skipped: true }),
  });
  assert.equal(readyMigRes.ok, true);
  assert.equal(probeAttempts, 1, 'runDatabaseMigrations must wait through transient 57P03 startup state');

  // Verify structured table & column diagnostics bubble through orchestrator and setupUi uses <bdi> dir="ltr"
  const diagMem = newDb({ autoCreateForeignKeyIndices: true });
  const diagPool = new (diagMem.adapters.createPg().Pool)();
  const origDiagQuery = diagPool.query.bind(diagPool);
  diagPool.query = async (sqlText, params) => {
    if (typeof sqlText === 'string' && sqlText.includes('CREATE INDEX IF NOT EXISTS idx_products_brand ON products(brand_id)')) {
      const idx = sqlText.indexOf('CREATE INDEX IF NOT EXISTS idx_products_brand ON products(brand_id)');
      const err = new Error('column "brand_id" does not exist');
      err.code = '42703';
      err.position = String(idx + 1);
      throw err;
    }
    return origDiagQuery(sqlText, params);
  };
  await assert.rejects(
    () =>
      runDatabaseMigrations({
        paths: resolveProgramDataPaths({ programDataRoot: path.join(sandbox, 'Diag_Fail_PD') }),
        appRoot: process.cwd(),
        pool: diagPool,
        backupRunner: async () => ({ ok: true, skipped: true }),
      }),
    (err) => err?.failedColumn === 'brand_id' && err?.migrationStep === '01_base_schema_sql' && err?.failedTable === 'products'
  );

  // Also verify diagnostics when real PostgreSQL omits err.position on DDL errors
  const diagNoPosMem = newDb({ autoCreateForeignKeyIndices: true });
  const diagNoPosPool = new (diagNoPosMem.adapters.createPg().Pool)();
  const origDiagNoPosQuery = diagNoPosPool.query.bind(diagNoPosPool);
  diagNoPosPool.query = async (sqlText, params) => {
    if (typeof sqlText === 'string' && sqlText.includes('CREATE INDEX IF NOT EXISTS idx_products_brand ON products(brand_id)')) {
      const err = new Error('column "brand_id" does not exist');
      err.code = '42703';
      throw err;
    }
    return origDiagNoPosQuery(sqlText, params);
  };
  await assert.rejects(
    () =>
      runDatabaseMigrations({
        paths: resolveProgramDataPaths({ programDataRoot: path.join(sandbox, 'Diag_NoPos_Fail_PD') }),
        appRoot: process.cwd(),
        pool: diagNoPosPool,
        backupRunner: async () => ({ ok: true, skipped: true }),
      }),
    (err) =>
      err?.failedColumn === 'brand_id' &&
      err?.migrationStep === '01_base_schema_sql' &&
      err?.failedTable === 'products'
  );

  const setupUiHtml = fs.readFileSync(path.join(process.cwd(), 'electron', 'smartSetup', 'setupUi.html'), 'utf8');
  assert.ok(setupUiHtml.includes("stepBdi.dir = 'ltr'"), 'setupUi.html must isolate migration step IDs in LTR <bdi>');
  assert.ok(setupUiHtml.includes('state.failedTable') && setupUiHtml.includes('state.failedColumn'), 'setupUi.html must render table & column diagnostics');
  console.log('  [PASS] 17. PG 18 readiness wait, structured table/column error attribution, and LTR UI isolation verified');

  // 18. Regression checks for Windows PostgreSQL path/port/PowerShell discovery & startup recovery wiring
  const noisyPsOutput = `\uFEFFWARNING: PowerShell profile warning\n{"services":[{"Name":"postgresql-x64-18","State":"Running"}],"installs":[]}`;
  const parsedPsJson = extractJsonFromPowerShellOutput(noisyPsOutput);
  assert.equal(parsedPsJson?.services?.[0]?.Name, 'postgresql-x64-18', 'extractJsonFromPowerShellOutput must strip BOM and preamble text');

  assert.equal(
    extractBaseDirFromPathName('"C:\\Program Files\\PostgreSQL\\18\\bin\\postgres.exe" -D "D:\\PGData 18"'),
    'C:\\Program Files\\PostgreSQL\\18',
    'extractBaseDirFromPathName must recognize postgres.exe as well as pg_ctl.exe'
  );
  assert.equal(
    extractDataDirFromPathName('"D:\\PG\\16\\bin\\pg_ctl.exe" runservice -N pg16 -D D:\\PGDATA16 -p 5434'),
    'D:\\PGDATA16',
    'extractDataDirFromPathName must parse unquoted -D paths'
  );
  assert.equal(
    extractPortFromPathName('"C:\\Program Files\\PostgreSQL\\16\\bin\\pg_ctl.exe" -D C:\\pgdata -p 5435'),
    5435
  );

  const mockPgDataDir = path.join(sandbox, 'MockPgConfData');
  fs.mkdirSync(mockPgDataDir, { recursive: true });
  fs.writeFileSync(path.join(mockPgDataDir, 'postgresql.conf'), "listen_addresses = 'localhost'\nport = 5432\n", 'utf8');
  fs.writeFileSync(path.join(mockPgDataDir, 'postgresql.auto.conf'), "# ALTER SYSTEM\nport = '5438'\n", 'utf8');
  assert.equal(readPortFromPostgresqlConf(mockPgDataDir), 5438, 'postgresql.auto.conf port override must supersede postgresql.conf');

  assert.ok(mainSrc.includes('readRuntimePortOnly'), 'electron/main.cjs must read only PORT before explicit PG check');
  assert.ok(mainSrc.includes('hasExternalProcessPgEnv'), 'electron/main.cjs must capture external PG env before loading runtime.env');
  assert.ok(mainSrc.includes('promptPostgresRecoveryDialog'), 'electron/main.cjs must offer interactive Smart Setup / Retry recovery on PG failures');
  assert.ok(mainSrc.includes('TEJARTY_ALLOW_LOCAL_SERVER'), 'Packaged Windows must require explicit opt-in before local-server mode can override DockHosting');
  assert.ok(mainSrc.includes('getPackagedWindowsRemoteServerUrl'), 'Packaged cloud-client routing must happen before legacy --smart-setup argument handling');
  assert.ok(mainSrc.includes('hasCachedOfflineAuthOrData()'), 'Packaged cloud clients must detect an existing local SQLite/offline session cache');
  assert.ok(mainSrc.includes('central host is unavailable') || mainSrc.includes('السيرفر المركزي غير متاح حاليًا'), 'Packaged cloud clients must offer cached offline mode when central API is unavailable');
  assert.ok(mainSrc.includes('startOfflineUiShell(distDir)'), 'Cached offline mode must start the local static shell without a remote API proxy');
  assert.ok(mainSrc.includes("if (urlPath.startsWith('/api/') && !remoteBase)") && mainSrc.includes('req.socket.destroy()'), 'Offline shell must block remote API requests when no remote API URL is configured');
  assert.ok(mainSrc.includes('awlad_selim_offline_server_identity'), 'Offline shell must preserve the central API identity for cached login');
  assert.ok(mainSrc.includes('Runtime configuration is exposed through the authenticated Electron preload bridge') && mainSrc.includes('Never inject persistent application settings into renderer LocalStorage'), 'Offline shell must restore settings through the authenticated preload bridge without injecting renderer LocalStorage');
  assert.ok(offlineAuthSrc.includes("localStorage.getItem('awlad_selim_offline_server_identity')"), 'Offline credential validation must use the original central server identity');
  assert.ok(apiClientSrc.includes('if (isElectronDesktop())') && apiClientSrc.includes('const value = await getPref(key)'), 'Electron must restore persistent server/installation preferences across ephemeral local shell origins');
  assert.ok(mainSrc.includes('https://tejarty-store.dockhosting.cloud'), 'Packaged Windows cloud-client default must target the configured DockHosting API');
  const serviceHostSrc = fs.readFileSync(path.join(process.cwd(), 'electron', 'serviceHost.cjs'), 'utf8');
  assert.ok(serviceHostSrc.includes('ensureLocalPostgresRunning'), 'electron/serviceHost.cjs must attempt starting local PG Windows service before timing out');
  console.log('  [PASS] 18. PostgreSQL discovery helpers, auto.conf override, BOM/noise PS JSON parsing, and startup recovery wiring verified');

  // Helper to isolate process.env around SCRAM/PG config tests
  const withIsolatedPgEnv = async (fn) => {
    const keys = [
      'DATABASE_URL',
      'PG_CONNECTION_STRING',
      'PGHOST',
      'PGPORT',
      'PGUSER',
      'PGDATABASE',
      'PGPASSWORD',
      'DB_HOST',
      'DB_PORT',
      'DB_USER',
      'DB_NAME',
      'DB_PASSWORD',
      'PG_ALLOW_PASSWORDLESS',
      'AWLAD_ENV_FILE',
      'AWLAD_PROGRAM_DATA_ROOT',
      'AWLAD_PG_CREDENTIAL_DIAGNOSTIC',
      'JWT_SECRET',
    ];
    const snap = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      for (const k of keys) delete process.env[k];
      await closePostgresPool();
      setInjectedPool(null);
      return await fn();
    } finally {
      await closePostgresPool();
      setInjectedPool(null);
      for (const k of keys) {
        if (snap[k] === undefined) delete process.env[k];
        else process.env[k] = snap[k];
      }
    }
  };

  // 19. Missing PGPASSWORD alongside PGHOST never crashes pg SCRAM and reports PG_PASSWORD_MISSING cleanly
  await withIsolatedPgEnv(async () => {
    process.env.PGHOST = '127.0.0.1';
    process.env.PGPORT = '5432';
    process.env.PGUSER = 'awlad_selim_app';
    process.env.PGDATABASE = 'awlad_selim';
    const missingCfg = getPostgresConfig();
    assert.equal(missingCfg.host, '127.0.0.1');
    assert.equal(missingCfg.user, 'awlad_selim_app');
    assert.equal(missingCfg.passwordValid, false);
    assert.equal(missingCfg.passwordErrorCode, 'PG_PASSWORD_MISSING');
    assert.equal(missingCfg.password, undefined, 'getPostgresConfig must NEVER inject empty password string');
    assert.equal(getPool(), null, 'getPool must refuse creating pg.Pool when SCRAM password is missing');

    const health = await checkPostgresHealth();
    assert.equal(health.configured, true);
    assert.equal(health.status, 'connection_failed');
    assert.equal(health.code, 'PG_PASSWORD_MISSING');
    assert.equal(String(health.message || '').includes('must be a string'), false, 'Never surface raw pg SCRAM TypeError');
  });
  console.log('  [PASS] 19. Missing PGPASSWORD with PGHOST reports PG_PASSWORD_MISSING cleanly without crashing pg SCRAM');

  // 20. Password validation rejects invalid types/empty/whitespace and unwraps CRLF/quotes + preserves symbols
  for (const invalidVal of [undefined, null, 12345, true, {}, []]) {
    const res = normalizePgPassword(invalidVal);
    assert.equal(res.valid, false);
    assert.equal(typeof res.code, 'string');
  }
  assert.equal(normalizePgPassword('').code, 'PG_PASSWORD_MISSING');
  assert.equal(normalizePgPassword('   \t  ').code, 'PG_PASSWORD_EMPTY');
  assert.equal(normalizePgPasswordValue('"P@ss#2026!$%"\r\n', { fromEnvFile: true }).value, 'P@ss#2026!$%');
  assert.equal(normalizePgPasswordValue("'Quoted_Pass!99'").value, 'Quoted_Pass!99');
  assert.equal(normalizePgPasswordValue('PlainPass&Key#1\r\n').value, 'PlainPass&Key#1');
  console.log('  [PASS] 20. Strict string PGPASSWORD validation handles CRLF, quotes, special chars, and rejects non-strings');

  // 21. DATABASE_URL password verification and PGPASSWORD fallback
  await withIsolatedPgEnv(async () => {
    process.env.DATABASE_URL = 'postgresql://awlad_selim_app@127.0.0.1:5432/awlad_selim';
    const noPassUrlCfg = getPostgresConfig();
    assert.equal(noPassUrlCfg.passwordValid, false);
    assert.equal(noPassUrlCfg.passwordErrorCode, 'DATABASE_URL_MISSING_PASSWORD');
    assert.equal(getPool(), null);

    process.env.PGPASSWORD = 'FallbackUrlPassword#2026';
    const urlWithFallbackPass = getPostgresConfig();
    assert.equal(urlWithFallbackPass.passwordValid, true);
    assert.ok(urlWithFallbackPass.connectionString.includes('FallbackUrlPassword'));

    delete process.env.PGPASSWORD;
    process.env.DATABASE_URL = 'postgresql://awlad_selim_app:DirectUrlPass!2026@127.0.0.1:5432/awlad_selim';
    const directUrlCfg = getPostgresConfig();
    assert.equal(directUrlCfg.passwordValid, true);
    const pool = getPool();
    assert.ok(pool);
  });
  console.log('  [PASS] 21. DATABASE_URL rejects missing passwords cleanly and respects PGPASSWORD fallback');

  // 22. Pool signature recycling when credentials load or rotate after earlier failure
  await withIsolatedPgEnv(async () => {
    process.env.PGHOST = '127.0.0.1';
    process.env.PGUSER = 'awlad_selim_app';
    process.env.PGDATABASE = 'awlad_selim';
    assert.equal(getPool(), null, 'Initial pool is null while password is missing');

    process.env.PGPASSWORD = 'FirstPoolPassword#1';
    const pool1 = getPool();
    assert.ok(pool1, 'Pool created once valid string password arrives');
    assert.equal(typeof pool1.options.password, 'string');
    assert.equal(pool1.options.password, 'FirstPoolPassword#1');

    const pgClientCheck = new pgPkg.Client(getPostgresConfig());
    assert.equal(typeof pgClientCheck.password, 'string');
    assert.equal(pgClientCheck.password, 'FirstPoolPassword#1');

    process.env.PGPASSWORD = 'SecondPoolPassword#2';
    const pool2 = getPool();
    assert.ok(pool2);
    assert.notEqual(pool2, pool1, 'Pool instance must recycle when password changes');
    assert.equal(pool2.options.password, 'SecondPoolPassword#2');
  });
  console.log('  [PASS] 22. PostgreSQL Pool automatically creates and recycles cleanly on credential updates');

  // 23. Windows path with spaces + BOM/CRLF/quotes + empty placeholder override + secret guard in runtime.env
  await withIsolatedPgEnv(async () => {
    const spaceRoot = path.join(sandbox, 'Program Data With Spaces');
    const spacePaths = resolveProgramDataPaths({ programDataRoot: spaceRoot });
    saveProtectedDatabaseConfig({
      paths: spacePaths,
      pgHost: '127.0.0.1',
      pgPort: 5432,
      pgDatabase: 'awlad_selim',
      pgUser: 'awlad_selim_app',
      pgPassword: 'VaultPassword#Spaces!2026',
      jwtSecret: 'VaultJwtSecret#Spaces!2026_123456',
      ...testDpapiAdapter,
    });

    // Inject UTF-8 BOM + CRLF + fake secret line into runtime.env and blank PGPASSWORD="" into an app .env
    const originalRuntime = fs.readFileSync(spacePaths.runtimeEnvPath, 'utf8');
    fs.writeFileSync(
      spacePaths.runtimeEnvPath,
      `\uFEFF${originalRuntime.replace(/\n/g, '\r\n')}PGPASSWORD=HackerInjectedSecret\r\nJWT_SECRET=HackerJwt\r\n`,
      'utf8'
    );
    const localDotEnv = path.join(sandbox, 'empty-pass-app.env');
    fs.writeFileSync(localDotEnv, '\uFEFFPGHOST="127.0.0.1"\r\nPGPASSWORD=""\r\nDB_PASSWORD="   "\r\n', 'utf8');

    const runtimeOnlyEnv = {};
    readNonSecretRuntimeEnv({ paths: spacePaths, env: runtimeOnlyEnv });
    assert.equal(runtimeOnlyEnv.PGHOST, '127.0.0.1');
    assert.equal(runtimeOnlyEnv.PGPASSWORD, undefined, 'runtime.env MUST still never inject PGPASSWORD directly');
    assert.equal(runtimeOnlyEnv.JWT_SECRET, undefined, 'runtime.env MUST still never inject JWT_SECRET directly');

    const testProcessEnv = { PGPASSWORD: '' };
    loadEnvCandidates([localDotEnv], {
      env: testProcessEnv,
      programDataPaths: spacePaths,
      dpapiUnprotect: testDpapiAdapter.dpapiUnprotect,
    });
    assert.equal(testProcessEnv.PGHOST, '127.0.0.1');
    assert.equal(testProcessEnv.PGPASSWORD, 'VaultPassword#Spaces!2026', 'Empty PGPASSWORD placeholder must not shadow DPAPI vault');
    assert.equal(testProcessEnv.JWT_SECRET, 'VaultJwtSecret#Spaces!2026_123456');
  });
  console.log('  [PASS] 23. Windows space-paths, BOM/CRLF/quote env parsing, secret blocking, and DPAPI non-shadowing verified');

  // 24. hasExplicitPgCredentials prevents passwordless PGHOST in .env from bypassing service/DPAPI guard
  const envFileHostOnly = path.join(sandbox, 'host-only.env');
  fs.writeFileSync(envFileHostOnly, 'PGHOST=127.0.0.1\r\nPGPORT=5432\r\nPGUSER=awlad_selim_app\r\n', 'utf8');
  assert.equal(hasExplicitPgCredentials({ env: {}, envFilePath: envFileHostOnly }), false);

  const envFileEmptyPass = path.join(sandbox, 'empty-pass.env');
  fs.writeFileSync(envFileEmptyPass, 'PGHOST=127.0.0.1\r\nPGPASSWORD=""\r\n', 'utf8');
  assert.equal(hasExplicitPgCredentials({ env: {}, envFilePath: envFileEmptyPass }), false);

  const envFileComplete = path.join(sandbox, 'complete.env');
  fs.writeFileSync(envFileComplete, 'PGHOST=127.0.0.1\r\nPGPASSWORD="ValidPassword#2026"\r\n', 'utf8');
  assert.equal(hasExplicitPgCredentials({ env: {}, envFilePath: envFileComplete }), true);
  assert.equal(hasExplicitPgCredentials({ env: { DATABASE_URL: 'postgresql://u@127.0.0.1:5432/awlad_selim' } }), false);
  assert.equal(hasExplicitPgCredentials({ env: { DATABASE_URL: 'postgresql://u:secret@127.0.0.1:5432/awlad_selim' } }), true);
  console.log('  [PASS] 24. hasExplicitPgCredentials strictly requires password alongside PGHOST/DATABASE_URL');

  // 25. Packaged Windows remote-client mode selects the central HTTPS API without local service startup.
  const remotePlan = resolveWindowsPackagedStartupPlan({
    isPackaged: true, platform: 'win32',
    remoteServerUrl: 'https://tejarty-store.dockhosting.cloud/path-is-ignored',
    existingHealth: null, hasCredentialsVault: false, hasRuntimeEnv: false,
    hasInstallManifest: false, hasExplicitPgConfig: false,
  });
  assert.equal(remotePlan.action, 'remote_client');
  assert.equal(remotePlan.remoteServerUrl, 'https://tejarty-store.dockhosting.cloud');
  const localOverridePlan = resolveWindowsPackagedStartupPlan({
    isPackaged: true, platform: 'win32', remoteServerUrl: '', hasInstallManifest: true,
  });
  assert.equal(localOverridePlan.action, 'service_stopped_needs_admin');
  const unsafeRemotePlan = resolveWindowsPackagedStartupPlan({
    isPackaged: true, platform: 'win32', remoteServerUrl: 'http://insecure.example',
  });
  assert.equal(unsafeRemotePlan.action, 'open_smart_setup');
  console.log('  [PASS] 25. Windows remote-client HTTPS routing, safe fallback, and local override verified');

  // 26. Translation of SCRAM client-password error & runDatabaseMigrations / testPgCredentialsConnection safety guards
  await withIsolatedPgEnv(async () => {
    setInjectedPool({
      async connect() {
        throw new Error('SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string');
      },
    });
    const scramTranslated = await checkPostgresHealth();
    assert.equal(scramTranslated.status, 'connection_failed');
    assert.equal(scramTranslated.code, 'PG_PASSWORD_MISSING');
    assert.equal(scramTranslated.message.includes('client password must be a string'), false);

    const connGuard = await testPgCredentialsConnection({
      host: '127.0.0.1',
      port: 5432,
      user: 'awlad_selim_app',
      password: '',
      database: 'awlad_selim',
    });
    assert.equal(connGuard.ok, false);
    assert.equal(connGuard.code, 'PG_PASSWORD_MISSING');

    const emptyVaultRoot = path.join(sandbox, 'EmptyVault_MigFail');
    const emptyVaultPaths = resolveProgramDataPaths({ programDataRoot: emptyVaultRoot });
    fs.mkdirSync(emptyVaultPaths.configDir, { recursive: true });
    fs.writeFileSync(emptyVaultPaths.runtimeEnvPath, 'PGHOST=127.0.0.1\nPGPORT=5432\nPGUSER=awlad_selim_app\nPGDATABASE=awlad_selim\n', 'utf8');
    await assert.rejects(
      () => runDatabaseMigrations({ paths: emptyVaultPaths, appRoot: process.cwd() }),
      (err) => err?.code === 'PG_PASSWORD_MISSING' && err?.migrationStep === 'pg_credentials_load'
    );

    const stateCheck = inspectRuntimeCredentialState({ paths: emptyVaultPaths, env: { PGHOST: '127.0.0.1' } });
    assert.equal(stateCheck.passwordValid, false);
    assert.equal(stateCheck.diagnosticCode, 'PG_PASSWORD_MISSING');
  });
  console.log('  [PASS] 25. SCRAM error translation, credential guard in testPgCredentialsConnection & runDatabaseMigrations verified');

  console.log('WINDOWS SMART SETUP VERIFICATION PASSED (26/26)');
} finally {
  fs.rmSync(sandbox, { recursive: true, force: true });
}
