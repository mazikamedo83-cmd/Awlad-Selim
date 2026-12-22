const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolveProgramDataPaths } = require('./dpapiVault.cjs');
const { runPowerShell, waitForPostgresTcp } = require('./postgresProvisioner.cjs');
const {
  STRUCTURED_LOG_FILES,
  appendStructuredLog,
  readTailRedacted,
  generateDiagnosticReport,
} = require('./logger.cjs');

const CENTRAL_TASK_NAME = 'TEJARTY_STORE_Central_Server';
const LEGACY_TASK_NAME = 'AWLAD_SELIM_Central_Server';
const FIREWALL_RULE_NAME = 'TEJARTY STORE Central Server (TCP 3000)';
const ACCEPTED_SERVICE_NAMES = new Set([
  'TEJARTY STORE Enterprise Server',
  'AWLAD SELIM Enterprise Server',
]);

function isPrivateLanIpv4(ip) {
  const m = String(ip || '').match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function detectPrimaryLanIps(port = 3000, interfacesInput = null) {
  const nets = interfacesInput || os.networkInterfaces();
  const candidates = [];

  for (const [ifaceName, list] of Object.entries(nets)) {
    if (!Array.isArray(list)) continue;
    for (const iface of list) {
      if (!iface || iface.family !== 'IPv4' || iface.internal) continue;
      const ip = String(iface.address || '').trim();
      if (!ip || ip.startsWith('169.254.')) continue;

      const lowerName = String(ifaceName || '').toLowerCase();
      const isVirtualAdapter = /virtual|vmware|vbox|hyper-v|wsl|docker|vethernet|loopback|tailscale|zerotier|tun|tap/i.test(
        lowerName
      );
      let score = 0;
      if (!isVirtualAdapter) score += 100;
      if (isPrivateLanIpv4(ip)) score += 50;
      if (/wi-?fi|wlan|ethernet|lan|eth\d|en\d/i.test(lowerName)) score += 20;
      if (ip.startsWith('192.168.')) score += 10;

      candidates.push({
        ifaceName,
        ip,
        url: `http://${ip}:${Number(port || 3000)}`,
        score,
        isVirtualAdapter,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

function writeNetworkStatusSnapshot({ paths = resolveProgramDataPaths(), port = 3000, interfacesInput = null } = {}) {
  fs.mkdirSync(paths.configDir, { recursive: true });
  const candidates = detectPrimaryLanIps(port, interfacesInput);
  const payload = {
    updatedAt: new Date().toISOString(),
    hostname: os.hostname(),
    port: Number(port || 3000),
    primaryLanIp: candidates[0]?.ip || null,
    primaryLanUrl: candidates[0]?.url || `http://127.0.0.1:${Number(port || 3000)}`,
    lanUrls: candidates.map((c) => ({
      ifaceName: c.ifaceName,
      ip: c.ip,
      url: c.url,
    })),
  };

  const tmp = `${paths.networkStatusPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmp, paths.networkStatusPath);
  return payload;
}

function buildServiceLauncherScript({ exePath, appRoot, port = 3000, paths }) {
  const winPath = (p) => String(p || '').replace(/\//g, '\\');
  const resolvedAppRoot = winPath(appRoot);
  const resolvedExePath = winPath(exePath);
  const serviceHostPath = path.win32.join(resolvedAppRoot, 'electron', 'serviceHost.cjs');
  const baseRoot = winPath(paths?.baseRoot || 'C:\\ProgramData');
  const logsDir = winPath(paths?.logsDir || path.win32.join(baseRoot, 'TEJARTY STORE', 'logs'));
  const startupLogPath = path.win32.join(logsDir, STRUCTURED_LOG_FILES.serverStartup);
  const runtimeEnvPath = winPath(
    paths?.runtimeEnvPath || path.win32.join(baseRoot, 'TEJARTY STORE', 'config', 'runtime.env')
  );
  const numericPort = Number(port || 3000);
  return [
    '@echo off',
    'chcp 65001 >nul 2>&1',
    'setlocal enableextensions disabledelayedexpansion',
    'set ELECTRON_RUN_AS_NODE=1',
    'set NODE_ENV=production',
    'set TEJARTY_REQUIRE_POSTGRES=true',
    'set AWLAD_REQUIRE_POSTGRES=true',
    'set TEJARTY_IS_PACKAGED=true',
    'set AWLAD_IS_PACKAGED=true',
    'set TEJARTY_ELECTRON=true',
    'set AWLAD_ELECTRON=true',
    'set TEJARTY_BACKGROUND_SERVICE=true',
    'set AWLAD_BACKGROUND_SERVICE=true',
    `set PORT=${numericPort}`,
    `set API_PORT=${numericPort}`,
    `set "TEJARTY_PROGRAM_DATA_ROOT=${baseRoot}"`,
    `set "AWLAD_PROGRAM_DATA_ROOT=${baseRoot}"`,
    `set "TEJARTY_ENV_FILE=${runtimeEnvPath}"`,
    `set "AWLAD_ENV_FILE=${runtimeEnvPath}"`,
    `set "LOGS_DIR=${logsDir}"`,
    `set "STARTUP_LOG=${startupLogPath}"`,
    'if not exist "%LOGS_DIR%" mkdir "%LOGS_DIR%" >nul 2>&1',
    'echo [%DATE% %TIME%] [LAUNCHER] Starting TEJARTY STORE Central Service Host on port %PORT% >> "%STARTUP_LOG%"',
    `if not exist "${resolvedExePath}" (`,
    `  echo [%DATE% %TIME%] [ERROR] Missing executable: ${resolvedExePath} >> "%STARTUP_LOG%"`,
    '  exit /b 101',
    ')',
    `if not exist "${serviceHostPath}" (`,
    `  echo [%DATE% %TIME%] [ERROR] Missing serviceHost entry: ${serviceHostPath} >> "%STARTUP_LOG%"`,
    '  exit /b 102',
    ')',
    `cd /d "${resolvedAppRoot}"`,
    'if errorlevel 1 (',
    `  echo [%DATE% %TIME%] [ERROR] Unable to cd into WorkingDirectory: ${resolvedAppRoot} >> "%STARTUP_LOG%"`,
    '  exit /b 100',
    ')',
    `"${resolvedExePath}" "${serviceHostPath}" >> "%STARTUP_LOG%" 2>&1`,
    'set "RC=%ERRORLEVEL%"',
    'echo [%DATE% %TIME%] [LAUNCHER] Backend process exited with code %RC% >> "%STARTUP_LOG%"',
    'exit /b %RC%',
    '',
  ].join('\r\n');
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildScheduledTaskXml({ launcherPath, appRoot }) {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Author>TEJARTY STORE Installer</Author>
    <Description>TEJARTY STORE Central Accounting Server and Mobile LAN Sync Service (Auto-Recovery Enabled)</Description>
  </RegistrationInfo>
  <Triggers>
    <BootTrigger>
      <Enabled>true</Enabled>
      <Delay>PT10S</Delay>
    </BootTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>S-1-5-18</UserId>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>999</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${escapeXml(launcherPath)}</Command>
      <WorkingDirectory>${escapeXml(appRoot)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>`;
}

async function probeLocalHealth(port = 3000, timeoutMs = 2500, fetchImpl = globalThis.fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`http://127.0.0.1:${Number(port)}/api/health`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    const json = await res.json().catch(() => null);
    return { ok: res.ok && json?.ok === true, status: res.status, payload: json };
  } catch (err) {
    return { ok: false, status: 0, error: err?.message || String(err), payload: null };
  } finally {
    clearTimeout(timer);
  }
}

function inspectPortListener(port = 3000) {
  if (process.platform !== 'win32') return { inUse: false, pid: null, processName: null, commandLine: null };
  const p = Number(port || 3000);
  const ps = `
$conn = Get-NetTCPConnection -LocalPort ${p} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $conn) { Write-Output '{}'; exit 0 }
$proc = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $conn.OwningProcess) -ErrorAction SilentlyContinue
@{
  inUse = $true
  pid = [int]$conn.OwningProcess
  processName = if ($proc) { $proc.Name } else { '' }
  commandLine = if ($proc) { $proc.CommandLine } else { '' }
} | ConvertTo-Json -Compress
`;
  const res = runPowerShell(ps, { timeoutMs: 8000 });
  if (!res.ok || !res.stdout) return { inUse: false, pid: null, processName: null, commandLine: null };
  try {
    const parsed = JSON.parse(String(res.stdout).trim());
    return {
      inUse: Boolean(parsed?.inUse),
      pid: parsed?.pid ? Number(parsed.pid) : null,
      processName: parsed?.processName || null,
      commandLine: parsed?.commandLine || null,
    };
  } catch {
    return { inUse: false, pid: null, processName: null, commandLine: null };
  }
}

function inspectScheduledTaskStatus(taskName = CENTRAL_TASK_NAME) {
  if (process.platform !== 'win32') return { exists: false, state: null, lastTaskResult: null, lastRunTime: null };
  const safeName = String(taskName).replace(/'/g, "''");
  const ps = `
$t = Get-ScheduledTask -TaskName '${safeName}' -ErrorAction SilentlyContinue
if (-not $t) { Write-Output '{"exists":false}'; exit 0 }
$info = Get-ScheduledTaskInfo -TaskName '${safeName}' -ErrorAction SilentlyContinue
@{
  exists = $true
  state = [string]$t.State
  lastTaskResult = if ($info) { [int64]$info.LastTaskResult } else { $null }
  lastRunTime = if ($info -and $info.LastRunTime) { $info.LastRunTime.ToString('o') } else { $null }
} | ConvertTo-Json -Compress
`;
  const res = runPowerShell(ps, { timeoutMs: 8000 });
  if (!res.ok || !res.stdout) return { exists: false, state: null, lastTaskResult: null, lastRunTime: null };
  try {
    const parsed = JSON.parse(String(res.stdout).trim());
    return {
      exists: Boolean(parsed?.exists),
      state: parsed?.state || null,
      lastTaskResult: parsed?.lastTaskResult ?? null,
      lastRunTime: parsed?.lastRunTime || null,
    };
  } catch {
    return { exists: false, state: null, lastTaskResult: null, lastRunTime: null };
  }
}

async function diagnoseBackendStartupFailure({
  port = 3000,
  paths = resolveProgramDataPaths(),
  taskName = CENTRAL_TASK_NAME,
  pgHost = process.env.PGHOST || '127.0.0.1',
  pgPort = Number(process.env.PGPORT || 5432),
  extraContext = {},
} = {}) {
  const pgReachable = await waitForPostgresTcp({ host: pgHost, port: pgPort, timeoutMs: 1500 }).catch(() => false);
  const taskStatus = inspectScheduledTaskStatus(taskName);
  const portInfo = inspectPortListener(port);
  const startupLogTail = readTailRedacted(path.join(paths.logsDir, STRUCTURED_LOG_FILES.serverStartup), 15);
  const isForeignPortOwner =
    Boolean(portInfo.inUse) &&
    !/serviceHost\.cjs|TEJARTY STORE|AWLAD SELIM/i.test(`${portInfo.processName || ''} ${portInfo.commandLine || ''}`);

  let primaryCauseCode = 'BACKEND_TIMEOUT';
  let summaryAr = `تم تسجيل خدمة السيرفر ولكن الخادم الخلفي لم يستجب على المنفذ ${port}.`;

  if (isForeignPortOwner) {
    primaryCauseCode = 'PORT_IN_USE_FOREIGN';
    summaryAr = `المنفذ ${port} مستخدم حاليًا بواسطة برنامج آخر (${portInfo.processName || 'عملية خارجية'} PID=${portInfo.pid}). لم يتم إنهاء العملية لحماية برامجك الأخرى.`;
  } else if (!pgReachable) {
    primaryCauseCode = 'POSTGRES_UNREACHABLE';
    summaryAr = `خادم PostgreSQL غير متاح حاليًا على ${pgHost}:${pgPort}، مما منع تشغيل الخادم الخلفي على المنفذ ${port}.`;
  } else if (taskStatus.exists && taskStatus.state && taskStatus.state !== 'Running' && Number(taskStatus.lastTaskResult || 0) !== 0 && Number(taskStatus.lastTaskResult || 0) !== 267009) {
    primaryCauseCode = 'TASK_EXITED_WITH_ERROR';
    summaryAr = `توقفت خدمة السيرفر (${taskName}) برمز خروج ${taskStatus.lastTaskResult} ولم تستجب على المنفذ ${port}.`;
  }

  const report = generateDiagnosticReport({
    paths,
    port,
    extra: {
      failedStageId: 'server_setup',
      failedAt: new Date().toISOString(),
      taskName,
      taskStatus,
      portInfo,
      pgHost,
      pgPort,
      pgDatabase: process.env.PGDATABASE || 'tejarty_store',
      pgUser: process.env.PGUSER || 'postgres',
      pgReachable,
      primaryCauseCode,
      errorMessage: summaryAr,
      ...extraContext,
    },
  });

  appendStructuredLog(
    paths.logsDir,
    STRUCTURED_LOG_FILES.service,
    'ERROR',
    `Startup failure diagnosis [${primaryCauseCode}]: ${summaryAr} | task=${JSON.stringify(taskStatus)} | port=${JSON.stringify(portInfo)} | pgReachable=${pgReachable}`
  );

  return {
    primaryCauseCode,
    summaryAr,
    pgReachable,
    taskStatus,
    portInfo,
    startupLogTail,
    diagnosticReportPath: report.reportPath,
  };
}

async function waitForBackendHealth(port = 3000, timeoutMs = 45000, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const logsDir = options.logsDir || null;
  const taskName = options.taskName || null;
  const deadline = Date.now() + timeoutMs;
  const delays = [400, 700, 1000, 1500, 2000];
  let attempt = 0;
  let lastProbe = null;

  while (Date.now() < deadline) {
    attempt += 1;
    const probe = await probeLocalHealth(port, 2500, fetchImpl);
    lastProbe = probe;

    if (logsDir) {
      appendStructuredLog(
        logsDir,
        STRUCTURED_LOG_FILES.healthCheck,
        probe.ok ? 'OK' : 'INFO',
        `Attempt #${attempt} GET http://127.0.0.1:${port}/api/health -> status=${probe.status}, ok=${probe.ok}, service=${probe.payload?.service || 'n/a'}, dbAvailable=${probe.payload?.databaseAvailable ?? 'n/a'}${probe.error ? `, error=${probe.error}` : ''}`
      );
    }

    if (probe.ok && ACCEPTED_SERVICE_NAMES.has(probe.payload?.service)) {
      return { ...probe, attempts: attempt };
    }

    // Fail fast if a foreign non-TEJARTY HTTP service is answering on this port
    if (
      probe.status >= 200 &&
      probe.status < 500 &&
      probe.payload &&
      probe.payload?.service &&
      !ACCEPTED_SERVICE_NAMES.has(probe.payload?.service)
    ) {
      return {
        ok: false,
        status: probe.status,
        code: 'PORT_IN_USE_FOREIGN',
        error: `Another service (${probe.payload.service}) is occupying port ${port}.`,
        payload: probe.payload,
        attempts: attempt,
      };
    }

    // Check early task crash exit after initial grace attempts (or immediately when inspector is injected)
    if (
      typeof options.taskStatusInspector === 'function' &&
      (process.platform !== 'win32' || (taskName && attempt >= 4))
    ) {
      const ts = options.taskStatusInspector(taskName);
      if (ts?.exists && ts.state && ts.state !== 'Running' && Number(ts.lastTaskResult || 0) !== 0 && Number(ts.lastTaskResult || 0) !== 267009) {
        return {
          ok: false,
          status: probe.status,
          code: 'TASK_EXITED_WITH_ERROR',
          taskStatus: ts,
          error: `Task ${taskName || CENTRAL_TASK_NAME} exited early with LastTaskResult=${ts.lastTaskResult}.`,
          attempts: attempt,
        };
      }
    }

    const waitMs = delays[Math.min(attempt - 1, delays.length - 1)];
    await new Promise((r) => setTimeout(r, waitMs));
  }

  return {
    ok: false,
    status: lastProbe?.status || 0,
    code: lastProbe?.status === 503 ? 'DATABASE_UNAVAILABLE' : 'BACKEND_TIMEOUT',
    error: 'Timed out waiting for TEJARTY STORE backend service health.',
    payload: lastProbe?.payload || null,
    attempts: attempt,
  };
}

async function configureBackendService({
  installDir,
  appRoot,
  exePath = null,
  paths = resolveProgramDataPaths(),
  port = 3000,
  logger,
  skipWindowsCommands = false,
} = {}) {
  const resolvedAppRoot = path.resolve(appRoot);
  const resolvedExe =
    exePath ||
    (installDir
      ? fs.existsSync(path.join(installDir, 'TEJARTY STORE.exe')) || !fs.existsSync(path.join(installDir, 'AWLAD SELIM.exe'))
        ? path.join(installDir, 'TEJARTY STORE.exe')
        : path.join(installDir, 'AWLAD SELIM.exe')
      : process.execPath);

  const serviceHostPath = path.join(resolvedAppRoot, 'electron', 'serviceHost.cjs');
  const serverEntryPath = path.join(resolvedAppRoot, 'server', 'index.js');

  const binDir = path.join(paths.containerDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(paths.logsDir, { recursive: true });

  // Pre-flight verification of required entry files before writing/registering launcher & task
  if (!fs.existsSync(serviceHostPath) || !fs.existsSync(serverEntryPath)) {
    const err = new Error(`ملفات تشغيل السيرفر (serviceHost.cjs / server/index.js) مفقودة داخل مسار التثبيت: ${resolvedAppRoot}`);
    err.code = 'MISSING_SERVER_FILES';
    throw err;
  }

  const launcherPath = path.join(binDir, 'start-backend-service.cmd');
  const taskXmlPath = path.join(binDir, 'tejarty-server-task.xml');

  const launcherContent = buildServiceLauncherScript({
    exePath: resolvedExe,
    appRoot: resolvedAppRoot,
    port,
    paths,
  });
  fs.writeFileSync(launcherPath, launcherContent, 'utf8');

  const taskXml = buildScheduledTaskXml({
    launcherPath,
    appRoot: resolvedAppRoot,
  });
  fs.writeFileSync(taskXmlPath, '\ufeff' + taskXml, 'utf16le');

  if (process.platform === 'win32' && !skipWindowsCommands) {
    // Pre-flight verification of required executable before registering Windows task
    if (!fs.existsSync(resolvedExe)) {
      const err = new Error(`تعذر العثور على الملف التنفيذي للبرنامج: ${resolvedExe}`);
      err.code = 'MISSING_EXECUTABLE';
      throw err;
    }

    // Protect %ProgramData%\TEJARTY STORE\bin so non-admin users cannot tamper with the SYSTEM startup script
    spawnSync(
      'icacls.exe',
      [binDir, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '/grant:r', '*S-1-5-32-544:(OI)(CI)F'],
      { windowsHide: true }
    );

    // Stop prior current & legacy scheduled tasks cleanly on upgrade/reinstall (never deletes data)
    for (const tn of [CENTRAL_TASK_NAME, LEGACY_TASK_NAME]) {
      runPowerShell(`Stop-ScheduledTask -TaskName '${tn}' -ErrorAction SilentlyContinue`, { timeoutMs: 15000 });
    }
    appendStructuredLog(paths.logsDir, STRUCTURED_LOG_FILES.service, 'INFO', `Stopped previous tasks (${CENTRAL_TASK_NAME}, ${LEGACY_TASK_NAME}) if running.`);

    // Terminate only lingering TEJARTY/AWLAD serviceHost processes (NEVER kill foreign apps!)
    runPowerShell(
      "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*serviceHost.cjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
      { timeoutMs: 15000 }
    );

    await new Promise((r) => setTimeout(r, 800));

    // Check if an unrelated foreign process is holding the port BEFORE registering/starting
    const prePortInfo = inspectPortListener(port);
    const isForeignOwner =
      Boolean(prePortInfo.inUse) &&
      !/serviceHost\.cjs|TEJARTY STORE|AWLAD SELIM/i.test(`${prePortInfo.processName || ''} ${prePortInfo.commandLine || ''}`);
    if (isForeignOwner) {
      const report = generateDiagnosticReport({ paths, port, extra: { prePortInfo } });
      const err = new Error(
        `المنفذ ${port} مستخدم حاليًا بواسطة برنامج آخر (${prePortInfo.processName || 'عملية خارجية'} PID=${prePortInfo.pid}). يرجى إغلاقه وإعادة المحاولة دون حذف أي بيانات. تقرير التشخيص: ${report.reportPath}`
      );
      err.code = 'PORT_IN_USE_FOREIGN';
      throw err;
    }

    const escapedXml = taskXmlPath.replace(/'/g, "''");
    const regRes = runPowerShell(
      `Register-ScheduledTask -TaskName '${CENTRAL_TASK_NAME}' -Xml (Get-Content -Raw -Encoding Unicode '${escapedXml}') -Force | Out-Null`,
      { timeoutMs: 25000 }
    );
    if (!regRes.ok) {
      appendStructuredLog(paths.logsDir, STRUCTURED_LOG_FILES.service, 'ERROR', `Register-ScheduledTask failed: ${regRes.stderr || regRes.stdout}`);
      throw new Error(`تعذر تسجيل خدمة التشغيل التلقائي (${CENTRAL_TASK_NAME}): ${regRes.stderr || regRes.stdout}`);
    }
    appendStructuredLog(paths.logsDir, STRUCTURED_LOG_FILES.service, 'OK', `Registered Scheduled Task ${CENTRAL_TASK_NAME} -> ${launcherPath}`);

    const startAndWait = async (attemptLabel) => {
      const startRes = runPowerShell(`Start-ScheduledTask -TaskName '${CENTRAL_TASK_NAME}'`, { timeoutMs: 20000 });
      if (!startRes.ok) {
        appendStructuredLog(paths.logsDir, STRUCTURED_LOG_FILES.service, 'ERROR', `Start-ScheduledTask (${attemptLabel}) failed: ${startRes.stderr || startRes.stdout}`);
        throw new Error(`تعذر تشغيل خدمة السيرفر الخلفية (${CENTRAL_TASK_NAME}): ${startRes.stderr || startRes.stdout}`);
      }
      return waitForBackendHealth(port, 45000, {
        logsDir: paths.logsDir,
        taskName: CENTRAL_TASK_NAME,
        taskStatusInspector: inspectScheduledTaskStatus,
      });
    };

    let health = await startAndWait('attempt-1');
    const attempt1Code = health.ok ? 'OK' : health.code || 'FAILED';
    let correctiveAction = 'None';
    let retryResult = 'Not needed';
    if (!health.ok && health.code !== 'PORT_IN_USE_FOREIGN') {
      correctiveAction = `Stopped ${CENTRAL_TASK_NAME} and retried startup once after 1500ms`;
      logger?.warn?.('لم يستجب الخادم في المحاولة الأولى — جارٍ إعادة محاولة تشغيل الخدمة مرة واحدة...');
      appendStructuredLog(paths.logsDir, STRUCTURED_LOG_FILES.service, 'WARN', `Attempt-1 failed (${health.code}); retrying scheduled task once.`);
      runPowerShell(`Stop-ScheduledTask -TaskName '${CENTRAL_TASK_NAME}' -ErrorAction SilentlyContinue`, { timeoutMs: 10000 });
      await new Promise((r) => setTimeout(r, 1500));
      health = await startAndWait('attempt-2');
      retryResult = health.ok ? 'Succeeded on attempt-2' : `Failed on attempt-2 (${health.code || 'FAILED'})`;
    }

    if (!health.ok) {
      const diag = await diagnoseBackendStartupFailure({
        port,
        paths,
        taskName: CENTRAL_TASK_NAME,
        pgHost: process.env.PGHOST || '127.0.0.1',
        pgPort: Number(process.env.PGPORT || 5432),
        extraContext: {
          exePath: resolvedExe,
          appRoot: resolvedAppRoot,
          workingDirectory: resolvedAppRoot,
          serviceHostPath,
          serverEntryPath,
          launcherPath,
          attempt1Result: attempt1Code,
          correctiveAction,
          retryResult,
        },
      });
      const err = new Error(
        `${diag.summaryAr} راجع سجل الخدمة في ${paths.logsDir} (تقرير التشخيص: ${diag.diagnosticReportPath})`
      );
      err.code = diag.primaryCauseCode;
      err.diagnosticReportPath = diag.diagnosticReportPath;
      throw err;
    }

    logger?.success(`تم إعداد وتشغيل خدمة السيرفر التلقائية (${CENTRAL_TASK_NAME}) بنجاح على المنفذ ${port}.`);
    appendStructuredLog(paths.logsDir, STRUCTURED_LOG_FILES.service, 'OK', `Service ${CENTRAL_TASK_NAME} confirmed healthy on port ${port} after ${health.attempts || 1} probe(s).`);
    return {
      ok: true,
      taskName: CENTRAL_TASK_NAME,
      launcherPath,
      taskXmlPath,
      port,
      health: health.payload,
    };
  }

  logger?.info(`تم توليد ملفات إعداد خدمة السيرفر التلقائية (${CENTRAL_TASK_NAME}).`);
  appendStructuredLog(paths.logsDir, STRUCTURED_LOG_FILES.service, 'INFO', `Generated launcher & XML (simulated) for ${CENTRAL_TASK_NAME}.`);
  return {
    ok: true,
    simulated: true,
    taskName: CENTRAL_TASK_NAME,
    launcherPath,
    taskXmlPath,
    port,
  };
}

function buildFirewallCommands(port = 3000) {
  const p = Number(port || 3000);
  const publicSubnetRule = `TEJARTY STORE Central Server LAN Subnet (TCP ${p})`;
  const udpDiscoveryRule = 'TEJARTY STORE LAN Discovery (UDP 41234)';
  const mdnsRule = 'TEJARTY STORE mDNS Discovery (UDP 5353)';
  return {
    ruleName: FIREWALL_RULE_NAME,
    deleteArgs: ['advfirewall', 'firewall', 'delete', 'rule', `name=${FIREWALL_RULE_NAME}`],
    addArgs: [
      'advfirewall',
      'firewall',
      'add',
      'rule',
      `name=${FIREWALL_RULE_NAME}`,
      'dir=in',
      'action=allow',
      'protocol=TCP',
      `localport=${p}`,
      'profile=private,domain',
      'enable=yes',
    ],
    extraRules: [
      {
        ruleName: publicSubnetRule,
        deleteArgs: ['advfirewall', 'firewall', 'delete', 'rule', `name=${publicSubnetRule}`],
        addArgs: [
          'advfirewall',
          'firewall',
          'add',
          'rule',
          `name=${publicSubnetRule}`,
          'dir=in',
          'action=allow',
          'protocol=TCP',
          `localport=${p}`,
          'remoteip=localsubnet',
          'profile=public',
          'enable=yes',
        ],
      },
      {
        ruleName: udpDiscoveryRule,
        deleteArgs: ['advfirewall', 'firewall', 'delete', 'rule', `name=${udpDiscoveryRule}`],
        addArgs: [
          'advfirewall',
          'firewall',
          'add',
          'rule',
          `name=${udpDiscoveryRule}`,
          'dir=in',
          'action=allow',
          'protocol=UDP',
          'localport=41234',
          'remoteip=localsubnet',
          'profile=private,domain,public',
          'enable=yes',
        ],
      },
      {
        ruleName: mdnsRule,
        deleteArgs: ['advfirewall', 'firewall', 'delete', 'rule', `name=${mdnsRule}`],
        addArgs: [
          'advfirewall',
          'firewall',
          'add',
          'rule',
          `name=${mdnsRule}`,
          'dir=in',
          'action=allow',
          'protocol=UDP',
          'localport=5353',
          'remoteip=localsubnet',
          'profile=private,domain,public',
          'enable=yes',
        ],
      },
    ],
  };
}

async function configureLocalNetworkAndFirewall({
  port = 3000,
  paths = resolveProgramDataPaths(),
  logger,
  skipWindowsCommands = false,
} = {}) {
  const fw = buildFirewallCommands(port);
  let firewallApplied = false;

  if (process.platform === 'win32' && !skipWindowsCommands) {
    spawnSync('netsh.exe', fw.deleteArgs, { encoding: 'utf8', windowsHide: true });
    const addRes = spawnSync('netsh.exe', fw.addArgs, { encoding: 'utf8', windowsHide: true });
    if (addRes.status !== 0) {
      throw new Error(
        `تعذر إضافة استثناء جدار الحماية (Windows Firewall) للمنفذ TCP ${port}: ${(addRes.stderr || addRes.stdout || '').trim()}`
      );
    }
    for (const extra of fw.extraRules || []) {
      spawnSync('netsh.exe', extra.deleteArgs, { encoding: 'utf8', windowsHide: true });
      spawnSync('netsh.exe', extra.addArgs, { encoding: 'utf8', windowsHide: true });
    }
    firewallApplied = true;
    logger?.success(
      `تم فتح المنافذ المحلية (TCP ${port} + UDP 41234 / 5353 للاكتشاف التلقائي) في جدار حماية Windows مع إبقاء منفذ PostgreSQL 5432 مغلقًا.`
    );
  } else {
    logger?.info(`تم تجهيز قواعد جدار الحماية (${fw.ruleName} + UDP 41234/5353) ومنع التعرض الخارجي لمنفذ 5432.`);
  }

  const netStatus = writeNetworkStatusSnapshot({ paths, port });
  logger?.success(
    `تم اكتشاف عنوان الشبكة المحلية النشط: ${netStatus.primaryLanUrl} (الجهاز: ${netStatus.hostname})`
  );

  return {
    ok: true,
    firewallRuleName: fw.ruleName,
    extraFirewallRules: (fw.extraRules || []).map((r) => r.ruleName),
    firewallApplied,
    networkStatus: netStatus,
  };
}

async function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function verifyLiveConnection({
  port = 3000,
  paths = resolveProgramDataPaths(),
  logger,
  fetchImpl = globalThis.fetch,
} = {}) {
  const baseUrl = `http://127.0.0.1:${Number(port || 3000)}`;
  const healthRes = await fetchWithTimeout(fetchImpl, `${baseUrl}/api/health`, {
    headers: { Accept: 'application/json' },
  }, 5000);
  const health = await healthRes.json().catch(() => null);

  appendStructuredLog(
    paths.logsDir,
    STRUCTURED_LOG_FILES.healthCheck,
    healthRes.ok && health?.ok ? 'OK' : 'ERROR',
    `verifyLiveConnection ${baseUrl}/api/health -> HTTP ${healthRes.status}, ok=${health?.ok}, mode=${health?.mode}, dbAvailable=${health?.databaseAvailable}`
  );

  if (!healthRes.ok || !health?.ok || !ACCEPTED_SERVICE_NAMES.has(health?.service)) {
    throw new Error(`فشل فحص صحة السيرفر (${healthRes.status}): الخدمة لا تستجيب بالصورة المتوقعة.`);
  }
  if (!health.strictMode || !health.databaseAvailable || health.mode !== 'postgresql-enterprise') {
    throw new Error(
      `فشل فحص اتصال PostgreSQL الصارم (mode=${health.mode}, strictMode=${health.strictMode}, databaseAvailable=${health.databaseAvailable}).`
    );
  }

  const authRes = await fetchWithTimeout(fetchImpl, `${baseUrl}/api/auth/status`, {
    headers: { Accept: 'application/json' },
  }, 5000);
  const authStatus = await authRes.json().catch(() => null);
  if (!authRes.ok || !authStatus?.ok) {
    throw new Error(`فشل فحص نقطة المصادقة (/api/auth/status): HTTP ${authRes.status}`);
  }

  const netStatus = writeNetworkStatusSnapshot({ paths, port });
  let lanReachable = false;
  let lanProbeStatus = 0;
  let lanWarning = null;
  if (netStatus.primaryLanIp) {
    try {
      const lanProbe = await fetchWithTimeout(fetchImpl, `${netStatus.primaryLanUrl}/api/health`, {
        headers: { Accept: 'application/json' },
      }, 4000);
      lanProbeStatus = Number(lanProbe?.status || 0);
      const lanBody = lanProbe?.ok ? await lanProbe.json().catch(() => null) : null;
      lanReachable = Boolean(lanProbe?.ok && lanBody?.ok && ACCEPTED_SERVICE_NAMES.has(lanBody?.service));
      if (!lanReachable) {
        lanWarning = `تعذر التحقق من الوصول عبر عنوان الشبكة المحلية (${netStatus.primaryLanUrl}) — تأكد من قاعدة جدار الحماية TCP ${port}.`;
      }
    } catch (err) {
      lanReachable = false;
      lanWarning = `عنوان الشبكة المحلية (${netStatus.primaryLanUrl}) غير قابل للوصول حالياً: ${err?.message || 'connection failed'}`;
    }
  } else {
    lanWarning = 'لم يتم اكتشاف عنوان شبكة محلية (Wi-Fi / Ethernet) على الجهاز حتى الآن.';
  }

  if (lanReachable) {
    logger?.success(
      `اكتمل اختبار الاتصال الحي: PostgreSQL (${health.mode}) متصل | السيرفر المحلي يعمل على ${baseUrl} | الشبكة المحلية مؤكدة: ${netStatus.primaryLanUrl}`
    );
  } else {
    logger?.warn?.(
      `السيرفر المحلي متصل على ${baseUrl} وقاعدة البيانات (${health.mode}) تعمل، ولكن ${lanWarning}`
    );
  }

  return {
    ok: true,
    health,
    authStatus,
    networkStatus: netStatus,
    lanReachable,
    lanProbeStatus,
    lanWarning,
    needsFirstAdminSetup: Boolean(authStatus.needsAdminSetup) && Number(authStatus.usersCount || 0) === 0,
  };
}

function ensureDesktopAndStartMenuShortcuts({ installDir, exePath, appRoot, logger, skipWindowsCommands = false } = {}) {
  if (process.platform !== 'win32' || skipWindowsCommands) {
    return { ok: true, simulated: true };
  }
  const defaultExePath =
    installDir
      ? fs.existsSync(path.join(installDir, 'TEJARTY STORE.exe')) || !fs.existsSync(path.join(installDir, 'AWLAD SELIM.exe'))
        ? path.join(installDir, 'TEJARTY STORE.exe')
        : path.join(installDir, 'AWLAD SELIM.exe')
      : path.join(path.dirname(process.execPath), 'TEJARTY STORE.exe');
  const targetExe = (exePath || defaultExePath).replace(/'/g, "''");
  const workDir = (installDir || path.dirname(process.execPath)).replace(/'/g, "''");
  const iconCandidate = path.join(appRoot || process.cwd(), 'build', 'icon.ico');
  const iconLoc = fs.existsSync(iconCandidate) ? iconCandidate.replace(/'/g, "''") : targetExe;

  const psScript = `
$ErrorActionPreference = 'Stop'
$shell = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath('CommonDesktopDirectory')
$startMenu = Join-Path ([Environment]::GetFolderPath('CommonPrograms')) 'تجارتي ستور'
if (-not (Test-Path $startMenu)) { New-Item -ItemType Directory -Path $startMenu -Force | Out-Null }
foreach ($lnkPath in @((Join-Path $desktop 'تجارتي ستور.lnk'), (Join-Path $startMenu 'تجارتي ستور.lnk'))) {
  $sc = $shell.CreateShortcut($lnkPath)
  $sc.TargetPath = '${targetExe}'
  $sc.WorkingDirectory = '${workDir}'
  $sc.IconLocation = '${iconLoc},0'
  $sc.Description = 'شركة تجارتي ستور لتجارة الجملة والتوزيع - TEJARTY STORE'
  $sc.Save()
}
`;
  const res = runPowerShell(psScript, { timeoutMs: 20000 });
  if (!res.ok) {
    logger?.warn(`تعذر إنشاء بعض الاختصارات: ${res.stderr || res.stdout}`);
    return { ok: false, error: res.stderr || res.stdout };
  }
  logger?.success('تم تأكيد اختصارات سطح المكتب وقائمة ابدأ (تجارتي ستور).');
  return { ok: true };
}

async function finalizeInstallation({
  installDir,
  appRoot,
  exePath = null,
  paths = resolveProgramDataPaths(),
  port = 3000,
  pgInfo = {},
  migrationResult = {},
  liveCheckResult = {},
  appVersion = '3.0.0',
  logger,
  skipWindowsCommands = false,
} = {}) {
  ensureDesktopAndStartMenuShortcuts({ installDir, exePath, appRoot, logger, skipWindowsCommands });

  let existingManifest = null;
  if (fs.existsSync(paths.installManifestPath)) {
    try {
      existingManifest = JSON.parse(fs.readFileSync(paths.installManifestPath, 'utf8'));
    } catch {
      existingManifest = null;
    }
  }

  const { resolveUnifiedPgConfig } = require('./dpapiVault.cjs');
  const unifiedPg = resolveUnifiedPgConfig({
    env: process.env,
    pgHost: pgInfo?.host || pgInfo?.pgHost || null,
    pgPort: pgInfo?.port ?? pgInfo?.pgPort ?? null,
    pgDatabase: pgInfo?.database || pgInfo?.pgDatabase || null,
    pgUser: pgInfo?.appUser || pgInfo?.pgUser || null,
  });

  const now = new Date().toISOString();
  const manifest = {
    appName: 'TEJARTY STORE',
    version: appVersion,
    installedAt: existingManifest?.installedAt || now,
    updatedAt: now,
    installDir: installDir || path.dirname(exePath || process.execPath),
    appRoot: appRoot || process.cwd(),
    port: Number(port || 3000),
    serviceTaskName: CENTRAL_TASK_NAME,
    firewallRuleName: FIREWALL_RULE_NAME,
    postgres: {
      serviceName: pgInfo.serviceName || 'postgresql-x64-16',
      version: pgInfo.version || '16',
      host: unifiedPg.pgHost,
      port: unifiedPg.pgPort,
      database: unifiedPg.pgDatabase,
      appUser: unifiedPg.pgUser,
      bindAddress: unifiedPg.pgHost === '127.0.0.1' ? '127.0.0.1' : unifiedPg.pgHost,
    },
    tablesVerified: Number(migrationResult.tableCount || 0),
    primaryLanUrl: liveCheckResult?.networkStatus?.primaryLanUrl || `http://127.0.0.1:${port}`,
    needsFirstAdminSetup: Boolean(liveCheckResult?.needsFirstAdminSetup),
  };

  fs.mkdirSync(paths.containerDir, { recursive: true });
  const tmp = `${paths.installManifestPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2), 'utf8');
  fs.renameSync(tmp, paths.installManifestPath);

  logger?.success('اكتمل التثبيت والتهيئة بنجاح وأصبح برنامج تجارتي ستور جاهزًا للعمل فورًا.');
  return {
    ok: true,
    manifest,
    manifestPath: paths.installManifestPath,
  };
}

module.exports = {
  CENTRAL_TASK_NAME,
  LEGACY_TASK_NAME,
  FIREWALL_RULE_NAME,
  isPrivateLanIpv4,
  detectPrimaryLanIps,
  writeNetworkStatusSnapshot,
  buildServiceLauncherScript,
  buildScheduledTaskXml,
  buildFirewallCommands,
  probeLocalHealth,
  waitForBackendHealth,
  inspectPortListener,
  inspectScheduledTaskStatus,
  diagnoseBackendStartupFailure,
  configureBackendService,
  configureLocalNetworkAndFirewall,
  verifyLiveConnection,
  ensureDesktopAndStartMenuShortcuts,
  finalizeInstallation,
};
