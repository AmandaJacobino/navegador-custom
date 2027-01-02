const list = document.getElementById('list');
const empty = document.getElementById('empty');

// Estados do download do Electron, em português para a pessoa.
const STATE_LABELS = {
  progressing: 'Baixando…',
  completed: 'Concluído',
  cancelled: 'Cancelado',
  interrupted: 'Falhou',
};

// Linhas reaproveitadas entre atualizações: recriar a lista a cada progresso
// tiraria o foco do teclado e engoliria cliques.
const rows = new Map(); // id -> elementos da linha

const ICONS = {
  pause: 'M9 6v12M15 6v12',
  resume: 'M8 5l11 7-11 7z',
  cancel: 'M6 6l12 12M18 6L6 18',
};

// Os ícones são decorativos: o nome do botão vem de aria-label e title.
function setIcon(button, name) {
  if (button.dataset.icon === name) return;
  button.dataset.icon = name;
  button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;
}

function createButton(className) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  return button;
}

function createRow(id) {
  const li = document.createElement('li');
  // Botão de verdade (e não só um li clicável) para alcançar pelo teclado.
  const open = createButton('entry');
  const filename = document.createElement('span');
  filename.className = 'entry-filename';
  const state = document.createElement('span');
  state.className = 'entry-state';
  open.append(filename, state);
  const pause = createButton('control');
  const cancel = createButton('control');
  setIcon(cancel, 'cancel');
  cancel.title = 'Cancelar';
  const progress = document.createElement('progress');
  progress.max = 100;
  li.append(open, pause, cancel, progress);
  const row = { li, open, filename, state, pause, cancel, progress, entry: null };
  open.addEventListener('click', () => window.downloadsAPI.openInFolder(row.entry.path));
  pause.addEventListener('click', () => {
    const stopped = row.entry.paused || row.entry.state === 'interrupted';
    window.downloadsAPI.control(id, stopped ? 'resume' : 'pause');
  });
  cancel.addEventListener('click', () => window.downloadsAPI.control(id, 'cancel'));
  return row;
}

function stateText(entry) {
  const percent = entry.total > 0 ? Math.floor((entry.received / entry.total) * 100) : null;
  const running = entry.state === 'progressing';
  const label = running && entry.paused ? 'Pausado' : STATE_LABELS[entry.state] ?? entry.state;
  return running && percent !== null ? `${label} ${percent}%` : label;
}

function updateRow(row, entry) {
  row.entry = entry;
  // textContent e não innerHTML: o nome do arquivo vem da página baixada.
  row.filename.textContent = entry.filename;
  row.filename.title = entry.path;
  row.state.textContent = stateText(entry);
  row.state.dataset.state = entry.state;
  const unfinished = entry.state === 'progressing' || entry.state === 'interrupted';
  row.pause.hidden = row.cancel.hidden = !unfinished;
  const stopped = entry.paused || entry.state === 'interrupted';
  row.progress.hidden = !unfinished || !(entry.total > 0);
  if (entry.total > 0) row.progress.value = (entry.received / entry.total) * 100;
  row.progress.setAttribute('aria-label', `Progresso de ${entry.filename}`);
  const pauseLabel = stopped ? 'Retomar' : 'Pausar';
  setIcon(row.pause, stopped ? 'resume' : 'pause');
  row.pause.title = pauseLabel;
  row.pause.setAttribute('aria-label', `${pauseLabel} ${entry.filename}`);
  row.cancel.setAttribute('aria-label', `Cancelar ${entry.filename}`);
}

// A janelinha mostra só os mais recentes (data-limit); o painel mostra todos.
const LIMIT = Number(document.body.dataset.limit) || Infinity;

function render(all) {
  const items = all.slice(0, LIMIT);
  empty.hidden = items.length > 0;
  const ids = new Set(items.map((entry) => entry.id));
  rows.forEach((row, id) => {
    if (ids.has(id)) return;
    row.li.remove();
    rows.delete(id);
  });
  items.forEach((entry, index) => {
    if (!rows.has(entry.id)) rows.set(entry.id, createRow(entry.id));
    const row = rows.get(entry.id);
    updateRow(row, entry);
    if (list.children[index] !== row.li) list.insertBefore(row.li, list.children[index] ?? null);
  });
}

window.downloadsAPI.onUpdate(render);
window.downloadsAPI.getDownloads().then(render);
