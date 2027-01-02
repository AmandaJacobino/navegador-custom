const { contextBridge, ipcRenderer } = require('electron');

// Expõe só as funções necessárias para a interface, nada mais.
// Isso mantém a UI isolada do sistema (mais seguro).
contextBridge.exposeInMainWorld('browserAPI', {
  newTab: () => ipcRenderer.invoke('tabs:new'),
  closeTab: (id) => ipcRenderer.invoke('tabs:close', id),
  activateTab: (id) => ipcRenderer.invoke('tabs:activate', id),
  toggleMute: (id) => ipcRenderer.invoke('tabs:toggleMute', id),
  reorderTabs: (orderedIds) => ipcRenderer.invoke('tabs:reorder', orderedIds),
  go: (urlOrQuery) => ipcRenderer.invoke('nav:go', urlOrQuery),
  back: () => ipcRenderer.invoke('nav:back'),
  forward: () => ipcRenderer.invoke('nav:forward'),
  reload: () => ipcRenderer.invoke('nav:reload'),
  onTabsUpdate: (callback) =>
    ipcRenderer.on('tabs:update', (_e, data) => callback(data)),
  onFocusAddress: (callback) => ipcRenderer.on('ui:focus-address', () => callback()),
  onToggleFindbar: (callback) => ipcRenderer.on('ui:toggle-findbar', () => callback()),
  setOverlayHeight: (px) => ipcRenderer.invoke('ui:set-overlay-height', px),
  findStart: (text) => ipcRenderer.invoke('find:start', text),
  findNext: (text) => ipcRenderer.invoke('find:next', text),
  findPrev: (text) => ipcRenderer.invoke('find:prev', text),
  findStop: () => ipcRenderer.invoke('find:stop'),
  onFindResult: (callback) => ipcRenderer.on('find:result', (_e, data) => callback(data)),
  toggleBookmark: () => ipcRenderer.invoke('bookmarks:toggleCurrent'),
  openBookmarkMenu: (anchorRect) => ipcRenderer.invoke('bookmarks:openMenu', anchorRect),
  openAppMenu: (anchorRect) => ipcRenderer.invoke('appMenu:open', anchorRect),
  onAppMenuState: (callback) => ipcRenderer.on('app-menu:state', (_e, open) => callback(open)),
  endPanelDrag: () => ipcRenderer.invoke('panel:dragEnd'),
  togglePanel: (name) => ipcRenderer.invoke('panels:toggle', name),
  onPanelsState: (callback) => ipcRenderer.on('panels:state', (_e, state) => callback(state)),
  openDownloadsPopup: (anchorRect) => ipcRenderer.invoke('downloadsPopup:open', anchorRect),
  getDownloadsSummary: () => ipcRenderer.invoke('downloads:getSummary'),
  onDownloadsSummary: (callback) => ipcRenderer.on('downloads:summary', (_e, summary) => callback(summary)),
  getTheme: () => ipcRenderer.invoke('theme:get'),
  setThemeMode: (mode) => ipcRenderer.invoke('theme:setMode', mode),
  onThemeUpdate: (callback) => ipcRenderer.on('theme:update', (_e, state) => callback(state)),
});
