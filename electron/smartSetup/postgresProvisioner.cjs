const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const https = require('node:https');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { spawnSync, spawn } = require('node:child_process');
const {
  resolveProgramDataPaths,
  resolveUnifiedPgConfig,
  normalizePgIdentifier,
  normalizePgPort,
  normalizePgPasswordValue,
  hardenSecretsDirectoryWindows,
  inspectRuntimeCredentialState,
  generateStrongSecret,
  saveProtectedDatabaseConfig,
  readProtectedDatabaseSecrets,
  readEnvFileIntoEnv,
  applyProtectedRuntimeToEnv,
} = require('./dpapiVault.cjs');

const PINNED_PG_DOWNLOAD = {
  version: '16.16-2',
  majorVersion: 16,
  url: 'https://get.enterprisedb.com/postgresql/postgresql-16.16-2-windows-x64.exe',
  sha256: 'dd526f2d32c9acc1cb54dee8d7265e7b8e12519934731201df13eb0c2c58e128',
  fileName: 'postgresql-16.16-2-windows-x64.exe',
  minBytes: 100 * 1024 * 1024,
};

const TRUSTED_PG_RELEASES = new Map([
  [PINNED_PG_DOWNLOAD.fileName.toLowerCase(), PINNED_PG_DOWNLOAD],
]);

function resolveTrustedSha256ForFilename(fileName) {
  const rec = TRUSTED_PG_RELEASES.get(String(fileName || '').trim().toLowerCase());
  return rec ? rec.sha256 : null;
}

function isValidPg16X64Filename(fileName) {
  return /^postgresql-16\.\d+-\d+-windows-x64\.exe$/i.test(String(fileName || '').trim());
}

function resolveWindowsPowerShellExe() {
  const candidates = [
    process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '',
    process.env.WINDIR ? path.join(process.env.WINDIR, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '',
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

function extractJsonFromPowerShellOutput(raw) {
  const cleaned = String(raw || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    // PowerShell profiles or localized warnings can prepend text before JSON
  }
  const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if ((line.startsWith('{') && line.endsWith('}')) || (line.startsWith('[') && line.endsWith(']'))) {
      try {
        return JSON.parse(line);
      } catch {
        // try earlier lines or brace scan
      }
    }
  }
  const firstObj = cleaned.indexOf('{');
  const lastObj = cleaned.lastIndexOf('}');
  if (firstObj >= 0 && lastObj > firstObj) {
    try {
      return JSON.parse(cleaned.slice(firstObj, lastObj + 1));
    } catch {
      return null;
    }
  }
  return null;
}

function runPowerShell(script, { timeoutMs = 60000 } = {}) {
  const wrappedScript = [
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "$OutputEncoding = [System.Text.Encoding]::UTF8",
    "$ProgressPreference = 'SilentlyContinue'",
    String(script || ''),
  ].join('; ');
  const res = spawnSync(
    resolveWindowsPowerShellExe(),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', wrappedScript],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    }
  );
  return {
    ok: res.status === 0,
    status: res.status,
    stdout: String(res.stdout || '').replace(/^\uFEFF/, '').trim(),
    stderr: String(res.stderr || '').trim(),
  };
}

function testTcpPort(host, port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(Number(port), host);
  });
}

function quotePgLiteral(value) {
  return `'${String(value ?? '').replace(/'/g, "''")}'`;
}

function quotePgIdent(ident) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(String(ident || ''))) {
    throw new Error(`Invalid SQL identifier: ${ident}`);
  }
  return `"${ident}"`;
}

function checkIsAdminWindows() {
  if (process.platform !== 'win32') return false;
  const res = spawnSync('net.exe', ['session'], { encoding: 'utf8', windowsHide: true });
  return res.status === 0;
}

function parseVersionNumber(verStr) {
  const cleaned = String(verStr || '').replace(/\bx(?:64|86)\b/gi, ' ');
  const m = cleaned.match(/(\d+)(?:\.(\d+))?/);
  if (!m) return { major: 0, minor: 0, raw: '' };
  return {
    major: Number(m[1] || 0),
    minor: Number(m[2] || 0),
    raw: m[0],
  };
}

function compareVersionDesc(a, b) {
  const pa = parseVersionNumber(a);
  const pb = parseVersionNumber(b);
  if (pb.major !== pa.major) return pb.major - pa.major;
  if (pb.minor !== pa.minor) return pb.minor - pa.minor;
  return String(b || '').localeCompare(String(a || ''));
}

function readPortFromPostgresqlConf(dataDir) {
  if (!dataDir) return 5432;
  let resolvedPort = 5432;
  // PostgreSQL loads postgresql.conf first and overrides with postgresql.auto.conf
  for (const fileName of ['postgresql.conf', 'postgresql.auto.conf']) {
    const confPath = path.join(dataDir, fileName);
    if (!fs.existsSync(confPath)) continue;
    try {
      const raw = fs.readFileSync(confPath, 'utf8');
      const regex = /^\s*port\s*=\s*'?(\d+)'?/gm;
      let match;
      while ((match = regex.exec(raw)) !== null) {
        const p = Number(match[1]);
        if (p >= 1024 && p <= 65535) {
          resolvedPort = p;
        }
      }
    } catch {
      // ignore unreadable conf file
    }
  }
  return resolvedPort;
}

