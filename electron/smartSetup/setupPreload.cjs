const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('awladSetup', {
  getInitialState: () => ipcRenderer.invoke('awlad-setup:get-state'),
  retry: (options = {}) => ipcRenderer.invoke('awlad-setup:retry', options),
  saveGoogleMapsApiKey: (apiKey) => ipcRenderer.invoke('awlad-setup:save-maps-key', apiKey),
  openLogsFolder: () => ipcRenderer.invoke('awlad-setup:open-logs'),
  exportDiagnostics: () => ipcRenderer.invoke('awlad-setup:export-diagnostics'),
  copyText: (text) => ipcRenderer.invoke('awlad-setup:copy-text', text),
  launchMainApp: () => ipcRenderer.invoke('awlad-setup:launch-app'),
  closeWindow: () => ipcRenderer.invoke('awlad-setup:close'),
  onStateChange: (cb) => {
    const handler = (_event, state) => cb(state);
    ipcRenderer.on('awlad-setup:state', handler);
    return () => ipcRenderer.removeListener('awlad-setup:state', handler);
  },
  onLogEntry: (cb) => {
    const handler = (_event, entry) => cb(entry);
    ipcRenderer.on('awlad-setup:log', handler);
    return () => ipcRenderer.removeListener('awlad-setup:log', handler);
  },
});
