const tabbar = document.getElementById('tabbar');
const newTabBtn = document.getElementById('new-tab-btn');
const address = document.getElementById('address');
const btnBack = document.getElementById('btn-back');
const btnForward = document.getElementById('btn-forward');
const btnReload = document.getElementById('btn-reload');
const btnBookmark = document.getElementById('btn-bookmark');
const btnMenu = document.getElementById('btn-menu');

let currentState = { tabs: [], activeTabId: null, canGoBack: false, canGoForward: false };

// Reordenar abas (issue #7) via mouse events em vez do drag-and-drop HTML5
// nativo: o `-webkit-app-region: drag` da janela conflita com o DnD nativo
// no Linux/Wayland (o SO "rouba" o gesto e o dragend nunca dispara,
// travando as abas). Mouse events dão controle total, sem esse problema.
let dragTab = null; // { id, el, startX, startBaseLeft, moved }
let suppressNextClick = false;

// A aba arrastada segue o cursor via transform (não tira layout flow), e o
// DOM é reordenado ao vivo assim que o cursor cruza a metade de um vizinho
// — clássico algoritmo de swap por ponto médio. Sempre que reordenamos, a
// posição "de repouso" (sem transform) muda, então recompensamos o
// transform pra aba não pular visualmente na tela.
function onDragMove(e) {
  if (!dragTab) return;
  if (!dragTab.moved) {
    if (Math.abs(e.clientX - dragTab.startX) < 5) return;
    dragTab.moved = true;
    dragTab.startBaseLeft = dragTab.el.getBoundingClientRect().left;
    dragTab.el.classList.add('dragging');
  }

  const siblings = Array.from(tabbar.querySelectorAll('.tab')).filter((el) => el !== dragTab.el);
  let afterElement = null;
  for (const sib of siblings) {
    const box = sib.getBoundingClientRect();
    if (e.clientX < box.left + box.width / 2) { afterElement = sib; break; }
  }
  const wantsNode = afterElement || newTabBtn;
  if (dragTab.el.nextSibling !== wantsNode) {
    tabbar.insertBefore(dragTab.el, wantsNode);
  }

  dragTab.el.style.transform = 'none';
  const baseLeft = dragTab.el.getBoundingClientRect().left;
  const dx = e.clientX - dragTab.startX;
  dragTab.el.style.transform = `translateX(${dragTab.startBaseLeft + dx - baseLeft}px)`;
}

function onDragEnd() {
  document.removeEventListener('mousemove', onDragMove);
  document.removeEventListener('mouseup', onDragEnd);
  if (dragTab?.moved) {
    suppressNextClick = true;
    dragTab.el.style.transform = '';
    dragTab.el.classList.remove('dragging');
    const ids = Array.from(tabbar.querySelectorAll('.tab')).map((el) => Number(el.dataset.id));
    window.browserAPI.reorderTabs(ids);
  }
  dragTab = null;
}

// Ícone do botão de fechar aba: markup fixo do app, não vem da página.
const closeIcon = document.createElement('template');
closeIcon.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

