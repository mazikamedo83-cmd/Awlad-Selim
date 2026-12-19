const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolveProgramDataPaths } = require('./dpapiVault.cjs');
const { runPowerShell } = require('./postgresProvisioner.cjs');

const CENTRAL_TASK_NAME = 'TEJARTY_STORE_Central_Server';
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
  const serviceHostPath = path.join(appRoot, 'electron', 'serviceHost.cjs');
  return [
    '@echo off',
    'setlocal enableextensions',
    'set ELECTRON_RUN_AS_NODE=1',
    'set NODE_ENV=production',
    'set AWLAD_REQUIRE_POSTGRES=true',
    'set AWLAD_IS_PACKAGED=true',
    'set AWLAD_ELECTRON=true',
    'set AWLAD_BACKGROUND_SERVICE=true',
    `set PORT=${Number(port || 3000)}`,
    `set API_PORT=${Number(port || 3000)}`,
    `set AWLAD_PROGRAM_DATA_ROOT=${paths.baseRoot}`,
    `cd /d "${appRoot}"`,
    `"${exePath}" "${serviceHostPath}"`,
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

async function probeLocalHealth(port = 3000, timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${Number(port)}/api/health`, {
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

async function waitForBackendHealth(port = 3000, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const probe = await probeLocalHealth(port, 2000);
    if (probe.ok && ACCEPTED_SERVICE_NAMES.has(probe.payload?.service)) {
      return probe;
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  return { ok: false, status: 0, error: 'Timed out waiting for TEJARTY STORE backend service health.' };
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

  const binDir = path.join(paths.containerDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const launcherPath = path.join(binDir, 'start-backend-service.cmd');
  const taskXmlPath = path.join(binDir, 'awlad-server-task.xml');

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
    // Protect %ProgramData%\AWLAD SELIM\bin so non-admin users cannot tamper with the SYSTEM startup script
    spawnSync(
      'icacls.exe',
      [binDir, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '/grant:r', '*S-1-5-32-544:(OI)(CI)F'],
      { windowsHide: true }
    );

    // Stop prior instance on upgrade/reinstall cleanly before re-registering
    runPowerShell(
      `Stop-ScheduledTask -TaskName '${CENTRAL_TASK_NAME}' -ErrorAction SilentlyContinue`,
      { timeoutMs: 15000 }
    );

    // Terminate any lingering serviceHost process holding port 3000 from an older version
    runPowerShell(
      "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*serviceHost.cjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
      { timeoutMs: 15000 }
    );

    const escapedXml = taskXmlPath.replace(/'/g, "''");
    const regRes = runPowerShell(
      `Register-ScheduledTask -TaskName '${CENTRAL_TASK_NAME}' -Xml (Get-Content -Raw -Encoding Unicode '${escapedXml}') -Force | Out-Null`,
      { timeoutMs: 25000 }
    );
    if (!regRes.ok) {
      throw new Error(`تعذر تسجيل خدمة التشغيل التلقائي (${CENTRAL_TASK_NAME}): ${regRes.stderr || regRes.stdout}`);
    }

    const startRes = runPowerShell(
      `Start-ScheduledTask -TaskName '${CENTRAL_TASK_NAME}'`,
      { timeoutMs: 20000 }
    );
    if (!startRes.ok) {
      throw new Error(`تعذر تشغيل خدمة السيرفر الخلفية (${CENTRAL_TASK_NAME}): ${startRes.stderr || startRes.stdout}`);
    }

    const health = await waitForBackendHealth(port, 30000);
    if (!health.ok) {
      throw new Error(
        `تم تسجيل خدمة السيرفر ولكن الخادم الخلفي لم يستجب على المنفذ ${port}. راجع سجل الخدمة في ${paths.logsDir}`
      );
    }

    logger?.success(`تم إعداد وتشغيل خدمة السيرفر التلقائية (${CENTRAL_TASK_NAME}) بنجاح على المنفذ ${port}.`);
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

async function verifyLiveConnection({
  port = 3000,
  paths = resolveProgramDataPaths(),
  logger,
  fetchImpl = globalThis.fetch,
} = {}) {
  const baseUrl = `http://127.0.0.1:${Number(port || 3000)}`;
  const healthRes = await fetchImpl(`${baseUrl}/api/health`, {
    headers: { Accept: 'application/json' },
  });
  const health = await healthRes.json().catch(() => null);

  if (!healthRes.ok || !health?.ok || !ACCEPTED_SERVICE_NAMES.has(health?.service)) {
    throw new Error(`فشل فحص صحة السيرفر (${healthRes.status}): الخدمة لا تستجيب بالصورة المتوقعة.`);
  }
  if (!health.strictMode || !health.databaseAvailable || health.mode !== 'postgresql-enterprise') {
    throw new Error(
      `فشل فحص اتصال PostgreSQL الصارم (mode=${health.mode}, strictMode=${health.strictMode}, databaseAvailable=${health.databaseAvailable}).`
    );
  }

  const authRes = await fetchImpl(`${baseUrl}/api/auth/status`, {
    headers: { Accept: 'application/json' },
  });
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
      const lanProbe = await fetchImpl(`${netStatus.primaryLanUrl}/api/health`, {
        headers: { Accept: 'application/json' },
      });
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
  FIREWALL_RULE_NAME,
  isPrivateLanIpv4,
  detectPrimaryLanIps,
  writeNetworkStatusSnapshot,
  buildServiceLauncherScript,
  buildScheduledTaskXml,
  buildFirewallCommands,
  probeLocalHealth,
  waitForBackendHealth,
  configureBackendService,
  configureLocalNetworkAndFirewall,
  verifyLiveConnection,
  ensureDesktopAndStartMenuShortcuts,
  finalizeInstallation,
};
