const { app, BrowserWindow, WebContentsView, ipcMain, Menu, shell, dialog, screen, session, webContents, nativeTheme } = require('electron');
const path = require('path');
const { openHistoryStore } = require('./history-store');
const { createSettingsStore } = require('./settings-store');
const { createThemeManager } = require('./theme-manager');
const { createOverlayPanel } = require('./overlay-panel');
const { migrateToFlatFolders, canMoveTo } = require('./bookmarks-model');
const fs = require('fs');
const os = require('os');

const HISTORY_PRELOAD = path.join(__dirname, 'history-preload.js');
const DOWNLOADS_PRELOAD = path.join(__dirname, 'downloads-preload.js');
const DOWNLOADS_POPUP_PRELOAD = path.join(__dirname, 'downloads-popup-preload.js');
const PRINT_PRELOAD = path.join(__dirname, 'print-preload.js');
const BOOKMARKS_PRELOAD = path.join(__dirname, 'bookmarks-preload.js');
const BOOKMARK_MENU_PRELOAD = path.join(__dirname, 'bookmark-menu-preload.js');
const APP_MENU_PRELOAD = path.join(__dirname, 'app-menu-preload.js');
const MEMORY_PRELOAD = path.join(__dirname, 'memory-preload.js');
const SETTINGS_PRELOAD = path.join(__dirname, 'settings-preload.js');
const BOOKMARKS_FILE = path.join(app.getPath('userData'), 'bookmarks.json');
const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json');
const HISTORY_DB_FILE = path.join(app.getPath('userData'), 'history.sqlite');
const LEGACY_HISTORY_FILE = path.join(app.getPath('userData'), 'history.json');
// Entradas mais antigas que isso são apagadas na inicialização e a cada dia.
const HISTORY_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const HISTORY_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
let historyPruneTimer = null;
// Env override keeps manual and automated testing from waiting 10 minutes.
const TAB_DISCARD_AFTER_MS = Number(process.env.TAB_DISCARD_AFTER_MS) || 10 * 60 * 1000;
const TAB_DISCARD_CHECK_MS = Math.min(60 * 1000, TAB_DISCARD_AFTER_MS / 2);
let tabDiscardTimer = null;

// Altura da barra de UI (abas + endereço) em pixels.
// As páginas web (WebContentsView) começam abaixo dessa altura.
const UI_HEIGHT = 84;
// Largura da barra lateral à esquerda, em pixels. Precisa bater com a largura
// de #rail em index.html. As páginas e os painéis começam depois dela.
const SIDEBAR_WIDTH = 60;

let mainWindow;
let bookmarkMenuView = null; // WebContentsView de overlay do dropdown da estrela
let bookmarkMenuOpen = false;
let printWindow = null;     // janela independente de impressão (Ctrl+P)
let printTab = null;        // aba alvo da janela de impressão aberta
let tabs = [];      // cada item: { id, view, title, url, muted, hiddenAt } — view é null quando a aba foi descartada
let activeTabId = null;
let previousTabId = null; // última aba ativa antes da atual, para Ctrl+Tab
let nextTabId = 1;
let historyStore = null; // histórico de navegação em SQLite, aberto em whenReady
let settings = null; // preferências do usuário (settings.json), aberto em whenReady
let themeManager = null; // tema (modo e cor de destaque) aplicado às páginas da interface
let downloads = []; // { id, filename, path, url, state, startedAt, received, total, paused }
let nextDownloadId = 1;
const downloadItems = new Map(); // id -> DownloadItem, só enquanto não termina
let bookmarks = []; // { id, url, title, createdAt }, persistido em BOOKMARKS_FILE
let nextBookmarkId = 1;
// Espaço extra reservado no topo quando um painel (busca/downloads) está
// aberto. A WebContentsView fica acima do DOM da janela, então "abrir" um
// painel HTML não basta: é preciso empurrar a view da página pra baixo.
let overlayReserved = 0;

function getActiveTab() {
  return tabs.find((t) => t.id === activeTabId);
}

// Resumo dos downloads em andamento pro botão da barra de navegação: quantos,
// e o progresso somado. Sem tamanho total conhecido, o progresso é indeterminado.
function getDownloadsSummary() {
  const running = downloads.filter((d) => d.state === 'progressing');
  const known = running.every((d) => d.total > 0);
  return {
    active: running.length,
    received: running.reduce((sum, d) => sum + d.received, 0),
    total: known ? running.reduce((sum, d) => sum + d.total, 0) : 0,
  };
}

// done: { state, filename } quando um download acabou de terminar.
let lastSummaryAt = 0;
function sendDownloadsSummary(done = null, { force = true } = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // O progresso chega várias vezes por segundo: a cada ~150ms basta.
  if (!force && Date.now() - lastSummaryAt < 150) return;
  lastSummaryAt = Date.now();
  mainWindow.webContents.send('downloads:summary', { ...getDownloadsSummary(), done });
}

// Manda a lista ao painel de downloads mesmo fechado, pra ele reabrir já em dia.
function sendDownloadsUpdate() {
  for (const view of [downloadsPanel.getView(), downloadsPopupView]) {
    if (view && !view.webContents.isDestroyed()) {
      view.webContents.send('downloads:update', downloads);
    }
  }
}

// Fallback do Ctrl+P quando o diálogo nativo de impressão falha (ex.: sem
// destinos CUPS cadastrados, nem "Salvar como PDF"): janela própria de
// impressão, parecida com a de outros navegadores (ex.: Falkon), mas com
// uma única opção real de destino, já que não há impressora cadastrada.
function openPrintDialog(tab) {
  printTab = tab;
  if (printWindow && !printWindow.isDestroyed()) {
    printWindow.focus();
    return;
  }
  printWindow = new BrowserWindow({
    width: 420,
    height: 320,
    title: 'Imprimir',
    backgroundColor: themeManager.getWindowBackground(),
    resizable: false,
    webPreferences: {
      preload: PRINT_PRELOAD,
      contextIsolation: true,
      sandbox: true,
    },
  });
  printWindow.setMenuBarVisibility(false);
  printWindow.loadFile('print.html');
  closeOnCtrlW(printWindow);
  printWindow.on('closed', () => { printWindow = null; printTab = null; });
}

// Fecha a própria janela com Ctrl+W, igual ao comportamento de fechar aba
// na janela principal.
function closeOnCtrlW(win) {
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.control && input.key.toLowerCase() === 'w') {
      event.preventDefault();
      win.close();
    }
  });
}

