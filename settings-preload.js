const { contextBridge, ipcRenderer } = require('electron');

// Preload dedicado ao painel de configurações — só ele recebe este preload,
// nunca uma aba com conteúdo web arbitrário, então a API fica restrita ao
// necessário (abrir outros painéis).
contextBridge.exposeInMainWorld('settingsAPI', {
  openPanel: (name) => ipcRenderer.invoke('settings:openPanel', name),
});

// Cabeçalho que arrasta e bordas que redimensionam o painel (ver panel-frame.js).
contextBridge.exposeInMainWorld('panelAPI', {
  close: () => ipcRenderer.invoke('panel:close', 'settings'),
  startDrag: () => ipcRenderer.invoke('panel:dragStart', 'settings'),
  endDrag: () => ipcRenderer.invoke('panel:dragEnd'),
  startResize: (edge) => ipcRenderer.invoke('panel:resizeStart', 'settings', edge),
});
