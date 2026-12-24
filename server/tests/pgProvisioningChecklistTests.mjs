import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');
const require = createRequire(import.meta.url);

const { runSmartSetupOrchestration } = require(path.join(projectRoot, 'electron', 'smartSetup', 'orchestrator.cjs'));
const { generateDiagnosticReport } = require(path.join(projectRoot, 'electron', 'smartSetup', 'logger.cjs'));
const pgProv = require(path.join(projectRoot, 'electron', 'smartSetup', 'postgresProvisioner.cjs'));

const EXPECTED_CHECKLIST_LABELS = [
  'PostgreSQL Installed',
  'PostgreSQL Version',
  'PostgreSQL Service',
  'Database Connection',
  'Database Created/Detected',
  'Application User',
  'Permissions',
  'Migrations',
  'Database Integrity',
  'Central Server',
  'Application Startup',
];

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${passed}. ${name}`);
}

console.log('=== TEJARTY STORE PostgreSQL Provisioning & Checklist Tests ===');

const baseHandlers = () => ({
  checkSystemRequirements: async () => ({ ok: true, hasPrevInstall: false, osInfo: { Caption: 'Windows 11', Version: '10.0', Build: 22631 } }),
  detectPostgreSQL: async () => ({
    installed: true,
    compatible: true,
    arch: 'x64',
    version: '16.4',
    majorVersion: 16,
    port: 5433,
    serviceName: 'postgresql-x64-16',
    serviceState: 'Running',
    serviceRunning: true,
    hasPsql: true,
    hasPgDump: true,
    hasPgRestore: true,
    hasCommandLineTools: true,
    candidateCount: 2,
  }),
  downloadPostgreSQLIfNeeded: async () => ({ skipped: true, installerPath: null }),
  installPostgreSQLSilently: async () => ({ skipped: true, port: 5433, serviceName: 'postgresql-x64-16' }),
  provisionDatabaseAndRole: async () => ({
    ok: true,
    pgHost: '127.0.0.1',
    pgPort: 5433,
    pgDatabase: 'tejarty_store',
    pgUser: 'tejarty_store_app',
    preservedExisting: false,
  }),
  runDatabaseMigrations: async () => ({ ok: true, tableCount: 42 }),
  configureBackendService: async () => ({ ok: true, taskName: 'TEJARTY_STORE_Central_Server' }),
  configureLocalNetworkAndFirewall: async () => ({ ok: true, networkStatus: { primaryLanUrl: 'http://192.168.1.10:3000', lanUrls: ['http://192.168.1.10:3000'] } }),
  verifyLiveConnection: async () => ({ ok: true, needsFirstAdminSetup: false, networkStatus: { primaryLanUrl: 'http://192.168.1.10:3000', lanUrls: ['http://192.168.1.10:3000'] } }),
  finalizeInstallation: async () => ({ ok: true, manifestPath: 'manifest.json', manifest: { ok: true } }),
});

await test('11-item diagnosticsChecklist emits all PASS items on successful non-default port provisioning', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-pgchk-ok-'));
  try {
    const res = await runSmartSetupOrchestration({
      appRoot: projectRoot,
      installDir: tmp,
      programDataRoot: tmp,
      port: 3000,
      skipWindowsCommands: true,
      handlers: baseHandlers(),
    });
    assert.equal(res.ok, true);
    const list = res.state.diagnosticsChecklist;
    assert.equal(list.length, 11);
    assert.deepEqual(list.map((x) => x.label), EXPECTED_CHECKLIST_LABELS);
    for (const item of list) {
      assert.equal(item.status, 'PASS', `Expected PASS for ${item.label}, got ${item.status}`);
    }
    assert.equal(res.state.detectedPgInfo.port, 5433);
    assert.equal(res.state.detectedPgInfo.hasCommandLineTools, true);
    assert.equal(res.state.detectedPgInfo.candidateCount, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await test('PG_ADMIN_PASSWORD_REQUIRED reports accurate PASS/FAIL checklist & redacts secrets from report', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-pgchk-auth-'));
  const secretPw = 'MySuper$ecretPgPass!99';
  try {
    const handlers = baseHandlers();
    handlers.provisionDatabaseAndRole = async () => {
      const err = new Error(`كلمة مرور خادم PostgreSQL غير صحيحة (password=${secretPw}).`);
      err.code = 'PG_ADMIN_PASSWORD_REQUIRED';
      err.detectedHost = '127.0.0.1';
      err.detectedPort = 5433;
      err.detectedAdminUser = 'postgres';
      throw err;
    };
    const res = await runSmartSetupOrchestration({
      appRoot: projectRoot,
      installDir: tmp,
      programDataRoot: tmp,
      port: 3000,
      suppliedAdminPassword: secretPw,
      suppliedAdminUser: 'pg_owner',
      suppliedPort: 5434,
      skipWindowsCommands: true,
      handlers,
    });
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'PG_ADMIN_PASSWORD_REQUIRED');
    const byLabel = new Map(res.state.diagnosticsChecklist.map((x) => [x.label, x]));
    assert.equal(byLabel.get('PostgreSQL Installed').status, 'PASS');
    assert.equal(byLabel.get('PostgreSQL Version').value, '16.4');
    assert.equal(byLabel.get('PostgreSQL Service').status, 'PASS');
    assert.equal(byLabel.get('Database Connection').status, 'FAIL');
    assert.equal(byLabel.get('Database Created/Detected').status, 'FAIL');
    assert.equal(byLabel.get('Migrations').status, 'FAIL');
    assert.equal(byLabel.get('Application Startup').status, 'FAIL');

    assert.ok(res.diagnosticReportPath && fs.existsSync(res.diagnosticReportPath));
    const reportText = fs.readFileSync(res.diagnosticReportPath, 'utf8');
    assert.match(reportText, /--- Provisioning Checklist \(PASS\/FAIL\) ---/);
    for (const label of EXPECTED_CHECKLIST_LABELS) {
      assert.ok(reportText.includes(label), `Diagnostic report missing checklist label: ${label}`);
    }
    assert.equal(reportText.includes(secretPw), false, 'Diagnostic report leaked supplied admin password!');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await test('Retry forwards suppliedAdminUser, suppliedPort, and suppliedSuperPassword cleanly', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-pgchk-fwd-'));
  let capturedProvision = null;
  let capturedInstall = null;
  try {
    const handlers = baseHandlers();
    handlers.detectPostgreSQL = async () => ({ installed: false });
    handlers.downloadPostgreSQLIfNeeded = async () => ({ skipped: false, installerPath: 'fake.exe' });
    handlers.installPostgreSQLSilently = async (opts) => {
      capturedInstall = opts;
      return { skipped: false, port: 5432, serviceName: 'postgresql-x64-16', superPassword: opts.suppliedSuperPassword };
    };
    handlers.provisionDatabaseAndRole = async (opts) => {
      capturedProvision = opts;
      return { ok: true, pgHost: '127.0.0.1', pgPort: opts.suppliedPort, pgDatabase: 'tejarty_store', pgUser: 'tejarty_store_app' };
    };
    const res = await runSmartSetupOrchestration({
      appRoot: projectRoot,
      installDir: tmp,
      programDataRoot: tmp,
      suppliedAdminPassword: 'RetryPassword!123',
      suppliedAdminUser: 'custom_admin',
      suppliedPort: 5444,
      suppliedSuperPassword: 'FreshInstallSuper!456',
      skipWindowsCommands: true,
      handlers,
    });
    assert.equal(res.ok, true);
    assert.equal(capturedInstall.suppliedSuperPassword, 'FreshInstallSuper!456');
    assert.equal(capturedProvision.suppliedAdminPassword, 'RetryPassword!123');
    assert.equal(capturedProvision.suppliedAdminUser, 'custom_admin');
    assert.equal(capturedProvision.suppliedPort, 5444);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await test('generateDiagnosticReport redacts checklist secrets & prints PASS/FAIL section', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-pgchk-rpt-'));
  try {
    const { reportText } = generateDiagnosticReport({
      paths: { logsDir: tmp },
      port: 3000,
      extra: {
        diagnosticsChecklist: [
          { label: 'PostgreSQL Installed', value: 'PASS' },
          { label: 'Database Connection', value: 'FAIL' },
        ],
        errorMessage: 'connect failed postgresql://postgres:TopSecret99@127.0.0.1:5432/tejarty_store',
      },
    });
    assert.match(reportText, /--- Provisioning Checklist \(PASS\/FAIL\) ---/);
    assert.match(reportText, /PostgreSQL Installed\s*:\s*PASS/);
    assert.match(reportText, /Database Connection\s*:\s*FAIL/);
    assert.equal(reportText.includes('TopSecret99'), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await test('postgresProvisioner installs pgAdmin with Server+CLI (only stackbuilder disabled) and detects CLI flags', async () => {
  const src = fs.readFileSync(path.join(projectRoot, 'electron', 'smartSetup', 'postgresProvisioner.cjs'), 'utf8');
  assert.match(src, /'disable-components=stackbuilder'/);
  assert.equal(/disable-components=pgadmin,stackbuilder/.test(src), false, 'pgAdmin must NOT be disabled in official EDB install');
  assert.match(src, /pgDumpPath/);
  assert.match(src, /pgRestorePath/);
  assert.match(src, /hasCommandLineTools/);
  assert.match(src, /pgAdmin/i);
  assert.equal(typeof pgProv.detectPostgreSQL, 'function');
  assert.equal(typeof pgProv.installPostgreSQLSilently, 'function');
  assert.equal(typeof pgProv.provisionDatabaseAndRole, 'function');
});

await test('setupUi.html exposes username/port fields, pgAdmin Master Password note & 11-item checklist card', async () => {
  const uiSrc = fs.readFileSync(path.join(projectRoot, 'electron', 'smartSetup', 'setupUi.html'), 'utf8');
  assert.match(uiSrc, /id="pgUserInput"/);
  assert.match(uiSrc, /id="pgPortInput"/);
  assert.match(uiSrc, /id="pgPassInput"/);
  assert.match(uiSrc, /id="diagChecklistCard"/);
  assert.match(uiSrc, /id="diagChecklistGrid"/);
  assert.match(uiSrc, /Master Password/i);
  assert.match(uiSrc, /pgAdmin/i);
  assert.match(uiSrc, /suppliedAdminUser/);
  assert.match(uiSrc, /suppliedPort/);
});

console.log(`\nALL ${passed}/6 POSTGRESQL PROVISIONING & CHECKLIST TESTS PASSED!\n`);
