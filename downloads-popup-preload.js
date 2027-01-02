const { contextBridge, ipcRenderer } = require('electron');

// Preload dedicado à janelinha de downloads, com o mesmo contrato de lista do painel.
contextBridge.exposeInMainWorld('downloadsAPI', {
  getDownloads: () => ipcRenderer.invoke('downloads:get'),
  openInFolder: (path) => ipcRenderer.invoke('downloads:showInFolder', path),
  control: (id, action) => ipcRenderer.invoke('downloads:control', id, action),
  onUpdate: (callback) =>
    ipcRenderer.on('downloads:update', (_e, items) => callback(items)),
  showAll: () => ipcRenderer.invoke('downloadsPopup:showAll'),
  resize: (height) => ipcRenderer.invoke('downloadsPopup:resize', height),
});
