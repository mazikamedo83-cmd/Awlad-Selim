const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const STRUCTURED_LOG_FILES = {
  installer: 'installer.log',
  serverStartup: 'server-startup.log',
  database: 'database-connection.log',
  healthCheck: 'health-check.log',
  service: 'service-management.log',
};

const MAX_LOG_BYTES = 5 * 1024 * 1024;

function redactSecrets(text) {
  let out = String(text ?? '');
  if (!out) return '';
  out = out
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, 'postgresql://***:***@***')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 ***')
    .replace(/(--superpassword\s+)([^\s]+)/gi, '$1***')
    .replace(/\b(password|superpassword|pgpassword|db_password|jwt_secret|secret|token|authorization)\s*([=:])\s*([^\s,;'"`]+)/gi, '$1$2***');
  return out;
}

function formatLogStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function rotateLogIfNeeded(filePath, maxBytes = MAX_LOG_BYTES) {
  try {
    if (fs.existsSync(filePath) && fs.statSync(filePath).size > maxBytes) {
      const prevPath = `${filePath}.prev`;
      if (fs.existsSync(prevPath)) fs.unlinkSync(prevPath);
      fs.renameSync(filePath, prevPath);
    }
  } catch {
    // Non-fatal log rotation error
  }
}

function appendStructuredLog(logsDir, filename, level, message, extra = null) {
  if (!logsDir || !filename) return '';
  const cleanMsg = redactSecrets(message);
  const extraClean = extra ? ` | ${redactSecrets(typeof extra === 'string' ? extra : JSON.stringify(extra))}` : '';
  const line = `[${formatLogStamp()}] [${String(level || 'INFO').toUpperCase()}] ${cleanMsg}${extraClean}`;
  try {
    fs.mkdirSync(logsDir, { recursive: true });
    const fullPath = path.join(logsDir, filename);
    rotateLogIfNeeded(fullPath);
    fs.appendFileSync(fullPath, line + '\n', 'utf8');
  } catch {
    // Ignore secondary file write error if disk is full
  }
  return line;
}

function readTailRedacted(filePath, maxLines = 40) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return '(غير موجود)';
    const content = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const lines = content.split(/\r?\n/).filter((l) => l.length > 0);
    if (lines.length === 0) return '(فارغ)';
    return lines.slice(-maxLines).map((l) => redactSecrets(l)).join('\n');
  } catch (err) {
    return `(تعذر قراءة السجل: ${redactSecrets(err?.message || String(err))})`;
  }
}

function extractErrorAndStackTail(filePath, maxLines = 60) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return '(غير موجود)';
    const content = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const lines = content.split(/\r?\n/).filter((l) => l.length > 0);
    const errorRe = /\[ERROR\]|\[FAIL\]|Error:|SyntaxError|TypeError|ReferenceError|RangeError|AggregateError|EADDRINUSE|ECONNREFUSED|EACCES|EPERM|ENOENT|SQLSTATE|exited with code|^\s+at\s+/i;
    const matched = [];
    for (let i = 0; i < lines.length; i++) {
      if (errorRe.test(lines[i])) {
        matched.push(redactSecrets(lines[i]));
      }
    }
    if (matched.length === 0) return '(لم يتم العثور على سطور أخطاء أو Stack Trace)';
    return matched.slice(-maxLines).join('\n');
  } catch (err) {
    return `(تعذر تحليل الأخطاء: ${redactSecrets(err?.message || String(err))})`;
  }
}

