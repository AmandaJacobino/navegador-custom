const { contextBridge, ipcRenderer } = require('electron');

// Preload dedicado ao painel de downloads — nunca é usado
// numa aba com conteúdo web arbitrário, então a API fica restrita
// ao necessário (listar e abrir o local do download).
contextBridge.exposeInMainWorld('downloadsAPI', {
  getDownloads: () => ipcRenderer.invoke('downloads:get'),
  openInFolder: (path) => ipcRenderer.invoke('downloads:showInFolder', path),
  control: (id, action) => ipcRenderer.invoke('downloads:control', id, action),
  onUpdate: (callback) =>
    ipcRenderer.on('downloads:update', (_e, items) => callback(items)),
});

// Cabeçalho que arrasta e bordas que redimensionam o painel (ver panel-frame.js).
contextBridge.exposeInMainWorld('panelAPI', {
  close: () => ipcRenderer.invoke('panel:close', 'downloads'),
  startDrag: () => ipcRenderer.invoke('panel:dragStart', 'downloads'),
  endDrag: () => ipcRenderer.invoke('panel:dragEnd'),
  startResize: (edge) => ipcRenderer.invoke('panel:resizeStart', 'downloads', edge),
  // Painel aberto a partir de outro (as Configurações): mostra o botão de voltar.
  getOrigin: () => ipcRenderer.invoke('panel:getOrigin', 'downloads'),
  onOrigin: (callback) => ipcRenderer.on('panel:origin', (_e, from) => callback(from)),
  back: () => ipcRenderer.invoke('panel:back', 'downloads'),
});