function hardenPostgresqlListenAddress(dataDir, logger) {
  if (!dataDir) return;
  const confPath = path.join(dataDir, 'postgresql.conf');
  if (!fs.existsSync(confPath)) return;
  try {
    const raw = fs.readFileSync(confPath, 'utf8');
    if (/^\s*listen_addresses\s*=\s*'localhost'/m.test(raw)) return;
    let updated = raw;
    if (/^\s*#?\s*listen_addresses\s*=.*$/m.test(updated)) {
      updated = updated.replace(/^\s*#?\s*listen_addresses\s*=.*$/m, "listen_addresses = 'localhost'");
    } else {
      updated += "\nlisten_addresses = 'localhost'\n";
    }
    fs.writeFileSync(confPath, updated, 'utf8');
    logger?.info('تم تقييد استماع PostgreSQL على localhost (127.0.0.1) فقط ومنع التعرض الخارجي.');
  } catch (err) {
    logger?.warn(`تعذر تعديل listen_addresses في postgresql.conf: ${err.message}`);
  }
}

async function checkSystemRequirements({ paths = resolveProgramDataPaths(), logger }) {
  if (process.platform !== 'win32') {
    throw new Error('مثبت Windows يعمل على نظام Microsoft Windows 10/11 (64-bit) فقط.');
  }
  if (process.arch !== 'x64') {
    throw new Error(`المعمارية الحالية (${process.arch}) غير مدعومة؛ يتطلب النظام معمارية Windows 64-bit (x64).`);
  }

  const osCheck = runPowerShell(
    "$os = Get-CimInstance Win32_OperatingSystem; [PSCustomObject]@{Caption=$os.Caption;Version=$os.Version;Build=[int]$os.BuildNumber} | ConvertTo-Json -Compress"
  );
  let osInfo = { Caption: 'Windows', Version: '10.0', Build: 0 };
  if (osCheck.ok && osCheck.stdout) {
    try {
      osInfo = JSON.parse(osCheck.stdout);
    } catch {
      // ignore parse fallback
    }
  }
  if (osInfo.Build && Number(osInfo.Build) < 10240) {
    throw new Error(`إصدار Windows الحالي (${osInfo.Caption} Build ${osInfo.Build}) قديم. يتطلب البرنامج Windows 10 أو Windows 11 64-bit.`);
  }

  const isAdmin = checkIsAdminWindows();
  if (!isAdmin) {
    throw new Error(
      'يتطلب التثبيت التلقائي لـ PostgreSQL وإعداد خدمة Windows وجدار الحماية صلاحيات المسؤول (Run as Administrator).'
    );
  }

  const driveLetter = path.parse(paths.containerDir).root.replace(/[:\\/]+/g, '') || 'C';
  const diskRes = runPowerShell(
    `$d = Get-PSDrive -Name '${driveLetter}'; [math]::Round($d.Free / 1MB)`
  );
  const freeMb = Number(diskRes.stdout || 0);
  const hasPrevInstall = fs.existsSync(paths.installManifestPath) || fs.existsSync(paths.credentialsVaultPath);
  const requiredMb = hasPrevInstall ? 300 : 1500;
  if (freeMb > 0 && freeMb < requiredMb) {
    throw new Error(
      `المساحة المتاحة على القرص (${driveLetter}:) هي ${freeMb} ميجابايت فقط، بينما يتطلب التثبيت ${requiredMb} ميجابايت على الأقل.`
    );
  }

  fs.mkdirSync(paths.containerDir, { recursive: true });
  fs.mkdirSync(paths.logsDir, { recursive: true });
  fs.mkdirSync(paths.configDir, { recursive: true });
  fs.mkdirSync(paths.cacheDir, { recursive: true });

  let previousManifest = null;
  if (fs.existsSync(paths.installManifestPath)) {
    try {
      previousManifest = JSON.parse(fs.readFileSync(paths.installManifestPath, 'utf8'));
    } catch {
      previousManifest = null;
    }
  }

  logger?.success(
    `فحص المتطلبات ناجح: ${osInfo.Caption} (x64) | المساحة الحرة: ${freeMb || 'غير محدد'} MB | ترقية/إعادة تثبيت: ${hasPrevInstall ? 'نعم' : 'تثبيت جديد'}`
  );

  return {
    ok: true,
    osInfo,
    freeMb,
    isAdmin,
    hasPrevInstall,
    previousManifest,
  };
}

function checkInternetHttpsReachable(targetUrl = 'https://get.enterprisedb.com') {
  return new Promise((resolve) => {
    const req = https.request(
      targetUrl,
      { method: 'HEAD', timeout: 8000 },
      (res) => {
        res.resume();
        resolve(Boolean(res.statusCode && res.statusCode < 500));
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
    req.end();
  });
}

function selectBestPostgreSqlInstance(services = [], installs = []) {
  const norm = (v) => String(v || '').trim().toLowerCase();
  const candidates = [];

  for (const svc of services) {
    const svcId = norm(svc?.Name);
    const svcBaseDir = norm(extractBaseDirFromPathName(svc?.PathName));
    const matchedInst =
      installs.find((inst) => (svcId && norm(inst?.ServiceId) === svcId) || (svcBaseDir && norm(inst?.BaseDir) === svcBaseDir)) ||
      null;
    const verRaw = matchedInst?.Version || svc?.Name || '';
    const parsedVer = parseVersionNumber(verRaw);
    candidates.push({
      service: svc,
      install: matchedInst,
      majorVersion: parsedVer.major,
      isRunning: norm(svc?.State) === 'running',
      compatible: parsedVer.major === 0 || parsedVer.major >= 12,
    });
  }

  for (const inst of installs) {
    const instId = norm(inst?.ServiceId);
    const instBase = norm(inst?.BaseDir);
    const alreadyPaired = candidates.some(
      (c) =>
        (instId && norm(c.service?.Name) === instId) ||
        (instBase && norm(extractBaseDirFromPathName(c.service?.PathName)) === instBase) ||
        c.install === inst
    );
    if (!alreadyPaired) {
      const parsedVer = parseVersionNumber(inst?.Version || '');
      candidates.push({
        service: null,
        install: inst,
        majorVersion: parsedVer.major,
        isRunning: false,
        compatible: parsedVer.major === 0 || parsedVer.major >= 12,
      });
    }
  }

  if (candidates.length === 0) {
    return { found: false, compatible: false, service: null, install: null };
  }

  const scoreCandidate = (c) =>
    (c.compatible ? 10000 : 0) +
    (c.isRunning ? 1000 : 0) +
    (c.service ? 100 : 0) +
    (Number(c.majorVersion) || 0);

  candidates.sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
  const best = candidates[0];
  return {
    found: true,
    compatible: best.compatible,
    service: best.service,
    install: best.install,
    majorVersion: best.majorVersion,
    allCandidates: candidates,
  };
}

function expandWindowsEnvVars(rawPath) {
  return String(rawPath || '').replace(/%([^%]+)%/g, (full, name) => {
    const key = String(name || '');
    if (process.env[key]) return process.env[key];
    const upperKey = Object.keys(process.env).find((k) => k.toLowerCase() === key.toLowerCase());
    return upperKey ? process.env[upperKey] : full;
  });
}

function checkWindowsServiceExists(serviceName) {
  if (process.platform !== 'win32' || !serviceName) return false;
  const res = spawnSync('sc.exe', ['query', serviceName], { encoding: 'utf8', windowsHide: true });
  return res.status === 0;
}

function scanFilesystemPostgresInstalls() {
  const found = [];
  const seenBaseDirs = new Set();

  const registerBinDir = (binDirRaw, inferredVersion = '') => {
    const binDir = path.normalize(String(binDirRaw || '').trim());
    if (!binDir) return;
    const psqlExe = path.join(binDir, 'psql.exe');
    const pgCtlExe = path.join(binDir, 'pg_ctl.exe');
    const postgresExe = path.join(binDir, 'postgres.exe');
    if (!fs.existsSync(psqlExe) && !fs.existsSync(pgCtlExe) && !fs.existsSync(postgresExe)) {
      return;
    }
    const baseDir = path.basename(binDir).toLowerCase() === 'bin' ? path.dirname(binDir) : binDir;
    const normKey = baseDir.toLowerCase();
    if (seenBaseDirs.has(normKey)) return;
    seenBaseDirs.add(normKey);

    const verName = inferredVersion || path.basename(baseDir) || '';
    const parsedVer = parseVersionNumber(verName);
    found.push({
      Version: parsedVer.raw || verName,
      BaseDir: baseDir,
      DataDir: path.join(baseDir, 'data'),
      ServiceId: parsedVer.major > 0 ? `postgresql-x64-${parsedVer.major}` : '',
    });
  };

  for (const envBin of [process.env.AWLAD_PG_BIN, process.env.PGBIN]) {
    if (envBin) registerBinDir(envBin);
  }

  const rootParents = Array.from(
    new Set(
      [
        process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'PostgreSQL') : '',
        process.env['ProgramFiles(x86)'] ? path.join(process.env['ProgramFiles(x86)'], 'PostgreSQL') : '',
        'C:\\Program Files\\PostgreSQL',
        'C:\\Program Files (x86)\\PostgreSQL',
        'D:\\Program Files\\PostgreSQL',
        'C:\\PostgreSQL',
        'D:\\PostgreSQL',
      ].filter(Boolean)
    )
  );

  for (const rootDir of rootParents) {
    try {
      if (!fs.existsSync(rootDir)) continue;
      // Direct portable layout (rootDir\bin\psql.exe)
      registerBinDir(path.join(rootDir, 'bin'), path.basename(rootDir));
      const dirs = fs
        .readdirSync(rootDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort(compareVersionDesc);
      for (const verDir of dirs) {
        registerBinDir(path.join(rootDir, verDir, 'bin'), verDir);
      }
    } catch {
      // ignore inaccessible directories
    }
  }

  if (process.platform === 'win32') {
    for (const exe of ['pg_ctl.exe', 'psql.exe']) {
      try {
        const whereRes = spawnSync('where.exe', [exe], { encoding: 'utf8', windowsHide: true });
        if (whereRes.status === 0 && whereRes.stdout) {
          for (const line of String(whereRes.stdout).split(/\r?\n/)) {
            const p = line.trim();
            if (p && fs.existsSync(p)) {
              registerBinDir(path.dirname(p));
            }
          }
        }
      } catch {
        // ignore where.exe failure
      }
    }
  }

  return found;
}

async function ensureLocalPostgresRunning({ port = 5432, host = '127.0.0.1', logger } = {}) {
  const cleanHost = String(host || '127.0.0.1').trim().toLowerCase();
  const isLoopback = cleanHost === '127.0.0.1' || cleanHost === 'localhost' || cleanHost === '::1';
  const targetPort = Number(port || 5432);
  if (!isLoopback) return { ok: true, remote: true };

  if (await testTcpPort('127.0.0.1', targetPort, 1200)) {
    return { ok: true, alreadyRunning: true, port: targetPort };
  }

  if (process.platform !== 'win32') {
    return { ok: false, reason: 'not_win32', port: targetPort };
  }

  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
$services = @(Get-CimInstance Win32_Service | Where-Object {
  $_.Name -like '*postgres*' -or $_.DisplayName -like '*PostgreSQL*' -or $_.PathName -like '*pg_ctl.exe*' -or $_.PathName -like '*postgres.exe*'
} | Select-Object Name, DisplayName, State, PathName)
[PSCustomObject]@{ services = $services } | ConvertTo-Json -Depth 3 -Compress
`;
  const psOut = runPowerShell(psScript, { timeoutMs: 15000 });
  const parsed = extractJsonFromPowerShellOutput(psOut.stdout) || {};
  const services = Array.isArray(parsed.services) ? parsed.services : parsed.services ? [parsed.services] : [];
  const selection = selectBestPostgreSqlInstance(services, []);
  const svcName = selection?.service?.Name || services[0]?.Name || '';
  if (svcName && String(selection?.service?.State || '').trim().toLowerCase() !== 'running') {
    logger?.info?.(`جارٍ تشغيل خدمة PostgreSQL المحلية (${svcName})...`);
    spawnSync('sc.exe', ['config', svcName, 'start=', 'auto'], { windowsHide: true });
    let started = runPowerShell(`Start-Service -Name '${svcName.replace(/'/g, "''")}'`, { timeoutMs: 30000 }).ok;
    if (!started) {
      const scStart = spawnSync('sc.exe', ['start', svcName], { encoding: 'utf8', windowsHide: true });
      started = scStart.status === 0;
    }
    if (started) {
      const tcpLive = await waitForPostgresTcp({ host: '127.0.0.1', port: targetPort, timeoutMs: 15000 });
      return { ok: tcpLive, started: true, serviceName: svcName, port: targetPort };
    }
  }

  return { ok: await testTcpPort('127.0.0.1', targetPort, 1200), serviceName: svcName, port: targetPort };
}

