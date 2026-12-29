const list = document.getElementById('list');
const empty = document.getElementById('empty');

// Estados do download do Electron, em português para a pessoa.
const STATE_LABELS = {
  progressing: 'Baixando…',
  completed: 'Concluído',
  cancelled: 'Cancelado',
  interrupted: 'Falhou',
};

function render(items) {
  list.innerHTML = '';
  empty.hidden = items.length > 0;
  items.forEach((entry) => {
    const li = document.createElement('li');
    // Botão de verdade (e não só um li clicável) para alcançar pelo teclado.
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'entry';
    // textContent e não innerHTML: o nome do arquivo vem da página baixada.
    const filename = document.createElement('span');
    filename.className = 'entry-filename';
    filename.title = entry.path;
    filename.textContent = entry.filename;
    const state = document.createElement('span');
    state.className = 'entry-state';
    state.textContent = STATE_LABELS[entry.state] ?? entry.state;
    state.dataset.state = entry.state;
    row.append(filename, state);
    row.addEventListener('click', () => window.downloadsAPI.openInFolder(entry.path));
    li.append(row);
    list.appendChild(li);
  });
}

window.downloadsAPI.onUpdate(render);
window.downloadsAPI.getDownloads().then(render);
