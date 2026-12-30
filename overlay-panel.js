const { WebContentsView, screen } = require('electron');

const MIN_WIDTH = 320;
const MIN_HEIGHT = 200;
const RESIZE_EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

// Mantém value entre lo e hi. Se hi ficar menor que lo, prevalece lo.
function clamp(value, lo, hi) {
  return Math.min(Math.max(value, lo), Math.max(lo, hi));
}

// Painel flutuante preso à janela principal: uma WebContentsView de overlay
// empilhada sobre a página ativa. A WebContentsView não é uma janela do SO, então
// arrastar e redimensionar são feitos aqui: o processo principal consulta a
// posição do cursor na tela periodicamente, o que funciona mesmo quando o
// cursor sai da área da própria view.
//
// getLeftInset: largura da barra lateral à esquerda, que o painel não cobre.
// onOpenChange(aberto): avisa a janela principal pra marcar o botão do painel.
function createOverlayPanel({ getWindow, getUiHeight, getLeftInset = () => 0, onOpenChange, preload, page, defaultSize, onKeyDown }) {
  let view = null;
  let open = false;
  let moved = false; // já foi arrastado ou redimensionado? então não recentraliza mais
  let drag = null;   // { cursor, bounds, interval }
  let resize = null; // { edge, cursor, bounds, interval }

  function ensureView() {
    if (view) return view;
    view = new WebContentsView({
      webPreferences: {
        preload,
        contextIsolation: true,
        sandbox: true,
      },
    });
    view.webContents.loadFile(page);
    view.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      if (input.control && input.key.toLowerCase() === 'w') {
        event.preventDefault();
        close();
      } else if (onKeyDown) {
        onKeyDown(event, input, view);
      }
    });
    return view;
  }

  // Reaplica html.panel-entering pra animação de entrada (panel-frame.css) rodar
  // de novo numa página já carregada. Uma página ainda carregando anima sozinha
  // (panel-frame.js), então é pulada aqui.
  function replayEntrance(v) {
    if (v.webContents.isLoading()) return;
    v.webContents.executeJavaScript(
      `(() => { const c = document.documentElement.classList;
        c.remove('panel-entering'); void document.documentElement.offsetWidth; c.add('panel-entering'); })()`,
    ).catch(() => {});
  }

  function layout() {
    const win = getWindow();
    if (!open || !win) return;
    const uiHeight = getUiHeight();
    const inset = getLeftInset();
    const content = win.getContentBounds();
    if (!moved) {
      const { width, height } = defaultSize(content, uiHeight);
      // Centraliza na área à direita da barra lateral, não na janela toda.
      const x = inset + Math.max(0, Math.round((content.width - inset - width) / 2));
      const y = uiHeight + Math.max(0, Math.round((content.height - uiHeight - height) / 2));
      view.setBounds({ x, y, width, height });
      return;
    }
    // Já foi movido pelo usuário: só reencaixa se uma redução de janela
    // deixou o painel total ou parcialmente pra fora.
    const current = view.getBounds();
    const x = clamp(current.x, inset, content.width - current.width);
    const y = clamp(current.y, uiHeight, content.height - current.height);
    if (x !== current.x || y !== current.y) view.setBounds({ ...current, x, y });
  }

  function openPanel() {
    const win = getWindow();
    if (!win) return;
    const v = ensureView();
    if (!open) {
      win.contentView.addChildView(v);
      open = true;
      layout();
      replayEntrance(v);
      onOpenChange?.(true);
      // Removing a view doesn't make its document hidden, so panels
      // that poll learn about open/close from this event instead.
      v.webContents.send('panel:visibility', true);
    }
    v.webContents.focus();
  }

  function close() {
    const win = getWindow();
    if (!open || !win) return;
    stopInteraction();
    open = false;
    win.contentView.removeChildView(view);
    view.webContents.send('panel:visibility', false);
    onOpenChange?.(false);
  }

  function startDrag() {
    if (!open || drag || resize) return;
    moved = true;
    drag = {
      cursor: screen.getCursorScreenPoint(),
      bounds: view.getBounds(),
      interval: setInterval(tickDrag, 16),
    };
  }

  function tickDrag() {
    const win = getWindow();
    if (!drag || !win) return;
    const now = screen.getCursorScreenPoint();
    const dx = now.x - drag.cursor.x;
    const dy = now.y - drag.cursor.y;
    const { width, height } = drag.bounds;
    const content = win.getContentBounds();
    const uiHeight = getUiHeight();
    const x = clamp(drag.bounds.x + dx, getLeftInset(), content.width - width);
    const y = clamp(drag.bounds.y + dy, uiHeight, content.height - height);
    view.setBounds({ x: Math.round(x), y: Math.round(y), width, height });
  }

  // Cada borda mexe só nos lados que ela toca (ex.: 'nw' move topo e
  // esquerda), respeitando tamanho mínimo e os limites da janela principal.
  function startResize(edge) {
    if (!open || drag || resize || !RESIZE_EDGES.includes(edge)) return;
    moved = true;
    resize = {
      edge,
      cursor: screen.getCursorScreenPoint(),
      bounds: view.getBounds(),
      interval: setInterval(tickResize, 16),
    };
  }

  function tickResize() {
    const win = getWindow();
    if (!resize || !win) return;
    const { edge, cursor, bounds } = resize;
    const now = screen.getCursorScreenPoint();
    const dx = now.x - cursor.x;
    const dy = now.y - cursor.y;
    const content = win.getContentBounds();
    const uiHeight = getUiHeight();
    const inset = getLeftInset();
    let left = bounds.x;
    let top = bounds.y;
    let right = bounds.x + bounds.width;
    let bottom = bounds.y + bounds.height;
    if (edge.includes('w')) left = clamp(bounds.x + dx, inset, right - MIN_WIDTH);
    if (edge.includes('e')) right = clamp(right + dx, left + MIN_WIDTH, content.width);
    if (edge.includes('n')) top = clamp(bounds.y + dy, uiHeight, bottom - MIN_HEIGHT);
    if (edge.includes('s')) bottom = clamp(bottom + dy, top + MIN_HEIGHT, content.height);
    view.setBounds({
      x: Math.round(left),
      y: Math.round(top),
      width: Math.round(right - left),
      height: Math.round(bottom - top),
    });
  }

  // Para arraste e redimensionamento em andamento. Chamado também no mouseup
  // da toolbar, caso o botão seja solto fora do painel.
  function stopInteraction() {
    if (drag) {
      clearInterval(drag.interval);
      drag = null;
    }
    if (resize) {
      clearInterval(resize.interval);
      resize = null;
    }
  }

  return {
    open: openPanel,
    close,
    isOpen: () => open,
    getView: () => view,
    layout,
    startDrag,
    startResize,
    stopInteraction,
  };
}

module.exports = { createOverlayPanel };