async function detectPostgreSQL({ paths = resolveProgramDataPaths(), logger }) {
  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
$services = @(Get-CimInstance Win32_Service | Where-Object {
  $_.Name -like '*postgres*' -or $_.DisplayName -like '*PostgreSQL*' -or $_.PathName -like '*pg_ctl.exe*' -or $_.PathName -like '*postgres.exe*'
} | Select-Object Name, DisplayName, State, StartMode, PathName)
$regRoots = @(
  'HKLM:\\SOFTWARE\\PostgreSQL\\Installations\\*',
  'HKLM:\\SOFTWARE\\WOW6432Node\\PostgreSQL\\Installations\\*'
)
$installs = @()
foreach ($r in $regRoots) {
  Get-ItemProperty -Path $r | ForEach-Object {
    $installs += [PSCustomObject]@{
      Key = $_.PSChildName
      Version = $_.Version
      BaseDir = $_.'Base Directory'
      DataDir = $_.'Data Directory'
      ServiceId = $_.'Service ID'
    }
  }
}
Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\PostgreSQL\\Services\\*' | ForEach-Object {
  $installs += [PSCustomObject]@{
    Key = $_.PSChildName
    Version = $_.Version
    BaseDir = $_.'Base Directory'
    DataDir = $_.'Data Directory'
    ServiceId = ($_.PSChildName)
  }
}
$procs = @(Get-CimInstance Win32_Process -Filter "Name = 'postgres.exe'" | Select-Object ProcessId, ExecutablePath, CommandLine)
[PSCustomObject]@{
  services = $services
  installs = $installs
  processes = $procs
} | ConvertTo-Json -Depth 4 -Compress
`;
  const psOut = runPowerShell(psScript, { timeoutMs: 25000 });
  let parsed = { services: [], installs: [], processes: [] };
  const json = extractJsonFromPowerShellOutput(psOut.stdout);
  if (json && typeof json === 'object') {
    parsed.services = Array.isArray(json.services) ? json.services : json.services ? [json.services] : [];
    parsed.installs = Array.isArray(json.installs) ? json.installs : json.installs ? [json.installs] : [];
    parsed.processes = Array.isArray(json.processes) ? json.processes : json.processes ? [json.processes] : [];
  }

  // Merge running postgres.exe processes into installs/services if service lookup missed them
  for (const proc of parsed.processes) {
    const exePath = expandWindowsEnvVars(proc?.ExecutablePath || '');
    const cmdLine = expandWindowsEnvVars(proc?.CommandLine || '');
    const baseDir = extractBaseDirFromPathName(exePath) || extractBaseDirFromPathName(cmdLine);
    const dataDir = extractDataDirFromPathName(cmdLine);
    if (baseDir && !parsed.installs.some((i) => String(i?.BaseDir || '').toLowerCase() === baseDir.toLowerCase())) {
      parsed.installs.push({
        Key: 'running-postgres-process',
        Version: '',
        BaseDir: baseDir,
        DataDir: dataDir || path.join(baseDir, 'data'),
        ServiceId: '',
      });
    }
  }

  const fsInstalls = scanFilesystemPostgresInstalls();
  for (const fsInst of fsInstalls) {
    const existsInParsed = parsed.installs.some(
      (i) => i?.BaseDir && path.normalize(String(i.BaseDir)).toLowerCase() === path.normalize(fsInst.BaseDir).toLowerCase()
    );
    if (!existsInParsed) {
      parsed.installs.push(fsInst);
    }
  }

  const selection = selectBestPostgreSqlInstance(parsed.services, parsed.installs);
  let matchedService = selection.service;
  let matchedInstall = selection.install;

  // Final safeguard: if PostgreSQL is already listening locally on expected port, don't overwrite it!
  const fallbackProbePort = Number(process.env.PGPORT || 5432);
  if (!matchedService && !matchedInstall && (await testTcpPort('127.0.0.1', fallbackProbePort, 1500))) {
    logger?.success(`تم اكتشاف خادم PostgreSQL يعمل بالفعل على المنفذ المحلي 127.0.0.1:${fallbackProbePort}.`);
    return {
      installed: true,
      compatible: true,
      serviceName: '',
      version: 'detected-live',
      majorVersion: 16,
      baseDir: '',
      dataDir: '',
      binDir: '',
      psqlPath: '',
      pgIsReadyPath: '',
      port: fallbackProbePort,
    };
  }

  if (!matchedService && !matchedInstall) {
    // Verify either internet is online or a valid cached installer already exists
    const cachedExe = findCachedPgInstaller(paths.cacheDir);
    if (!cachedExe) {
      const online = await checkInternetHttpsReachable('https://get.enterprisedb.com');
      if (!online) {
        throw new Error(
          'PostgreSQL غير مثبت على الجهاز ولا يوجد اتصال إنترنت حاليًا لتحميله من المصدر الرسمي. يرجى توصيل الجهاز بالإنترنت ثم الضغط على "إعادة المحاولة".'
        );
      }
    }
    logger?.info('لم يتم العثور على PostgreSQL مثبت مسبقًا — سيتم تحميله وتثبيته تلقائيًا.');
    return { installed: false };
  }

  const baseDir = expandWindowsEnvVars(matchedInstall?.BaseDir || extractBaseDirFromPathName(matchedService?.PathName) || '');
  const dataDir = expandWindowsEnvVars(
    matchedInstall?.DataDir || extractDataDirFromPathName(matchedService?.PathName) || (baseDir ? path.join(baseDir, 'data') : '')
  );
  const binDir = baseDir ? path.join(baseDir, 'bin') : '';
  const psqlPath = binDir && fs.existsSync(path.join(binDir, 'psql.exe')) ? path.join(binDir, 'psql.exe') : '';
  const pgDumpPath = binDir && fs.existsSync(path.join(binDir, 'pg_dump.exe')) ? path.join(binDir, 'pg_dump.exe') : '';
  const pgRestorePath = binDir && fs.existsSync(path.join(binDir, 'pg_restore.exe')) ? path.join(binDir, 'pg_restore.exe') : '';
  const pgCtlPath = binDir && fs.existsSync(path.join(binDir, 'pg_ctl.exe')) ? path.join(binDir, 'pg_ctl.exe') : '';
  const pgIsReadyPath = binDir && fs.existsSync(path.join(binDir, 'pg_isready.exe')) ? path.join(binDir, 'pg_isready.exe') : '';
  const hasCommandLineTools = Boolean(psqlPath && pgDumpPath && pgRestorePath);

  const candidateServiceName = matchedService?.Name || matchedInstall?.ServiceId || '';
  const hasRegisteredService = Boolean(
    matchedService?.Name || (candidateServiceName && checkWindowsServiceExists(candidateServiceName))
  );
  const serviceName = hasRegisteredService ? candidateServiceName : '';
  const cmdPort = extractPortFromPathName(matchedService?.PathName);
  const port = cmdPort || readPortFromPostgresqlConf(dataDir);

  let verString = matchedInstall?.Version || '';
  if (!verString && psqlPath) {
    const vRes = spawnSync(psqlPath, ['--version'], { encoding: 'utf8', windowsHide: true });
    if (vRes.status === 0) verString = vRes.stdout.trim();
  }
  const parsedVer = parseVersionNumber(verString);
  if (parsedVer.major > 0 && parsedVer.major < 12) {
    throw new Error(
      `تم اكتشاف إصدار PostgreSQL قديم (${parsedVer.raw}) غير متوافق. يتطلب النظام PostgreSQL 12 أو أحدث (الموصى به PostgreSQL 16).`
    );
  }

  const alreadyListening = await testTcpPort('127.0.0.1', port, 1200);
  const serviceStateNormalized = String(matchedService?.State || '').trim().toLowerCase();

  // Ensure Automatic startup + failure recovery + running state ONLY when a Windows service actually exists
  if (serviceName) {
    spawnSync('sc.exe', ['config', serviceName, 'start=', 'auto'], { windowsHide: true });
    spawnSync(
      'sc.exe',
      ['failure', serviceName, 'reset=', '86400', 'actions=', 'restart/5000/restart/10000/restart/30000'],
      { windowsHide: true }
    );
    if (!alreadyListening && serviceStateNormalized !== 'running') {
      logger?.info(`خدمة PostgreSQL (${serviceName}) متوقفة حاليًا — جارٍ تشغيلها وضبط التشغيل التلقائي...`);
      const startRes = runPowerShell(`Start-Service -Name '${serviceName.replace(/'/g, "''")}'`, { timeoutMs: 45000 });
      if (!startRes.ok) {
        const scStart = spawnSync('sc.exe', ['start', serviceName], { encoding: 'utf8', windowsHide: true });
        if (scStart.status !== 0) {
          const liveAfterSc = await testTcpPort('127.0.0.1', port, 1200);
          if (!liveAfterSc) {
            throw new Error(
              `تعذر تشغيل خدمة PostgreSQL الموجودة (${serviceName}): ${startRes.stderr || startRes.stdout || scStart.stderr || scStart.stdout}`
            );
          }
        }
      }
    }
  } else if (!alreadyListening && pgCtlPath && dataDir && fs.existsSync(dataDir)) {
    // Portable or unregistered PostgreSQL install: start via pg_ctl
    logger?.info(`جارٍ تشغيل خادم PostgreSQL المحلي مباشرة من المجلد (${dataDir})...`);
    spawnSync(pgCtlPath, ['-D', dataDir, '-w', '-t', '20', 'start'], {
      encoding: 'utf8',
      windowsHide: true,
    });
  }

  const ready = await waitForPostgresTcp({ host: '127.0.0.1', port, pgIsReadyPath, timeoutMs: 25000 });
  if (!ready) {
    throw new Error(
      `تم اكتشاف PostgreSQL (${serviceName || baseDir || 'محلي'}) لكنه لا يستجيب على المنفذ المحلي 127.0.0.1:${port}. يرجى فحص خدمة PostgreSQL ثم إعادة المحاولة.`
    );
  }

  logger?.success(
    `تم اكتشاف PostgreSQL (${parsedVer.raw || 'متوافق'}) عبر ${serviceName || baseDir || `المنفذ ${port}`} ويعمل على المنفذ ${port}.`
  );

  return {
    installed: true,
    compatible: true,
    arch: process.arch,
    serviceName: serviceName || 'postgresql-local',
    serviceState: matchedService?.State || (ready ? 'Running' : 'Unknown'),
    serviceRunning: ready,
    version: parsedVer.raw || verString || 'detected',
    majorVersion: parsedVer.major || 16,
    baseDir,
    dataDir,
    binDir,
    psqlPath,
    pgDumpPath,
    pgRestorePath,
    pgIsReadyPath,
    hasPsql: Boolean(psqlPath),
    hasPgDump: Boolean(pgDumpPath),
    hasPgRestore: Boolean(pgRestorePath),
    hasCommandLineTools,
    candidateCount: Array.isArray(selection.allCandidates) ? selection.allCandidates.length : 1,
    port,
  };
}

function extractBaseDirFromPathName(pathName) {
  const expanded = expandWindowsEnvVars(pathName);
  const m = expanded.match(/"?([A-Za-z]:[\\/][^"]*?[\\/]bin)[\\/](?:pg_ctl|postgres)\.exe"?/i);
  if (!m?.[1]) return '';
  return /^[A-Za-z]:\\/.test(m[1]) ? path.win32.dirname(m[1]) : path.posix.dirname(m[1].replace(/\\/g, '/'));
}

