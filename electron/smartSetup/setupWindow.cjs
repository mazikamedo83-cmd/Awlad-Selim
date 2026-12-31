const { app, BrowserWindow, ipcMain, shell, clipboard } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { updateProtectedGoogleMapsApiKey } = require('./dpapiVault.cjs');
const { createStageRunner } = require('./orchestrator.cjs');
const { generateDiagnosticReport } = require('./logger.cjs');

function loadLogoDataUrl(appRoot) {
  const candidates = [
    path.join(appRoot, 'public', 'tejarty-store-logo.png'),
    path.join(appRoot, 'dist', 'tejarty-store-logo.png'),
    path.join(appRoot, 'build', 'icon.png'),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      const b64 = fs.readFileSync(file).toString('base64');
      return `data:image/png;base64,${b64}`;
    }
  }
  return '';
}

async function openSmartSetupWindow({
  appRoot,
  installDir,
  exePath,
  port = 3000,
  appVersion = '3.0.0',
  autoLaunchOnComplete = true,
  onCompletedLaunchMain = null,
} = {}) {
  const logoDataUrl = loadLogoDataUrl(appRoot);
  const setupLang = String(app.getLocale() || 'ar').toLowerCase().startsWith('en') ? 'en' : 'ar';
  const iconIco = path.join(appRoot, 'build', 'icon.ico');
  const iconPng = path.join(appRoot, 'build', 'icon.png');
  const chosenIcon = process.platform === 'win32' && fs.existsSync(iconIco) ? iconIco : iconPng;

  let setupWin = new BrowserWindow({
    width: 820,
    height: 670,
    minWidth: 740,
    minHeight: 590,
    resizable: true,
    center: true,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#f1f5f9',
    title: setupLang === 'en' ? 'Install and configure TEJARTY STORE' : 'تجهيز وتثبيت تجارتي ستور',
    icon: fs.existsSync(chosenIcon) ? chosenIcon : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'setupPreload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  // The setup wizard is a privileged local-file renderer. Keep it on its
  // packaged UI document and never allow renderer-created popup windows.
  const setupDocumentUrl = pathToFileURL(path.join(__dirname, 'setupUi.html')).href;
  setupWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  setupWin.webContents.on('will-navigate', (event, candidateUrl) => {
    try {
      const candidate = new URL(candidateUrl);
      const expected = new URL(setupDocumentUrl);
      if (candidate.protocol !== 'file:' || candidate.host !== expected.host || candidate.pathname !== expected.pathname) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });

  const collectedLogs = [];
  let latestState = null;
  let isRunning = false;

  const runner = createStageRunner({
    appRoot,
    installDir,
    exePath,
    port,
    appVersion,
    onStateChange: (nextState) => {
      latestState = {
        ...nextState,
        logoDataUrl,
        autoLaunchOnComplete,
      };
      if (setupWin && !setupWin.isDestroyed()) {
        setupWin.webContents.send('awlad-setup:state', latestState);
      }
    },
    onLogEntry: (entry) => {
      collectedLogs.push(entry);
      if (collectedLogs.length > 400) collectedLogs.shift();
      if (setupWin && !setupWin.isDestroyed()) {
        setupWin.webContents.send('awlad-setup:log', entry);
      }
    },
  });

  latestState = {
    ...runner.getState(),
    logoDataUrl,
    autoLaunchOnComplete,
  };

  async function runAttempt(options = {}) {
    if (isRunning) return { ok: false, busy: true };
    isRunning = true;
    try {
      return await runner.execute(options);
    } finally {
      isRunning = false;
    }
  }

  let launchedMain = false;
  async function triggerLaunchMain() {
    if (launchedMain) return { ok: true };
    launchedMain = true;
    if (typeof onCompletedLaunchMain === 'function') {
      await onCompletedLaunchMain(latestState);
    }
    if (setupWin && !setupWin.isDestroyed()) {
      setupWin.close();
    }
    return { ok: true };
  }

  const removeHandlers = () => {
    for (const ch of [
      'awlad-setup:get-state',
      'awlad-setup:retry',
      'awlad-setup:save-maps-key',
      'awlad-setup:open-logs',
      'awlad-setup:export-diagnostics',
      'awlad-setup:copy-text',
      'awlad-setup:launch-app',
      'awlad-setup:close',
    ]) {
      ipcMain.removeHandler(ch);
    }
  };
  removeHandlers();

  const handleSetupIpc = (channel, handler) => ipcMain.handle(channel, (event, ...args) => {
    if (!setupWin || setupWin.isDestroyed() || event.sender !== setupWin.webContents || event.senderFrame !== event.sender.mainFrame) {
      const error = new Error('IPC request is not authorized for the setup window.');
      error.code = 'IPC_FORBIDDEN';
      throw error;
    }
    return handler(event, ...args);
  });

  handleSetupIpc('awlad-setup:get-state', () => ({
    ...latestState,
    logs: collectedLogs,
  }));

  handleSetupIpc('awlad-setup:retry', (_event, opts) => {
    runAttempt(opts || {}).catch(() => {});
    return { ok: true };
  });

  handleSetupIpc('awlad-setup:save-maps-key', (_event, apiKey) => {
    try { updateProtectedGoogleMapsApiKey({ apiKey, paths: runner.paths }); return { ok: true }; }
    catch (err) { return { ok: false, error: err?.message || String(err), code: err?.code || 'MAPS_KEY_SAVE_FAILED' }; }
  });
  handleSetupIpc('awlad-setup:open-logs', async () => {
    const err = await shell.openPath(runner.paths.logsDir);
    return { ok: !err, error: err || null };
  });

  handleSetupIpc('awlad-setup:export-diagnostics', async () => {
    try {
      const report = generateDiagnosticReport({
        paths: runner.paths,
        port,
        extra: {
          failedStageId: latestState?.failedStageId || null,
          errorCode: latestState?.errorCode || null,
          errorMessage: latestState?.errorMessage || null,
          appVersion,
        },
      });
      if (report?.reportPath) {
        clipboard.writeText(report.reportPath);
        try {
          shell.showItemInFolder(report.reportPath);
        } catch {
          // ignore if shell cannot highlight file
        }
      }
      return {
        ok: true,
        reportPath: report.reportPath,
      };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : String(err),
      };
    }
  });

  handleSetupIpc('awlad-setup:copy-text', (_event, text) => {
    clipboard.writeText(String(text || ''));
    return { ok: true };
  });

  handleSetupIpc('awlad-setup:launch-app', () => triggerLaunchMain());

  handleSetupIpc('awlad-setup:close', () => {
    if (setupWin && !setupWin.isDestroyed()) {
      setupWin.close();
    }
    return { ok: true };
  });

  setupWin.once('ready-to-show', () => {
    if (setupWin && !setupWin.isDestroyed()) {
      setupWin.show();
      runAttempt({}).catch(() => {});
    }
  });

  setupWin.on('closed', () => {
    removeHandlers();
    setupWin = null;
  });

  await setupWin.loadFile(path.join(__dirname, 'setupUi.html'), { query: { lang: setupLang } });
  return {
    getWindow: () => setupWin,
    getState: () => latestState,
  };
}

module.exports = {
  openSmartSetupWindow,
};