// Histórico (issue #10, Ctrl+H) como painel overlay, igual ao gerenciador de
// favoritos. Abrir um painel fecha o outro.
const historyPanel = createOverlayPanel({
  getWindow: () => mainWindow,
  getUiHeight: () => UI_HEIGHT,
  getLeftInset: () => SIDEBAR_WIDTH,
  onOpenChange: () => sendPanelsState(),
  preload: HISTORY_PRELOAD,
  page: 'history.html',
  defaultSize: (content, uiHeight) => ({ width: 480, height: Math.min(600, Math.max(200, content.height - uiHeight - 32)) }),
});

// Abrir um painel fecha os outros: só um fica aberto por vez.
// `from` é o painel que abriu este (as Configurações), pra ele mostrar um botão
// de voltar; abrir pelo botão da barra, atalho ou menu não passa `from`.
const panelOrigins = {};
function openPanelExclusive(name, from = null) {
  Object.entries(PANELS).forEach(([other, panel]) => { if (other !== name) panel.close(); });
  // Pedir um painel que já está aberto (ex.: Ctrl+H com o histórico à vista) só
  // o foca, sem apagar o botão de voltar dele.
  if (from !== null || !PANELS[name].isOpen()) {
    panelOrigins[name] = from;
    // Um painel já carregado recebe a origem por aqui; o primeiro a abrir ainda
    // não tem página, e a pede sozinha ao carregar (panel:getOrigin).
    PANELS[name].getView()?.webContents.send('panel:origin', from);
  }
  PANELS[name].open();
}

function openHistoryPanel() {
  openPanelExclusive('history');
}

// Downloads (issue #6, Ctrl+D) como painel overlay, igual aos outros.
const downloadsPanel = createOverlayPanel({
  getWindow: () => mainWindow,
  getUiHeight: () => UI_HEIGHT,
  getLeftInset: () => SIDEBAR_WIDTH,
  onOpenChange: () => sendPanelsState(),
  preload: DOWNLOADS_PRELOAD,
  page: 'downloads.html',
  defaultSize: (content, uiHeight) => ({ width: 480, height: Math.min(600, Math.max(200, content.height - uiHeight - 32)) }),
});

function openDownloadsPanel() {
  openPanelExclusive('downloads');
}

// Configurações (issue #17), aberto pelo botão no rodapé da barra lateral.
const settingsPanel = createOverlayPanel({
  getWindow: () => mainWindow,
  getUiHeight: () => UI_HEIGHT,
  getLeftInset: () => SIDEBAR_WIDTH,
  onOpenChange: () => sendPanelsState(),
  preload: SETTINGS_PRELOAD,
  page: 'settings.html',
  defaultSize: (content, uiHeight) => ({ width: 520, height: Math.min(560, Math.max(200, content.height - uiHeight - 32)) }),
});

// Manda o tema à janela principal, onde o botão da barra lateral o mostra.
function sendThemeState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('theme:update', themeManager.getState());
}

// Gerenciador de favoritos (issue #9, Ctrl+B) como painel overlay preso à
// janela principal, no mesmo esquema do dropdown da estrela.
const bookmarksPanel = createOverlayPanel({
  getWindow: () => mainWindow,
  getUiHeight: () => UI_HEIGHT,
  getLeftInset: () => SIDEBAR_WIDTH,
  onOpenChange: () => sendPanelsState(),
  preload: BOOKMARKS_PRELOAD,
  page: 'bookmarks.html',
  defaultSize: (content, uiHeight) => ({ width: 560, height: Math.min(600, Math.max(200, content.height - uiHeight - 32)) }),
  onKeyDown: (event, input, view) => {
    if (input.control && input.key.toLowerCase() === 'n') {
      event.preventDefault();
      view.webContents.send('bookmarks:new-folder-shortcut');
    }
  },
});

function openBookmarksManager() {
  openPanelExclusive('bookmarks');
}

// Consumo de memória (issue #13), aberto pelo menu do navegador.
const memoryPanel = createOverlayPanel({
  getWindow: () => mainWindow,
  getUiHeight: () => UI_HEIGHT,
  getLeftInset: () => SIDEBAR_WIDTH,
  onOpenChange: () => sendPanelsState(),
  preload: MEMORY_PRELOAD,
  page: 'memory.html',
  defaultSize: (content, uiHeight) => ({ width: 640, height: Math.min(600, Math.max(200, content.height - uiHeight - 32)) }),
});

function openMemoryPanel() {
  openPanelExclusive('memory');
}

const PANELS = { bookmarks: bookmarksPanel, history: historyPanel, memory: memoryPanel, downloads: downloadsPanel, settings: settingsPanel };

// Avisa a janela principal quais painéis estão abertos, pra barra lateral
// marcar o botão certo (também quando o painel abre por atalho ou pelo menu).
function sendPanelsState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(
    'panels:state',
    Object.fromEntries(Object.entries(PANELS).map(([name, panel]) => [name, panel.isOpen()])),
  );
}

const BOOKMARK_MENU_WIDTH = 220;

// Dropdown da estrela como uma segunda WebContentsView, empilhada por cima da
// view da página ativa. A página é uma camada nativa própria que
// sempre desenha por cima do HTML da janela principal — nenhum popover em
// index.html conseguiria aparecer acima dela. Empilhar outra view é
// a única forma de sobrepor sem empurrar/esconder o conteúdo da página.
function ensureBookmarkMenuView() {
  if (bookmarkMenuView) return bookmarkMenuView;
  bookmarkMenuView = new WebContentsView({
    webPreferences: {
      preload: BOOKMARK_MENU_PRELOAD,
      contextIsolation: true,
      sandbox: true,
    },
  });
  bookmarkMenuView.webContents.loadFile('bookmark-menu.html');
  bookmarkMenuView.webContents.on('blur', closeBookmarkMenu);
  bookmarkMenuView.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') closeBookmarkMenu();
  });
  return bookmarkMenuView;
}

let bookmarkMenuClosedAt = 0;