function extractDataDirFromPathName(pathName) {
  const expanded = expandWindowsEnvVars(pathName);
  const quoted = expanded.match(/-D\s+"([^"]+)"/i);
  if (quoted?.[1]) return quoted[1].trim();
  const unquoted = expanded.match(/-D\s+([^\s"]+)/i);
  return unquoted?.[1] ? unquoted[1].trim() : '';
}

function extractPortFromPathName(pathName) {
  const m = String(pathName || '').match(/(?:^|\s)(?:-p\s*|--port=)(\d+)/i);
  if (!m) return null;
  const p = Number(m[1]);
  return p >= 1024 && p <= 65535 ? p : null;
}

async function waitForPostgresTcp({ host = '127.0.0.1', port = 5432, pgIsReadyPath = '', timeoutMs = 30000 }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const tcpOk = await testTcpPort(host, port, 1500);
    if (tcpOk) {
      if (pgIsReadyPath && fs.existsSync(pgIsReadyPath)) {
        const res = spawnSync(pgIsReadyPath, ['-h', host, '-p', String(port)], {
          encoding: 'utf8',
          windowsHide: true,
        });
        if (res.status === 0) return true;
      } else {
        return true;
      }
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

function verifyPeExecutableHeader(filePath, minBytes = 100 * 1024 * 1024) {
  if (!fs.existsSync(filePath)) return { ok: false, reason: 'الملف غير موجود' };
  const stat = fs.statSync(filePath);
  if (stat.size < minBytes) {
    return { ok: false, reason: `حجم الملف (${Math.round(stat.size / (1024 * 1024))}MB) أصغر من المتوقع.` };
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    const dosHeader = Buffer.alloc(64);
    const bytesRead = fs.readSync(fd, dosHeader, 0, 64, 0);
    if (bytesRead < 64 || dosHeader.subarray(0, 2).toString('ascii') !== 'MZ') {
      return { ok: false, reason: 'ترويسة ملف التشغيل التنفيذي (MZ) غير صالحة.' };
    }
    const peOffset = dosHeader.readUInt32LE(0x3c);
    if (peOffset < 64 || peOffset + 8 > stat.size) {
      return { ok: false, reason: 'إزاحة ترويسة PE غير صالحة.' };
    }
    const peHeader = Buffer.alloc(6);
    const peRead = fs.readSync(fd, peHeader, 0, 6, peOffset);
    if (peRead < 6 || peHeader.subarray(0, 4).toString('ascii') !== 'PE\0\0') {
      return { ok: false, reason: 'توقيع PE التنفيذي مفقود أو غير صالح.' };
    }
    const machine = peHeader.readUInt16LE(4);
    if (machine !== 0x8664) {
      return { ok: false, reason: `معمارية ملف التثبيت (0x${machine.toString(16)}) ليست Windows x64 (0x8664).` };
    }
  } finally {
    fs.closeSync(fd);
  }
  return { ok: true, size: stat.size };
}

function verifyAuthenticodeSignature(filePath) {
  if (process.platform !== 'win32') return { ok: true, skipped: true };
  const escaped = filePath.replace(/'/g, "''");
  const res = runPowerShell(
    `$sig = Get-AuthenticodeSignature -FilePath '${escaped}'; $vi = (Get-Item -LiteralPath '${escaped}').VersionInfo; [PSCustomObject]@{Status=$sig.Status.ToString();Signer=$sig.SignerCertificate.Subject;ProductVersion=$vi.ProductVersion;FileDescription=$vi.FileDescription} | ConvertTo-Json -Compress`,
    { timeoutMs: 25000 }
  );
  if (!res.ok || !res.stdout) {
    return { ok: false, reason: res.stderr || 'تعذر قراءة التوقيع الرقمي للملف' };
  }
  try {
    const parsed = JSON.parse(res.stdout);
    const valid = parsed.Status === 'Valid';
    const trustedPublisher = /EnterpriseDB|PostgreSQL/i.test(String(parsed.Signer || ''));
    if (!valid || !trustedPublisher) {
      return {
        ok: false,
        reason: `التوقيع الرقمي غير موثوق (Status=${parsed.Status}, Signer=${parsed.Signer || 'none'}).`,
      };
    }
    const prodVer = String(parsed.ProductVersion || '').trim();
    if (prodVer && !/^16(\.|$)/.test(prodVer)) {
      return {
        ok: false,
        reason: `إصدار الحزمة (${prodVer}) لا يطابق PostgreSQL 16 المطلوب.`,
      };
    }
    return { ok: true, status: parsed.Status, signer: parsed.Signer, productVersion: prodVer };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    stream.on('error', reject);
  });
}

async function verifyDownloadedPgInstaller(filePath, expectedSha256 = null, options = {}) {
  const minBytes = Number(options.minBytes ?? PINNED_PG_DOWNLOAD.minBytes);
  const fileName = path.basename(filePath || '');
  if (!isValidPg16X64Filename(fileName) && !/\.download\.tmp$/i.test(fileName)) {
    return {
      ok: false,
      reason: `اسم ملف تثبيت PostgreSQL (${fileName}) لا يطابق حزمة PostgreSQL 16 x64 الرسمية.`,
    };
  }

  const normalizedExpected = String(expectedSha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalizedExpected)) {
    return {
      ok: false,
      reason: 'بصمة SHA-256 المرجعية مفقودة أو غير صالحة — يُرفض قبول أي مثبت PostgreSQL بدون تحقق SHA-256 موثوق.',
    };
  }

  const pe = verifyPeExecutableHeader(filePath, minBytes);
  if (!pe.ok) return pe;

  const actualSha = await computeFileSha256(filePath);
  if (actualSha !== normalizedExpected) {
    return {
      ok: false,
      reason: `فشل التحقق من بصمة SHA-256 لملف PostgreSQL (Expected ${normalizedExpected}, got ${actualSha}).`,
    };
  }

  const sig = verifyAuthenticodeSignature(filePath);
  if (!sig.ok) return sig;

  return { ok: true, sha256: actualSha, size: pe.size, signer: sig.signer || 'sha256-verified' };
}

function findCachedPgInstaller(cacheDir) {
  if (!cacheDir || !fs.existsSync(cacheDir)) return null;
  const candidates = fs
    .readdirSync(cacheDir)
    .filter((f) => isValidPg16X64Filename(f) && resolveTrustedSha256ForFilename(f))
    .map((f) => path.join(cacheDir, f));
  return candidates[0] || null;
}

function fetchTextHttps(url, maxRedirects = 4) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 15000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
        const nextUrl = new URL(res.headers.location, url).href;
        res.resume();
        resolve(fetchTextHttps(nextUrl, maxRedirects - 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      let data = '';
      res.on('data', (chunk) => {
        if (data.length < 2 * 1024 * 1024) data += chunk.toString('utf8');
      });
      res.on('end', () => resolve(data));
    });
    req.on('timeout', () => {
      req.destroy(new Error('Request timeout'));
    });
    req.on('error', reject);
  });
}

async function resolveLatestEdbPg16Url() {
  const html = await fetchTextHttps('https://www.enterprisedb.com/downloads/postgres-postgresql-downloads');
  const matches = html.match(/https:\/\/get\.enterprisedb\.com\/postgresql\/postgresql-16\.\d+-\d+-windows-x64\.exe/g);
  if (matches && matches.length > 0) {
    return matches[0];
  }
  const relMatches = html.match(/postgresql-16\.\d+-\d+-windows-x64\.exe/g);
  if (relMatches && relMatches.length > 0) {
    return `https://get.enterprisedb.com/postgresql/${relMatches[0]}`;
  }
  return null;
}

function downloadFileWithProgress(url, destTmpPath, { onProgress, maxRedirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 30000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
        const nextUrl = new URL(res.headers.location, url).href;
        if (!nextUrl.startsWith('https://')) {
          res.resume();
          reject(new Error('تم حظر إعادة توجيه غير آمنة (غير HTTPS) أثناء تحميل PostgreSQL.'));
          return;
        }
        res.resume();
        resolve(downloadFileWithProgress(nextUrl, destTmpPath, { onProgress, maxRedirects: maxRedirects - 1 }));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        const err = new Error(`تعذر تحميل PostgreSQL من الخادم الرسمي (HTTP ${res.statusCode})`);
        err.statusCode = res.statusCode;
        reject(err);
        return;
      }

      const totalBytes = Number(res.headers['content-length'] || 0);
      let downloaded = 0;
      let lastReportAt = 0;
      const out = fs.createWriteStream(destTmpPath);

      res.on('data', (chunk) => {
        downloaded += chunk.length;
        const now = Date.now();
        if (onProgress && (now - lastReportAt >= 250 || downloaded === totalBytes)) {
          lastReportAt = now;
          const pct = totalBytes > 0 ? Math.min(100, Math.round((downloaded / totalBytes) * 100)) : 0;
          onProgress({ downloadedBytes: downloaded, totalBytes, percent: pct });
        }
      });

      res.pipe(out);
      out.on('finish', () => {
        out.close(() => {
          if (totalBytes > 0 && downloaded !== totalBytes) {
            reject(new Error(`التحميل غير مكتمل (${downloaded} من أصل ${totalBytes} بايت).`));
            return;
          }
          resolve({ downloadedBytes: downloaded, totalBytes });
        });
      });
      out.on('error', (err) => reject(err));
      res.on('error', (err) => reject(err));
    });
    req.on('timeout', () => req.destroy(new Error('انتهت مهلة الاتصال أثناء تحميل PostgreSQL.')));
    req.on('error', reject);
  });
}

async function downloadPostgreSQLIfNeeded({
  paths = resolveProgramDataPaths(),
  detectResult,
  logger,
  onProgress,
}) {
  if (detectResult?.installed) {
    logger?.info('تخطي مرحلة التحميل لأن PostgreSQL مثبت بالفعل.');
    return { skipped: true, installerPath: null };
  }

  fs.mkdirSync(paths.cacheDir, { recursive: true });
  const existingCache = findCachedPgInstaller(paths.cacheDir);
  if (existingCache) {
    logger?.info(`فحص حزمة PostgreSQL المخزنة مسبقًا: ${path.basename(existingCache)}`);
    const expectedHash = resolveTrustedSha256ForFilename(path.basename(existingCache));
    const valid = await verifyDownloadedPgInstaller(existingCache, expectedHash);
    if (valid.ok) {
      logger?.success(`تم التحقق من سلامة حزمة PostgreSQL المخزنة (SHA-256 & التوقيع الرقمي موثوق).`);
      return { skipped: false, fromCache: true, installerPath: existingCache, sha256: valid.sha256 };
    }
    logger?.warn(`حزمة التثبيت المخزنة غير صالحة (${valid.reason}) — سيتم حذفها وإعادة التحميل.`);
    try {
      fs.unlinkSync(existingCache);
    } catch {
      // ignore
    }
  }

  let downloadUrl = PINNED_PG_DOWNLOAD.url;
  let expectedSha256 = PINNED_PG_DOWNLOAD.sha256;
  let targetFile = path.join(paths.cacheDir, PINNED_PG_DOWNLOAD.fileName);
  let tmpFile = `${targetFile}.download.tmp`;

  const removeTmpQuietly = (file) => {
    try {
      if (file && fs.existsSync(file)) fs.unlinkSync(file);
    } catch {
      // ignore tmp cleanup failure
    }
  };

  logger?.info(`بدء تحميل PostgreSQL الرسمي: ${downloadUrl}`);
  try {
    await downloadFileWithProgress(downloadUrl, tmpFile, { onProgress });
  } catch (err) {
    removeTmpQuietly(tmpFile);
    if (err.statusCode === 404) {
      logger?.warn('الرابط المثبت قديم، جارٍ البحث عن حزمة PostgreSQL 16 موثقة ببصمة SHA-256 رسمية...');
      const dynamicUrl = await resolveLatestEdbPg16Url();
      if (!dynamicUrl || !dynamicUrl.startsWith('https://get.enterprisedb.com/postgresql/')) {
        throw new Error('تعذر العثور على رابط التحميل الرسمي لـ PostgreSQL 16 من EnterpriseDB.');
      }
      const dynamicFile = path.basename(new URL(dynamicUrl).pathname);
      const trustedDynamicSha = resolveTrustedSha256ForFilename(dynamicFile);
      if (!trustedDynamicSha) {
        throw new Error(
          `الإصدار الديناميكي المكتشف (${dynamicFile}) لا يمتلك بصمة SHA-256 موثقة ومثبتة داخل التطبيق. يُرفض التنزيل بدون تحقق SHA-256.`
        );
      }
      downloadUrl = dynamicUrl;
      expectedSha256 = trustedDynamicSha;
      targetFile = path.join(paths.cacheDir, dynamicFile);
      tmpFile = `${targetFile}.download.tmp`;
      try {
        await downloadFileWithProgress(downloadUrl, tmpFile, { onProgress });
      } catch (dynErr) {
        removeTmpQuietly(tmpFile);
        throw new Error(`فشل تحميل PostgreSQL من المصدر الرسمي: ${dynErr.message}`);
      }
    } else {
      throw new Error(`فشل تحميل PostgreSQL من المصدر الرسمي: ${err.message}`);
    }
  }

  logger?.info('التحقق من سلامة ملف التثبيت (SHA-256 والتوقيع الرقمي الرسمي)...');
  const verification = await verifyDownloadedPgInstaller(tmpFile, expectedSha256);
  if (!verification.ok) {
    removeTmpQuietly(tmpFile);
    throw new Error(`فشل التحقق من سلامة ملف PostgreSQL: ${verification.reason}`);
  }

  if (fs.existsSync(targetFile)) fs.unlinkSync(targetFile);
  fs.renameSync(tmpFile, targetFile);
  logger?.success(`تم التحميل والتحقق بنجاح (${Math.round(verification.size / (1024 * 1024))} MB | Signer: ${verification.signer})`);
  return { skipped: false, installerPath: targetFile, sha256: verification.sha256 };
}

