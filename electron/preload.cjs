const { contextBridge, ipcRenderer } = require('electron');

const desktopBridge = {
  isElectron: true,
  platform: process.platform,
  getDesktopInfo: () => ipcRenderer.invoke('awlad:get-desktop-info'),
  bootstrapAdmin: (payload) => ipcRenderer.invoke('awlad:bootstrap-admin', payload),
  openDataFolder: () => ipcRenderer.invoke('awlad:open-data-folder'),
  openBackupsFolder: () => ipcRenderer.invoke('awlad:open-backups-folder'),
  openLogsFolder: () => ipcRenderer.invoke('awlad:open-logs-folder'),
  copyText: (text) => ipcRenderer.invoke('awlad:copy-text', text),
  setLanguage: (lang) => ipcRenderer.invoke('awlad:set-language', lang),
  getPrinters: () => ipcRenderer.invoke('awlad:get-printers'),
  printPdfDocument: (payload) => ipcRenderer.invoke('awlad:print-pdf-document', payload),
  printHtmlDocument: (payload) => ipcRenderer.invoke('awlad:print-html-document', payload),
  printRawEscPos: (payload) => ipcRenderer.invoke('awlad:print-raw-escpos', payload),
  offlineDb: {
    get: (namespace, key) => ipcRenderer.invoke('awlad:offline-kv-get', namespace, key),
    set: (namespace, key, value) => ipcRenderer.invoke('awlad:offline-kv-set', namespace, key, value),
    remove: (namespace, key) => ipcRenderer.invoke('awlad:offline-kv-delete', namespace, key),
    writeMedia: (mediaKey, dataUrl) => ipcRenderer.invoke('awlad:offline-media-write', mediaKey, dataUrl),
    readMedia: (mediaKey) => ipcRenderer.invoke('awlad:offline-media-read', mediaKey),
  },
  sqlite: {
    query: (sql, params = []) => ipcRenderer.invoke('awlad:sqlite-query', sql, params),
    queryOne: (sql, params = []) => ipcRenderer.invoke('awlad:sqlite-query-one', sql, params),
    execute: (sql, params = []) => ipcRenderer.invoke('awlad:sqlite-execute', sql, params),
    runTransaction: (steps = []) => ipcRenderer.invoke('awlad:sqlite-run-tx', steps),
    kvGet: (namespace, key) => ipcRenderer.invoke('awlad:sqlite-kv-get', namespace, key),
    kvSet: (namespace, key, value) => ipcRenderer.invoke('awlad:sqlite-kv-set', namespace, key, value),
    kvRemove: (namespace, key) => ipcRenderer.invoke('awlad:sqlite-kv-remove', namespace, key),
    writeMedia: (mediaKey, dataUrl) => ipcRenderer.invoke('awlad:sqlite-media-write', mediaKey, dataUrl),
    readMedia: (mediaKey) => ipcRenderer.invoke('awlad:sqlite-media-read', mediaKey),
    getDiagnostics: () => ipcRenderer.invoke('awlad:sqlite-diagnostics'),
  },
  secureVault: {
    getItem: (key) => ipcRenderer.invoke('awlad:secure-vault-get', key),
    setItem: (key, value) => ipcRenderer.invoke('awlad:secure-vault-set', key, value),
    removeItem: (key) => ipcRenderer.invoke('awlad:secure-vault-delete', key),
    checkHealth: () => ipcRenderer.invoke('awlad:secure-vault-health'),
  },
};

// Expose unified TEJARTY STORE desktop bridge alongside legacy alias for transitional compatibility
contextBridge.exposeInMainWorld('tejartyDesktop', desktopBridge);
contextBridge.exposeInMainWorld('awladDesktop', desktopBridge);