function openBookmarkMenu(anchorRect) {
  if (bookmarkMenuOpen) { closeBookmarkMenu(); return; }
  closeAppMenu();
  // Clicar de novo na estrela pra fechar tira o foco da view antes do clique
  // chegar aqui: o 'blur' já fechou o menu (bookmarkMenuOpen virou false) e,
  // sem essa guarda, este mesmo clique reabriria o dropdown na sequência.
  if (Date.now() - bookmarkMenuClosedAt < 250) return;
  const tab = getActiveTab();
  if (!tab || !mainWindow) return;
  const view = ensureBookmarkMenuView();
  mainWindow.contentView.addChildView(view);
  bookmarkMenuOpen = true;
  view.webContents.send('bookmark-menu:show', { bookmarked: isBookmarked(tab.url) });
  const width = BOOKMARK_MENU_WIDTH;
  const contentBounds = mainWindow.getContentBounds();
  view.setBounds({ x: 0, y: 0, width, height: 10 });
  view.webContents.executeJavaScript('document.body.offsetHeight').then((height) => {
    if (!bookmarkMenuOpen) return; // fechado antes de terminar de medir
    const spaceBelow = contentBounds.height - anchorRect.bottom;
    const top = spaceBelow >= height ? anchorRect.bottom + 4 : Math.max(UI_HEIGHT, anchorRect.top - height - 4);
    // -14 pra não invadir a faixa da barra de rolagem da página, que fica
    // colada na borda direita do conteúdo.
    const left = Math.min(anchorRect.right - width - 6, contentBounds.width - width - 10);
    view.setBounds({ x: Math.max(0, Math.round(left)), y: Math.round(top), width, height: Math.ceil(height) });
    view.webContents.focus();
  });
}

function closeBookmarkMenu() {
  if (!bookmarkMenuOpen || !mainWindow) return;
  bookmarkMenuOpen = false;
  bookmarkMenuClosedAt = Date.now();
  mainWindow.contentView.removeChildView(bookmarkMenuView);
}

// Menu do navegador (botão hambúrguer): mesmo esquema de overlay do dropdown
// da estrela, pelo mesmo motivo — precisa aparecer por cima da página.
const APP_MENU_WIDTH = 220;
let appMenuView = null;
let appMenuOpen = false;
let appMenuClosedAt = 0;

function ensureAppMenuView() {
  if (appMenuView) return appMenuView;
  appMenuView = new WebContentsView({
    webPreferences: {
      preload: APP_MENU_PRELOAD,
      contextIsolation: true,
      sandbox: true,
    },
  });
  appMenuView.webContents.loadFile('app-menu.html');
  appMenuView.webContents.on('blur', closeAppMenu);
  appMenuView.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') closeAppMenu();
  });
  return appMenuView;
}

function openAppMenu(anchorRect) {
  if (appMenuOpen) { closeAppMenu(); return; }
  // Mesma guarda do dropdown da estrela: o blur do clique que fecha o menu
  // chega antes deste clique e o reabriria.
  if (Date.now() - appMenuClosedAt < 250) return;
  if (!mainWindow) return;
  closeBookmarkMenu();
  closeDownloadsPopup();
  const view = ensureAppMenuView();
  mainWindow.contentView.addChildView(view);
  appMenuOpen = true;
  mainWindow.webContents.send('app-menu:state', true);
  view.webContents.send('app-menu:show');
  const width = APP_MENU_WIDTH;
  const contentBounds = mainWindow.getContentBounds();
  view.setBounds({ x: 0, y: 0, width, height: 10 });
  view.webContents.executeJavaScript('document.body.offsetHeight').then((height) => {
    if (!appMenuOpen) return;
    const spaceBelow = contentBounds.height - anchorRect.bottom;
    const top = spaceBelow >= height ? anchorRect.bottom + 4 : Math.max(UI_HEIGHT, anchorRect.top - height - 4);
    const left = Math.min(anchorRect.right - width, contentBounds.width - width - 10);
    view.setBounds({ x: Math.max(0, Math.round(left)), y: Math.round(top), width, height: Math.ceil(height) });
    view.webContents.focus();
  });
}

function closeAppMenu() {
  if (!appMenuOpen || !mainWindow) return;
  appMenuOpen = false;
  appMenuClosedAt = Date.now();
  mainWindow.contentView.removeChildView(appMenuView);
  mainWindow.webContents.send('app-menu:state', false);
}

// Janelinha de downloads sob o botão da barra, como nos outros navegadores.
const DOWNLOADS_POPUP_WIDTH = 340;
let downloadsPopupView = null;
let downloadsPopupAnchor = null; // null quando fechada
let downloadsPopupClosedAt = 0;

function placeDownloadsPopup(height) {
  if (!downloadsPopupAnchor) return;
  const contentBounds = mainWindow.getContentBounds();
  const left = Math.min(downloadsPopupAnchor.right - DOWNLOADS_POPUP_WIDTH, contentBounds.width - DOWNLOADS_POPUP_WIDTH - 10);
  downloadsPopupView.setBounds({
    x: Math.max(0, Math.round(left)),
    y: Math.round(downloadsPopupAnchor.bottom + 4),
    width: DOWNLOADS_POPUP_WIDTH,
    height: Math.ceil(height),
  });
}

function openDownloadsPopup(anchorRect) {
  if (downloadsPopupAnchor) { closeDownloadsPopup(); return; }
  // O blur do clique que fecha chega antes deste clique e reabriria.
  if (Date.now() - downloadsPopupClosedAt < 250) return;
  if (!mainWindow) return;
  closeBookmarkMenu();
  closeAppMenu();
  if (!downloadsPopupView) {
    downloadsPopupView = new WebContentsView({
      webPreferences: { preload: DOWNLOADS_POPUP_PRELOAD, contextIsolation: true, sandbox: true },
    });
    downloadsPopupView.webContents.loadFile('downloads-popup.html');
    downloadsPopupView.webContents.on('blur', closeDownloadsPopup);
    downloadsPopupView.webContents.on('before-input-event', (_e, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') closeDownloadsPopup();
    });
  }
  downloadsPopupAnchor = anchorRect;
  mainWindow.contentView.addChildView(downloadsPopupView);
  placeDownloadsPopup(10);
  const measure = () => downloadsPopupView.webContents.executeJavaScript('document.body.offsetHeight').then(placeDownloadsPopup);
  if (downloadsPopupView.webContents.isLoading()) downloadsPopupView.webContents.once('did-finish-load', measure);
  else measure();
  sendDownloadsUpdate();
  downloadsPopupView.webContents.focus();
}

function closeDownloadsPopup() {
  if (!downloadsPopupAnchor || !mainWindow) return;
  downloadsPopupAnchor = null;
  downloadsPopupClosedAt = Date.now();
  mainWindow.contentView.removeChildView(downloadsPopupView);
}