async function installPostgreSQLSilently({
  installerPath,
  detectResult,
  suppliedSuperPassword = '',
  paths = resolveProgramDataPaths(),
  logger,
}) {
  if (detectResult?.installed) {
    logger?.info('تخطي التثبيت لأن PostgreSQL موجود ويعمل.');
    return {
      skipped: true,
      port: detectResult.port || 5432,
      serviceName: detectResult.serviceName || 'postgresql-x64-16',
      binDir: detectResult.binDir || '',
      dataDir: detectResult.dataDir || '',
    };
  }

  if (!installerPath || !fs.existsSync(installerPath)) {
    throw new Error('ملف تثبيت PostgreSQL غير موجود بعد مرحلة التحميل.');
  }
  const preInstallSha = resolveTrustedSha256ForFilename(path.basename(installerPath));
  const preInstallCheck = await verifyDownloadedPgInstaller(installerPath, preInstallSha);
  if (!preInstallCheck.ok) {
    throw new Error(`تم رفض تنفيذ مثبت PostgreSQL قبل التشغيل لعدم اجتياز التحقق الأمني: ${preInstallCheck.reason}`);
  }

  const installPrefix = 'C:\\Program Files\\PostgreSQL\\16';
  const dataDir = 'C:\\Program Files\\PostgreSQL\\16\\data';
  const serviceName = 'postgresql-x64-16';
  const serverPort = 5432;
  const userChosenSuper =
    typeof suppliedSuperPassword === 'string' && suppliedSuperPassword.trim().length >= 8
      ? suppliedSuperPassword.trim()
      : '';
  const superPassword = userChosenSuper || generateStrongSecret(24, true);
  logger?.registerSecret(superPassword);

  const optionsFile = path.join(paths.secretsDir, `pg-unattended-${process.pid}.opts`);
  hardenSecretsDirectoryWindows(paths.secretsDir);
  fs.mkdirSync(paths.secretsDir, { recursive: true });

  const optionsContent = [
    'mode=unattended',
    'unattendedmodeui=none',
    'disable-components=stackbuilder',
    `prefix=${installPrefix}`,
    `datadir=${dataDir}`,
    `serverport=${serverPort}`,
    'locale=C',
    `servicename=${serviceName}`,
    `superpassword=${superPassword}`,
  ].join('\n');

  try {
    fs.writeFileSync(optionsFile, optionsContent, { encoding: 'utf8', mode: 0o600 });
    logger?.info('بدء التثبيت الصامت لخادم PostgreSQL 16 (Server + Command Line Tools + pgAdmin)...');

    await new Promise((resolve, reject) => {
      const child = spawn(installerPath, ['--optionfile', optionsFile], {
        windowsHide: true,
        stdio: 'ignore',
      });
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`انتهى مثبت PostgreSQL برمز خطأ (${code}).`));
      });
    });
  } finally {
    try {
      if (fs.existsSync(optionsFile)) fs.unlinkSync(optionsFile);
    } catch {
      // ignore cleanup failure
    }
  }

  // Harden PostgreSQL to listen ONLY on localhost and restart cleanly as an Automatic Windows Service
  hardenPostgresqlListenAddress(dataDir, logger);
  spawnSync('sc.exe', ['config', serviceName, 'start=', 'auto'], { windowsHide: true });
  spawnSync(
    'sc.exe',
    ['failure', serviceName, 'reset=', '86400', 'actions=', 'restart/5000/restart/10000/restart/30000'],
    { windowsHide: true }
  );
  runPowerShell(
    `Restart-Service -Name '${serviceName}' -Force -ErrorAction SilentlyContinue; Start-Service -Name '${serviceName}'`,
    { timeoutMs: 45000 }
  );

  const binDir = path.join(installPrefix, 'bin');
  const pgIsReadyPath = path.join(binDir, 'pg_isready.exe');
  const ready = await waitForPostgresTcp({ host: '127.0.0.1', port: serverPort, pgIsReadyPath, timeoutMs: 45000 });
  if (!ready) {
    throw new Error('تم تثبيت PostgreSQL لكن خدمة قاعدة البيانات لم تصبح جاهزة على المنفذ المحلي 5432.');
  }

  logger?.success(`تم تثبيت وتشغيل خدمة PostgreSQL 16 (${serviceName}) بنجاح على المنفذ المحلي ${serverPort}.`);

  return {
    skipped: false,
    superPassword,
    port: serverPort,
    serviceName,
    baseDir: installPrefix,
    binDir,
    dataDir,
    psqlPath: path.join(binDir, 'psql.exe'),
    pgIsReadyPath,
  };
}

async function testPgCredentialsConnection({ host = '127.0.0.1', port = 5432, user, password, database }) {
  const allowPasswordless = String(process.env.PG_ALLOW_PASSWORDLESS || '').trim().toLowerCase() === 'true';
  const passCheck = normalizePgPasswordValue(password, { allowPasswordless });
  if (!passCheck.valid) {
    return { ok: false, error: passCheck.message, code: passCheck.code };
  }
  const { Pool } = require('pg');
  const poolOpts = {
    host,
    port: Number(port),
    user,
    database,
    max: 2,
    connectionTimeoutMillis: 5000,
  };
  if (!passCheck.passwordless) {
    poolOpts.password = passCheck.value;
  }
  const pool = new Pool(poolOpts);
  try {
    const res = await pool.query(`
      SELECT
        current_database() AS db,
        current_user AS usr,
        current_schema() AS schema_name,
        has_schema_privilege(current_user, current_schema(), 'CREATE') AS can_create,
        (SELECT pg_encoding_to_char(encoding) FROM pg_database WHERE datname = current_database()) AS enc,
        EXISTS (
          SELECT 1 FROM pg_tables
          WHERE schemaname = current_schema()
            AND tableowner <> current_user
        ) AS has_foreign_owned_tables,
        EXISTS (
          SELECT 1 FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = current_schema()
            AND c.relkind = 'S'
            AND pg_get_userbyid(c.relowner) <> current_user
        ) AS has_foreign_owned_sequences
    `);
    return { ok: true, meta: res.rows[0] };
  } catch (err) {
    return { ok: false, error: err.message, code: err.code };
  } finally {
    await pool.end().catch(() => {});
  }
}

async function transferSchemaOwnershipAndPrivileges({
  host = '127.0.0.1',
  port = 5432,
  database,
  targetUser,
  adminUser = 'postgres',
  adminPasswords = [],
  logger,
}) {
  const safeUser = quotePgIdent(targetUser);
  const effectiveAdminUser = normalizePgIdentifier(adminUser, 'postgres');
  const { Pool } = require('pg');
  const candidates = adminPasswords.filter((x, i, a) => typeof x === 'string' && a.indexOf(x) === i);
  if (!candidates.includes('')) candidates.push('');
  let dbAdminPool = null;
  for (const pw of candidates) {
    const p = new Pool({ host, port: Number(port), user: effectiveAdminUser, password: pw, database, max: 2 });
    try {
      await p.query('SELECT 1');
      dbAdminPool = p;
      break;
    } catch {
      await p.end().catch(() => {});
    }
  }
  if (!dbAdminPool) {
    return false;
  }
  try {
    await dbAdminPool.query(`ALTER SCHEMA public OWNER TO ${safeUser}`);
    await dbAdminPool.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${safeUser}`);
    await dbAdminPool.query(`GRANT ALL PRIVILEGES ON SCHEMA public TO ${safeUser}`);
    const ownedTblRes = await dbAdminPool.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tableowner <> $1`,
      [targetUser]
    );
    for (const row of ownedTblRes.rows || []) {
      const tblName = String(row.tablename || '');
      if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tblName)) {
        await dbAdminPool.query(`ALTER TABLE "public".${quotePgIdent(tblName)} OWNER TO ${safeUser}`);
      }
    }
    const ownedSeqRes = await dbAdminPool.query(
      `SELECT c.relname AS sequencename
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relkind = 'S'
         AND pg_get_userbyid(c.relowner) <> $1`,
      [targetUser]
    );
    for (const row of ownedSeqRes.rows || []) {
      const seqName = String(row.sequencename || '');
      if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(seqName)) {
        await dbAdminPool.query(`ALTER SEQUENCE "public".${quotePgIdent(seqName)} OWNER TO ${safeUser}`);
      }
    }
    await dbAdminPool.query(`GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO ${safeUser}`);
    await dbAdminPool.query(`GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO ${safeUser}`);
    await dbAdminPool.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ${safeUser}`);
    await dbAdminPool.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO ${safeUser}`);
    return true;
  } catch (err) {
    logger?.warn(`ملاحظة صلاحيات schema: ${err.message}`);
    return false;
  } finally {
    await dbAdminPool.end().catch(() => {});
  }
}

async function connectAsPgAdmin({ host = '127.0.0.1', port = 5432, adminUser = 'postgres', adminPasswords = [], database = 'postgres' }) {
  const { Pool } = require('pg');
  const effectiveAdminUser = normalizePgIdentifier(adminUser, 'postgres');
  const tried = [];
  const candidates = [];
  for (const pw of adminPasswords) {
    if (typeof pw === 'string' && pw.length > 0 && !tried.includes(pw)) {
      tried.push(pw);
      candidates.push(pw);
    }
  }
  candidates.push(''); // Final fallback: check local trust/SSPI if pre-configured on existing PG

  let lastAuthErr = null;
  for (const password of candidates) {
    const pool = new Pool({
      host,
      port: Number(port),
      user: effectiveAdminUser,
      password,
      database,
      max: 2,
      connectionTimeoutMillis: 4000,
    });
    try {
      await pool.query('SELECT 1');
      return pool;
    } catch (err) {
      lastAuthErr = err;
      await pool.end().catch(() => {});
    }
  }
  const err = new Error(
    tried.length > 0
      ? `فشل الاتصال بخادم PostgreSQL (${host}:${port}) بالمستخدم (${effectiveAdminUser}). تأكد من كلمة مرور خادم PostgreSQL (وليست كلمة مرور pgAdmin الرئيسية) ومن رقم المنفذ ثم أعد المحاولة.`
      : `تم اكتشاف PostgreSQL مثبت مسبقًا على المنفذ ${port} ومحمي بكلمة مرور للمستخدم ${effectiveAdminUser}. يرجى إدخال كلمة مرور خادم PostgreSQL لإنشاء قاعدة بيانات تجارتي ستور ومستخدمها المخصص.`
  );
  err.code = 'PG_ADMIN_PASSWORD_REQUIRED';
  err.authAttempted = tried.length > 0;
  err.pgErrorCode = lastAuthErr?.code || null;
  err.detectedHost = host;
  err.detectedPort = Number(port);
  err.detectedAdminUser = effectiveAdminUser;
  throw err;
}