function generateDiagnosticReport({ paths, port = 3000, extra = {} } = {}) {
  const logsDir = path.resolve(paths?.logsDir || path.join(process.cwd(), 'logs'));
  fs.mkdirSync(logsDir, { recursive: true });

  const ctx = extra && typeof extra === 'object' ? extra : {};
  const taskStatus = ctx.taskStatus || null;
  const portInfo = ctx.portInfo || null;
  const safeVal = (v) => (v === undefined || v === null || v === '' ? 'N/A' : redactSecrets(String(v)));

  const reportSections = [
    '============================================================',
    'TEJARTY STORE - Support Diagnostic Report (Secrets Redacted)',
    '============================================================',
    `Generated At : ${new Date().toISOString()}`,
    `Platform     : ${process.platform} (${os.release()}) | Arch: ${process.arch}`,
    `Hostname     : ${os.hostname()}`,
    `Node Version : ${process.versions?.node || process.version}`,
    `Electron Ver : ${process.versions?.electron || 'N/A'}`,
    `Target Port  : ${Number(port || 3000)}`,
    `Logs Dir     : ${logsDir}`,
    '',
    '--- Failure Summary ---',
    `Failed Stage       : ${safeVal(ctx.failedStageId || ctx.stageId)}`,
    `Failure Time       : ${safeVal(ctx.failedAt || new Date().toISOString())}`,
    `Service / Task     : ${safeVal(ctx.taskName || ctx.serviceName || 'TEJARTY_STORE_Central_Server')}`,
    `Primary Cause Code : ${safeVal(ctx.primaryCauseCode || ctx.errorCode)}`,
    `Exit Code / Result : ${safeVal(ctx.exitCode ?? taskStatus?.lastTaskResult)}`,
    `Task State         : ${safeVal(taskStatus?.state)}`,
    `Corrective Action  : ${safeVal(ctx.correctiveAction)}`,
    `Retry Result       : ${safeVal(ctx.retryResult)}`,
    `Error Message      : ${safeVal(ctx.errorMessage)}`,
    '',
    '--- Service Execution Settings (Non-Secret) ---',
    `Executable Path    : ${safeVal(ctx.exePath || process.execPath)}`,
    `App Root           : ${safeVal(ctx.appRoot)}`,
    `Working Directory  : ${safeVal(ctx.workingDirectory || process.cwd())}`,
    `Service Host Path  : ${safeVal(ctx.serviceHostPath)}`,
    `Server Entry Path  : ${safeVal(ctx.serverEntryPath)}`,
    `Launcher Script    : ${safeVal(ctx.launcherPath)}`,
    `NODE_ENV           : ${safeVal(process.env.NODE_ENV)}`,
    `STRICT POSTGRES    : ${safeVal(process.env.TEJARTY_REQUIRE_POSTGRES || process.env.AWLAD_REQUIRE_POSTGRES)}`,
    '',
    '--- PostgreSQL & Migration Status ---',
    `PG Host            : ${safeVal(ctx.pgHost || process.env.PGHOST)}`,
    `PG Port            : ${safeVal(ctx.pgPort ?? process.env.PGPORT)}`,
    `PG Database        : ${safeVal(ctx.pgDatabase || process.env.PGDATABASE)}`,
    `PG User            : ${safeVal(ctx.pgUser || process.env.PGUSER)}`,
    `PG TCP Reachable   : ${ctx.pgReachable === undefined ? 'N/A' : String(Boolean(ctx.pgReachable))}`,
    `Migration Step     : ${safeVal(ctx.migrationStep)}`,
    `Failed Table       : ${safeVal(ctx.failedTable)}`,
    `Failed Column      : ${safeVal(ctx.failedColumn)}`,
    `Failed Constraint  : ${safeVal(ctx.failedConstraint)}`,
    '',
    '--- Port Listener Status ---',
    `Port In Use        : ${portInfo ? String(Boolean(portInfo.inUse)) : 'N/A'}`,
    `Listener PID       : ${safeVal(portInfo?.pid)}`,
    `Listener Process   : ${safeVal(portInfo?.processName)}`,
    `Listener Command   : ${safeVal(portInfo?.commandLine)}`,
    '',
  ];

  if (Array.isArray(ctx.diagnosticsChecklist) && ctx.diagnosticsChecklist.length > 0) {
    reportSections.push('--- Provisioning Checklist (PASS/FAIL) ---');
    for (const item of ctx.diagnosticsChecklist) {
      reportSections.push(`${safeVal(item.label).padEnd(28)}: ${safeVal(item.value)}`);
    }
    reportSections.push('');
  }

  if (ctx.stackTrace) {
    reportSections.push('--- Direct Stack Trace ---');
    reportSections.push(redactSecrets(String(ctx.stackTrace)));
    reportSections.push('');
  }

  if (extra && Object.keys(extra).length > 0) {
    reportSections.push('--- Extra Context ---');
    reportSections.push(redactSecrets(JSON.stringify(extra, null, 2)));
    reportSections.push('');
  }

  // Include non-secret runtime.env safely (filtering out any secret-looking keys)
  const secretKeyRe = /(PASS|SECRET|TOKEN|KEY|URL|CONNECTION_STRING)/i;
  if (paths?.runtimeEnvPath && fs.existsSync(paths.runtimeEnvPath)) {
    reportSections.push('--- runtime.env (Non-Secret Keys Only) ---');
    try {
      const lines = fs.readFileSync(paths.runtimeEnvPath, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIdx = line.indexOf('=');
        if (eqIdx <= 0) continue;
        const key = line.slice(0, eqIdx).trim();
        const val = line.slice(eqIdx + 1).trim();
        if (secretKeyRe.test(key)) {
          reportSections.push(`${key}=***REDACTED***`);
        } else {
          reportSections.push(`${key}=${redactSecrets(val)}`);
        }
      }
    } catch (err) {
      reportSections.push(`(تعذر قراءة runtime.env: ${redactSecrets(err?.message || String(err))})`);
    }
    reportSections.push('');
  }

  for (const [label, fname] of [
    ['install-manifest.json', paths?.installManifestPath],
    ['network-status.json', paths?.networkStatusPath],
  ]) {
    if (fname && fs.existsSync(fname)) {
      reportSections.push(`--- ${label} ---`);
      reportSections.push(readTailRedacted(fname, 80));
      reportSections.push('');
    }
  }

  for (const fname of [STRUCTURED_LOG_FILES.serverStartup, 'backend-service.log']) {
    const fpath = path.join(logsDir, fname);
    if (fs.existsSync(fpath)) {
      reportSections.push(`--- Extracted Errors & Stack Traces: ${fname} ---`);
      reportSections.push(extractErrorAndStackTail(fpath, 60));
      reportSections.push('');
    }
  }

  const logFiles = [
    STRUCTURED_LOG_FILES.installer,
    STRUCTURED_LOG_FILES.serverStartup,
    STRUCTURED_LOG_FILES.database,
    STRUCTURED_LOG_FILES.healthCheck,
    STRUCTURED_LOG_FILES.service,
    'backend-service.log',
    'setup-latest.log',
  ];

  for (const fname of logFiles) {
    const fpath = path.join(logsDir, fname);
    if (fs.existsSync(fpath)) {
      reportSections.push(`--- Log Tail: ${fname} ---`);
      reportSections.push(readTailRedacted(fpath, 45));
      reportSections.push('');
    }
  }

  const reportText = redactSecrets(reportSections.join('\n'));
  const reportPath = path.join(logsDir, 'diagnostic-report-latest.txt');
  const tmpPath = `${reportPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, reportText, 'utf8');
  fs.renameSync(tmpPath, reportPath);
  return { ok: true, reportPath, reportText };
}

function createSetupLogger({ logsDir, onEntry = null, secretValues = [] } = {}) {
  const resolvedDir = path.resolve(logsDir || path.join(process.cwd(), 'logs'));
  fs.mkdirSync(resolvedDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const sessionLogPath = path.join(resolvedDir, `setup-${stamp}.log`);
  const latestLogPath = path.join(resolvedDir, 'setup-latest.log');
  const installerLogPath = path.join(resolvedDir, STRUCTURED_LOG_FILES.installer);
  const runtimeSecrets = new Set(
    (Array.isArray(secretValues) ? secretValues : []).filter((s) => typeof s === 'string' && s.length >= 4)
  );

  function sanitizeLine(msg) {
    let clean = redactSecrets(msg);
    for (const secret of runtimeSecrets) {
      if (secret && clean.includes(secret)) {
        clean = clean.split(secret).join('***');
      }
    }
    return clean;
  }

  function writeToFile(targetPath, line) {
    try {
      rotateLogIfNeeded(targetPath);
      fs.appendFileSync(targetPath, line + '\n', 'utf8');
    } catch {
      // Ignore secondary file write error if disk is full
    }
  }

  function write(level, message, extra = null, channel = null) {
    const cleanMsg = sanitizeLine(message);
    const extraClean = extra ? ` | ${sanitizeLine(typeof extra === 'string' ? extra : JSON.stringify(extra))}` : '';
    const line = `[${formatLogStamp()}] [${level.toUpperCase()}] ${cleanMsg}${extraClean}`;

    writeToFile(sessionLogPath, line);
    writeToFile(latestLogPath, line);
    writeToFile(installerLogPath, line);
    if (channel && STRUCTURED_LOG_FILES[channel]) {
      writeToFile(path.join(resolvedDir, STRUCTURED_LOG_FILES[channel]), line);
    }

    if (typeof onEntry === 'function') {
      try {
        onEntry({ level, message: cleanMsg + extraClean, line, timestamp: new Date().toISOString() });
      } catch {
        // Ignore callback errors
      }
    }
    return line;
  }

  return {
    sessionLogPath,
    latestLogPath,
    installerLogPath,
    logsDir: resolvedDir,
    registerSecret(secret) {
      if (typeof secret === 'string' && secret.length >= 4) {
        runtimeSecrets.add(secret);
      }
    },
    info: (msg, extra, channel) => write('INFO', msg, extra, channel),
    warn: (msg, extra, channel) => write('WARN', msg, extra, channel),
    error: (msg, extra, channel) => write('ERROR', msg, extra, channel),
    success: (msg, extra, channel) => write('OK', msg, extra, channel),
    channel: (channelName, level, msg, extra) => write(level || 'INFO', msg, extra, channelName),
  };
}

module.exports = {
  STRUCTURED_LOG_FILES,
  redactSecrets,
  appendStructuredLog,
  readTailRedacted,
  generateDiagnosticReport,
  createSetupLogger,
};