// bookmarks é uma lista plana de itens: cada um é um favorito
// { id, type: 'bookmark', title, url, parentId, createdAt } ou uma pasta
// { id, type: 'folder', title, parentId, createdAt }. O modelo tem um nível só
// (ver bookmarks-model.js): pastas ficam na raiz (parentId null) e um favorito
// fica na raiz ou numa pasta.
function loadBookmarks() {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(BOOKMARKS_FILE, 'utf-8'));
  } catch {
    bookmarks = [];
    return;
  }
  // Completa o formato mais antigo (favorito sem type/parentId).
  let list = parsed.map((b) => ({ type: 'bookmark', parentId: null, ...b }));
  const migration = migrateToFlatFolders(list);
  if (migration.changed) {
    // O arquivo original é copiado antes de qualquer remoção; se a cópia
    // falhar, nada é migrado nem gravado.
    const backup = backupBookmarksFile();
    if (backup) {
      list = migration.items;
      bookmarks = list;
      saveBookmarks();
      console.log(`Favoritos migrados para pastas de um nível (${migration.removed} item(ns) removido(s)); cópia em ${backup}`);
    } else {
      console.error('Não foi possível copiar bookmarks.json; a migração para pastas de um nível foi adiada.');
    }
  }
  bookmarks = list;
  nextBookmarkId = bookmarks.reduce((max, b) => Math.max(max, b.id), 0) + 1;
}

// Copia bookmarks.json para bookmarks.json.bak (ou, se já existe uma cópia,
// para um nome com a hora, sem sobrescrever). Devolve o caminho ou null.
function backupBookmarksFile() {
  try {
    let target = `${BOOKMARKS_FILE}.bak`;
    if (fs.existsSync(target)) target = `${BOOKMARKS_FILE}.bak-${Date.now()}`;
    fs.copyFileSync(BOOKMARKS_FILE, target, fs.constants.COPYFILE_EXCL);
    return target;
  } catch (err) {
    console.error(err);
    return null;
  }
}

function saveBookmarks() {
  fs.writeFileSync(BOOKMARKS_FILE, JSON.stringify(bookmarks, null, 2));
}

// Registra uma navegação no histórico. Recarregar a mesma página só atualiza
// a hora da entrada atual; navegação dentro da página (SPA) conta como nova.
function recordNavigation(tab, navUrl) {
  tab.url = navUrl;
  const now = Date.now();
  if (tab.historyEntry && tab.historyEntry.url === navUrl) {
    historyStore.touch(tab.historyEntry.id, now);
  } else {
    tab.historyEntry = { id: historyStore.add(navUrl, '', now), url: navUrl };
  }
}

function sendBookmarksUpdate() {
  if (bookmarksPanel.isOpen()) {
    bookmarksPanel.getView().webContents.send('bookmarks:update', bookmarks);
  }
}

function findBookmarkByUrl(url) {
  return bookmarks.find((b) => b.type === 'bookmark' && b.url === url);
}

function isBookmarked(url) {
  return !!findBookmarkByUrl(url);
}

function persistAndBroadcast() {
  saveBookmarks();
  sendBookmarksUpdate();
  sendTabsUpdate();
}

function addBookmark(tab, parentId = null) {
  if (!tab || findBookmarkByUrl(tab.url)) return;
  bookmarks.push({
    id: nextBookmarkId++,
    type: 'bookmark',
    url: tab.url,
    title: tab.title,
    parentId,
    createdAt: Date.now(),
  });
  persistAndBroadcast();
}

function removeBookmarkByUrl(url) {
  const existing = findBookmarkByUrl(url);
  if (!existing) return;
  removeItem(existing.id);
}

// Remove um item (favorito ou pasta). Ao remover uma pasta, remove também os
// favoritos que estão dentro dela.
function removeItem(id) {
  bookmarks = bookmarks.filter((b) => b.id !== id && b.parentId !== id);
  persistAndBroadcast();
}

function renameItem(id, title) {
  const item = bookmarks.find((b) => b.id === id);
  if (!item || !title?.trim()) return;
  item.title = title.trim();
  persistAndBroadcast();
}

// Só favoritos se movem, e só para a raiz ou para uma pasta (ver canMoveTo).
function moveItem(id, parentId) {
  if (!canMoveTo(bookmarks, id, parentId)) return;
  bookmarks.find((b) => b.id === id).parentId = parentId;
  persistAndBroadcast();
}

// Pastas ficam sempre na raiz.
function addFolder(title) {
  if (!title?.trim()) return;
  bookmarks.push({
    id: nextBookmarkId++,
    type: 'folder',
    title: title.trim(),
    parentId: null,
    createdAt: Date.now(),
  });
  persistAndBroadcast();
}

// View da aba atualmente presa à janela. Entra no índice 0 da pilha de views
// filhas, então painéis e menus (adicionados depois) ficam sempre por cima
// dela, sem precisar recolocá-los a cada troca de aba.
let attachedTabView = null;

function showTabView(view) {
  if (attachedTabView === view) return;
  if (attachedTabView) mainWindow.contentView.removeChildView(attachedTabView);
  mainWindow.contentView.addChildView(view, 0);
  attachedTabView = view;
}

function hideTabView(view) {
  if (attachedTabView !== view) return;
  mainWindow.contentView.removeChildView(view);
  attachedTabView = null;
}

function layoutActiveView() {
  const tab = getActiveTab();
  if (!tab) return;
  const bounds = mainWindow.getContentBounds();
  const top = UI_HEIGHT + overlayReserved;
  tab.view.setBounds({
    x: SIDEBAR_WIDTH,
    y: top,
    width: Math.max(bounds.width - SIDEBAR_WIDTH, 0),
    height: Math.max(bounds.height - top, 0),
  });
}

function switchTab(direction) {
  const idx = tabs.findIndex((t) => t.id === activeTabId);
  if (idx === -1 || tabs.length < 2) return;
  const next = (idx + direction + tabs.length) % tabs.length;
  activateTab(tabs[next].id);
}

function sendTabsUpdate() {
  const tab = getActiveTab();
  mainWindow.webContents.send('tabs:update', {
    tabs: tabs.map((t) => ({
      id: t.id,
      title: t.title,
      url: t.url,
      muted: t.muted,
      audible: t.view ? t.view.webContents.isCurrentlyAudible() : false,
      discarded: !t.view,
      bookmarked: isBookmarked(t.url),
    })),
    activeTabId,
    canGoBack: tab ? tab.view.webContents.canGoBack() : false,
    canGoForward: tab ? tab.view.webContents.canGoForward() : false,
  });
}