async function provisionDatabaseAndRole({
  pgInfo,
  freshSuperPassword = '',
  suppliedAdminPassword = '',
  suppliedAdminUser = 'postgres',
  suppliedPort = null,
  paths = resolveProgramDataPaths(),
  logger,
  dpapiAdapter = {},
}) {
  const effectiveSuppliedPort =
    suppliedPort !== null && suppliedPort !== undefined && suppliedPort !== ''
      ? normalizePgPort(suppliedPort, pgInfo?.port ?? 5432)
      : null;
  const effectiveAdminUser = normalizePgIdentifier(suppliedAdminUser, 'postgres');
  const unified = resolveUnifiedPgConfig({
    env: process.env,
    pgHost: pgInfo?.host || null,
    pgPort: effectiveSuppliedPort ?? pgInfo?.port ?? null,
    pgDatabase: pgInfo?.database || null,
    pgUser: pgInfo?.appUser || null,
  });
  const pgHost = unified.pgHost;
  const pgPort = unified.pgPort;
  let pgDatabase = unified.pgDatabase;
  let pgUser = unified.pgUser;

  // 1. Upgrade / Reinstall preservation check: if protected credentials already exist and work, preserve data & credentials!
  if (fs.existsSync(paths.credentialsVaultPath)) {
    try {
      const existing = readProtectedDatabaseSecrets({
        paths,
        dpapiUnprotect: dpapiAdapter.dpapiUnprotect,
      });
      if (existing && existing.pgUser && existing.pgPassword) {
        const preservedHost = String(existing.pgHost || pgHost).trim() || pgHost;
        const preservedPort = normalizePgPort(existing.pgPort ?? pgPort, pgPort);
        const preservedDb = normalizePgIdentifier(existing.pgDatabase, pgDatabase);
        const preservedUser = normalizePgIdentifier(existing.pgUser, pgUser);
        logger?.registerSecret?.(existing.pgPassword);
        logger?.registerSecret?.(existing.jwtSecret);
        let testExisting = await testPgCredentialsConnection({
          host: preservedHost,
          port: preservedPort,
          user: preservedUser,
          password: existing.pgPassword,
          database: preservedDb,
        });
        if (testExisting.ok) {
          const needsPrivilegeOrOwnerRepair =
            testExisting.meta?.can_create === false ||
            Boolean(testExisting.meta?.has_foreign_owned_tables) ||
            Boolean(testExisting.meta?.has_foreign_owned_sequences);
          if (needsPrivilegeOrOwnerRepair) {
            const repaired = await transferSchemaOwnershipAndPrivileges({
              host: preservedHost,
              port: preservedPort,
              database: preservedDb,
              targetUser: preservedUser,
              adminUser: effectiveAdminUser,
              adminPasswords: [freshSuperPassword, suppliedAdminPassword],
              logger,
            });
            if (repaired) {
              testExisting = await testPgCredentialsConnection({
                host: preservedHost,
                port: preservedPort,
                user: preservedUser,
                password: existing.pgPassword,
                database: preservedDb,
              });
            }
            if (
              testExisting.meta?.can_create === false ||
              Boolean(testExisting.meta?.has_foreign_owned_tables) ||
              Boolean(testExisting.meta?.has_foreign_owned_sequences)
            ) {
              const adminErr = new Error(
                `بعض جداول أو صلاحيات قاعدة البيانات (${preservedDb}) مملوكة لمستخدم آخر غير (${preservedUser}). يرجى إدخال كلمة مرور postgres لنقل الملكية وإكمال الترقية بأمان.`
              );
              adminErr.code = 'PG_ADMIN_PASSWORD_REQUIRED';
              throw adminErr;
            }
          }
          // Ensure non-secret runtime.env is up to date (keeping existing host/port/user/db)
          saveProtectedDatabaseConfig({
            paths,
            pgHost: preservedHost,
            pgPort: preservedPort,
            pgDatabase: preservedDb,
            pgUser: preservedUser,
            pgPassword: existing.pgPassword,
            jwtSecret: existing.jwtSecret || generateStrongSecret(48, true),
            internalBootstrapToken: existing.internalBootstrapToken || generateStrongSecret(32, true),
            googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY || '',
            port: Number(process.env.PORT || process.env.API_PORT || 3000),
            appVersion: '3.0.0',
            ...dpapiAdapter,
          });
          logger?.success(
            `تم التحقق من قاعدة البيانات الحالية (${testExisting.meta?.db}) والحفاظ على جميع البيانات وبيانات الاعتماد الآمنة دون تكرار.`
          );
          return {
            ok: true,
            preservedExisting: true,
            pgHost: preservedHost,
            pgPort: preservedPort,
            pgDatabase: preservedDb,
            pgUser: preservedUser,
          };
        }
      }
    } catch (err) {
      if (err?.code === 'PG_ADMIN_PASSWORD_REQUIRED') {
        throw err;
      }
      logger?.warn(`تعذر إعادة استخدام الخزنة الحالية (${err.message}) — سيتم التحقق من إنشاء/تحديث صلاحيات الاتصال.`);
    }
  }

  // 2. Connect as postgres admin to create/verify dedicated database & least-privilege role
  const adminPool = await connectAsPgAdmin({
    host: pgHost,
    port: pgPort,
    adminUser: effectiveAdminUser,
    adminPasswords: [freshSuperPassword, suppliedAdminPassword],
  });

  const appPassword = generateStrongSecret(24, true);
  const jwtSecret = generateStrongSecret(48, true);
  logger?.registerSecret?.(appPassword);
  logger?.registerSecret?.(jwtSecret);

  let dbAlreadyExisted = false;
  try {
    // Check for legacy data before changing any database-role credentials.
    if (String(pgDatabase).toLowerCase() === 'tejarty_store') {
      const targetExists = await adminPool.query(
        'SELECT datname FROM pg_database WHERE LOWER(datname) = LOWER($1) LIMIT 1',
        [pgDatabase]
      );
      const legacyDbRes = await adminPool.query(
        `SELECT datname FROM pg_database WHERE LOWER(datname) = ANY($1::text[]) ORDER BY datname`,
        [['awlad_selim', 'awladselim']]
      );
      if (legacyDbRes.rows.length > 0) {
        const legacyNames = legacyDbRes.rows.map((row) => String(row.datname || '')).filter(Boolean);
        let targetHasApplicationData = false;
        if (targetExists.rows.length > 0) {
          const targetDbName = String(targetExists.rows[0].datname || pgDatabase);
          let targetPool;
          try {
            targetPool = await connectAsPgAdmin({
              host: pgHost,
              port: pgPort,
              adminUser: effectiveAdminUser,
              adminPasswords: [freshSuperPassword, suppliedAdminPassword],
              database: targetDbName,
            });
            const tableRes = await targetPool.query(
              `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY tablename`
            );
            for (const row of tableRes.rows) {
              const tableName = String(row.tablename || '');
              if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tableName)) continue;
              const existsRes = await targetPool.query(
                `SELECT EXISTS (SELECT 1 FROM "public".${quotePgIdent(tableName)} LIMIT 1) AS has_rows`
              );
              if (existsRes.rows[0]?.has_rows === true) {
                targetHasApplicationData = true;
                break;
              }
            }
          } catch (inspectErr) {
            const checkError = new Error(
              `تعذر التأكد من أن قاعدة (${targetDbName}) تحتوي بيانات تطبيق فعلية بينما توجد قاعدة AWLAD قديمة. تم إيقاف الإعداد احترازيًا: ${inspectErr.message}`
            );
            checkError.code = 'LEGACY_DATABASE_MIGRATION_CHECK_FAILED';
            checkError.legacyDatabases = legacyNames;
            throw checkError;
          } finally {
            if (targetPool) await targetPool.end().catch(() => {});
          }
        }

        if (!targetHasApplicationData) {
          const migrationError = new Error(
            `تم العثور على قاعدة البيانات القديمة (${legacyNames.join('، ')}). قاعدة (${pgDatabase}) غير موجودة أو لا تحتوي بيانات تطبيق؛ تم إيقاف إنشاء/تهيئة قاعدة فارغة لحماية البيانات. يلزم تنفيذ ترحيل PostgreSQL معتمد يحافظ على الجداول والملكية قبل متابعة التثبيت.`
          );
          migrationError.code = 'LEGACY_DATABASE_MIGRATION_REQUIRED';
          migrationError.legacyDatabases = legacyNames;
          throw migrationError;
        }
      }
    }
    // Case-insensitive lookup prevents duplicates across Awlad_Selim vs awlad_selim
    const roleCheck = await adminPool.query(
      'SELECT rolname FROM pg_roles WHERE LOWER(rolname) = LOWER($1) LIMIT 1',
      [pgUser]
    );
    if (roleCheck.rows.length > 0 && roleCheck.rows[0]?.rolname) {
      pgUser = String(roleCheck.rows[0].rolname);
    }
    const safeUser = quotePgIdent(pgUser);
    if (roleCheck.rows.length === 0) {
      await adminPool.query(
        `CREATE ROLE ${safeUser} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD ${quotePgLiteral(appPassword)}`
      );
      logger?.info(`تم إنشاء مستخدم قاعدة البيانات المخصص (${pgUser}) بصلاحيات محددة.`);
    } else {
      await adminPool.query(`ALTER ROLE ${safeUser} WITH LOGIN PASSWORD ${quotePgLiteral(appPassword)}`);
      logger?.info(`تم تحديث كلمة مرور مستخدم قاعدة البيانات المخصص (${pgUser}) بكلمة مرور عشوائية محمية.`);
    }

    const dbCheck = await adminPool.query(
      'SELECT datname FROM pg_database WHERE LOWER(datname) = LOWER($1) LIMIT 1',
      [pgDatabase]
    );
    if (dbCheck.rows.length > 0 && dbCheck.rows[0]?.datname) {
      pgDatabase = String(dbCheck.rows[0].datname);
    }
    const safeDb = quotePgIdent(pgDatabase);
    if (dbCheck.rows.length === 0) {
      await adminPool.query(
        `CREATE DATABASE ${safeDb} WITH OWNER ${safeUser} ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0`
      );
      logger?.success(`تم إنشاء قاعدة بيانات (${pgDatabase}) بترميز UTF-8 بنجاح.`);
    } else {
      dbAlreadyExisted = true;
      await adminPool.query(`ALTER DATABASE ${safeDb} OWNER TO ${safeUser}`);
      logger?.info(`قاعدة بيانات (${pgDatabase}) موجودة بالفعل — تم الحفاظ عليها دون حذف أو تكرار.`);
    }
  } finally {
    await adminPool.end().catch(() => {});
  }

  // Ensure schema public & default privileges inside target database (PostgreSQL 15/16+)
  const safeUser = quotePgIdent(pgUser);
  const { Pool } = require('pg');
  const dbAdminPool = await (async () => {
    const candidates = [freshSuperPassword, suppliedAdminPassword, ''].filter((x, i, a) => a.indexOf(x) === i);
    for (const pw of candidates) {
      const p = new Pool({ host: pgHost, port: pgPort, user: effectiveAdminUser, password: pw, database: pgDatabase, max: 2 });
      try {
        await p.query('SELECT 1');
        return p;
      } catch {
        await p.end().catch(() => {});
      }
    }
    return null;
  })();

  if (dbAdminPool) {
    try {
      await dbAdminPool.query(`ALTER SCHEMA public OWNER TO ${safeUser}`);
      await dbAdminPool.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${safeUser}`);
      await dbAdminPool.query(`GRANT ALL PRIVILEGES ON SCHEMA public TO ${safeUser}`);
      // On PostgreSQL 16, ALTER TABLE / ALTER SEQUENCE during upgrades requires table/sequence ownership
      // (GRANT ALL is insufficient when existing tables were previously created by postgres).
      const ownedTblRes = await dbAdminPool.query(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tableowner <> $1`,
        [pgUser]
      );
      for (const row of ownedTblRes.rows || []) {
        const tblName = String(row.tablename || '');
        if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tblName)) {
          await dbAdminPool.query(`ALTER TABLE "public".${quotePgIdent(tblName)} OWNER TO ${safeUser}`);
        }
      }
      const ownedSeqRes = await dbAdminPool.query(
        `SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' AND sequenceowner <> $1`,
        [pgUser]
      );
      for (const row of ownedSeqRes.rows || []) {
        const seqName = String(row.sequencename || '');
        if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(seqName)) {
          await dbAdminPool.query(`ALTER SEQUENCE "public".${quotePgIdent(seqName)} OWNER TO ${safeUser}`);
        }
      }
      await dbAdminPool.query(`GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO ${safeUser}`);
      await dbAdminPool.query(`GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO ${safeUser}`);
      await dbAdminPool.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ${safeUser}`);
      await dbAdminPool.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO ${safeUser}`);
    } catch (err) {
      logger?.warn(`ملاحظة صلاحيات schema: ${err.message}`);
    } finally {
      await dbAdminPool.end().catch(() => {});
    }
  }

  // Verify live connection & schema CREATE permission strictly as dedicated app role
  const appConnTest = await testPgCredentialsConnection({
    host: pgHost,
    port: pgPort,
    user: pgUser,
    password: appPassword,
    database: pgDatabase,
  });
  if (!appConnTest.ok) {
    throw new Error(`فشل التحقق من الاتصال بقاعدة البيانات عبر المستخدم المخصص (${pgUser}): ${appConnTest.error}`);
  }
  if (appConnTest.meta && appConnTest.meta.can_create === false) {
    throw new Error(
      `المستخدم المخصص (${pgUser}) لا يملك صلاحية CREATE على المخطط (${appConnTest.meta.schema_name || 'public'}) داخل قاعدة البيانات (${pgDatabase}).`
    );
  }
  if (String(appConnTest.meta?.enc || '').toUpperCase() !== 'UTF8') {
    logger?.warn(`تنبيه ترميز قاعدة البيانات: ${appConnTest.meta?.enc}`);
  }

  saveProtectedDatabaseConfig({
    paths,
    pgHost,
    pgPort,
    pgDatabase,
    pgUser,
    pgPassword: appPassword,
    jwtSecret,
    googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY || '',
    port: Number(process.env.PORT || process.env.API_PORT || 3000),
    appVersion: '3.0.0',
    ...dpapiAdapter,
  });

  logger?.success(`تم تأمين بيانات الاتصال عبر Windows DPAPI والتحقق من قاعدة ${pgDatabase} (UTF-8).`);

  return {
    ok: true,
    preservedExisting: dbAlreadyExisted,
    pgHost,
    pgPort,
    pgDatabase,
    pgUser,
  };
}

