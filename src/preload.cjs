const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rdFlow', {
  setTheme: mode => ipcRenderer.send('rd:theme', mode),
  setLanguage: locale => ipcRenderer.send('rd:language', locale),
  runtimeInfo: () => ipcRenderer.invoke('rd:runtime-info'),
  probeRuntimes: () => ipcRenderer.invoke('rd:probe-runtimes'),
  downloadWeights: () => ipcRenderer.invoke('rd:download-weights'),
  cancelWeightsDownload: () => ipcRenderer.invoke('rd:cancel-weights-download'),
  onWeightsProgress: callback => {
    ipcRenderer.on('rd:weights-progress', (_event, phase) => callback(phase));
  },
  generate: options => ipcRenderer.invoke('rd:generate', options),
  cancel: () => ipcRenderer.invoke('rd:cancel'),
  onProgress: callback => { ipcRenderer.on('rd:progress', (_event, progress) => callback(progress)); },
  recent: () => ipcRenderer.invoke('rd:recent'),
  inspectPng: name => ipcRenderer.invoke('rd:inspect-png', name),
  historyAction: (action, names, confirm = false) => ipcRenderer.invoke('rd:history-action', { action, names, confirm }),
  openOutput: favorites => ipcRenderer.invoke('rd:open-output', favorites),
  copyCaptionInstructions: () => ipcRenderer.invoke('rd:copy-caption-instructions'),
  assistantConfig: () => ipcRenderer.invoke('rd:assistant-config'),
  assistantModels: draft => ipcRenderer.invoke('rd:assistant-models', draft),
  assistantConnect: draft => ipcRenderer.invoke('rd:assistant-connect', draft),
  assistantDisconnect: () => ipcRenderer.invoke('rd:assistant-disconnect'),
  assistantPrompt: input => ipcRenderer.invoke('rd:assistant-prompt', input),
  onAssistantStream: callback => { ipcRenderer.on('rd:assistant-stream', (_event, progress) => callback(progress)); },
  savePng: (name, png, originalPng) => ipcRenderer.invoke('rd:save', name, png, originalPng)
});
