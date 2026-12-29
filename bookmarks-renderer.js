// Painel de favoritos: lista de pastas à esquerda e, à direita, os favoritos da
// pasta escolhida ("Todos" mostra tudo). O modelo é plano (ver bookmarks-model.js):
// uma pasta só guarda favoritos e fica na raiz.

// Escapa texto vindo do usuário ou de páginas antes de entrar em innerHTML.
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// Ícones fixos do app (nunca vêm de páginas), no mesmo traço dos outros painéis.
const icon = (paths) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const ICONS = {
  down: icon('<path d="M6 9l6 6 6-6"/>'),
  folder: icon('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  trash: icon('<path d="M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13"/>'),
  pencil: icon('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
};

const folderList = document.getElementById('folder-list');
const newFolderSlot = document.getElementById('new-folder-slot');
const newFolderBtn = document.getElementById('new-folder-btn');
const searchInput = document.getElementById('search');
const list = document.getElementById('list');
const empty = document.getElementById('empty');
const confirmDeleteDialog = document.getElementById('confirm-delete-dialog');
const confirmDeleteMessage = confirmDeleteDialog.querySelector('.confirm-delete-message');
const bulkBar = document.getElementById('bulk-bar');
const bulkCount = bulkBar.querySelector('.bulk-count');
const bulkMoveSlot = document.getElementById('bulk-move-slot');
const bulkCancelBtn = bulkBar.querySelector('.bulk-cancel');

let items = [];
let selectedFolderId = null; // null = "Todos"
let query = '';
// Seleção em massa: ids de favoritos marcados para mover de uma vez.
const selectedIds = new Set();

const bookmarksOf = () => items.filter((b) => b.type === 'bookmark');
const foldersOf = () => items.filter((b) => b.type === 'folder');

// Primeira letra do título (ou do endereço) para o ícone do favorito.
function tileLetter(entry) {
  let text = entry.title || '';
  if (!text.trim()) {
    try { text = new URL(entry.url).hostname.replace(/^www\./, ''); } catch { text = entry.url || ''; }
  }
  const first = Array.from(text.trim())[0];
  return first ? first.toLocaleUpperCase('pt-BR') : '?';
}

// Endereço sem o protocolo e a barra final, como no desenho aprovado.
const shortUrl = (url) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

function folderLabel(parentId) {
  return foldersOf().find((f) => f.id === parentId)?.title ?? 'Sem pasta';
}

// Mover um favorito arrastando pra uma pasta via mouse events em vez do
// drag-and-drop HTML5 nativo: no Linux/Wayland o DnD nativo do Chromium trava a
// janela (dragend/drop não disparam de forma confiável), mesmo problema
// documentado em renderer.js pra reordenar abas.
let dragBookmark = null; // { id, el, hoverItem, moved }
let suppressNextClick = false;

function onBookmarkDragMove(e) {
  if (!dragBookmark) return;
  if (!dragBookmark.moved) {
    if (Math.abs(e.clientX - dragBookmark.startX) < 5 && Math.abs(e.clientY - dragBookmark.startY) < 5) return;
    dragBookmark.moved = true;
    dragBookmark.el.classList.add('dragging');
  }
  const target = document.elementFromPoint(e.clientX, e.clientY);
  const folderItem = target ? target.closest('[data-drop-folder-id]') : null;
  if (dragBookmark.hoverItem && dragBookmark.hoverItem !== folderItem) dragBookmark.hoverItem.classList.remove('drag-over');
  if (folderItem) folderItem.classList.add('drag-over');
  dragBookmark.hoverItem = folderItem;
}

function onBookmarkDragEnd() {
  document.removeEventListener('mousemove', onBookmarkDragMove);
  document.removeEventListener('mouseup', onBookmarkDragEnd);
  if (dragBookmark?.moved) {
    // O clique que acompanha o fim do arraste não deve abrir o favorito. A
    // marca é limpa logo depois, porque se o mouse foi solto em outro elemento
    // o clique nunca chega no botão e ela ficaria engolindo o clique seguinte.
    suppressNextClick = true;
    setTimeout(() => { suppressNextClick = false; }, 0);
    dragBookmark.el.classList.remove('dragging');
    if (dragBookmark.hoverItem) {
      dragBookmark.hoverItem.classList.remove('drag-over');
      window.bookmarksAPI.move(dragBookmark.id, Number(dragBookmark.hoverItem.dataset.dropFolderId)).then(load);
    }
  }
  dragBookmark = null;
}

// Posiciona o painel do dropdown como position:fixed calculado à mão, em vez de
// CSS anchor positioning: o Chromium do Electron 31 está na borda do suporte, e
// a própria spec do Popover cita o modo manual como alternativa válida.
function positionFolderPanel(trigger, panel) {
  const rect = trigger.getBoundingClientRect();
  const panelRect = panel.getBoundingClientRect();
  const spaceBelow = window.innerHeight - rect.bottom;
  const top = spaceBelow >= panelRect.height || spaceBelow >= rect.top
    ? rect.bottom + 4
    : rect.top - panelRect.height - 4;
  panel.style.top = `${Math.max(4, top)}px`;
  panel.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - panelRect.width - 8))}px`;
}

// Dropdown "mover pra pasta" com a Popover API (desde o Chrome 116) em vez de um
// <select> nativo. Compartilhado entre o seletor de cada linha e o da barra de
// seleção em massa: só muda o rótulo do botão e o que roda ao escolher.
function renderFolderPicker(panelId, triggerLabel, onSelect, { compact = false } = {}) {
  const wrapper = document.createElement('div');
  wrapper.className = 'folder-picker';
  wrapper.innerHTML = `
    <button type="button" class="folder-picker-trigger act${compact ? ' compact' : ''}" popovertarget="${panelId}" popovertargetaction="toggle" title="Mover para pasta" aria-label="Mover para pasta (agora: ${escapeHtml(triggerLabel)})">
      ${compact ? ICONS.folder : `<span class="current">${escapeHtml(triggerLabel)}</span>${ICONS.down}`}
    </button>
    <div id="${panelId}" class="folder-picker-panel" popover="auto"></div>
  `;
  const trigger = wrapper.querySelector('.folder-picker-trigger');
  const panel = wrapper.querySelector('.folder-picker-panel');
  const options = [{ id: '', title: 'Sem pasta' }, ...foldersOf()];
  panel.innerHTML = options
    .map((f) => `<button type="button" class="folder-option" data-value="${f.id}">${escapeHtml(f.title)}</button>`)
    .join('');
  panel.addEventListener('toggle', (e) => {
    if (e.newState === 'open') positionFolderPanel(trigger, panel);
  });
  panel.querySelectorAll('.folder-option').forEach((opt) => {
    opt.addEventListener('click', () => {
      const value = opt.dataset.value;
      panel.hidePopover();
      onSelect(value ? Number(value) : null);
    });
  });
  return wrapper;
}

async function bulkMoveSelected(targetId) {
  const ids = Array.from(selectedIds);
  await Promise.all(ids.map((id) => window.bookmarksAPI.move(id, targetId)));
  selectedIds.clear();
  load();
}

function updateBulkBar() {
  const count = selectedIds.size;
  document.body.classList.toggle('has-bulk-bar', count > 0);
  bulkBar.classList.toggle('visible', count > 0);
  bulkMoveSlot.innerHTML = '';
  if (count === 0) return;
  bulkCount.textContent = count === 1 ? '1 item selecionado' : `${count} itens selecionados`;
  bulkMoveSlot.appendChild(renderFolderPicker('bulk-move-panel', 'Mover para', bulkMoveSelected));
}

function toggleSelected(id, checked) {
  if (checked) selectedIds.add(id);
  else selectedIds.delete(id);
  updateBulkBar();
}

bulkCancelBtn.addEventListener('click', () => {
  selectedIds.clear();
  render(items);
});

// Substitui um elemento por um <input> inline pra edição (Electron não
// implementa window.prompt() no Linux: ele retorna null sem abrir diálogo, então
// toda edição de texto aqui precisa ser feita na página).
function editInline(anchorEl, initialValue, onSubmit) {
  const input = document.createElement('input');
  input.type = 'text';
  input.value = initialValue;
  input.className = 'inline-edit';
  input.setAttribute('aria-label', 'Novo nome');
  anchorEl.replaceWith(input);
  input.focus();
  input.select();

  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    if (commit && value) onSubmit(value);
    else load();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
}

// Formulário de "nova pasta" no lugar do botão, na coluna das pastas.
function showNewFolderForm() {
  if (document.querySelector('.new-folder-form')) {
    document.querySelector('.new-folder-form input').focus();
    return;
  }
  const form = document.createElement('div');
  form.className = 'new-folder-form';
  form.innerHTML = `<input type="text" placeholder="Nome da pasta" aria-label="Nome da pasta" /> <button type="button" class="confirm-btn">Criar</button>`;
  newFolderBtn.hidden = true;
  newFolderSlot.append(form);

  const input = form.querySelector('input');
  const confirmBtn = form.querySelector('.confirm-btn');
  input.focus();
  let submitted = false;
  const close = () => { form.remove(); newFolderBtn.hidden = false; };
  const submit = () => {
    if (submitted) return;
    const title = input.value.trim();
    if (!title) { close(); return; }
    submitted = true;
    confirmBtn.disabled = true;
    window.bookmarksAPI.addFolder(title).then(() => { close(); load(); });
  };
  confirmBtn.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
    if (e.key === 'Escape') close();
  });
}

// Excluir uma pasta apaga os favoritos de dentro junto: pede confirmação mesmo
// pra pasta vazia, pra manter o botão de excluir sempre com a mesma trava.
function confirmFolderDeletion(folder, count) {
  confirmDeleteMessage.textContent = `Tem certeza que deseja excluir "${folder.title}"?`
    + (count > 0 ? ` ${count === 1 ? 'O favorito dentro dela também será excluído.' : `Os ${count} favoritos dentro dela também serão excluídos.`}` : '');
  confirmDeleteDialog.showModal();
  return new Promise((resolve) => {
    confirmDeleteDialog.addEventListener(
      'close',
      () => resolve(confirmDeleteDialog.returnValue === 'confirm'),
      { once: true },
    );
  });
}

function folderItem({ folder, title, count }) {
  const li = document.createElement('li');
  li.className = 'folder-item';
  if (folder) li.dataset.dropFolderId = folder.id;

  const select = document.createElement('button');
  select.type = 'button';
  select.className = 'folder-select';
  select.innerHTML = `${ICONS.folder}<span class="name">${escapeHtml(title)}</span><span class="count">${count}</span>`;
  if ((folder?.id ?? null) === selectedFolderId) select.setAttribute('aria-current', 'true');
  select.addEventListener('click', () => {
    selectedFolderId = folder?.id ?? null;
    renderFolders();
    renderList();
    // A coluna foi redesenhada: devolve o foco ao botão da pasta escolhida.
    folderList.querySelector('[aria-current="true"]')?.focus();
  });
  li.append(select);

  if (folder) {
    const actions = document.createElement('span');
    actions.className = 'folder-actions';
    actions.innerHTML = `
      <button type="button" class="act rename-folder" title="Renomear pasta" aria-label="Renomear pasta ${escapeHtml(folder.title)}">${ICONS.pencil}</button>
      <button type="button" class="act delete-folder" title="Excluir pasta" aria-label="Excluir pasta ${escapeHtml(folder.title)}">${ICONS.trash}</button>
    `;
    actions.querySelector('.rename-folder').addEventListener('click', () => {
      editInline(select, folder.title, (name) => window.bookmarksAPI.rename(folder.id, name).then(load));
    });
    actions.querySelector('.delete-folder').addEventListener('click', () => {
      confirmFolderDeletion(folder, count).then((confirmed) => {
        if (!confirmed) return;
        window.bookmarksAPI.remove(folder.id).then(load);
      });
    });
    li.append(actions);
  }
  return li;
}

function renderFolders() {
  folderList.innerHTML = '';
  const marks = bookmarksOf();
  folderList.append(folderItem({ folder: null, title: 'Todos', count: marks.length }));
  for (const folder of foldersOf()) {
    folderList.append(folderItem({ folder, title: folder.title, count: marks.filter((b) => b.parentId === folder.id).length }));
  }
}

function bookmarkRow(entry) {
  const name = entry.title || entry.url;
  const li = document.createElement('li');
  li.className = 'row';
  li.innerHTML = `
    <input type="checkbox" class="select-checkbox" aria-label="Selecionar ${escapeHtml(name)}" />
    <button type="button" class="entry-open" title="${escapeHtml(entry.url)}">
      <span class="tile" aria-hidden="true">${escapeHtml(tileLetter(entry))}</span>
      <span class="entry-text">
        <span class="entry-title">${escapeHtml(name)}</span>
        <span class="entry-url">${escapeHtml(shortUrl(entry.url))}</span>
      </span>
    </button>
    <span class="row-actions">
      <span class="move-slot"></span>
      <button type="button" class="act rename-btn" title="Renomear" aria-label="Renomear ${escapeHtml(name)}">${ICONS.pencil}</button>
      <button type="button" class="act delete-btn" title="Excluir" aria-label="Excluir ${escapeHtml(name)}">${ICONS.trash}</button>
    </span>
  `;
  const open = li.querySelector('.entry-open');
  li.querySelector('.move-slot').replaceWith(
    renderFolderPicker(`fp-${entry.id}`, folderLabel(entry.parentId), (target) => window.bookmarksAPI.move(entry.id, target).then(load), { compact: true }),
  );

  const checkbox = li.querySelector('.select-checkbox');
  checkbox.checked = selectedIds.has(entry.id);
  checkbox.addEventListener('change', () => toggleSelected(entry.id, checkbox.checked));

  // Arrastar o favorito pra cima de uma pasta move ele pra lá; o seletor da
  // linha continua como alternativa (útil pra voltar pra "Sem pasta").
  li.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target.closest('.select-checkbox, .act, .folder-picker, input')) return;
    dragBookmark = { id: entry.id, el: li, startX: e.clientX, startY: e.clientY, moved: false, hoverItem: null };
    document.addEventListener('mousemove', onBookmarkDragMove);
    document.addEventListener('mouseup', onBookmarkDragEnd);
  });

  open.addEventListener('click', () => {
    if (suppressNextClick) return;
    window.bookmarksAPI.openUrl(entry.url);
  });
  li.querySelector('.rename-btn').addEventListener('click', () => {
    editInline(open, name, (title) => window.bookmarksAPI.rename(entry.id, title).then(load));
  });
  li.querySelector('.delete-btn').addEventListener('click', () => {
    window.bookmarksAPI.remove(entry.id).then(load);
  });
  return li;
}

function matchesQuery(entry) {
  if (!query) return true;
  const q = query.toLocaleLowerCase('pt-BR');
  return (entry.title || '').toLocaleLowerCase('pt-BR').includes(q) || entry.url.toLocaleLowerCase('pt-BR').includes(q);
}

function renderList() {
  const visible = bookmarksOf().filter((b) => (selectedFolderId == null || b.parentId === selectedFolderId) && matchesQuery(b));
  list.innerHTML = '';
  visible.forEach((b) => list.append(bookmarkRow(b)));
  empty.hidden = visible.length > 0;
  if (visible.length === 0) {
    if (query) empty.textContent = 'Nenhum favorito encontrado.';
    else if (selectedFolderId != null) empty.textContent = 'Esta pasta está vazia.';
    else empty.textContent = 'Nenhum favorito salvo ainda.';
  }
}

function render(data) {
  items = data;
  // Um item selecionado pode ter sido removido entre uma seleção e outra: sai da
  // seleção, pra não contar na barra nem sobrar como alvo de um mover em massa.
  selectedIds.forEach((id) => { if (!items.some((b) => b.id === id)) selectedIds.delete(id); });
  if (selectedFolderId != null && !foldersOf().some((f) => f.id === selectedFolderId)) selectedFolderId = null;
  renderFolders();
  renderList();
  updateBulkBar();
}

async function load() {
  render(await window.bookmarksAPI.getAll());
}

searchInput.addEventListener('input', () => {
  query = searchInput.value.trim();
  renderList();
});
newFolderBtn.addEventListener('click', showNewFolderForm);
// Ctrl+N não tinha nenhum uso no app: vira o atalho de "nova pasta" só enquanto
// este painel está em foco (registrado no main.js).
window.bookmarksAPI.onNewFolderShortcut(showNewFolderForm);

window.bookmarksAPI.onUpdate(render);
load();