function render() {
  // Remove abas antigas (mantém o botão de nova aba)
  tabbar.querySelectorAll('.tab').forEach((el) => el.remove());

  currentState.tabs.forEach((tab) => {
    const el = document.createElement('div');
    el.className = 'tab' + (tab.id === currentState.activeTabId ? ' active' : '');
    el.dataset.id = tab.id;
    const soundIcon = tab.muted ? '🔇' : tab.audible ? '🔊' : '';
    // textContent e não innerHTML: o título vem da página web, que controla o texto.
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = tab.title || 'Nova aba';
    el.append(title);
    if (soundIcon) {
      const mute = document.createElement('span');
      mute.className = 'mute-icon';
      mute.title = tab.muted ? 'Ativar som' : 'Mutar aba';
      mute.textContent = soundIcon;
      el.append(mute);
    }
    const close = document.createElement('span');
    close.className = 'close';
    close.dataset.id = tab.id;
    close.append(closeIcon.content.cloneNode(true));
    close.title = 'Fechar aba';
    el.append(close);
    el.addEventListener('click', (e) => {
      if (suppressNextClick) { suppressNextClick = false; return; }
      if (e.target.classList.contains('close')) {
        window.browserAPI.closeTab(tab.id);
      } else if (e.target.classList.contains('mute-icon')) {
        window.browserAPI.toggleMute(tab.id);
      } else {
        window.browserAPI.activateTab(tab.id);
      }
    });
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.closest('.close') || e.target.closest('.mute-icon')) return;
      dragTab = { id: tab.id, startX: e.clientX, moved: false, el };
      document.addEventListener('mousemove', onDragMove);
      document.addEventListener('mouseup', onDragEnd);
    });
    tabbar.insertBefore(el, newTabBtn);
  });

  const active = currentState.tabs.find((t) => t.id === currentState.activeTabId);
  if (active && document.activeElement !== address) {
    address.value = active.url || '';
  }

  btnBack.disabled = !currentState.canGoBack;
  btnForward.disabled = !currentState.canGoForward;

  const bookmarked = !!active?.bookmarked;
  btnBookmark.setAttribute('aria-pressed', String(bookmarked));
}

window.browserAPI.onTabsUpdate((state) => {
  currentState = state;
  render();
});

newTabBtn.addEventListener('click', () => window.browserAPI.newTab());
btnBack.addEventListener('click', () => window.browserAPI.back());
btnForward.addEventListener('click', () => window.browserAPI.forward());
btnReload.addEventListener('click', () => window.browserAPI.reload());
// Primeiro clique adiciona a página aos favoritos; com ela já favoritada, o
// clique abre o dropdown (ver openBookmarkMenu em main.js), empilhado por
// cima da página ativa como BrowserView de overlay.
btnBookmark.addEventListener('click', () => {
  const active = currentState.tabs.find((t) => t.id === currentState.activeTabId);
  if (!active?.bookmarked) {
    window.browserAPI.toggleBookmark();
    return;
  }
  const rect = btnBookmark.getBoundingClientRect();
  window.browserAPI.openBookmarkMenu({
    left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
  });
});
btnMenu.addEventListener('click', () => {
  const rect = btnMenu.getBoundingClientRect();
  window.browserAPI.openAppMenu({
    left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
  });
});
window.browserAPI.onAppMenuState((open) => {
  btnMenu.setAttribute('aria-expanded', String(open));
});
// Rede de segurança: se o arraste do gerenciador de favoritos (ver
// bookmarks-renderer.js) terminar com o cursor sobre a toolbar em vez de
// sobre o próprio painel, esse mouseup nunca chegaria à view dele.
document.addEventListener('mouseup', () => window.browserAPI.endPanelDrag());

address.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    window.browserAPI.go(address.value);
    address.blur();
  }
});

// --- Atalhos de teclado (issue #6): busca e histórico ---
// Altura precisa bater com o CSS de #findbar em index.html — é o valor
// usado pra empurrar o BrowserView pra baixo e revelar o painel.
const FINDBAR_HEIGHT = 40;

const findbar = document.getElementById('findbar');
const findInput = document.getElementById('find-input');
const findNextBtn = document.getElementById('find-next');
const findPrevBtn = document.getElementById('find-prev');
const findCloseBtn = document.getElementById('find-close');
const findCount = document.getElementById('find-count');

function setFindCount(text, total) {
  findCount.textContent = text;
  findCount.classList.toggle('no-match', text !== '' && !total);
  findPrevBtn.disabled = !total;
  findNextBtn.disabled = !total;
}

window.browserAPI.onFindResult(({ active, total }) => {
  if (!findInput.value) return;
  setFindCount(`${total ? active : 0}/${total}`, total);
});