function createTab(url = 'https://duckduckgo.com') {
  const id = nextTabId++;
  const tab = { id, view: null, title: 'Nova aba', url, muted: false, hiddenAt: null };
  tabs.push(tab);
  loadTabView(tab);
  activateTab(id);
  return id;
}

function loadTabView(tab) {
  const view = new WebContentsView({
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
    },
  });
  tab.view = view;
  tab.findScrollFrom = null;
  if (tab.muted) view.webContents.setAudioMuted(true);

  view.webContents.on('page-title-updated', (_e, title) => {
    tab.title = title;
    // O título real costuma chegar depois do did-navigate, então atualiza a
    // entrada de histórico da navegação atual também.
    if (tab.historyEntry) historyStore.setTitle(tab.historyEntry.id, title);
    sendTabsUpdate();
  });
  view.webContents.on('did-navigate', (_e, navUrl) => {
    recordNavigation(tab, navUrl);
    sendTabsUpdate();
  });
  view.webContents.on('did-navigate-in-page', (_e, navUrl) => {
    recordNavigation(tab, navUrl);
    sendTabsUpdate();
  });
  view.webContents.on('found-in-page', (_e, result) => {
    if (tab.findScrollFrom && result.activeMatchOrdinal) {
      smoothFindScroll(view.webContents, tab.findScrollFrom);
      tab.findScrollFrom = null;
    }
    if (getActiveTab() !== tab) return;
    mainWindow.webContents.send('find:result', {
      active: result.activeMatchOrdinal,
      total: result.matches,
    });
  });
  view.webContents.on('before-input-event', (event, input) => {
    if (handleShortcut(input)) event.preventDefault();
  });
  view.webContents.on('audio-state-changed', () => {
    sendTabsUpdate();
  });
  // O Electron não traz menu de botão direito: só imagens têm um, por enquanto.
  view.webContents.on('context-menu', (_e, params) => {
    if (params.mediaType !== 'image' || !params.srcURL) return;
    Menu.buildFromTemplate([
      { label: 'Salvar imagem', click: () => view.webContents.downloadURL(params.srcURL) },
    ]).popup({ window: mainWindow });
  });

  view.webContents.loadURL(tab.url);
}

// Libera a memória de uma aba inativa; URL e título ficam no objeto da aba
// e activateTab recarrega a página quando ela voltar a ser usada.
function discardTab(tab) {
  if (!tab.view) return;
  hideTabView(tab.view);
  tab.view.webContents.close();
  tab.view = null;
}

function discardIdleTabs() {
  const cutoff = Date.now() - TAB_DISCARD_AFTER_MS;
  let changed = false;
  for (const tab of tabs) {
    if (!tab.view || tab.id === activeTabId || tab === printTab) continue;
    if (tab.hiddenAt == null || tab.hiddenAt > cutoff) continue;
    if (tab.view.webContents.isCurrentlyAudible()) continue;
    discardTab(tab);
    changed = true;
  }
  if (changed) sendTabsUpdate();
}

function trackDownloads(ses) {
  ses.on('will-download', (_e, item) => {
    const entry = {
      filename: item.getFilename(),
      path: item.getSavePath() || item.getFilename(),
      url: item.getURL(),
      state: 'progressing',
      startedAt: Date.now(),
      received: 0,
      total: item.getTotalBytes(),
      id: nextDownloadId++,
      paused: false,
    };
    downloadItems.set(entry.id, item);
    downloads.unshift(entry);
    let lastListAt = 0;
    sendDownloadsUpdate();
    sendDownloadsSummary();
    item.on('updated', (_e2, state) => {
      entry.received = item.getReceivedBytes();
      entry.total = item.getTotalBytes();
      // Uma queda de rede deixa o download "interrompido" sem ele terminar: o
      // botão da barra precisa mostrar a falha, não ficar como se baixasse.
      if (state === 'interrupted' && entry.state === 'progressing') {
        entry.state = 'interrupted';
        sendDownloadsUpdate();
        sendDownloadsSummary({ state: 'interrupted', filename: entry.filename });
        return;
      }
      if (state === 'progressing' && entry.state === 'interrupted') entry.state = 'progressing'; // retomou
      sendDownloadsSummary(null, { force: false });
      if (Date.now() - lastListAt >= 150) {
        lastListAt = Date.now();
        sendDownloadsUpdate();
      }
    });
    item.once('done', (_e2, state) => {
      const reported = entry.state === 'interrupted'; // a falha já foi avisada
      entry.state = state;
      entry.paused = false;
      downloadItems.delete(entry.id);
      entry.path = item.getSavePath() || entry.path;
      sendDownloadsUpdate();
      sendDownloadsSummary(reported ? null : { state, filename: entry.filename });
    });
  });
}

function goToLastTab() {
  if (previousTabId == null) return;
  const tab = tabs.find((t) => t.id === previousTabId);
  if (!tab) { previousTabId = null; return; }
  activateTab(tab.id);
}

function activateTab(id) {
  const tab = tabs.find((t) => t.id === id);
  if (!tab) return;
  if (activeTabId != null && activeTabId !== id) {
    previousTabId = activeTabId;
    const hidden = tabs.find((t) => t.id === activeTabId);
    if (hidden) hidden.hiddenAt = Date.now();
  }
  activeTabId = id;
  tab.hiddenAt = null;
  if (!tab.view) loadTabView(tab);
  closeBookmarkMenu(); // o dropdown pertence à aba anterior
  closeDownloadsPopup();
  closeAppMenu();
  showTabView(tab.view);
  layoutActiveView();
  // Trocar a view não move o foco de teclado sozinho — sem isso, os
  // atalhos só voltam a funcionar depois de um clique manual na aba.
  tab.view.webContents.focus();
  sendTabsUpdate();
}

function closeTab(id) {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx === -1) return;
  const [tab] = tabs.splice(idx, 1);
  // A janela de impressão imprime esta aba; sem ela, "Salvar" falharia em silêncio.
  if (tab === printTab) printWindow?.close();
  if (tab.view) {
    hideTabView(tab.view);
    tab.view.webContents.close();
  }

  if (activeTabId === id) {
    const next = tabs[idx] || tabs[idx - 1];
    if (next) {
      activateTab(next.id);
    } else {
      activeTabId = null;
      createTab(); // sempre mantém pelo menos uma aba aberta
    }
  }
  sendTabsUpdate();
}

