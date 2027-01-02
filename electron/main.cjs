const { app, BrowserWindow, Menu, dialog, ipcMain, shell, clipboard, session, safeStorage } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { openLocalSqlite } = require('./localSqlite.cjs');
const {
  prepareElectronDataDirectory,
  applyElectronRuntimeEnvironment,
  determineFreshDatabaseState,
  getWindowsProgramDataPaths,
  resolveWindowsPackagedStartupPlan,
  getPackagedWindowsRemoteServerUrl,
  hasExplicitPgCredentials,
} = require('./dataBootstrap.cjs');
const {
  writeEncryptedOfflineFile: writeVaultEncryptedFile,
  readEncryptedOfflineFile: readVaultEncryptedFile,
  inspectOfflineVaultHealth,
  resolveClientVaultDir,
} = require('./vaultCrypto.cjs');
const {
  applyProtectedRuntimeToEnv,
  readProtectedDatabaseSecrets,
  readEnvFileIntoEnv,
  readNonSecretRuntimeEnv,
  isVaultReadable,
  inspectRuntimeCredentialState,
  readDesktopBootstrapTokenFile,
  clearDesktopBootstrapTokenFile,
  readPriorityBoolEnv,
  readPriorityStringEnv,
} = require('./smartSetup/dpapiVault.cjs');
const { probeLocalHealth, detectPrimaryLanIps } = require('./smartSetup/networkService.cjs');
const { ensureLocalPostgresRunning } = require('./smartSetup/postgresProvisioner.cjs');
const { runSmartSetupOrchestration } = require('./smartSetup/orchestrator.cjs');
const { openSmartSetupWindow } = require('./smartSetup/setupWindow.cjs');

let mainWindow = null;
let serverInstance = null;
let offlineUiServer = null;
let localSqliteEngine = null;
let desktopState = {
  isElectron: true,
  platform: process.platform,
  dataDir: '',
  backupsDir: '',
  logsDir: '',
  programDataDir: '',
  offlineClientDir: '',
  legacyOfflineClientDir: '',
  localSqlitePath: null,
  distDir: '',
  uiEntry: '',
  envFilePath: null,
  port: 3000,
  lanUrls: [],
  attachedToService: false,
  offlineMode: false,
  offlineServerIdentity: '',
  databaseState: null,
};
let isShuttingDown = false;
let desktopLang = String(app.getLocale() || 'ar').toLowerCase().startsWith('en') ? 'en' : 'ar';
app.setName(desktopLang === 'en' ? 'TEJARTY STORE' : 'تجارتي ستور');
let ipcHandlersRegistered = false;
let electronInternalBootstrapToken = '';
let activeMainOriginUrl = '';

// Ensure single instance on Windows with brief handoff retry for --installer -> main launch transitions
let gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock && process.platform === 'win32') {
  for (let attempt = 0; attempt < 5 && !gotSingleInstanceLock; attempt++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
    gotSingleInstanceLock = app.requestSingleInstanceLock();
  }
}
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function getAppRoot() {
  return app.getAppPath();
}

function getLegacySourceCandidates(appRoot) {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'server', 'data'));
  }
  candidates.push(path.join(path.dirname(process.execPath), 'server', 'data'));
  candidates.push(path.join(appRoot, 'server', 'data'));
  return candidates;
}

function getEnvFileCandidates(appRoot) {
  const candidates = [];
  if (process.env.AWLAD_ENV_FILE) {
    candidates.push(process.env.AWLAD_ENV_FILE);
  }
  candidates.push(path.join(path.dirname(process.execPath), '.env'));
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, '.env'));
  }
  if (!app.isPackaged) {
    candidates.push(path.join(appRoot, '.env'));
  }
  return candidates;
}

function showLanDialog() {
  const isEn = desktopLang === 'en';
  const urls = (desktopState.lanUrls || []).map((u) => u.url);
  const urlListText = urls.length > 0
    ? urls.join('\n')
    : `http://127.0.0.1:${desktopState.port}`;

  const detail = isEn
    ? [
        `TEJARTY STORE server is running on port: ${desktopState.port}`,
        '',
        'Local Network (LAN) URLs (for Representatives & Customer App):',
        urlListText,
        '',
        `Active data directory:\n${desktopState.dataDir}`,
      ].join('\n')
    : [
        `يعمل خادم شركة تجارتي ستور لتجارة الجملة والتوزيع حاليًا على المنفذ: ${desktopState.port}`,
        '',
        'عناوين الاتصال على الشبكة المحلية (للمندوبين وتطبيق العملاء):',
        urlListText,
        '',
        `مجلد البيانات النشط:\n${desktopState.dataDir}`,
      ].join('\n');

  const buttons = urls.length > 0
    ? [isEn ? 'Copy first LAN URL' : 'نسخ أول عنوان LAN', isEn ? 'Close' : 'إغلاق']
    : [isEn ? 'Close' : 'إغلاق'];
  dialog.showMessageBox(mainWindow || undefined, {
    type: 'info',
    title: isEn ? 'Local Network (LAN) - TEJARTY STORE' : 'اتصال الشبكة المحلية - تجارتي ستور',
    message: isEn ? 'TEJARTY STORE LAN Server Info' : 'بيانات خادم تجارتي ستور على الشبكة المحلية (LAN)',
    detail,
    buttons,
    defaultId: 0,
  }).then((res) => {
    if (urls.length > 0 && res.response === 0) {
      clipboard.writeText(urls[0]);
    }
  }).catch(() => {});
}

function buildApplicationMenu(lang = desktopLang) {
  desktopLang = lang === 'en' ? 'en' : 'ar';
  const isEn = desktopLang === 'en';
  const template = [
    {
      label: isEn ? 'File' : 'ملف',
      submenu: [
        {
          label: isEn ? 'Open Application Data Folder' : 'فتح مجلد بيانات البرنامج',
          click: () => {
            if (desktopState.dataDir) shell.openPath(desktopState.dataDir);
          },
        },
        {
          label: isEn ? 'Open Backups Folder' : 'فتح مجلد النسخ الاحتياطية',
          click: () => {
            if (desktopState.backupsDir) shell.openPath(desktopState.backupsDir);
          },
        },
        {
          label: isEn ? 'Open Setup & Service Logs' : 'فتح مجلد سجلات النظام والتثبيت',
          click: () => {
            if (desktopState.logsDir) shell.openPath(desktopState.logsDir);
          },
        },
        { type: 'separator' },
        {
          label: isEn ? 'Print Current Page' : 'طباعة الصفحة الحالية',
          accelerator: 'CmdOrCtrl+P',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents
                .executeJavaScript(
                  `(() => {
                    const hasPreview = Boolean(document.querySelector('.print-sheet') || document.querySelector('[data-testid="dual-invoice-print-btn"]'));
                    if (hasPreview) {
                      window.dispatchEvent(new CustomEvent('tejarty:print-active-document'));
                      return { handled: true };
                    }
                    const cfg = window.__TEJARTY_ACTIVE_PRINT_CFG__ || null;
                    return { handled: false, cfg };
                  })()`,
                  true
                )
                .then((res) => {
                  if ((!res || !res.handled) && mainWindow && !mainWindow.isDestroyed()) {
                    const cfg = res && res.cfg ? res.cfg : null;
                    const deviceName = cfg && typeof cfg.defaultPrinterName === 'string' && cfg.defaultPrinterName.trim()
                      ? cfg.defaultPrinterName.trim()
                      : undefined;
                    const copies = cfg ? Math.max(1, Math.min(20, Math.floor(Number(cfg.copies || 1)))) : 1;
                    const silent = Boolean(deviceName && cfg && cfg.silentPrint);
                    mainWindow.webContents.print({
                      printBackground: true,
                      copies,
                      silent,
                      ...(deviceName ? { deviceName } : {}),
                    });
                  }
                })
                .catch(() => {
                  if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.print({ printBackground: true });
                  }
                });
            }
          },
        },
        { type: 'separator' },
        {
          label: isEn ? 'Safe Exit & Stop Server' : 'خروج آمن وإغلاق الخادم',
          accelerator: 'Alt+F4',
          click: () => app.quit(),
        },
      ],
    },
    {
      label: isEn ? 'View' : 'عرض',
      submenu: [
        { label: isEn ? 'Reload' : 'إعادة تحميل', role: 'reload' },
        { label: isEn ? 'Force Reload (Clear Cache)' : 'إعادة تحميل قسري (مسح الكاش)', role: 'forceReload' },
        { label: isEn ? 'Zoom In' : 'تكبير', role: 'zoomIn' },
        { label: isEn ? 'Zoom Out' : 'تصغير', role: 'zoomOut' },
        { label: isEn ? 'Reset Zoom' : 'الحجم الافتراضي', role: 'resetZoom' },
        { type: 'separator' },
        { label: isEn ? 'Toggle Fullscreen' : 'ملء الشاشة', role: 'togglefullscreen' },
      ],
    },
    {
      label: isEn ? 'Network & Data' : 'الشبكة والبيانات',
      submenu: [
        {
          label: isEn ? 'LAN Addresses (For Reps & Customers)' : 'عناوين الشبكة المحلية (للمندوبين والعملاء)',
          click: () => showLanDialog(),
        },
        {
          label: isEn ? 'Application Version Info' : 'معلومات نسخة البرنامج',
          click: () => {
            dialog.showMessageBox(mainWindow || undefined, {
              type: 'info',
              title: isEn ? 'TEJARTY STORE' : 'تجارتي ستور',
              message: isEn
                ? `TEJARTY STORE (${app.getVersion()})`
                : `تجارتي ستور - شركة تجارتي ستور لتجارة الجملة والتوزيع (${app.getVersion()})`,
              detail: isEn
                ? [
                    `Data Folder: ${desktopState.dataDir}`,
                    `Backups Folder: ${desktopState.backupsDir}`,
                    `Server Port: ${desktopState.port}`,
                  ].join('\n')
                : [
                    `مجلد البيانات: ${desktopState.dataDir}`,
                    `مجلد النسخ الاحتياطية: ${desktopState.backupsDir}`,
                    `منفذ الخادم: ${desktopState.port}`,
                  ].join('\n'),
            });
          },
        },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

function sanitizeKeySegment(val) {
  return String(val || 'default').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'default';
}

const LEGACY_OFFLINE_FILE_TOMBSTONES = '__legacy_offline_file_tombstones';

function legacyOfflineFileTombstoneKey(namespace, key) {
  // Keep the logical identity collision-free. File paths are sanitized for
  // compatibility, but tombstones must distinguish keys such as "a/b" and
  // "a_b" so deleting one can never hide the other's legacy record.
  return JSON.stringify([String(namespace), String(key)]);
}

function clearLegacyOfflineFileTombstone(sqlite, namespace, key) {
  sqlite.kvRemove(LEGACY_OFFLINE_FILE_TOMBSTONES, legacyOfflineFileTombstoneKey(namespace, key));
}

function markLegacyOfflineFileTombstone(sqlite, namespace, key) {
  sqlite.kvSet(LEGACY_OFFLINE_FILE_TOMBSTONES, legacyOfflineFileTombstoneKey(namespace, key), true);
}

function hasLegacyOfflineFileTombstone(sqlite, namespace, key) {
  return sqlite.kvGet(LEGACY_OFFLINE_FILE_TOMBSTONES, legacyOfflineFileTombstoneKey(namespace, key)) === true;
}

function writeEncryptedOfflineFile(filePath, plainBuffer) {
  return writeVaultEncryptedFile({
    offlineClientDir: desktopState.offlineClientDir,
    safeStorage,
    filePath,
    plainBuffer,
  });
}

function readEncryptedOfflineFile(filePath) {
  return readVaultEncryptedFile({
    offlineClientDir: desktopState.offlineClientDir,
    safeStorage,
    filePath,
  });
}

function getOrInitLocalSqlite() {
  if (localSqliteEngine) return localSqliteEngine;
  const defaultAppData = path.join(
    process.env.TEJARTY_APP_DATA_ROOT || process.env.AWLAD_APP_DATA_ROOT || app.getPath('appData'),
    'TEJARTY STORE'
  );
  const legacyAppData = path.join(
    process.env.TEJARTY_APP_DATA_ROOT || process.env.AWLAD_APP_DATA_ROOT || app.getPath('appData'),
    'AWLAD SELIM'
  );
  const baseRoot = desktopState.dataDir
    ? path.dirname(desktopState.dataDir)
    : !fs.existsSync(defaultAppData) && fs.existsSync(legacyAppData)
    ? legacyAppData
    : defaultAppData;
  const newDbPath = path.join(baseRoot, 'local_db', 'tejarty_store.sqlite');
  const legacyDbPath = path.join(baseRoot, 'local_db', 'awlad_selim.sqlite');
  const dbPath = !fs.existsSync(newDbPath) && fs.existsSync(legacyDbPath) ? legacyDbPath : newDbPath;
  localSqliteEngine = openLocalSqlite({
    dbPath,
    backupsDir: desktopState.backupsDir || path.join(baseRoot, 'backups'),
  });
  desktopState.localSqlitePath = dbPath;
  return localSqliteEngine;
}

const MIME_TYPES_BY_EXT = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
};

function startOfflineUiShell(distDir, { remoteApiBaseUrl = '' } = {}) {
  const remoteBase = String(remoteApiBaseUrl || '').trim().replace(/\/+$/, '');
  if (remoteBase) {
    let parsed;
    try { parsed = new URL(remoteBase); } catch { throw new Error('Invalid remote API URL'); }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('Remote Windows client requires a valid HTTPS API URL');
  }
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(String((req.url || '/').split('?')[0] || '/'));
      if (urlPath.startsWith('/api/') && !remoteBase) {
        // Offline-only shell aborts API requests so the existing SQLite fallback is used.
        req.socket.destroy();
        return;
      }
      let targetRel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      let fullPath = path.resolve(distDir, targetRel);
      if (!fullPath.startsWith(path.resolve(distDir))) {
        res.statusCode = 403;
        res.end('Forbidden');
        return;
      }
      if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        fullPath = path.join(distDir, 'index.html');
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.setHeader('Content-Type', MIME_TYPES_BY_EXT[ext] || 'application/octet-stream');
      if (ext === '.html') {
        res.setHeader('Cache-Control', 'no-store');
      }
      // Runtime configuration is exposed through the authenticated Electron preload bridge.
      // Never inject persistent application settings into renderer LocalStorage.
      fs.createReadStream(fullPath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        server,
        port,
        localUrl: `http://127.0.0.1:${port}`,
      });
    });
  });
}