function hideOverlays() {
  setFindCount('', 0);
  findbar.classList.add('hidden');
  window.browserAPI.setOverlayHeight(0);
  window.browserAPI.findStop();
}

window.browserAPI.onFocusAddress(() => {
  address.focus();
  address.select();
});

window.browserAPI.onToggleFindbar(() => {
  const wasHidden = findbar.classList.contains('hidden');
  hideOverlays();
  if (wasHidden) {
    findbar.classList.remove('hidden');
    window.browserAPI.setOverlayHeight(FINDBAR_HEIGHT);
    findInput.focus();
  }
});

findInput.addEventListener('input', () => {
  if (!findInput.value) setFindCount('', 0);
  window.browserAPI.findStart(findInput.value);
});
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    if (e.shiftKey) window.browserAPI.findPrev(findInput.value);
    else window.browserAPI.findNext(findInput.value);
  }
  if (e.key === 'Escape') hideOverlays();
});
findNextBtn.addEventListener('click', () => window.browserAPI.findNext(findInput.value));
findPrevBtn.addEventListener('click', () => window.browserAPI.findPrev(findInput.value));
findCloseBtn.addEventListener('click', hideOverlays);

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hideOverlays();
});

// --- Barra lateral: atalhos dos painéis ---
const rail = document.getElementById('rail');
const railButtons = Array.from(rail.querySelectorAll('.rail-btn'));

// Cada botão alterna o painel dele (abre, ou fecha se já estiver aberto) e
// mostra se ele está aberto.
const panelButtons = railButtons.filter((btn) => btn.dataset.panel);
panelButtons.forEach((btn) => {
  btn.addEventListener('click', () => window.browserAPI.togglePanel(btn.dataset.panel));
});
const downloadsBtn = document.getElementById('btn-downloads');
window.browserAPI.onPanelsState((state) => {
  panelButtons.forEach((btn) => btn.setAttribute('aria-pressed', String(!!state[btn.dataset.panel])));
  downloadsBtn.setAttribute('aria-pressed', String(!!state.downloads));
});
downloadsBtn.addEventListener('click', () => {
  const { top, bottom, right } = downloadsBtn.getBoundingClientRect();
  window.browserAPI.openDownloadsPopup({ top, bottom, right });
});

// Botão de downloads na barra de navegação: anel de progresso enquanto algo
// baixa, um check (ou erro) por instantes ao terminar, depois volta ao normal.
// O nome acessível e a dica dizem o estado em texto; só o fim de um download é
// anunciado por leitor de tela, nunca cada avanço do progresso.
const dlRing = downloadsBtn.querySelector('.dl-ring');
const dlIcons = Array.from(downloadsBtn.querySelectorAll('.icon'));
const dlLive = document.getElementById('downloads-live');
const DL_RESULT_MS = 2200;
let dlActive = 0;
let dlResult = null; // 'done' | 'failed' enquanto o resultado está à vista
let dlResultTimer = null;
function renderDownloadsButton(summary) {
  const percent = summary.total > 0 ? Math.min(100, Math.round((summary.received / summary.total) * 100)) : null;
  const state = dlActive > 0 ? 'active' : (dlResult ?? 'idle');
  downloadsBtn.dataset.state = state;
  const iconName = state === 'done' ? 'check' : state === 'failed' ? 'error' : 'arrow';
  dlIcons.forEach((icon) => icon.toggleAttribute('hidden', icon.dataset.icon !== iconName));
  dlRing.classList.toggle('indeterminate', state === 'active' && percent === null);
  if (percent !== null) dlRing.style.setProperty('--dl-value', String(percent));
  else dlRing.style.removeProperty('--dl-value'); // o arco do indeterminado vem do CSS
  let text = 'Downloads';
  if (state === 'active') {
    const what = dlActive === 1 ? '1 arquivo' : `${dlActive} arquivos`;
    text = `Downloads: baixando ${what}${percent !== null ? `, ${percent}%` : ''}`;
  } else if (state === 'done') text = 'Downloads: concluído';
  else if (state === 'failed') text = 'Downloads: falhou';
  downloadsBtn.setAttribute('aria-label', text);
  downloadsBtn.title = `${text} (Ctrl+D)`;
}
let lastDlSummary = { active: 0, received: 0, total: 0 };
function onDownloadsSummary(summary) {
  lastDlSummary = summary;
  dlActive = summary.active;
  if (summary.done) {
    const { state, filename } = summary.done;
    if (state === 'completed' || state === 'interrupted') {
      dlResult = state === 'completed' ? 'done' : 'failed';
      clearTimeout(dlResultTimer);
      dlResultTimer = setTimeout(() => { dlResult = null; renderDownloadsButton(lastDlSummary); }, DL_RESULT_MS);
      dlLive.textContent = state === 'completed' ? `Download concluído: ${filename}` : `Falha no download: ${filename}`;
    }
  }
  if (dlActive > 0) { dlResult = null; clearTimeout(dlResultTimer); }
  renderDownloadsButton(summary);
}
window.browserAPI.onDownloadsSummary(onDownloadsSummary);
window.browserAPI.getDownloadsSummary().then(onDownloadsSummary);