function filterHistory(range) {
  const now = Date.now();
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const DAY = 24 * 60 * 60 * 1000;
  if (range === 'yesterday') return historyStore.list(startOfToday - DAY, startOfToday);
  const rangeStarts = {
    today: startOfToday,
    '7days': now - 7 * DAY,
    '30days': now - 30 * DAY,
    all: 0,
  };
  return historyStore.list(rangeStarts[range] ?? startOfToday);
}

// Atalhos de teclado (issue #6). Registrado tanto no webContents da janela
// principal quanto no de cada view, já que cada view tem seu
// próprio webContents e não recebe eventos de teclado da janela.
function handleShortcut(input) {
  if (input.type !== 'keyDown') return false;
  const key = input.key.toLowerCase();
  const ctrl = input.control;
  const shift = input.shift;
  const tab = getActiveTab();

  if (ctrl && key === 't') { createTab(); return true; }
  if (ctrl && key === 'w') { if (activeTabId != null) closeTab(activeTabId); return true; }
  if (ctrl && key === 'tab') { if (shift) switchTab(-1); else goToLastTab(); return true; }
  if (ctrl && key === 'l') {
    // Sem isso, a view da aba continua com o foco de teclado do SO
    // e a digitação não chega no input, mesmo após o focus() no DOM.
    mainWindow.webContents.focus();
    mainWindow.webContents.send('ui:focus-address');
    return true;
  }
  if ((ctrl && key === 'r') || key === 'f5') { if (tab) tab.view.webContents.reload(); return true; }
  if (ctrl && key === 'h') { openHistoryPanel(); return true; }
  if (ctrl && key === 'd') { openDownloadsPanel(); return true; }
  if (ctrl && key === 'b') { openBookmarksManager(); return true; }
  if (ctrl && key === 'f') { mainWindow.webContents.send('ui:toggle-findbar'); return true; }
  if (ctrl && key === 's') {
    if (tab) {
      const safeName = (tab.title || 'pagina').replace(/[\\/:*?"<>|]/g, '_');
      dialog
        .showSaveDialog(mainWindow, {
          defaultPath: path.join(app.getPath('downloads'), `${safeName}.html`),
          filters: [{ name: 'Página HTML', extensions: ['html'] }],
        })
        .then(({ canceled, filePath }) => {
          if (canceled || !filePath) return;
          return tab.view.webContents.savePage(filePath, 'HTMLComplete').then(() => {
            downloads.unshift({ id: nextDownloadId++, filename: path.basename(filePath), path: filePath, url: tab.url, state: 'completed', startedAt: Date.now() });
            sendDownloadsUpdate();
            openDownloadsPanel();
          });
        })
        .catch((err) => console.error('Ctrl+S savePage failed:', err));
    }
    return true;
  }
  if (ctrl && key === 'p') {
    if (tab) {
      // O diálogo nativo do SO depende do CUPS ter destinos cadastrados
      // (nem "Salvar como PDF" aparece sem isso). Sem impressora
      // configurada ele falha em vez de abrir, então caímos pra gerar o
      // PDF direto e deixar a pessoa escolher onde salvar.
      tab.view.webContents.print({}, (success, failureReason) => {
        if (success) return;
        console.error('Ctrl+P native print failed, falling back to PDF:', failureReason);
        openPrintDialog(tab);
      });
    }
    return true;
  }
  if (ctrl && key === 'm') {
    if (tab) {
      tab.muted = !tab.muted;
      tab.view.webContents.setAudioMuted(tab.muted);
      sendTabsUpdate();
    }
    return true;
  }
  return false;
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: themeManager.getWindowBackground(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
    },
  });

  mainWindow.loadFile('index.html');
  mainWindow.on('resize', layoutActiveView);
  mainWindow.on('resize', closeBookmarkMenu);
  mainWindow.on('resize', closeAppMenu);
  mainWindow.on('resize', closeDownloadsPopup);
  mainWindow.on('resize', () => {
    bookmarksPanel.layout();
    historyPanel.layout();
    memoryPanel.layout();
  });
  mainWindow.on('blur', () => Object.values(PANELS).forEach((p) => p.stopInteraction()));

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (handleShortcut(input)) event.preventDefault();
  });

  mainWindow.webContents.on('did-finish-load', () => {
    createTab();
  });
}

// --- Comunicação com a interface (renderer.js) ---

ipcMain.handle('tabs:new', () => createTab());
ipcMain.handle('tabs:close', (_e, id) => closeTab(id));
ipcMain.handle('tabs:activate', (_e, id) => activateTab(id));
ipcMain.handle('tabs:toggleMute', (_e, id) => {
  const tab = tabs.find((t) => t.id === id);
  if (!tab) return;
  tab.muted = !tab.muted;
  tab.view?.webContents.setAudioMuted(tab.muted);
  sendTabsUpdate();
});
ipcMain.handle('tabs:reorder', (_e, orderedIds) => {
  if (!Array.isArray(orderedIds)) return;
  const byId = new Map(tabs.map((t) => [t.id, t]));
  const reordered = orderedIds.map((id) => byId.get(id)).filter(Boolean);
  // Segurança: qualquer aba fora da lista (condição de corrida improvável)
  // vai pro fim, em vez de desaparecer.
  tabs.forEach((t) => { if (!orderedIds.includes(t.id)) reordered.push(t); });
  tabs = reordered;
  sendTabsUpdate();
});

ipcMain.handle('nav:go', (_e, urlOrQuery) => {
  const tab = getActiveTab();
  if (!tab) return;
  let target = urlOrQuery.trim();
  const looksLikeUrl = /^https?:\/\//i.test(target) || /^[\w-]+\.[a-z]{2,}/i.test(target);
  if (!looksLikeUrl) {
    target = 'https://duckduckgo.com/?q=' + encodeURIComponent(target);
  } else if (!/^https?:\/\//i.test(target)) {
    target = 'https://' + target;
  }
  tab.view.webContents.loadURL(target);
});

ipcMain.handle('nav:back', () => {
  const tab = getActiveTab();
  if (tab && tab.view.webContents.canGoBack()) tab.view.webContents.goBack();
});

ipcMain.handle('nav:forward', () => {
  const tab = getActiveTab();
  if (tab && tab.view.webContents.canGoForward()) tab.view.webContents.goForward();
});

