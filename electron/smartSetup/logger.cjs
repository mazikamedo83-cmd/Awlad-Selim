const fs = require('node:fs');
const path = require('node:path');

function redactSecrets(text) {
  let out = String(text ?? '');
  if (!out) return '';
  out = out
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, 'postgresql://***:***@***')
    .replace(/(password|superpassword|pgpassword|jwt_secret|secret|token)\s*([=:])\s*([^\s,;'"`]+)/gi, '$1$2***')
    .replace(/(--superpassword\s+)([^\s]+)/gi, '$1***');
  return out;
}

function formatLogStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function createSetupLogger({ logsDir, onEntry = null, secretValues = [] } = {}) {
  const resolvedDir = path.resolve(logsDir || path.join(process.cwd(), 'logs'));
  fs.mkdirSync(resolvedDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const sessionLogPath = path.join(resolvedDir, `setup-${stamp}.log`);
  const latestLogPath = path.join(resolvedDir, 'setup-latest.log');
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

  function write(level, message, extra = null) {
    const cleanMsg = sanitizeLine(message);
    const extraClean = extra ? ` | ${sanitizeLine(typeof extra === 'string' ? extra : JSON.stringify(extra))}` : '';
    const line = `[${formatLogStamp()}] [${level.toUpperCase()}] ${cleanMsg}${extraClean}`;

    try {
      fs.appendFileSync(sessionLogPath, line + '\n', 'utf8');
      fs.appendFileSync(latestLogPath, line + '\n', 'utf8');
    } catch {
      // Ignore secondary file write error if disk is full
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
    registerSecret(secret) {
      if (typeof secret === 'string' && secret.length >= 4) {
        runtimeSecrets.add(secret);
      }
    },
    info: (msg, extra) => write('INFO', msg, extra),
    warn: (msg, extra) => write('WARN', msg, extra),
    error: (msg, extra) => write('ERROR', msg, extra),
    success: (msg, extra) => write('OK', msg, extra),
  };
}

module.exports = {
  redactSecrets,
  createSetupLogger,
};
