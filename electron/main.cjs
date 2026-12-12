const { app, BrowserWindow, Menu, dialog, ipcMain, shell, clipboard, session, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const {
  prepareElectronDataDirectory,
  applyElectronRuntimeEnvironment,
  determineFreshDatabaseState,
  getWindowsProgramDataPaths,
  resolveWindowsPackagedStartupPlan,
  hasExplicitPgCredentials,
} = require('./dataBootstrap.cjs');
const {
  writeEncryptedOfflineFile: writeVaultEncryptedFile,
  readEncryptedOfflineFile: readVaultEncryptedFile,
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
} = require('./smartSetup/dpapiVault.cjs');
const { probeLocalHealth, detectPrimaryLanIps } = require('./smartSetup/networkService.cjs');
const { ensureLocalPostgresRunning } = require('./smartSetup/postgresProvisioner.cjs');
const { runSmartSetupOrchestration } = require('./smartSetup/orchestrator.cjs');
const { openSmartSetupWindow } = require('./smartSetup/setupWindow.cjs');

let mainWindow = null;
let serverInstance = null;
let desktopState = {
  isElectron: true,
  platform: process.platform,
  dataDir: '',
  backupsDir: '',
  logsDir: '',
  programDataDir: '',
  offlineClientDir: '',
  distDir: '',
  uiEntry: '',
  envFilePath: null,
  port: 3000,
  lanUrls: [],
  attachedToService: false,
  databaseState: null,
};
let isShuttingDown = false;
let desktopLang = 'ar';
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
        `AL MOSTAKBAL WHOLESALE TRADING server is running on port: ${desktopState.port}`,
        '',
        'Local Network (LAN) URLs (for Representatives & Customer App):',
        urlListText,
        '',
        `Active data directory:\n${desktopState.dataDir}`,
      ].join('\n')
    : [
        `يعمل خادم شركة المستقبل لتجارة الجملة حاليًا على المنفذ: ${desktopState.port}`,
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
    title: isEn ? 'Local Network (LAN) - AL MOSTAKBAL WHOLESALE TRADING' : 'اتصال الشبكة المحلية - شركة المستقبل لتجارة الجملة',
    message: isEn ? 'AL MOSTAKBAL WHOLESALE TRADING LAN Server Info' : 'بيانات خادم شركة المستقبل لتجارة الجملة على الشبكة المحلية (LAN)',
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
              mainWindow.webContents.print();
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
              title: isEn ? 'AL MOSTAKBAL WHOLESALE TRADING' : 'شركة المستقبل لتجارة الجملة',
              message: isEn
                ? `AL MOSTAKBAL WHOLESALE TRADING (${app.getVersion()})`
                : `شركة المستقبل لتجارة الجملة (${app.getVersion()})`,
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

function registerIpcHandlers() {
  if (ipcHandlersRegistered) return;
  ipcHandlersRegistered = true;

  ipcMain.handle('awlad:get-desktop-info', () => ({
    ...desktopState,
    appVersion: app.getVersion(),
  }));

  ipcMain.handle('awlad:bootstrap-admin', async (event, payload) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      return { ok: false, status: 403, code: 'BOOTSTRAP_FORBIDDEN', error: 'طلب غير مصرح به.' };
    }
    const programDataPaths = getWindowsProgramDataPaths();
    if (!electronInternalBootstrapToken && desktopState.attachedToService) {
      electronInternalBootstrapToken = readDesktopBootstrapTokenFile({ paths: programDataPaths }) || '';
    }
    const baseUrl =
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

  ipcMain.handle('awlad:open-data-folder', async () => {
    if (!desktopState.dataDir) return { ok: false };
    const err = await shell.openPath(desktopState.dataDir);
    return { ok: !err, error: err || null };
  });

  ipcMain.handle('awlad:open-backups-folder', async () => {
    if (!desktopState.backupsDir) return { ok: false };
    const err = await shell.openPath(desktopState.backupsDir);
    return { ok: !err, error: err || null };
  });

  ipcMain.handle('awlad:open-logs-folder', async () => {
    if (!desktopState.logsDir) return { ok: false };
    const err = await shell.openPath(desktopState.logsDir);
    return { ok: !err, error: err || null };
  });

  ipcMain.handle('awlad:copy-text', (_event, text) => {
    clipboard.writeText(String(text || ''));
    return { ok: true };
  });

  ipcMain.handle('awlad:set-language', (_event, lang) => {
    const cleanLang = lang === 'en' ? 'en' : 'ar';
    buildApplicationMenu(cleanLang);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitle(
        cleanLang === 'en'
          ? 'AL MOSTAKBAL WHOLESALE TRADING - Accounting & Business Management'
          : 'شركة المستقبل لتجارة الجملة - نظام المحاسبة وإدارة الأعمال'
      );
    }
    return { ok: true };
  });

  ipcMain.handle('awlad:offline-kv-get', (_event, namespace, key) => {
    try {
      if (!desktopState.offlineClientDir) return { ok: false, value: null };
      const filePath = path.join(
        desktopState.offlineClientDir,
        sanitizeKeySegment(namespace),
        `${sanitizeKeySegment(key)}.enc`
      );
      const buf = readEncryptedOfflineFile(filePath);
      if (!buf) return { ok: true, value: null };
      return { ok: true, value: JSON.parse(buf.toString('utf8')) };
    } catch (err) {
      return { ok: false, value: null, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('awlad:offline-kv-set', (_event, namespace, key, value) => {
    try {
      if (!desktopState.offlineClientDir) return { ok: false };
      const filePath = path.join(
        desktopState.offlineClientDir,
        sanitizeKeySegment(namespace),
        `${sanitizeKeySegment(key)}.enc`
      );
      writeEncryptedOfflineFile(filePath, Buffer.from(JSON.stringify(value), 'utf8'));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('awlad:offline-kv-delete', (_event, namespace, key) => {
    try {
      if (!desktopState.offlineClientDir) return { ok: false };
      const filePath = path.join(
        desktopState.offlineClientDir,
        sanitizeKeySegment(namespace),
        `${sanitizeKeySegment(key)}.enc`
      );
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('awlad:offline-media-write', (_event, mediaKey, dataUrl) => {
    try {
      if (!desktopState.offlineClientDir) return { ok: false };
      const filePath = path.join(
        desktopState.offlineClientDir,
        'media',
        `${sanitizeKeySegment(mediaKey)}.enc`
      );
      writeEncryptedOfflineFile(filePath, Buffer.from(String(dataUrl || ''), 'utf8'));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('awlad:offline-media-read', (_event, mediaKey) => {
    try {
      if (!desktopState.offlineClientDir) return { ok: false, dataUrl: null };
      const filePath = path.join(
        desktopState.offlineClientDir,
        'media',
        `${sanitizeKeySegment(mediaKey)}.enc`
      );
      const buf = readEncryptedOfflineFile(filePath);
      return { ok: true, dataUrl: buf ? buf.toString('utf8') : null };
    } catch (err) {
      return { ok: false, dataUrl: null, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('awlad:secure-vault-get', (_event, key) => {
    try {
      if (!desktopState.offlineClientDir) return { ok: false, value: null };
      const filePath = path.join(
        desktopState.offlineClientDir,
        'secure_vault',
        `${sanitizeKeySegment(key)}.enc`
      );
      const buf = readEncryptedOfflineFile(filePath);
      return { ok: true, value: buf ? buf.toString('utf8') : null };
    } catch (err) {
      return { ok: false, value: null, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('awlad:secure-vault-set', (_event, key, value) => {
    try {
      if (!desktopState.offlineClientDir) return { ok: false };
      const filePath = path.join(
        desktopState.offlineClientDir,
        'secure_vault',
        `${sanitizeKeySegment(key)}.enc`
      );
      writeEncryptedOfflineFile(filePath, Buffer.from(String(value || ''), 'utf8'));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('awlad:secure-vault-delete', (_event, key) => {
    try {
      if (!desktopState.offlineClientDir) return { ok: false };
      const filePath = path.join(
        desktopState.offlineClientDir,
        'secure_vault',
        `${sanitizeKeySegment(key)}.enc`
      );
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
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
    title: 'شركة المستقبل لتجارة الجملة - نظام المحاسبة وإدارة الأعمال',
    icon: fs.existsSync(chosenIcon) ? chosenIcon : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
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

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(startUrl) || url.startsWith('about:blank')) {
      return { action: 'allow' };
    }
    shell.openExternal(url).catch(() => {});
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
    const res = spawnSync('schtasks.exe', ['/Run', '/TN', 'AWLAD_SELIM_Central_Server'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000,
    });
    return res.status === 0;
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
  const appDataBase = process.env.AWLAD_APP_DATA_ROOT || app.getPath('appData');
  const allowLegacyImport = !app.isPackaged || process.env.AWLAD_ALLOW_LEGACY_IMPORT === 'true';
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
      'فشل التحقق من سلامة قاعدة البيانات - شركة المستقبل لتجارة الجملة',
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

  const offlineClientDir = path.join(path.dirname(prepResult.targetDataDir), 'offline_client');

  desktopState.dataDir = prepResult.targetDataDir;
  desktopState.backupsDir = prepResult.backupsDir;
  desktopState.logsDir = programDataPaths.logsDir;
  desktopState.programDataDir = programDataPaths.containerDir;
  desktopState.offlineClientDir = offlineClientDir;
  desktopState.envFilePath = prepResult.envFilePath || null;
  desktopState.databaseState = prepResult.databaseState;

  const devStartUrl = !app.isPackaged ? (process.env.ELECTRON_START_URL || '').trim() : '';
  let startUrl = devStartUrl;

  if (!devStartUrl) {
    const targetPort = Number(process.env.PORT || process.env.API_PORT || 3000);
    // 1. Probe whether the Windows Background Central Service is already running on localhost:<port>
    //    STRICTLY BEFORE checking ProgramData credentialsVaultPath (which is ACL-restricted from Standard Users).
    const existingHealth = await probeLocalHealth(targetPort, 2200);
    const isRunningHealthyService =
      Boolean(existingHealth?.ok) &&
      existingHealth?.payload?.service === 'AWLAD SELIM Enterprise Server' &&
      (!app.isPackaged || existingHealth?.payload?.databaseAvailable !== false);
    const isServiceDbDown =
      existingHealth?.payload?.service === 'AWLAD SELIM Enterprise Server' &&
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
    });

    if (startupPlan.action === 'service_db_unavailable') {
      await promptPostgresRecoveryDialog({
        title: 'قاعدة البيانات المركزية PostgreSQL غير متاحة (503)',
        detail: `يعمل خادم شركة المستقبل لتجارة الجملة الخلفي على المنفذ ${targetPort}، ولكن قاعدة البيانات المركزية PostgreSQL غير متاحة حاليًا.\n\nيمكنك الضغط على "فتح معالج إعداد PostgreSQL" لفحص وتشغيل PostgreSQL وإعادة الربط تلقائيًا دون حذف أي بيانات.\n\nمجلد السجلات:\n${programDataPaths.logsDir}`,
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
            wakeHealth?.payload?.service === 'AWLAD SELIM Enterprise Server' &&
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
          title: 'خدمة الخادم الخلفية متوقفة - شركة المستقبل لتجارة الجملة',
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
        'ملفات الواجهة مفقودة - شركة المستقبل لتجارة الجملة',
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
      if (!electronInternalBootstrapToken && process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN) {
        electronInternalBootstrapToken = String(process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN).trim();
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
      if (!process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN || process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN.trim().length < 32) {
        process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN = crypto.randomBytes(32).toString('base64url');
      }
      electronInternalBootstrapToken = process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN.trim();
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
          allowPortFallback: process.env.AWLAD_ALLOW_PORT_FALLBACK === 'true',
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
          'تعذر تشغيل خادم شركة المستقبل لتجارة الجملة المحلي',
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
  const res = dialog.showMessageBoxSync(undefined, {
    type: 'error',
    title,
    message: title,
    detail,
    buttons: [
      'إعادة المحاولة',
      'فتح معالج إعداد PostgreSQL (Smart Setup)',
      'فتح مجلد السجلات',
      'إغلاق',
    ],
    defaultId: 1,
    cancelId: 3,
  });

  if (res === 0) {
    await launchMainApplicationFlow(appRoot, { skipAutoSetupCheck: false });
    return;
  }
  if (res === 1) {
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
  if (res === 2 && logsDir) {
    shell.openPath(logsDir).catch(() => {});
  }
  app.exit(1);
}

async function bootstrapApplication() {
  const appRoot = getAppRoot();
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
      dialog.showErrorBox('خطأ غير متوقع عند تشغيل نظام شركة المستقبل لتجارة الجملة', err?.stack || err?.message || String(err));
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