ipcMain.handle('nav:reload', () => {
  const tab = getActiveTab();
  if (tab) tab.view.webContents.reload();
});

ipcMain.handle('history:get', (_e, range) => filterHistory(range));
ipcMain.handle('history:delete', (_e, id) => {
  historyStore.remove(id);
});
ipcMain.handle('history:clear', () => {
  historyStore.clear();
});
ipcMain.handle('downloads:get', () => downloads);
ipcMain.handle('downloads:getSummary', () => getDownloadsSummary());
ipcMain.handle('downloads:control', (_e, id, action) => {
  const item = downloadItems.get(id);
  const entry = downloads.find((d) => d.id === id);
  if (!item || !entry) return;
  if (action === 'cancel') {
    item.cancel(); // o evento 'done' atualiza a lista
    return;
  }
  if (action === 'pause') item.pause();
  else if (action === 'resume' && (item.isPaused() || item.canResume())) item.resume();
  entry.paused = item.isPaused();
  sendDownloadsUpdate();
});
ipcMain.handle('downloads:showInFolder', (_e, filePath) => shell.showItemInFolder(filePath));

ipcMain.handle('bookmarks:toggleCurrent', () => {
  const tab = getActiveTab();
  if (!tab) return;
  if (isBookmarked(tab.url)) removeBookmarkByUrl(tab.url);
  else addBookmark(tab);
});
ipcMain.handle('bookmarks:openManage', () => openBookmarksManager());
// Botão do painel na barra lateral: abre, ou fecha se já estiver aberto.
// Só aceita os nomes conhecidos (Object.hasOwn evita chaves como 'constructor').
ipcMain.handle('panels:toggle', (_e, name) => {
  if (!Object.hasOwn(PANELS, name)) return;
  if (PANELS[name].isOpen()) PANELS[name].close();
  else openPanelExclusive(name);
});
// Painéis que as configurações sabem abrir (as demais chaves de PANELS ficam de fora).
const SETTINGS_LINKS = ['history', 'downloads', 'memory'];
ipcMain.handle('settings:openPanel', (_e, name) => {
  if (SETTINGS_LINKS.includes(name)) openPanelExclusive(name, 'settings');
});
ipcMain.handle('theme:get', () => themeManager.getState());
ipcMain.handle('theme:setMode', (_e, mode) => {
  themeManager.setMode(mode); // recusa modos desconhecidos
  sendThemeState();
});
ipcMain.handle('panel:getOrigin', (_e, name) => (Object.hasOwn(PANELS, name) ? panelOrigins[name] ?? null : null));
ipcMain.handle('panel:back', (_e, name) => {
  const from = Object.hasOwn(PANELS, name) ? panelOrigins[name] : null;
  if (from && Object.hasOwn(PANELS, from)) openPanelExclusive(from);
});
ipcMain.handle('panel:close', (_e, name) => PANELS[name]?.close());
ipcMain.handle('panel:dragStart', (_e, name) => PANELS[name]?.startDrag());
ipcMain.handle('panel:resizeStart', (_e, name, edge) => PANELS[name]?.startResize(edge));
ipcMain.handle('panel:dragEnd', () => Object.values(PANELS).forEach((p) => p.stopInteraction()));
ipcMain.handle('bookmarks:openMenu', (_e, anchorRect) => openBookmarkMenu(anchorRect));
ipcMain.handle('bookmarks:closeMenu', () => closeBookmarkMenu());
ipcMain.handle('appMenu:open', (_e, anchorRect) => openAppMenu(anchorRect));
ipcMain.handle('appMenu:close', () => closeAppMenu());
ipcMain.handle('downloadsPopup:open', (_e, anchorRect) => openDownloadsPopup(anchorRect));
ipcMain.handle('downloadsPopup:resize', (_e, height) => placeDownloadsPopup(height));
ipcMain.handle('downloadsPopup:showAll', () => {
  closeDownloadsPopup();
  openDownloadsPanel();
});
ipcMain.handle('appMenu:openMemory', () => openMemoryPanel());

const MEMORY_CATEGORIES = [
  { key: 'tabs', label: 'Abas' },
  { key: 'interface', label: 'Interface e painéis' },
  { key: 'gpu', label: 'GPU' },
  { key: 'main', label: 'Processo principal' },
  { key: 'services', label: 'Serviços' },
];

// Pids que hospedam páginas internas do navegador (file://): interface, painéis, menus.
function internalPids() {
  const pids = new Set();
  for (const wc of webContents.getAllWebContents()) {
    if (wc.isDestroyed() || !wc.getURL().startsWith('file://')) continue;
    const pid = wc.getOSProcessId();
    if (pid) pids.add(pid);
  }
  return pids;
}

function classifyProcess(metric, tabPids, uiPids) {
  if (tabPids.has(metric.pid)) return 'tabs';
  if (uiPids.has(metric.pid)) return 'interface';
  if (metric.type === 'GPU') return 'gpu';
  if (metric.type === 'Browser') return 'main';
  return 'services';
}

// Memória por aba: cada aba carregada aponta pro seu processo de renderização
// (que pode ser compartilhado entre abas do mesmo site); abas descartadas não
// têm processo. Os demais processos do app são agrupados por categoria.
// percentCPUUsage é relativo a um núcleo; tudo é dividido pelos núcleos para as
// linhas somarem o total e nenhum valor passar de 100%.
ipcMain.handle('memory:get', () => {
  const metrics = app.getAppMetrics();
  const cpuCores = os.cpus().length || 1;
  const cpuOf = (m) => m.cpu.percentCPUUsage / cpuCores;
  const byPid = new Map(metrics.map((m) => [m.pid, m]));
  const pids = tabs.map((t) => (t.view ? t.view.webContents.getOSProcessId() || null : null));
  const tabsPerPid = new Map();
  pids.forEach((pid) => { if (pid) tabsPerPid.set(pid, (tabsPerPid.get(pid) || 0) + 1); });
  const uiPids = internalPids();
  const categoryKB = Object.fromEntries(MEMORY_CATEGORIES.map((c) => [c.key, 0]));
  for (const m of metrics) {
    categoryKB[classifyProcess(m, tabsPerPid, uiPids)] += m.memory.workingSetSize;
  }
  const cpuSum = metrics.reduce((sum, m) => sum + cpuOf(m), 0);
  return {
    categories: MEMORY_CATEGORIES.map((c) => ({ ...c, memoryKB: categoryKB[c.key] })),
    systemTotalKB: os.totalmem() / 1024,
    cpuTotalPercent: Math.min(100, cpuSum),
    cpuCores,
    tabs: tabs.map((t, i) => {
      const pid = pids[i];
      const m = pid ? byPid.get(pid) : null;
      return {
        id: t.id,
        title: t.title,
        url: t.url,
        active: t.id === activeTabId,
        discarded: !t.view,
        pid,
        memoryKB: m ? m.memory.workingSetSize : null,
        cpuPercent: m ? cpuOf(m) : null,
        sharedProcess: pid ? tabsPerPid.get(pid) > 1 : false,
      };
    }),
    totalKB: metrics.reduce((sum, m) => sum + m.memory.workingSetSize, 0),
  };
});
ipcMain.handle('bookmarks:get', () => bookmarks);
ipcMain.handle('bookmarks:remove', (_e, id) => removeItem(id));
ipcMain.handle('bookmarks:rename', (_e, id, title) => renameItem(id, title));
ipcMain.handle('bookmarks:move', (_e, id, parentId) => moveItem(id, parentId));
ipcMain.handle('bookmarks:addFolder', (_e, title) => addFolder(title));