async function runDatabaseMigrations({
  paths = resolveProgramDataPaths(),
  appRoot,
  logger,
  dpapiAdapter = {},
  pool: injectedPoolOverride = null,
  backupsDir: customBackupsDir = '',
  backupRunner = null,
  readyTimeoutMs = 20000,
} = {}) {
  let pool = injectedPoolOverride;
  const ownsPool = !pool;
  if (ownsPool) {
    const envCopy = { ...process.env };
    if (paths?.credentialsVaultPath && fs.existsSync(paths.credentialsVaultPath)) {
      // Ensure sealed DPAPI/runtime.env settings for this installation take precedence over
      // any unrelated PG* environment variables already present in the OS or parent process.
      for (const k of [
        'DATABASE_URL',
        'PG_CONNECTION_STRING',
        'PGHOST',
        'PGPORT',
        'PGDATABASE',
        'PGUSER',
        'PGPASSWORD',
        'DB_HOST',
        'DB_PORT',
        'DB_NAME',
        'DB_USER',
        'DB_PASSWORD',
      ]) {
        delete envCopy[k];
      }
    }
    if (envCopy.AWLAD_ENV_FILE && fs.existsSync(envCopy.AWLAD_ENV_FILE)) {
      readEnvFileIntoEnv({ filePath: envCopy.AWLAD_ENV_FILE, env: envCopy, allowSecrets: true });
    }
    applyProtectedRuntimeToEnv({
      paths,
      env: envCopy,
      dpapiUnprotect: dpapiAdapter.dpapiUnprotect,
    });

    const allowPasswordless = String(envCopy.PG_ALLOW_PASSWORDLESS || '').trim().toLowerCase() === 'true';
    const rawConnStr = String(envCopy.DATABASE_URL || envCopy.PG_CONNECTION_STRING || '').trim();
    const rawMigPass =
      envCopy.PGPASSWORD !== undefined && String(envCopy.PGPASSWORD).trim() !== ''
        ? envCopy.PGPASSWORD
        : envCopy.DB_PASSWORD;
    const passCheck = normalizePgPasswordValue(rawMigPass, { allowPasswordless });

    if (!rawConnStr && !passCheck.valid) {
      const credState = inspectRuntimeCredentialState({ paths, env: envCopy });
      const err = new Error(
        credState.diagnosticMessage ||
          passCheck.message ||
          'تعذر تحميل كلمة مرور PostgreSQL لتشغيل الترحيلات (SCRAM authentication).'
      );
      err.code = credState.diagnosticCode || passCheck.code || 'PG_PASSWORD_MISSING';
      err.migrationStep = 'pg_credentials_load';
      throw err;
    }

    const unified = resolveUnifiedPgConfig({ env: envCopy });

    // Apply validated non-secret + DPAPI-decrypted connection settings into current process for postgres.js
    process.env.PGHOST = unified.pgHost;
    process.env.PGPORT = String(unified.pgPort);
    process.env.PGDATABASE = unified.pgDatabase;
    process.env.PGUSER = unified.pgUser;
    if (passCheck.valid && !passCheck.passwordless) {
      process.env.PGPASSWORD = passCheck.value;
    }
    if (typeof envCopy.JWT_SECRET === 'string' && envCopy.JWT_SECRET.trim()) {
      process.env.JWT_SECRET = envCopy.JWT_SECRET;
    }
    process.env.AWLAD_REQUIRE_POSTGRES = 'true';

    const { Pool } = require('pg');
    const migPoolOpts = rawConnStr
      ? {
          connectionString: rawConnStr,
          max: 5,
          connectionTimeoutMillis: 5000,
        }
      : {
          host: process.env.PGHOST,
          port: Number(process.env.PGPORT),
          user: process.env.PGUSER,
          database: process.env.PGDATABASE,
          max: 5,
          connectionTimeoutMillis: 5000,
        };
    if (!rawConnStr && passCheck.valid && !passCheck.passwordless) {
      migPoolOpts.password = passCheck.value;
    }
    pool = new Pool(migPoolOpts);
  }

  try {
    // Wait until PostgreSQL finishes startup/recovery and accepts SQL queries
    const readyDeadline = Date.now() + Math.max(1000, Number(readyTimeoutMs || 20000));
    let activeSchema = 'public';
    let lastConnectErr = null;
    let sqlReady = false;
    while (Date.now() < readyDeadline) {
      try {
        const envMetaRes = await pool.query(
          'SELECT current_database() AS db_name, current_schema() AS schema_name, version() AS pg_version'
        );
        const meta = envMetaRes.rows[0] || {};
        activeSchema = String(meta.schema_name || 'public').trim() || 'public';
        logger?.info?.(
          `اتصال الترحيل مؤكد: قاعدة ${meta.db_name || process.env.PGDATABASE || 'tejarty_store'} | schema=${activeSchema} | ${String(meta.pg_version || '').split(',')[0]}`
        );
        sqlReady = true;
        break;
      } catch (connErr) {
        lastConnectErr = connErr;
        const code = String(connErr?.code || '').toUpperCase();
        const msg = String(connErr?.message || '');
        // pg-mem or lightweight mocks may not support version()/current_database() even when SQL is already ready
        if (!code && /pg-mem|version|current_database/i.test(msg)) {
          try {
            await pool.query('SELECT 1');
            sqlReady = true;
            break;
          } catch (probeErr) {
            lastConnectErr = probeErr;
          }
        }
        const transient =
          ['ECONNREFUSED', 'ETIMEDOUT', '57P03', '08001', '08006'].includes(code) ||
          /starting up|ECONNREFUSED|timeout/i.test(msg);
        if (!transient) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    if (!sqlReady) {
      try {
        await pool.query('SELECT 1');
      } catch (finalProbeErr) {
        const reason = finalProbeErr?.message || lastConnectErr?.message || 'PostgreSQL not ready';
        const notReadyErr = new Error(`خادم PostgreSQL غير جاهز لاستقبال الترحيلات بعد الانتظار: ${reason}`);
        notReadyErr.code = finalProbeErr?.code || lastConnectErr?.code || 'PG_NOT_READY';
        notReadyErr.migrationStep = 'pg_readiness_check';
        throw notReadyErr;
      }
    }

    const resolvedAppRoot = appRoot || path.resolve(__dirname, '..', '..');
    const resolvedBackupsDir = customBackupsDir || path.join(paths.containerDir, 'backups');
    const pgBackupUrl = pathToFileURL(path.join(resolvedAppRoot, 'server', 'db', 'pgBackup.js')).href;
    let preMigrationBackup = null;
    try {
      if (typeof backupRunner === 'function') {
        preMigrationBackup = await backupRunner({
          pool,
          backupsDir: resolvedBackupsDir,
          schema: activeSchema,
          reason: 'smart_setup_pre_migration',
          logger,
        });
      } else {
        const { autoBackupBeforeMigration } = await import(pgBackupUrl);
        preMigrationBackup = await autoBackupBeforeMigration({
          pool,
          backupsDir: resolvedBackupsDir,
          pgConfig: ownsPool
            ? {
                host: process.env.PGHOST,
                port: Number(process.env.PGPORT || 5432),
                user: process.env.PGUSER,
                password: process.env.PGPASSWORD,
                database: process.env.PGDATABASE,
              }
            : null,
          reason: 'smart_setup_pre_migration',
          schema: activeSchema,
          logger,
          requireBackupsDir: true,
        });
      }
      if (!preMigrationBackup?.ok) {
        throw new Error(preMigrationBackup?.error || 'لم يتم تأكيد نتيجة النسخ الاحتياطي قبل الترحيل.');
      }
    } catch (backupErr) {
      const msg = backupErr?.message || String(backupErr);
      logger?.error?.(`تم إيقاف الترحيل لحماية البيانات — فشل النسخ الاحتياطي أو التحقق منه: ${msg}`);
      const bErr = new Error(
        `تم إيقاف ترقية/تحديث قاعدة البيانات لحماية البيانات: فشل إنشاء أو التحقق من النسخة الاحتياطية قبل الترحيل (${msg})`
      );
      bErr.code = 'DB_PRE_MIGRATION_BACKUP_FAILED';
      bErr.migrationStep = 'pre_migration_backup';
      throw bErr;
    }

    const postgresJsUrl = pathToFileURL(path.join(resolvedAppRoot, 'server', 'db', 'postgres.js')).href;
    const { initializeSchema, CORE_REQUIRED_TABLES, CORE_REQUIRED_COLUMNS } = await import(postgresJsUrl);
    const migRes = await initializeSchema(pool, { preMigrationBackup: false });
    if (!migRes?.success) {
      const stepName = migRes?.failedMigrationStep || 'unknown';
      const tblPart = migRes?.failedTable ? ` | الجدول: ${migRes.failedTable}` : '';
      const colPart = migRes?.failedColumn ? ` | العمود: ${migRes.failedColumn}` : '';
      const migErr = new Error(
        `فشل تنفيذ تحديثات الجداول (Migrations) عند الخطوة [${stepName}]${tblPart}${colPart}: ${migRes?.error || 'unknown error'}`
      );
      migErr.code = migRes?.code || 'DB_MIGRATION_FAILED';
      migErr.migrationStep = migRes?.failedMigrationStep || 'initialize_schema';
      migErr.failedTable = migRes?.failedTable || null;
      migErr.failedColumn = migRes?.failedColumn || null;
      migErr.failedConstraint = migRes?.failedConstraint || null;
      migErr.preMigrationBackupPath = preMigrationBackup?.snapshotPath || null;
      throw migErr;
    }

    const tablesRes = await pool.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
      [activeSchema]
    );
    const tableSet = new Set(tablesRes.rows.map((r) => r.table_name));
    const requiredTables =
      Array.isArray(CORE_REQUIRED_TABLES) && CORE_REQUIRED_TABLES.length > 0
        ? CORE_REQUIRED_TABLES
        : [
            'users',
            'user_sessions',
            'employees',
            'customers',
            'suppliers',
            'product_groups',
            'product_categories',
            'product_units_catalog',
            'products',
            'product_units',
            'warehouses',
            'cashboxes',
            'invoices',
            'invoice_items',
            'invoice_payments',
            'invoice_returns',
            'invoice_return_items',
            'financial_transactions',
            'stock_movements',
            'expenses_incomes',
            'cheques',
            'installments',
            'representatives',
            'rep_transfers',
            'rep_item_transfers',
            'rep_item_transfer_items',
            'customer_item_orders',
            'customer_item_order_items',
            'order_status_history',
            'order_advance_payments',
            'rep_custody_operations',
            'sales_return_requests',
            'sales_return_request_items',
            'purchase_return_requests',
            'purchase_return_request_items',
            'rep_custody_return_requests',
            'rep_custody_return_request_items',
            'owner_accounts',
            'owner_transactions',
            'stock_counts',
            'stock_transfer_requests',
            'pairing_tokens',
            'paired_devices',
            'idempotency_keys',
            'sync_conflicts',
            'sync_operation_logs',
            'sync_dispatch_batches',
            'user_sync_states',
            'marketing_collections',
            'marketing_collection_products',
            'marketing_offers',
            'marketing_offer_images',
            'marketing_banners',
            'marketing_brands',
            'marketing_section_brands',
            'stock_availability_requests',
            'admin_notifications',
            'audit_logs',
            'migration_logs',
            'schema_migrations',
            'system_settings',
            'identities',
            'identity_roles',
            'identity_conflicts',
            'system_bootstrap_lock',
          ];

    const missing = requiredTables.filter((t) => !tableSet.has(t));
    if (missing.length > 0) {
      const verErr = new Error(`جداول أساسية مفقودة بعد تشغيل Migrations (${activeSchema}): ${missing.join(', ')}`);
      verErr.code = 'DB_MIGRATION_VERIFICATION_FAILED';
      verErr.migrationStep = 'verify_required_tables';
      verErr.failedTable = missing[0];
      throw verErr;
    }

    if (CORE_REQUIRED_COLUMNS && typeof CORE_REQUIRED_COLUMNS === 'object') {
      const colsRes = await pool.query(
        `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1`,
        [activeSchema]
      );
      const colMap = new Map();
      for (const r of colsRes.rows || []) {
        if (!colMap.has(r.table_name)) colMap.set(r.table_name, new Set());
        colMap.get(r.table_name).add(r.column_name);
      }
      for (const [tblName, reqCols] of Object.entries(CORE_REQUIRED_COLUMNS)) {
        const present = colMap.get(tblName) || new Set();
        const missingCols = (reqCols || []).filter((c) => !present.has(c));
        if (missingCols.length > 0) {
          const colErr = new Error(
            `أعمدة أساسية مفقودة بعد تشغيل Migrations | الجدول: ${tblName} | العمود: ${missingCols[0]} (المفقود: ${missingCols.join(', ')})`
          );
          colErr.code = 'DB_SCHEMA_COLUMN_MISSING';
          colErr.migrationStep = 'verify_required_columns';
          colErr.failedTable = tblName;
          colErr.failedColumn = missingCols[0];
          throw colErr;
        }
      }
    }

    const retiredFound = ['advances_deductions', 'attendance', 'payrolls'].filter((t) => tableSet.has(t));
    if (retiredFound.length > 0) {
      const retErr = new Error(`تعارض في المخطط: الجداول الملغاة ما زالت موجودة (${retiredFound.join(', ')}).`);
      retErr.code = 'DB_MIGRATION_VERIFICATION_FAILED';
      retErr.migrationStep = 'verify_retired_tables_removed';
      retErr.failedTable = retiredFound[0];
      throw retErr;
    }

    let seqSet = new Set();
    let seqCatalogAvailable = false;
    try {
      const seqRes = await pool.query(
        `SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema = $1`,
        [activeSchema]
      );
      seqSet = new Set((seqRes.rows || []).map((r) => r.sequence_name));
      seqCatalogAvailable = true;
    } catch (seqQueryErr) {
      if (
        seqQueryErr?.code ||
        !/relation\s+["']?sequences["']?\s+does not exist/i.test(String(seqQueryErr?.message || ''))
      ) {
        throw seqQueryErr;
      }
    }
    if (seqCatalogAvailable) {
      const requiredSeqs = ['seq_sales_invoice_no', 'seq_sync_dispatch_no', 'seq_customer_order_no'];
      const missingSeqs = requiredSeqs.filter((s) => !seqSet.has(s));
      if (missingSeqs.length > 0) {
        const seqErr = new Error(`تسلسلات الترقيم مفقودة بعد تشغيل Migrations: ${missingSeqs.join(', ')}`);
        seqErr.code = 'DB_MIGRATION_VERIFICATION_FAILED';
        seqErr.migrationStep = 'verify_required_sequences';
        throw seqErr;
      }
    }

    const pendingMigRes = await pool.query(
      `SELECT migration_name, status, error_message FROM schema_migrations WHERE status <> 'applied'`
    );
    if (pendingMigRes.rows && pendingMigRes.rows.length > 0) {
      const badList = pendingMigRes.rows.map((r) => `${r.migration_name}(${r.status})`).join(', ');
      const ledgerErr = new Error(`توجد خطوات ترحيل غير مكتملة في schema_migrations: ${badList}`);
      ledgerErr.code = 'DB_MIGRATION_VERIFICATION_FAILED';
      ledgerErr.migrationStep = pendingMigRes.rows[0]?.migration_name || 'schema_migrations_audit';
      throw ledgerErr;
    }

    const statsRes = await pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM users) AS users_count,
        (SELECT COUNT(*)::int FROM customers) AS customers_count,
        (SELECT COUNT(*)::int FROM products) AS products_count,
        (SELECT COUNT(*)::int FROM invoices) AS invoices_count
    `);
    const stats = statsRes.rows[0] || {};
    logger?.success(
      `اكتمل تجهيز قاعدة البيانات بنجاح (${tableSet.size} جدول في ${activeSchema}) | المستخدمين: ${stats.users_count || 0} | العملاء: ${stats.customers_count || 0} | الأصناف: ${stats.products_count || 0} | الفواتير: ${stats.invoices_count || 0}`
    );

    return {
      ok: true,
      activeSchema,
      tableCount: tableSet.size,
      stats,
      needsFirstAdminSetup: Number(stats.users_count || 0) === 0,
      backupsDir: resolvedBackupsDir,
      preMigrationBackup: preMigrationBackup
        ? {
            ok: Boolean(preMigrationBackup.ok),
            skipped: Boolean(preMigrationBackup.skipped),
            reason: preMigrationBackup.reason || null,
            snapshotPath: preMigrationBackup.snapshotPath || null,
            pgDumpPath: preMigrationBackup.pgDumpPath || null,
            backupId: preMigrationBackup.backupId || null,
            tableCount: preMigrationBackup.tableCount ?? null,
            totalRows: preMigrationBackup.totalRows ?? null,
            fileBytes: preMigrationBackup.fileBytes ?? null,
            verifiedSha256: preMigrationBackup.verifiedSha256 || null,
          }
        : null,
    };
  } finally {
    if (ownsPool) {
      await pool.end().catch(() => {});
    }
  }
}

module.exports = {
  PINNED_PG_DOWNLOAD,
  selectBestPostgreSqlInstance,
  resolveWindowsPowerShellExe,
  extractJsonFromPowerShellOutput,
  extractBaseDirFromPathName,
  extractDataDirFromPathName,
  extractPortFromPathName,
  readPortFromPostgresqlConf,
  ensureLocalPostgresRunning,
  runPowerShell,
  testTcpPort,
  checkIsAdminWindows,
  checkSystemRequirements,
  detectPostgreSQL,
  downloadPostgreSQLIfNeeded,
  installPostgreSQLSilently,
  provisionDatabaseAndRole,
  runDatabaseMigrations,
  testPgCredentialsConnection,
  verifyDownloadedPgInstaller,
  verifyPeExecutableHeader,
  resolveTrustedSha256ForFilename,
  hardenPostgresqlListenAddress,
  waitForPostgresTcp,
};