function hasCachedOfflineAuthOrData() {
  try {
    const sqlite = getOrInitLocalSqlite();
    const snapRow = sqlite.queryOne(
      `SELECT COUNT(*) AS cnt FROM kv_store WHERE namespace IN ('snapshots', 'offline_auth_session', 'offline_auth_creds', 'account_vault')`
    );
    if (Number(snapRow?.cnt || 0) > 0) return true;
    const prodRow = sqlite.queryOne(`SELECT COUNT(*) AS cnt FROM products WHERE deleted_at IS NULL`);
    if (Number(prodRow?.cnt || 0) > 0) return true;
  } catch {
    // ignore sqlite check failure
  }
  if (!desktopState.offlineClientDir || !fs.existsSync(desktopState.offlineClientDir)) {
    return false;
  }
  for (const folder of ['snapshots', 'offline_auth_session', 'offline_auth_creds', 'account_vault']) {
    try {
      const dir = path.join(desktopState.offlineClientDir, folder);
      if (fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith('.enc'))) {
        return true;
      }
    } catch {
      // ignore folder read error
    }
  }
  return false;
}

function registerIpcHandlers() {
  if (ipcHandlersRegistered) return;
  ipcHandlersRegistered = true;

  const handleMainIpc = (channel, handler) => ipcMain.handle(channel, (event, ...args) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame) {
      const error = new Error('IPC request is not authorized for the main application window.');
      error.code = 'IPC_FORBIDDEN';
      throw error;
    }
    return handler(event, ...args);
  });

  handleMainIpc('awlad:get-desktop-info', () => ({
    ...desktopState,
    appVersion: app.getVersion(),
  }));

  handleMainIpc('awlad:bootstrap-admin', async (event, payload) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      return { ok: false, status: 403, code: 'BOOTSTRAP_FORBIDDEN', error: 'طلب غير مصرح به.' };
    }
    const programDataPaths = getWindowsProgramDataPaths();
    if (!electronInternalBootstrapToken && desktopState.attachedToService) {
      electronInternalBootstrapToken = readDesktopBootstrapTokenFile({ paths: programDataPaths }) || '';
    }
    const baseUrl =
      (desktopState.remoteClient && desktopState.remoteServerUrl) ||
      (activeMainOriginUrl && activeMainOriginUrl.replace(/\/+$/, '')) ||
      `http://127.0.0.1:${desktopState.port || 3000}`;
    const headers = {
      'Content-Type': 'application/json',
    };
    if (electronInternalBootstrapToken) {
      headers['X-Electron-Bootstrap-Token'] = electronInternalBootstrapToken;
    }
    if (payload && typeof payload.bootstrapSecret === 'string' && payload.bootstrapSecret.trim()) {
      headers['X-Bootstrap-Secret'] = payload.bootstrapSecret.trim();
    }
    try {
      const response = await fetch(`${baseUrl}/api/auth/bootstrap-admin`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload || {}),
      });
      const json = await response.json().catch(() => null);
      if (!response.ok) {
        console.error('[Electron BootstrapAdmin Failed]:', {
          endpoint: '/api/auth/bootstrap-admin',
          status: response.status,
          code: json?.code || 'BOOTSTRAP_FAILED',
          attachedToService: Boolean(desktopState.attachedToService),
          hasInternalToken: Boolean(electronInternalBootstrapToken),
        });
        return {
          ok: false,
          status: response.status,
          code: json?.code || 'BOOTSTRAP_FAILED',
          error: json?.error || `HTTP ${response.status}`,
        };
      }
      clearDesktopBootstrapTokenFile({ paths: programDataPaths });
      return { ok: true, status: response.status, data: json };
    } catch (err) {
      console.error('[Electron BootstrapAdmin Network Error]:', {
        endpoint: '/api/auth/bootstrap-admin',
        attachedToService: Boolean(desktopState.attachedToService),
        hasInternalToken: Boolean(electronInternalBootstrapToken),
        message: err?.message || String(err),
      });
      return {
        ok: false,
        status: 500,
        code: 'BOOTSTRAP_NETWORK_ERROR',
        error: err?.message || String(err),
      };
    }
  });

  handleMainIpc('awlad:open-data-folder', async () => {
    if (!desktopState.dataDir) return { ok: false };
    const err = await shell.openPath(desktopState.dataDir);
    return { ok: !err, error: err || null };
  });

  handleMainIpc('awlad:open-backups-folder', async () => {
    if (!desktopState.backupsDir) return { ok: false };
    const err = await shell.openPath(desktopState.backupsDir);
    return { ok: !err, error: err || null };
  });

  handleMainIpc('awlad:open-logs-folder', async () => {
    if (!desktopState.logsDir) return { ok: false };
    const err = await shell.openPath(desktopState.logsDir);
    return { ok: !err, error: err || null };
  });

  handleMainIpc('awlad:copy-text', (_event, text) => {
    clipboard.writeText(String(text || ''));
    return { ok: true };
  });

  handleMainIpc('awlad:set-language', (_event, lang) => {
    const cleanLang = lang === 'en' ? 'en' : 'ar';
    buildApplicationMenu(cleanLang);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitle(
        cleanLang === 'en'
          ? 'TEJARTY STORE - Accounting & Business Management'
          : 'تجارتي ستور - نظام المحاسبة وإدارة الأعمال'
      );
    }
    return { ok: true };
  });

  handleMainIpc('awlad:offline-kv-get', (_event, namespace, key) => {
    try {
      const sqlite = getOrInitLocalSqlite();
      const existing = sqlite.kvGet(namespace, key);
      if (existing !== null) {
        return { ok: true, value: existing };
      }
      // A durable SQLite tombstone prevents an undeleted legacy file from
      // resurrecting a key after an explicit user/application deletion.
      if (hasLegacyOfflineFileTombstone(sqlite, namespace, key)) {
        return { ok: true, value: null };
      }
      if (desktopState.offlineClientDir) {
        const filePath = path.join(
          desktopState.offlineClientDir,
          sanitizeKeySegment(namespace),
          `${sanitizeKeySegment(key)}.enc`
        );
        const buf = readEncryptedOfflineFile(filePath);
        if (buf) {
          const parsed = JSON.parse(buf.toString('utf8'));
          sqlite.kvSet(namespace, key, parsed);
          // The SQLite copy is committed; retire the encrypted legacy file.
          // Cleanup failure is non-fatal because future reads now prefer SQLite.
          try {
            if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
          } catch (cleanupError) {
            console.warn('[Electron Legacy Offline KV Cleanup Warning]:', cleanupError?.message || cleanupError);
          }
          return { ok: true, value: parsed };
        }
      }
      return { ok: true, value: null };
    } catch (err) {
      return { ok: false, value: null, error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:offline-kv-set', (_event, namespace, key, value) => {
    try {
      const sqlite = getOrInitLocalSqlite();
      sqlite.kvSet(namespace, key, value);
      clearLegacyOfflineFileTombstone(sqlite, namespace, key);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:offline-kv-delete', (_event, namespace, key) => {
    try {
      const sqlite = getOrInitLocalSqlite();
      sqlite.kvRemove(namespace, key);
      markLegacyOfflineFileTombstone(sqlite, namespace, key);
      if (desktopState.offlineClientDir) {
        const filePath = path.join(
          desktopState.offlineClientDir,
          sanitizeKeySegment(namespace),
          `${sanitizeKeySegment(key)}.enc`
        );
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:offline-media-write', (_event, mediaKey, dataUrl) => {
    try {
      const sqlite = getOrInitLocalSqlite();
      sqlite.writeMedia(mediaKey, dataUrl);
      if (desktopState.offlineClientDir) {
        const legacyPath = path.join(desktopState.offlineClientDir, 'media', `${sanitizeKeySegment(mediaKey)}.enc`);
        if (fs.existsSync(legacyPath)) fs.unlinkSync(legacyPath);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:offline-media-read', (_event, mediaKey) => {
    try {
      const sqlite = getOrInitLocalSqlite();
      const existing = sqlite.readMedia(mediaKey);
      if (existing !== null) {
        return { ok: true, dataUrl: existing };
      }
      if (desktopState.offlineClientDir) {
        const filePath = path.join(
          desktopState.offlineClientDir,
          'media',
          `${sanitizeKeySegment(mediaKey)}.enc`
        );
        const buf = readEncryptedOfflineFile(filePath);
        if (buf) {
          const dataUrl = buf.toString('utf8');
          sqlite.writeMedia(mediaKey, dataUrl);
          // Keep the encrypted source until SQLite confirms the media write.
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
          return { ok: true, dataUrl };
        }
      }
      return { ok: true, dataUrl: null };
    } catch (err) {
      return { ok: false, dataUrl: null, error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:sqlite-query', (_event, sql, params = []) => {
    try {
      const rows = getOrInitLocalSqlite().query(sql, params);
      return { ok: true, rows };
    } catch (err) {
      return { ok: false, rows: [], error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:sqlite-query-one', (_event, sql, params = []) => {
    try {
      const row = getOrInitLocalSqlite().queryOne(sql, params);
      return { ok: true, row };
    } catch (err) {
      return { ok: false, row: null, error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:sqlite-execute', (_event, sql, params = []) => {
    try {
      const info = getOrInitLocalSqlite().execute(sql, params);
      return { ok: true, ...info };
    } catch (err) {
      return { ok: false, changes: 0, error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:sqlite-run-tx', (_event, steps = []) => {
    try {
      const results = getOrInitLocalSqlite().runTransaction(steps);
      return { ok: true, results };
    } catch (err) {
      return { ok: false, results: [], error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:sqlite-kv-get', (_event, namespace, key) => {
    try {
      const value = getOrInitLocalSqlite().kvGet(namespace, key);
      return { ok: true, value };
    } catch (err) {
      return { ok: false, value: null, error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:sqlite-kv-set', (_event, namespace, key, value) => {
    try {
      const sqlite = getOrInitLocalSqlite();
      sqlite.kvSet(namespace, key, value);
      clearLegacyOfflineFileTombstone(sqlite, namespace, key);
      // The new SQLite value is durable; retire any older encrypted-file copy
      // so it cannot later be mistaken for the current record.
      if (desktopState.offlineClientDir) {
        const filePath = path.join(
          desktopState.offlineClientDir,
          sanitizeKeySegment(namespace),
          `${sanitizeKeySegment(key)}.enc`
        );
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:sqlite-kv-remove', (_event, namespace, key) => {
    try {
      const sqlite = getOrInitLocalSqlite();
      sqlite.kvRemove(namespace, key);
      markLegacyOfflineFileTombstone(sqlite, namespace, key);
      // Remove any retired encrypted-file copy only after the SQLite delete
      // succeeds, otherwise a later compatibility read could resurrect it.
      if (desktopState.offlineClientDir) {
        const filePath = path.join(
          desktopState.offlineClientDir,
          sanitizeKeySegment(namespace),
          `${sanitizeKeySegment(key)}.enc`
        );
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:sqlite-media-write', (_event, mediaKey, dataUrl) => {
    try {
      getOrInitLocalSqlite().writeMedia(mediaKey, dataUrl);
      if (desktopState.offlineClientDir) {
        const legacyPath = path.join(desktopState.offlineClientDir, 'media', `${sanitizeKeySegment(mediaKey)}.enc`);
        if (fs.existsSync(legacyPath)) fs.unlinkSync(legacyPath);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:sqlite-media-read', (_event, mediaKey) => {
    try {
      const dataUrl = getOrInitLocalSqlite().readMedia(mediaKey);
      return { ok: true, dataUrl };
    } catch (err) {
      return { ok: false, dataUrl: null, error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:sqlite-diagnostics', () => {
    try {
      const diagnostics = getOrInitLocalSqlite().getDiagnostics();
      return { ok: true, diagnostics };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:secure-vault-health', () => {
    try {
      return inspectOfflineVaultHealth({
        offlineClientDir: desktopState.offlineClientDir,
        safeStorage,
        userDataPath: app.getPath('userData'),
        legacyOfflineClientDir: desktopState.legacyOfflineClientDir,
        appReady: app.isReady(),
      });
    } catch (err) {
      return {
        ok: false,
        code: err?.code || 'VAULT_HEALTH_CHECK_ERROR',
        offlineClientDir: desktopState.offlineClientDir || null,
        legacyOfflineClientDir: desktopState.legacyOfflineClientDir || null,
        legacyOfflineClientExists: false,
        keyExists: false,
        keySize: 0,
        hasLegacyKey: false,
        hasEncryptedPayloadFiles: false,
        message: err?.message || String(err),
      };
    }
  });

  handleMainIpc('awlad:secure-vault-get', (_event, key) => {
    try {
      if (!desktopState.offlineClientDir) {
        return { ok: false, value: null, code: 'VAULT_DIR_UNCONFIGURED' };
      }
      const filePath = path.join(
        desktopState.offlineClientDir,
        'secure_vault',
        `${sanitizeKeySegment(key)}.enc`
      );
      const buf = readEncryptedOfflineFile(filePath);
      return { ok: true, value: buf ? buf.toString('utf8') : null };
    } catch (err) {
      return {
        ok: false,
        value: null,
        code: err?.code || 'ELECTRON_VAULT_ERROR',
        error: err?.message || String(err),
      };
    }
  });

  handleMainIpc('awlad:secure-vault-set', (_event, key, value) => {
    try {
      if (!desktopState.offlineClientDir) {
        return { ok: false, code: 'VAULT_DIR_UNCONFIGURED' };
      }
      const filePath = path.join(
        desktopState.offlineClientDir,
        'secure_vault',
        `${sanitizeKeySegment(key)}.enc`
      );
      writeEncryptedOfflineFile(filePath, Buffer.from(String(value || ''), 'utf8'));
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        code: err?.code || 'ELECTRON_VAULT_ERROR',
        error: err?.message || String(err),
      };
    }
  });

  handleMainIpc('awlad:secure-vault-delete', (_event, key) => {
    try {
      if (!desktopState.offlineClientDir) return { ok: false, code: 'VAULT_DIR_UNCONFIGURED' };
      const filePath = path.join(
        desktopState.offlineClientDir,
        'secure_vault',
        `${sanitizeKeySegment(key)}.enc`
      );
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        code: err?.code || 'ELECTRON_VAULT_ERROR',
        error: err?.message || String(err),
      };
    }
  });

  function readWindowsPrinterMetaMap() {
    return new Promise((resolve) => {
      if (process.platform !== 'win32') return resolve(new Map());
      try {
        execFile(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-Command',
            'Get-Printer | Select-Object Name,DriverName,PortName,PrinterStatus | ConvertTo-Json -Compress',
          ],
          { timeout: 3500, windowsHide: true, maxBuffer: 1024 * 1024 },
          (err, stdout) => {
            if (err || !stdout || !String(stdout).trim()) return resolve(new Map());
            try {
              const parsed = JSON.parse(String(stdout).trim());
              const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
              const map = new Map();
              for (const item of list) {
                if (item && item.Name) {
                  map.set(String(item.Name).toLowerCase(), {
                    driverName: String(item.DriverName || ''),
                    portName: String(item.PortName || ''),
                    status: String(item.PrinterStatus || ''),
                  });
                }
              }
              resolve(map);
            } catch {
              resolve(new Map());
            }
          }
        );
      } catch {
        resolve(new Map());
      }
    });
  }

  function classifyWinPrinter(name, displayName, meta) {
    const portName = String(meta?.portName || '');
    const driverName = String(meta?.driverName || '');
    const combined = `${name} ${displayName} ${driverName}`.toLowerCase();
    const portLower = portName.toLowerCase();
    const isXpQ805k = /xp[-_\s]?q?805k|q805k/i.test(combined);
    const isXpQ808k = /xp[-_\s]?q?808k|q808k/i.test(combined);
    const isXprinter = isXpQ805k || isXpQ808k || /xprinter|xp[-_\s]?q?80|xp[-_\s]?58|pos[-_\s]?80|80mm|receipt|thermal/i.test(combined);
    const isVirtual = /microsoft print to pdf|xps document writer|onenote|fax|anydesk|foxit|pdf/i.test(`${combined} ${portLower}`);
    let connectionType = 'unknown';
    let isUsb = false;
    if (isVirtual) {
      connectionType = 'virtual';
    } else if (/^usb\d*|dot4|cnusb/i.test(portLower) || /usb/i.test(portLower)) {
      connectionType = 'usb';
      isUsb = true;
    } else if (/^\d{1,3}(\.\d{1,3}){3}|^ip_|^tcp|^wsd|http/i.test(portLower)) {
      connectionType = 'lan';
    } else if (/bth|bluetooth|rfcomm/i.test(portLower)) {
      connectionType = 'bluetooth';
    } else if (portName) {
      connectionType = 'system';
    }
    return {
      isXpQ805k,
      isXprinter,
      isUsb,
      isVirtual,
      connectionType,
      portName: portName || undefined,
      driverName: driverName || undefined,
      status: meta?.status || undefined,
    };
  }

  handleMainIpc('awlad:get-printers', async () => {
    try {
      if (!mainWindow || mainWindow.isDestroyed()) {
        return { ok: false, printers: [], error: 'Main window unavailable' };
      }
      const [rawPrinters, winMetaMap] = await Promise.all([
        mainWindow.webContents.getPrintersAsync(),
        readWindowsPrinterMetaMap(),
      ]);
      const printers = Array.isArray(rawPrinters)
        ? rawPrinters.map((p) => {
            const name = String(p.name || '');
            const displayName = String(p.displayName || p.name || '');
            const meta = winMetaMap.get(name.toLowerCase()) || winMetaMap.get(displayName.toLowerCase());
            const info = classifyWinPrinter(name, displayName, meta);
            return {
              name,
              displayName,
              isDefault: Boolean(p.isDefault),
              ...info,
            };
          })
        : [];
      return { ok: true, printers };
    } catch (err) {
      return { ok: false, printers: [], error: err?.message || String(err) };
    }
  });

  handleMainIpc('awlad:print-raw-escpos', async (_event, payload = {}) => {
    if (process.platform !== 'win32') {
      return { ok: false, error: 'Direct Windows RAW spooler is only supported on Windows' };
    }
    const deviceName = typeof payload?.deviceName === 'string' ? payload.deviceName.trim() : '';
    const bytesBase64 = typeof payload?.bytesBase64 === 'string' ? payload.bytesBase64.trim() : '';
    if (!deviceName) {
      return { ok: false, error: 'Target printer name is required for RAW ESC/POS printing' };
    }
    if (!bytesBase64 || bytesBase64.length > 16 * 1024 * 1024) {
      return { ok: false, error: 'Invalid or oversized ESC/POS payload' };
    }
    let rawBuffer;
    try {
      rawBuffer = Buffer.from(bytesBase64, 'base64');
      if (!rawBuffer.length || rawBuffer.length > 12 * 1024 * 1024) {
        return { ok: false, error: 'Invalid ESC/POS buffer length' };
      }
    } catch {
      return { ok: false, error: 'Malformed base64 ESC/POS payload' };
    }

    // Verify target printer actually exists in OS spooler and is not a virtual PDF writer
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        const osPrinters = await mainWindow.webContents.getPrintersAsync();
        const found = (osPrinters || []).find((p) => String(p.name || '').toLowerCase() === deviceName.toLowerCase());
        if (!found) {
          return { ok: false, error: `Selected printer not connected: ${deviceName}` };
        }
        if (/microsoft print to pdf|xps document writer|onenote|fax/i.test(String(found.name || ''))) {
          return { ok: false, error: 'Cannot send raw ESC/POS commands to a virtual document printer' };
        }
      }
    } catch {
      // Proceed to Win32 spooler check which will return error if printer missing
    }

    const tmpRawPath = path.join(
      app.getPath('temp'),
      `tejarty-escpos-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.bin`
    );
    try {
      fs.writeFileSync(tmpRawPath, rawBuffer);
      const psScript = [
        '$ErrorActionPreference = "Stop"',
        '$printer = $env:TEJARTY_PRINTER_NAME',
        '$file = $env:TEJARTY_RAW_FILE',
        'Add-Type -TypeDefinition @"',
        'using System;',
        'using System.IO;',
        'using System.Runtime.InteropServices;',
        'public class RawPrinterHelper {',
        '  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Ansi)]',
        '  public class DOCINFOA { [MarshalAs(UnmanagedType.LPStr)] public string pDocName; [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile; [MarshalAs(UnmanagedType.LPStr)] public string pDataType; }',
        '  [DllImport("winspool.Drv", EntryPoint="OpenPrinterA", SetLastError=true, CharSet=CharSet.Ansi)] public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);',
        '  [DllImport("winspool.Drv", EntryPoint="ClosePrinter", SetLastError=true)] public static extern bool ClosePrinter(IntPtr hPrinter);',
        '  [DllImport("winspool.Drv", EntryPoint="StartDocPrinterA", SetLastError=true, CharSet=CharSet.Ansi)] public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);',
        '  [DllImport("winspool.Drv", EntryPoint="EndDocPrinter", SetLastError=true)] public static extern bool EndDocPrinter(IntPtr hPrinter);',
        '  [DllImport("winspool.Drv", EntryPoint="StartPagePrinter", SetLastError=true)] public static extern bool StartPagePrinter(IntPtr hPrinter);',
        '  [DllImport("winspool.Drv", EntryPoint="EndPagePrinter", SetLastError=true)] public static extern bool EndPagePrinter(IntPtr hPrinter);',
        '  [DllImport("winspool.Drv", EntryPoint="WritePrinter", SetLastError=true)] public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, Int32 dwCount, out Int32 dwWritten);',
        '  public static bool SendFile(string szPrinterName, string szFileName) {',
        '    byte[] bytes = File.ReadAllBytes(szFileName);',
        '    IntPtr hPrinter = IntPtr.Zero;',
        '    if (!OpenPrinter(szPrinterName, out hPrinter, IntPtr.Zero)) throw new Exception("OpenPrinter failed: " + Marshal.GetLastWin32Error());',
        '    bool docStarted = false;',
        '    bool pageStarted = false;',
        '    string failure = null;',
        '    try {',
        '      DOCINFOA di = new DOCINFOA(); di.pDocName = "TEJARTY ESC/POS"; di.pDataType = "RAW";',
        '      if (!StartDocPrinter(hPrinter, 1, di)) throw new Exception("StartDocPrinter failed: " + Marshal.GetLastWin32Error());',
        '      docStarted = true;',
        '      if (!StartPagePrinter(hPrinter)) throw new Exception("StartPagePrinter failed: " + Marshal.GetLastWin32Error());',
        '      pageStarted = true;',
        '      IntPtr pBytes = Marshal.AllocCoTaskMem(bytes.Length);',
        '      try {',
        '        Marshal.Copy(bytes, 0, pBytes, bytes.Length);',
        '        int offset = 0;',
        '        while (offset < bytes.Length) {',
        '          int writtenNow = 0;',
        '          if (!WritePrinter(hPrinter, IntPtr.Add(pBytes, offset), bytes.Length - offset, out writtenNow) || writtenNow <= 0) throw new Exception("WritePrinter failed or returned zero bytes: " + Marshal.GetLastWin32Error());',
        '          offset += writtenNow;',
        '        }',
        '      } finally { Marshal.FreeCoTaskMem(pBytes); }',
        '    } catch (Exception ex) { failure = ex.Message; }',
        '    finally {',
        '      if (pageStarted && !EndPagePrinter(hPrinter)) failure = (failure == null ? "" : failure + "; ") + "EndPagePrinter failed: " + Marshal.GetLastWin32Error();',
        '      if (docStarted && !EndDocPrinter(hPrinter)) failure = (failure == null ? "" : failure + "; ") + "EndDocPrinter failed: " + Marshal.GetLastWin32Error();',
        '      if (!ClosePrinter(hPrinter)) failure = (failure == null ? "" : failure + "; ") + "ClosePrinter failed: " + Marshal.GetLastWin32Error();',
        '    }',
        '    if (failure != null) throw new Exception(failure);',
        '    return true;',
        '  }',
        '}',
        '"@',
        '$ok = [RawPrinterHelper]::SendFile($printer, $file)',
        'if (-not $ok) { throw "Win32 RAW spooler rejected print job" }',
      ].join('\n');

      const result = await new Promise((resolve) => {
        execFile(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
          {
            timeout: 15000,
            windowsHide: true,
            env: {
              ...process.env,
              TEJARTY_PRINTER_NAME: deviceName,
              TEJARTY_RAW_FILE: tmpRawPath,
            },
          },
          (err, _stdout, stderr) => {
            if (err) {
              resolve({ ok: false, error: (stderr && String(stderr).trim()) || err.message || 'RAW spooler failed' });
            } else {
              resolve({ ok: true });
            }
          }
        );
      });
      return result;
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    } finally {
      try {
        if (fs.existsSync(tmpRawPath)) fs.unlinkSync(tmpRawPath);
      } catch {}
    }
  });

  handleMainIpc('awlad:print-pdf-document', async (_event, payload = {}) => {
    const encoded = typeof payload?.pdfBase64 === 'string' ? payload.pdfBase64 : '';
    const format = typeof payload?.format === 'string' ? payload.format : 'thermal80';
    const deviceName = typeof payload?.deviceName === 'string' && payload.deviceName.trim() ? payload.deviceName.trim() : undefined;
    const silent = Boolean(payload?.silent);
    const copies = Math.max(1, Math.min(20, Math.floor(Number(payload?.copies || 1))));
    const heightMm = Math.max(80, Math.min(3000, Math.ceil(Number(payload?.contentHeightMm) || (format === 'a4' ? 297 : 1000))));
    if (!encoded || encoded.length > 28 * 1024 * 1024) return { ok: false, error: 'Invalid or oversized PDF payload' };
    let bytes;
    try { bytes = Buffer.from(encoded, 'base64'); } catch { return { ok: false, error: 'Unable to decode PDF payload' }; }
    if (bytes.length < 100 || bytes.length > 20 * 1024 * 1024 || bytes.subarray(0, 4).toString('ascii') !== '%PDF') return { ok: false, error: 'PDF signature or size is invalid' };
    const filePath = path.join(app.getPath('temp'), 'tejarty-invoice-' + Date.now() + '-' + crypto.randomBytes(5).toString('hex') + '.pdf');
    let printWin = null;
    try {
      fs.writeFileSync(filePath, bytes);
      printWin = new BrowserWindow({ show: false, backgroundColor: '#ffffff', width: format === 'thermal58' ? 320 : format === 'thermal80' ? 420 : 900, height: 1200, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
      await printWin.loadFile(filePath);
      // loadFile resolves after navigation; wait for Chromium's loading state to settle
      // before invoking the PDF viewer's print pipeline. Keep a bounded timeout so a
      // stalled viewer returns control to the caller instead of hanging the print action.
      if (printWin.webContents.isLoading()) {
        await new Promise((resolve, reject) => {
          const loadTimeout = setTimeout(() => reject(new Error('PDF viewer did not finish loading')), 15000);
          const finishLoading = () => {
            clearTimeout(loadTimeout);
            resolve();
          };
          printWin.webContents.once('did-stop-loading', finishLoading);
          printWin.webContents.once('did-fail-load', (_event, code, description) => {
            clearTimeout(loadTimeout);
            reject(new Error(description || `PDF viewer load failed (${code})`));
          });
          if (!printWin || printWin.isDestroyed()) {
            clearTimeout(loadTimeout);
            reject(new Error('PDF print window was closed during loading'));
          } else if (!printWin.webContents.isLoading()) {
            finishLoading();
          }
        });
      }
      // Let the PDF plugin commit its final compositor frame after load completion.
      await new Promise(resolve => setTimeout(resolve, 350));
      if (deviceName && mainWindow && !mainWindow.isDestroyed()) {
        const printers = await mainWindow.webContents.getPrintersAsync();
        if (!(printers || []).some(p => String(p.name || '').toLowerCase() === deviceName.toLowerCase() || String(p.displayName || '').toLowerCase() === deviceName.toLowerCase())) {
          return { ok: false, error: 'الطابعة المحددة غير متصلة أو غير مثبتة: ' + deviceName };
        }
      }
      // The page must match the printable width (72mm on 80mm rolls), not the roll itself,
      // otherwise the driver cuts off the side of the receipt.
      const defaultWidthMm = format === 'thermal58' ? 48 : 72;
      const pageWidthMm = Math.max(40, Math.min(80, Number(payload?.pageWidthMm) || defaultWidthMm));
      const pageSize = format === 'thermal58' || format === 'thermal80' ? { width: Math.round(pageWidthMm * 1000), height: heightMm * 1000 } : 'A4';
      const result = await new Promise(resolve => {
        const timer = setTimeout(() => resolve({ ok: false, error: 'PDF print spooler confirmation timed out' }), 45000);
        try {
          printWin.webContents.print({ silent, deviceName, copies, printBackground: true, margins: { marginType: 'none' }, pageSize }, (success, failureReason) => {
            clearTimeout(timer);
            resolve(success ? { ok: true } : { ok: false, error: failureReason || 'PDF print job rejected' });
          });
        } catch (error) { clearTimeout(timer); resolve({ ok: false, error: error?.message || String(error) }); }
      });
      return result;
    } catch (error) {
      return { ok: false, error: error?.message || String(error) };
    } finally {
      if (printWin && !printWin.isDestroyed()) { try { printWin.destroy(); } catch {} }
      try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch {}
    }
  });

  handleMainIpc('awlad:print-html-document', async (_event, payload = {}) => {
    const html = typeof payload?.html === 'string' ? payload.html : '';
    const format = typeof payload?.format === 'string' && payload.format.trim() ? payload.format.trim() : 'thermal80';
    const deviceName = typeof payload?.deviceName === 'string' && payload.deviceName.trim()
      ? payload.deviceName.trim()
      : undefined;
    const silent = Boolean(payload?.silent);
    const copies = Math.max(1, Math.min(20, Math.floor(Number(payload?.copies || 1))));
    const requestedHeightMm = Number(payload?.contentHeightMm);
    // Thermal rolls must never silently fall back to A4 height: a missing/invalid
    // measurement can otherwise truncate a long invoice in the native print spooler.
    const thermalFormat = format === 'thermal80' || format === 'thermal58';
    const dynamicHeightMm = Number.isFinite(requestedHeightMm) && requestedHeightMm >= 40
      ? Math.min(3000, Math.ceil(requestedHeightMm))
      : (thermalFormat ? 1000 : 297);

    if (!html.trim()) {
      return { ok: false, error: 'Empty HTML document' };
    }
    if (Buffer.byteLength(html, 'utf8') > 20 * 1024 * 1024) {
      return { ok: false, error: 'Printable document exceeds 20MB limit' };
    }
    const bodyCheck = html
      .replace(/<head[\s\S]*?<\/head>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '');
    const hasImg = /<img\b[^>]*\bsrc\s*=\s*["'][^"']+["']/i.test(bodyCheck);
    const hasText = bodyCheck.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').trim().length > 0;
    if (!hasImg && !hasText) {
      return { ok: false, error: 'Printable HTML contains no visible content' };
    }

    const tmpFileName = `tejarty-print-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.html`;
    const tmpFilePath = path.join(app.getPath('temp'), tmpFileName);
    let printWin = null;
    let timeoutId = null;

    try {
      fs.writeFileSync(tmpFilePath, html, 'utf8');

      printWin = new BrowserWindow({
        show: false,
        paintWhenInitiallyHidden: true,
        backgroundColor: '#ffffff',
        width: format === 'thermal58' ? 320 : format === 'thermal80' ? 420 : 900,
        height: 1100,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          javascript: false,
          spellcheck: false,
        },
      });

      const loadPromise = new Promise((resolve, reject) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          // Allow Chromium compositor to finish Arabic font shaping, styles, and decoded images before spooling
          // (javascript remains false in printWin for strict security)
          setTimeout(resolve, 350);
        };
        printWin.webContents.once('did-finish-load', () => {
          if (!printWin || printWin.isDestroyed()) return done();
          if (printWin.webContents.isLoading()) {
            printWin.webContents.once('did-stop-loading', done);
          } else {
            done();
          }
        });
        printWin.webContents.once('did-fail-load', (_e, code, desc) => {
          if (settled) return;
          settled = true;
          reject(new Error(`Print frame failed to load (${code}): ${desc || 'unknown'}`));
        });
      });

      await Promise.race([
        printWin.loadFile(tmpFilePath).then(() => loadPromise),
        new Promise((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('Print document load timed out')), 45000);
        }),
      ]);

      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }

      // Verify explicit deviceName exists instead of silently redirecting to a wrong printer
      if (deviceName && mainWindow && !mainWindow.isDestroyed()) {
        try {
          const osPrinters = await mainWindow.webContents.getPrintersAsync();
          const exists = (osPrinters || []).some(
            (p) =>
              String(p.name || '').toLowerCase() === deviceName.toLowerCase() ||
              String(p.displayName || '').toLowerCase() === deviceName.toLowerCase()
          );
          if (!exists) {
            return { ok: false, error: `الطابعة المحددة غير متصلة أو غير مثبتة: ${deviceName}` };
          }
        } catch {}
      }

      const targetPageSize =
        format === 'thermal58'
          ? { width: 58000, height: dynamicHeightMm * 1000 }
          : format === 'thermal80'
          ? { width: 80000, height: dynamicHeightMm * 1000 }
          : 'A4';

      const invokePrint = (withPageSize) =>
        new Promise((resolve) => {
          let settled = false;
          const finish = (res) => {
            if (settled) return;
            settled = true;
            resolve(res);
          };

          const printTimeout = setTimeout(() => {
            finish({ ok: false, error: 'Print spooler confirmation timed out' });
          }, 45000);

          try {
            const printOptions = {
              silent,
              deviceName,
              copies,
              printBackground: true,
              margins: { marginType: 'none' },
            };
            if (withPageSize) {
              printOptions.pageSize = targetPageSize;
            }
            printWin.webContents.print(printOptions, (success, failureReason) => {
              clearTimeout(printTimeout);
              if (success) {
                finish({ ok: true });
              } else {
                finish({ ok: false, error: failureReason || 'Printer rejected or cancelled the job' });
              }
            });
          } catch (err) {
            clearTimeout(printTimeout);
            finish({ ok: false, error: err?.message || String(err) });
          }
        });

      let printResult = await invokePrint(true);
      if (
        !printResult.ok &&
        format !== 'a4' &&
        /page\s*size|invalid|unsupported/i.test(String(printResult.error || ''))
      ) {
        // Fallback for thermal drivers that reject explicit micron pageSize objects
        printResult = await invokePrint(false);
      }

      return printResult;
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (printWin && !printWin.isDestroyed()) {
        try {
          printWin.destroy();
        } catch {}
      }
      try {
        if (fs.existsSync(tmpFilePath)) fs.unlinkSync(tmpFilePath);
      } catch {}
    }
  });
}

async function createMainWindow(startUrl, appRoot, options = {}) {
  const iconPng = path.join(appRoot, 'build', 'icon.png');
  const iconIco = path.join(appRoot, 'build', 'icon.ico');
  const chosenIcon = process.platform === 'win32' && fs.existsSync(iconIco) ? iconIco : iconPng;

  mainWindow = new BrowserWindow({
    width: 1366,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: '#f8fafc',
    title: desktopLang === 'en' ? 'TEJARTY STORE - Accounting & Business Management' : 'تجارتي ستور - نظام المحاسبة وإدارة الأعمال',
    icon: fs.existsSync(chosenIcon) ? chosenIcon : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.webContents.on('did-finish-load', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.setZoomFactor(1.0);
      mainWindow.webContents.setVisualZoomLevelLimits(1, 3).catch(() => {});
    }
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.maximize();
      mainWindow.show();
    }
  });

  const isTrustedMainOrigin = (candidateUrl) => {
    try {
      return new URL(candidateUrl).origin === new URL(startUrl).origin;
    } catch {
      return false;
    }
  };

  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    if (isTrustedMainOrigin(navigationUrl)) return;
    event.preventDefault();
    try {
      const target = new URL(navigationUrl);
      if (target.protocol === 'https:' || target.protocol === 'http:') {
        shell.openExternal(target.href).catch(() => {});
      }
    } catch {
      // Reject malformed and non-web navigation targets.
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url === 'about:blank' || isTrustedMainOrigin(url)) {
      return { action: 'allow' };
    }
    try {
      const target = new URL(url);
      if (target.protocol === 'https:' || target.protocol === 'http:') {
        shell.openExternal(target.href).catch(() => {});
      }
    } catch {
      // Reject malformed and non-web popup targets.
    }
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  try {
    await session.defaultSession.clearCache();
    const storagesToClear = ['serviceworkers', 'cachestorage'];
    if (options.isFreshDatabase) {
      storagesToClear.push('localstorage', 'indexdb', 'cookies');
    }
    await session.defaultSession.clearStorageData({
      origin: startUrl,
      storages: storagesToClear,
    });
  } catch (err) {
    console.warn('[Electron Cache Clear Warning]:', err?.message || err);
  }

  await mainWindow.loadURL(startUrl, {
    extraHeaders: 'pragma: no-cache\nCache-Control: no-cache, no-store, must-revalidate\n',
  });
}

async function shutdownGracefully() {
  if (isShuttingDown) return;
  isShuttingDown = true;

  if (serverInstance && typeof serverInstance.close === 'function') {
    try {
      await serverInstance.close();
    } catch (err) {
      console.error('[Electron Server Shutdown Error]:', err);
    }
  }
  if (offlineUiServer) {
    try {
      offlineUiServer.close();
    } catch {
      // ignore offline UI server close error
    }
    offlineUiServer = null;
  }
  if (localSqliteEngine) {
    try {
      localSqliteEngine.close();
    } catch {
      // ignore local SQLite close error
    }
    localSqliteEngine = null;
  }
}

function hasExplicitPgEnvOrFile(envFilePath, externalProcessHasPg = false) {
  if (externalProcessHasPg) {
    return true;
  }
  return hasExplicitPgCredentials({ env: process.env, envFilePath });
}

function tryWakeCentralServiceTaskWindows() {
  if (process.platform !== 'win32') return false;
  try {
    const { spawnSync } = require('node:child_process');
    for (const taskName of ['TEJARTY_STORE_Central_Server', 'AWLAD_SELIM_Central_Server']) {
      const res = spawnSync('schtasks.exe', ['/Run', '/TN', taskName], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
      });
      if (res.status === 0) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function readRuntimePortOnly(runtimeEnvPath) {
  if (!runtimeEnvPath || !fs.existsSync(runtimeEnvPath)) return;
  try {
    const raw = fs.readFileSync(runtimeEnvPath, 'utf8').replace(/^\uFEFF/, '');
    const portMatch = raw.match(/^\s*(?:PORT|API_PORT)\s*=\s*(\d+)/m);
    if (portMatch?.[1] && !process.env.PORT && !process.env.API_PORT) {
      process.env.PORT = portMatch[1];
    }
  } catch {
    // ignore unreadable runtime.env
  }
}

async function launchMainApplicationFlow(appRoot, { skipAutoSetupCheck = false } = {}) {
  const appDataBase =
    process.env.TEJARTY_APP_DATA_ROOT || process.env.AWLAD_APP_DATA_ROOT || app.getPath('appData');
  const allowLegacyImport =
    !app.isPackaged ||
    process.env.TEJARTY_ALLOW_LEGACY_IMPORT === 'true' ||
    process.env.AWLAD_ALLOW_LEGACY_IMPORT === 'true';
  const programDataPaths = getWindowsProgramDataPaths();

  // Capture external OS PG credentials (must include BOTH host/URL AND valid password) BEFORE reading runtime.env
  // so an incomplete runtime.env or passwordless PGHOST never bypasses service/DPAPI protection.
  const hasExternalProcessPgEnv = hasExplicitPgCredentials({ env: process.env });

  // Enforce strict PostgreSQL flags immediately when running packaged Windows build
  // BEFORE bootstrapping data directory or importing any server/database modules.
  applyElectronRuntimeEnvironment({ isPackaged: app.isPackaged });

  // Read ONLY target PORT from runtime.env before probing running central service;
  // full runtime.env + DPAPI vault secrets are loaded only if embedded startup is chosen.
  readRuntimePortOnly(programDataPaths.runtimeEnvPath);

  let prepResult;
  try {
    prepResult = prepareElectronDataDirectory({
      appDataDir: appDataBase,
      legacySourceDirs: allowLegacyImport ? getLegacySourceCandidates(appRoot) : [],
      envFileCandidates: getEnvFileCandidates(appRoot),
    });
  } catch (err) {
    dialog.showErrorBox(
      'فشل التحقق من سلامة قاعدة البيانات - تجارتي ستور',
      `تم إيقاف التشغيل لحماية بياناتك ومنع استبدالها بقاعدة بيانات فارغة.\n\nالتفاصيل:\n${err.message}`
    );
    app.exit(1);
    return;
  }

  // Read optional non-secret PORT override from envFilePath if PORT is not yet in env
  if (!process.env.PORT && !process.env.API_PORT && prepResult.envFilePath && fs.existsSync(prepResult.envFilePath)) {
    try {
      const rawEnv = fs.readFileSync(prepResult.envFilePath, 'utf8');
      const portMatch = rawEnv.match(/^\s*(?:PORT|API_PORT)\s*=\s*(\d+)/m);
      if (portMatch?.[1]) {
        process.env.PORT = portMatch[1];
      }
    } catch {
      // Ignore unreadable env file port
    }
  }

  // Always apply verified %APPDATA%\AWLAD SELIM\data & .env PostgreSQL config before server probes or startup
  applyElectronRuntimeEnvironment({
    isPackaged: app.isPackaged,
    targetDataDir: prepResult.targetDataDir,
    envFilePath: prepResult.envFilePath,
  });

  const { offlineClientDir, legacyOfflineClientDir } = resolveClientVaultDir({
    userDataPath: app.getPath('userData'),
    targetDataDir: prepResult.targetDataDir,
  });

  desktopState.dataDir = prepResult.targetDataDir;
  desktopState.backupsDir = prepResult.backupsDir;
  desktopState.logsDir = programDataPaths.logsDir;
  desktopState.programDataDir = programDataPaths.containerDir;
  desktopState.offlineClientDir = offlineClientDir;
  desktopState.legacyOfflineClientDir = legacyOfflineClientDir;
  desktopState.envFilePath = prepResult.envFilePath || null;
  desktopState.databaseState = prepResult.databaseState;
  desktopState.offlineMode = false;

  try {
    getOrInitLocalSqlite();
  } catch (err) {
    console.warn('[Electron LocalSQLite Init Warning]:', err?.message || err);
  }

  const devStartUrl = !app.isPackaged ? (process.env.ELECTRON_START_URL || '').trim() : '';
  let startUrl = devStartUrl;

  if (!devStartUrl) {
    const targetPort = Number(process.env.PORT || process.env.API_PORT || 3000);
    // 1. Probe whether the Windows Background Central Service is already running on localhost:<port>
    //    STRICTLY BEFORE checking ProgramData credentialsVaultPath (which is ACL-restricted from Standard Users).
    const existingHealth = await probeLocalHealth(targetPort, 2200);
    const isKnownService = (svc) =>
      svc === 'TEJARTY STORE Enterprise Server' || svc === 'AWLAD SELIM Enterprise Server';
    const isRunningHealthyService =
      Boolean(existingHealth?.ok) &&
      isKnownService(existingHealth?.payload?.service) &&
      (!app.isPackaged || existingHealth?.payload?.databaseAvailable !== false);
    const isServiceDbDown =
      isKnownService(existingHealth?.payload?.service) &&
      (existingHealth?.payload?.databaseAvailable === false ||
        existingHealth?.ok === false ||
        existingHealth?.status === 503);

    // 2. Only check DPAPI credentialsVaultPath if the running service did not already resolve the startup mode.
    const canReadVault =
      isRunningHealthyService || isServiceDbDown
        ? false
        : isVaultReadable(programDataPaths.credentialsVaultPath);

    const startupPlan = resolveWindowsPackagedStartupPlan({
      isPackaged: app.isPackaged,
      platform: process.platform,
      skipAutoSetupCheck,
      existingHealth,
      hasCredentialsVault: canReadVault,
      hasRuntimeEnv: fs.existsSync(programDataPaths.runtimeEnvPath),
      hasInstallManifest: fs.existsSync(programDataPaths.installManifestPath),
      hasExplicitPgConfig: hasExplicitPgEnvOrFile(prepResult.envFilePath, hasExternalProcessPgEnv),
      // Packaged Windows builds are cloud clients by default. A local backend is
      // an explicit opt-in only, so stale local-server settings cannot trigger
      // PostgreSQL provisioning on a client workstation.
      remoteServerUrl:
        process.env.TEJARTY_WINDOWS_MODE === 'local_server' &&
        process.env.TEJARTY_ALLOW_LOCAL_SERVER === 'true'
          ? ''
          : (process.env.TEJARTY_REMOTE_SERVER_URL || 'https://tejarty-store.dockhosting.cloud'),
    });

    if (startupPlan.action === 'remote_client') {
      const distDir = path.join(appRoot, 'dist');
      const distIndexPath = path.join(distDir, 'index.html');
      if (!fs.existsSync(distIndexPath)) {
        dialog.showErrorBox('ملفات الواجهة مفقودة - تجارتي ستور', `تعذر العثور على ملف الواجهة: ${distIndexPath}`);
        app.exit(1);
        return;
      }

      // Keep the local SQLite snapshot usable when the central host is unavailable.
      // Never start a local PostgreSQL/backend for a packaged cloud client.
      let useOfflineCache = false;
      if (hasCachedOfflineAuthOrData()) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4500);
        try {
          const healthRes = await fetch(`${startupPlan.remoteServerUrl.replace(/\/+$/, '')}/api/health`, {
            headers: { Accept: 'application/json' },
            signal: controller.signal,
          });
          const health = await healthRes.json().catch(() => null);
          useOfflineCache = !healthRes.ok || health?.ok !== true || health?.databaseAvailable !== true;
        } catch {
          useOfflineCache = true;
        } finally {
          clearTimeout(timer);
        }
      }

      if (useOfflineCache) {
        const choice = await dialog.showMessageBox({
          type: 'warning',
          title: 'تعذر الاتصال بالسيرفر المركزي - تجارتي ستور',
          message: 'السيرفر المركزي غير متاح حاليًا',
          detail: 'توجد بيانات وجلسة محفوظة على هذا الجهاز. يمكنك المتابعة بوضع عدم الاتصال والعمل على النسخة المحلية، ثم إرسال واستلام البيانات يدويًا بعد عودة الاتصال. لن يتم تشغيل PostgreSQL أو خادم محلي.',
          buttons: ['العمل دون اتصال بالإنترنت', 'إعادة المحاولة عبر الإنترنت', 'إغلاق البرنامج'],
          defaultId: 0,
          cancelId: 2,
          noLink: true,
        });
        if (choice.response === 2) {
          app.quit();
          return;
        }
        if (choice.response === 0) {
          // Offline mode is permitted only when the persistent local SQLite
          // database is open and responding. Never launch an apparently usable
          // offline shell with a missing/broken local database.
          try {
            const sqlite = getOrInitLocalSqlite();
            const diagnostics = sqlite.getDiagnostics();
            if (!diagnostics || diagnostics.engine !== 'node:sqlite') {
              throw new Error('Local SQLite diagnostics did not confirm the active database.');
            }
          } catch (sqliteError) {
            dialog.showErrorBox(
              'تعذر تشغيل وضع عدم الاتصال - تجارتي ستور',
              `قاعدة بيانات SQLite المحلية غير متاحة، لذلك تم إيقاف تشغيل وضع عدم الاتصال لحماية بياناتك.\\n\\nالتفاصيل: ${sqliteError?.message || sqliteError}`
            );
            app.quit();
            return;
          }
          const shellSrv = await startOfflineUiShell(distDir, {
            offlineIdentityUrl: startupPlan.remoteServerUrl,
            forceOfflineMode: true,
          });
          offlineUiServer = shellSrv.server;
          desktopState.distDir = distDir;
          desktopState.uiEntry = distIndexPath;
          desktopState.remoteClient = false;
          desktopState.remoteServerUrl = '';
          desktopState.offlineServerIdentity = startupPlan.remoteServerUrl || '';
          desktopState.attachedToService = false;
          desktopState.offlineMode = true;
          desktopState.port = shellSrv.port;
          startUrl = shellSrv.localUrl;
          activeMainOriginUrl = startUrl;
          registerIpcHandlers();
          buildApplicationMenu();
          await createMainWindow(startUrl, appRoot, { isFreshDatabase: false });
          return;
        }
      }

      desktopState.distDir = distDir;
      desktopState.uiEntry = distIndexPath;
      desktopState.remoteClient = true;
      desktopState.remoteServerUrl = startupPlan.remoteServerUrl;
      desktopState.attachedToService = false;
      desktopState.offlineMode = false;
      desktopState.port = 0;
      const shellSrv = await startOfflineUiShell(distDir, { remoteApiBaseUrl: startupPlan.remoteServerUrl });
      offlineUiServer = shellSrv.server;
      startUrl = shellSrv.localUrl;
      activeMainOriginUrl = startUrl;
      registerIpcHandlers();
      buildApplicationMenu();
      await createMainWindow(startUrl, appRoot, { isFreshDatabase: false });
      return;
    }

    if (startupPlan.action === 'service_db_unavailable') {
      await promptPostgresRecoveryDialog({
        title: 'قاعدة البيانات المركزية PostgreSQL غير متاحة (503)',
        detail: `يعمل خادم تجارتي ستور الخلفي على المنفذ ${targetPort}، ولكن قاعدة البيانات المركزية PostgreSQL غير متاحة حاليًا.\n\nيمكنك الضغط على "فتح معالج إعداد PostgreSQL" لفحص وتشغيل PostgreSQL وإعادة الربط تلقائيًا دون حذف أي بيانات.\n\nمجلد السجلات:\n${programDataPaths.logsDir}`,
        appRoot,
        targetPort,
        logsDir: programDataPaths.logsDir,
      });
      return;
    }

    if (startupPlan.action === 'service_stopped_needs_admin') {
      let wokeHealthyService = false;
      if (process.platform === 'win32' && tryWakeCentralServiceTaskWindows()) {
        for (let attempt = 0; attempt < 4; attempt++) {
          await new Promise((r) => setTimeout(r, 900));
          const wakeHealth = await probeLocalHealth(targetPort, 1200);
          if (
            wakeHealth?.ok &&
            isKnownService(wakeHealth?.payload?.service) &&
            (!app.isPackaged || wakeHealth?.payload?.databaseAvailable !== false)
          ) {
            wokeHealthyService = true;
            startupPlan.action = 'attach_to_service';
            break;
          }
        }
      }
      if (!wokeHealthyService) {
        await promptPostgresRecoveryDialog({
          title: 'خدمة الخادم الخلفية متوقفة - تجارتي ستور',
          detail: `البرنامج مُعد مسبقًا على هذا الجهاز، لكن خدمة الخادم المركزية متوقفة حاليًا وحساب المستخدم الحالي لا يملك صلاحية فك قفل خزنة الاتصال (${programDataPaths.containerDir}).\n\nيمكنك إعادة المحاولة أو فتح معالج إعداد PostgreSQL (كـ Administrator) لإصلاح وتشغيل الخدمة والربط بقاعدة البيانات.`,
          appRoot,
          targetPort,
          logsDir: programDataPaths.logsDir,
        });
        return;
      }
    }

    if (startupPlan.action === 'open_smart_setup') {
      await openSmartSetupWindow({
        appRoot,
        installDir: path.dirname(process.execPath),
        exePath: process.execPath,
        port: targetPort,
        appVersion: app.getVersion(),
        autoLaunchOnComplete: true,
        onCompletedLaunchMain: async () => {
          await launchMainApplicationFlow(appRoot, { skipAutoSetupCheck: true });
        },
      });
      return;
    }

    const distDir = path.join(appRoot, 'dist');
    const distIndexPath = path.join(distDir, 'index.html');
    if (!fs.existsSync(distIndexPath)) {
      dialog.showErrorBox(
        'ملفات الواجهة مفقودة - تجارتي ستور',
        `تعذر العثور على ملف الواجهة المحدث:\n${distIndexPath}\n\nيرجى إعادة تثبيت أو إعادة بناء نسخة Windows.`
      );
      app.exit(1);
      return;
    }

    desktopState.distDir = distDir;
    desktopState.uiEntry = distIndexPath;

    if (startupPlan.action === 'attach_to_service') {
      serverInstance = null;
      desktopState.attachedToService = true;
      desktopState.port = targetPort;
      desktopState.lanUrls = detectPrimaryLanIps(targetPort).map((c) => ({ ip: c.ip, url: c.url }));
      startUrl = `http://127.0.0.1:${targetPort}`;
      if (!electronInternalBootstrapToken && isVaultReadable(programDataPaths.credentialsVaultPath)) {
        try {
          const secrets = readProtectedDatabaseSecrets({ paths: programDataPaths });
          if (secrets?.internalBootstrapToken) {
            electronInternalBootstrapToken = String(secrets.internalBootstrapToken);
          }
        } catch {
          // Non-fatal if vault cannot be unlocked in attach mode
        }
      }
      if (!electronInternalBootstrapToken) {
        electronInternalBootstrapToken = readDesktopBootstrapTokenFile({ paths: programDataPaths }) || '';
      }
      if (!electronInternalBootstrapToken) {
        const envBootTok = readPriorityStringEnv([
          'TEJARTY_INTERNAL_BOOTSTRAP_TOKEN',
          'AWLAD_INTERNAL_BOOTSTRAP_TOKEN',
        ]);
        if (envBootTok) {
          electronInternalBootstrapToken = envBootTok;
        }
      }
    } else {
      let vaultLoadError = null;
      if (prepResult.envFilePath && fs.existsSync(prepResult.envFilePath)) {
        readEnvFileIntoEnv({ filePath: prepResult.envFilePath, env: process.env, allowSecrets: true });
      }
      if (process.env.AWLAD_ENV_FILE && fs.existsSync(process.env.AWLAD_ENV_FILE)) {
        readEnvFileIntoEnv({ filePath: process.env.AWLAD_ENV_FILE, env: process.env, allowSecrets: true });
      }
      if (fs.existsSync(programDataPaths.runtimeEnvPath)) {
        readNonSecretRuntimeEnv({ paths: programDataPaths, env: process.env });
      }
      if (isVaultReadable(programDataPaths.credentialsVaultPath)) {
        try {
          applyProtectedRuntimeToEnv({ paths: programDataPaths, env: process.env });
        } catch (err) {
          vaultLoadError = err;
          console.warn('[SmartSetup DPAPI Load Warning]:', err?.message || err);
        }
      }
      const credState = inspectRuntimeCredentialState({ paths: programDataPaths, env: process.env });
      if (app.isPackaged && (vaultLoadError || (!credState.hasDatabaseUrl && credState.hasPgHost && !credState.passwordValid))) {
        await promptPostgresRecoveryDialog({
          title: 'تعذر تحميل بيانات اتصال PostgreSQL (503)',
          detail: `${vaultLoadError?.message || credState.diagnosticMessage}\n\nاضغط على "فتح معالج إعداد PostgreSQL (Smart Setup)" لإعادة مزامنة بيانات الاتصال وخدمة الخادم بأمان دون حذف أي بيانات.\n\nمجلد السجلات:\n${programDataPaths.logsDir}`,
          appRoot,
          targetPort,
          logsDir: programDataPaths.logsDir,
        });
        return;
      }
      if (process.platform === 'win32') {
        await ensureLocalPostgresRunning({
          host: process.env.PGHOST || '127.0.0.1',
          port: Number(process.env.PGPORT || 5432),
        }).catch(() => {});
      }
      const existingBootTok = readPriorityStringEnv([
        'TEJARTY_INTERNAL_BOOTSTRAP_TOKEN',
        'AWLAD_INTERNAL_BOOTSTRAP_TOKEN',
      ]);
      if (existingBootTok.length >= 32) {
        if (!process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN || process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN.trim().length < 32) {
          process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN = existingBootTok;
        }
        electronInternalBootstrapToken = existingBootTok;
      } else {
        process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN = crypto.randomBytes(32).toString('base64url');
        electronInternalBootstrapToken = process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN.trim();
      }
      const serverEntryUrl = pathToFileURL(path.join(appRoot, 'server', 'index.js')).href;
      const { startStandaloneServer } = await import(serverEntryUrl);

      const envFiles = Array.from(
        new Set(
          [
            prepResult.envFilePath,
            programDataPaths.runtimeEnvPath,
            path.join(path.dirname(process.execPath), '.env'),
          ].filter(Boolean)
        )
      );

      try {
        serverInstance = await startStandaloneServer({
          host: '0.0.0.0',
          port: targetPort,
          distDir,
          envFiles,
          allowPortFallback: readPriorityBoolEnv(['TEJARTY_ALLOW_PORT_FALLBACK', 'AWLAD_ALLOW_PORT_FALLBACK']) === true,
        });
      } catch (err) {
        const isStrictPgError =
          err?.code === 'DATABASE_UNAVAILABLE' ||
          /Production Strict Mode|PostgreSQL/i.test(String(err?.message || ''));
        if (isStrictPgError) {
          await promptPostgresRecoveryDialog({
            title: 'تعذر الاتصال بخادم PostgreSQL (503)',
            detail: `تم إيقاف التشغيل لحماية البيانات ومنع الرجوع إلى JSON.\n\nاضغط على "فتح معالج إعداد PostgreSQL (Smart Setup)" لاكتشاف/تشغيل PostgreSQL وإعادة الربط تلقائيًا.\n\nالتفاصيل:\n${err.message}`,
            appRoot,
            targetPort,
            logsDir: programDataPaths.logsDir,
          });
          return;
        }
        dialog.showErrorBox(
          'تعذر تشغيل خادم تجارتي ستور المحلي',
          `حدث خطأ أثناء تشغيل الخادم الداخلي على المنفذ ${targetPort}.\n\n${err.message}\n\nإذا كان هناك خادم قديم أو آخر يعمل على نفس المنفذ، أغلقه ثم أعد فتح البرنامج.`
        );
        app.exit(1);
        return;
      }

      desktopState.attachedToService = false;
      desktopState.port = serverInstance.port;
      desktopState.lanUrls = serverInstance.lanUrls || [];
      startUrl = serverInstance.localUrl;
    }
  }
  activeMainOriginUrl = startUrl || '';

  let authStatus = null;
  if (startUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const statusRes = await fetch(`${startUrl.replace(/\/+$/, '')}/api/auth/status`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (statusRes.ok) {
        authStatus = await statusRes.json().catch(() => null);
      }
    } catch {
      authStatus = null;
    } finally {
      clearTimeout(timer);
    }
  }

  const isFreshDatabase = determineFreshDatabaseState({
    appIsPackaged: app.isPackaged,
    env: process.env,
    databaseState: prepResult.databaseState,
    authStatus,
  });

  // On a positively verified clean database with zero users, purge any leftover client auth/session vault from prior installs
  if (isFreshDatabase) {
    for (const staleFolder of ['offline_auth_session', 'offline_auth_creds', 'account_vault']) {
      try {
        fs.rmSync(path.join(offlineClientDir, staleFolder), { recursive: true, force: true });
      } catch {
        // ignore cleanup failure
      }
    }
  }

  registerIpcHandlers();
  buildApplicationMenu();
  await createMainWindow(startUrl, appRoot, { isFreshDatabase });
}

async function promptPostgresRecoveryDialog({
  title,
  detail,
  appRoot,
  targetPort,
  logsDir,
}) {
  const distDir = path.join(appRoot, 'dist');
  const distIndexPath = path.join(distDir, 'index.html');
  const canLaunchOfflineMode = fs.existsSync(distIndexPath) && hasCachedOfflineAuthOrData();

  const buttons = canLaunchOfflineMode
    ? [
        'العمل محليًا دون اتصال (Offline Mode)',
        'إعادة المحاولة',
        'فتح معالج إعداد PostgreSQL (Smart Setup)',
        'فتح مجلد السجلات',
        'إغلاق',
      ]
    : [
        'إعادة المحاولة',
        'فتح معالج إعداد PostgreSQL (Smart Setup)',
        'فتح مجلد السجلات',
        'إغلاق',
      ];

  const res = dialog.showMessageBoxSync(undefined, {
    type: canLaunchOfflineMode ? 'warning' : 'error',
    title,
    message: title,
    detail: canLaunchOfflineMode
      ? `${detail}\n\nملاحظة: توجد نسخة محفوظة محليًا في SQLite، ويمكنك الضغط على "العمل محليًا دون اتصال (Offline Mode)" للمتابعة والبيع والحفظ محليًا ثم إرسال واستلام البيانات يدويًا بعد استعادة الاتصال بالسيرفر.`
      : detail,
    buttons,
    defaultId: canLaunchOfflineMode ? 0 : 1,
    cancelId: buttons.length - 1,
  });

  if (canLaunchOfflineMode && res === 0) {
    try {
      const shellSrv = await startOfflineUiShell(distDir);
      offlineUiServer = shellSrv.server;
      desktopState.offlineMode = true;
      desktopState.attachedToService = false;
      desktopState.distDir = distDir;
      desktopState.uiEntry = distIndexPath;
      desktopState.port = targetPort;
      activeMainOriginUrl = shellSrv.localUrl;
      registerIpcHandlers();
      buildApplicationMenu();
      await createMainWindow(shellSrv.localUrl, appRoot, { isFreshDatabase: false });
      return;
    } catch (err) {
      console.error('[Electron Offline Shell Error]:', err);
    }
  }

  const normalizedRes = canLaunchOfflineMode ? res - 1 : res;
  if (normalizedRes === 0) {
    await launchMainApplicationFlow(appRoot, { skipAutoSetupCheck: false });
    return;
  }
  if (normalizedRes === 1) {
    await openSmartSetupWindow({
      appRoot,
      installDir: path.dirname(process.execPath),
      exePath: process.execPath,
      port: targetPort,
      appVersion: app.getVersion(),
      autoLaunchOnComplete: true,
      onCompletedLaunchMain: async () => {
        await launchMainApplicationFlow(appRoot, { skipAutoSetupCheck: true });
      },
    });
    return;
  }
  if (normalizedRes === 2 && logsDir) {
    shell.openPath(logsDir).catch(() => {});
  }
  app.exit(1);
}

async function bootstrapApplication() {
  const appRoot = getAppRoot();
  // Cloud-client mode wins over stale installer arguments such as
  // --smart-setup --installer. Those flags were used by older local-server
  // installers and must not launch PostgreSQL provisioning on this device.
  const packagedRemoteUrl = getPackagedWindowsRemoteServerUrl({
    isPackaged: app.isPackaged,
    platform: process.platform,
    env: process.env,
  });
  if (packagedRemoteUrl) {
    await launchMainApplicationFlow(appRoot);
    return;
  }
  const argv = process.argv.slice(1);
  const isSmartSetupMode = argv.includes('--smart-setup');
  const isSilentSetup = argv.includes('--silent') || argv.includes('/S');
  const isInstallerInvocation = argv.includes('--installer');

  if (isSmartSetupMode) {
    const port = Number(process.env.PORT || process.env.API_PORT || 3000);
    if (isSilentSetup) {
      const res = await runSmartSetupOrchestration({
        appRoot,
        installDir: path.dirname(process.execPath),
        exePath: process.execPath,
        port,
        appVersion: app.getVersion(),
      });
      app.exit(res.ok ? 0 : 1);
      return;
    }

    await openSmartSetupWindow({
      appRoot,
      installDir: path.dirname(process.execPath),
      exePath: process.execPath,
      port,
      appVersion: app.getVersion(),
      autoLaunchOnComplete: true,
      onCompletedLaunchMain: async () => {
        if (isInstallerInvocation) {
          // Release single-instance lock BEFORE spawning main desktop window detached
          // so the new process acquires the lock cleanly while setup exits for NSIS ExecWait.
          try {
            app.releaseSingleInstanceLock();
          } catch {
            // ignore lock release error
          }
          const { spawn } = require('node:child_process');
          const child = spawn(process.execPath, [], {
            detached: true,
            stdio: 'ignore',
            windowsHide: false,
          });
          child.unref();
          app.exit(0);
          return;
        }
        await launchMainApplicationFlow(appRoot, { skipAutoSetupCheck: true });
      },
    });
    return;
  }

  await launchMainApplicationFlow(appRoot);
}

if (gotSingleInstanceLock) {
  app.whenReady().then(() => {
    bootstrapApplication().catch((err) => {
      console.error('[Electron Fatal Bootstrap Error]:', err);
      dialog.showErrorBox('خطأ غير متوقع عند تشغيل نظام تجارتي ستور', err?.stack || err?.message || String(err));
      app.exit(1);
    });
  });

  app.on('before-quit', (event) => {
    if (!isShuttingDown) {
      event.preventDefault();
      shutdownGracefully().finally(() => {
        app.exit(0);
      });
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