ipcMain.handle('print:get-default-path', () => {
  const safeName = (printTab?.title || 'pagina').replace(/[\\/:*?"<>|]/g, '_');
  return path.join(app.getPath('downloads'), `${safeName}.pdf`);
});
ipcMain.handle('print:browse', async (_e, currentPath) => {
  const { canceled, filePath } = await dialog.showSaveDialog(printWindow, {
    defaultPath: currentPath,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  return canceled ? null : filePath;
});
ipcMain.handle('print:submit', async (_e, outputPath) => {
  const tab = printTab;
  if (!tab || !outputPath) return;
  try {
    const data = await tab.view.webContents.printToPDF({});
    fs.writeFileSync(outputPath, data);
    downloads.unshift({ id: nextDownloadId++, filename: path.basename(outputPath), path: outputPath, url: tab.url, state: 'completed', startedAt: Date.now() });
    sendDownloadsUpdate();
    printWindow?.close();
    openDownloadsPanel();
  } catch (err) {
    console.error('Ctrl+P printToPDF failed:', err);
  }
});
ipcMain.handle('print:cancel', () => printWindow?.close());

ipcMain.handle('ui:set-overlay-height', (_e, px) => {
  overlayReserved = typeof px === 'number' && px > 0 ? px : 0;
  layoutActiveView();
});

// Chromium's find-in-page scroll jumps and ignores CSS scroll-behavior, so we
// record the position before searching and animate from it once the jump lands.
// Runs in an isolated world so page scripts can't override scrollTo.
const FIND_SCROLL_WORLD = 1001;

function readScroll(webContents) {
  return webContents
    .executeJavaScriptInIsolatedWorld(FIND_SCROLL_WORLD, [{ code: '[scrollX, scrollY]' }])
    .catch(() => null);
}

function smoothFindScroll(webContents, [fromX, fromY]) {
  const code = `(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const toX = scrollX, toY = scrollY;
    if (toX === ${fromX} && toY === ${fromY}) return;
    scrollTo({ left: ${fromX}, top: ${fromY}, behavior: 'instant' });
    scrollTo({ left: toX, top: toY, behavior: 'smooth' });
  })()`;
  webContents.executeJavaScriptInIsolatedWorld(FIND_SCROLL_WORLD, [{ code }]).catch(() => {});
}

async function findWithSmoothScroll(tab, text, options) {
  tab.findScrollFrom = await readScroll(tab.view.webContents);
  // A aba pode ter sido fechada ou descartada enquanto a posição era lida.
  if (!tab.view || tab.view.webContents.isDestroyed()) return;
  tab.view.webContents.findInPage(text, options);
}

ipcMain.handle('find:start', (_e, text) => {
  const tab = getActiveTab();
  if (!tab) return;
  if (text) return findWithSmoothScroll(tab, text);
  tab.view.webContents.stopFindInPage('clearSelection');
});
ipcMain.handle('find:next', (_e, text) => {
  const tab = getActiveTab();
  if (tab && text) return findWithSmoothScroll(tab, text, { forward: true, findNext: true });
});
ipcMain.handle('find:prev', (_e, text) => {
  const tab = getActiveTab();
  if (tab && text) return findWithSmoothScroll(tab, text, { forward: false, findNext: true });
});
ipcMain.handle('find:stop', () => {
  const tab = getActiveTab();
  if (tab) tab.view.webContents.stopFindInPage('clearSelection');
});

app.whenReady().then(() => {
  // Sem isso, o menu padrão do Electron reserva Ctrl+R para recarregar a
  // janela principal (index.html) e colidiria com o Ctrl+R de recarregar a aba.
  Menu.setApplicationMenu(null);
  settings = createSettingsStore(SETTINGS_FILE);
  themeManager = createThemeManager({
    settings,
    nativeTheme,
    getAllWebContents: () => webContents.getAllWebContents(),
    appDir: __dirname,
  });
  // Toda página da interface (janela, painéis, menus, downloads, impressão) é
  // tematizada assim que o DOM existe; o gerenciador ignora as abas.
  app.on('web-contents-created', (_e, wc) => {
    wc.on('dom-ready', () => themeManager.applyTo(wc));
  });
  nativeTheme.on('updated', () => {
    themeManager.applyAll();
    sendThemeState();
  });
  loadBookmarks();
  historyStore = openHistoryStore(HISTORY_DB_FILE);
  try {
    historyStore.importLegacyJson(LEGACY_HISTORY_FILE);
  } catch (err) {
    // Arquivo antigo corrompido não deve impedir o app de abrir; ele fica intacto para análise.
    console.error('History import failed:', err);
  }
  pruneHistory();
  historyPruneTimer = setInterval(pruneHistory, HISTORY_PRUNE_INTERVAL_MS);
  trackDownloads(session.defaultSession);
  createMainWindow();
  tabDiscardTimer = setInterval(discardIdleTabs, TAB_DISCARD_CHECK_MS);
});

function pruneHistory() {
  historyStore.prune(Date.now() - HISTORY_RETENTION_MS);
}

app.on('will-quit', () => {
  clearInterval(historyPruneTimer);
  clearInterval(tabDiscardTimer);
  historyStore?.close();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