// Botão do tema, no pé da barra: alterna entre claro e escuro. O ícone mostra o
// tema em uso (sol = claro, lua = escuro) e o clique fixa o outro. Enquanto nada
// foi escolhido o navegador segue o tema do sistema, e o ícone mostra qual é. O
// nome acessível e a dica dizem o mesmo em texto, e uma região viva anuncia a
// mudança.
const themeToggle = document.getElementById('theme-toggle');
const themeLive = document.getElementById('theme-live');
let appliedTheme = 'dark';
let themeAnnounce = false; // só anuncia mudanças feitas por clique, não a carga inicial
function renderThemeToggle(state) {
  appliedTheme = state.theme;
  themeToggle.querySelectorAll('.icon').forEach((icon) => icon.toggleAttribute('hidden', icon.dataset.mode !== state.theme));
  const name = state.theme === 'light' ? 'claro' : 'escuro';
  const other = state.theme === 'light' ? 'escuro' : 'claro';
  const label = `Tema ${name}${state.mode === 'system' ? ' (seguindo o sistema)' : ''}`;
  themeToggle.setAttribute('aria-label', `${label}. Mudar para ${other}`);
  themeToggle.title = `${label} — clique para mudar para ${other}`;
  if (themeAnnounce) themeLive.textContent = label;
}
themeToggle.addEventListener('click', () => {
  themeAnnounce = true;
  // Se o processo principal recusar a escolha, volta a mostrar a que vale.
  window.browserAPI.setThemeMode(appliedTheme === 'dark' ? 'light' : 'dark')
    .catch(() => window.browserAPI.getTheme().then(renderThemeToggle));
});
window.browserAPI.onThemeUpdate(renderThemeToggle);
window.browserAPI.getTheme().then(renderThemeToggle);

// Uma parada de Tab só para a barra, com setas entre os botões. O atributo
// `focusgroup` faz isso nativamente, mas só a partir do Chromium 150 e o
// Electron 31 empacota o 126, então a navegação é feita aqui.
railButtons.forEach((btn, i) => { btn.tabIndex = i === 0 ? 0 : -1; });
rail.addEventListener('focusin', (e) => {
  if (!railButtons.includes(e.target)) return;
  railButtons.forEach((btn) => { btn.tabIndex = btn === e.target ? 0 : -1; });
});
rail.addEventListener('keydown', (e) => {
  const current = railButtons.indexOf(document.activeElement);
  if (current === -1) return;
  const last = railButtons.length - 1;
  const target = { ArrowDown: current === last ? 0 : current + 1, ArrowUp: current === 0 ? last : current - 1, Home: 0, End: last }[e.key];
  if (target === undefined) return;
  e.preventDefault();
  railButtons[target].focus();
});
