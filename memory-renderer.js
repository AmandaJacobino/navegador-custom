const REFRESH_MS = 2000;
const TWEEN_MS = 400;
// Amostras guardadas por gráfico (30 x 2 s = 1 minuto). O histórico vive só
// enquanto a página existe: fechar o painel não o descarta, mas ele não é salvo.
const MAX_SAMPLES = 30;

const tabList = document.getElementById('tab-list');

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let timer = null;

const decimal = (n) => n.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const formatPercent = (percent) => `${decimal(percent)}%`;

function formatMemory(kb) {
  const mb = kb / 1024;
  return mb >= 1024 ? `${decimal(mb / 1024)} GB` : `${decimal(mb)} MB`;
}

// Anima o número exibido do valor anterior até o novo; com movimento reduzido
// o valor troca direto.
function tweenText(el, to, format) {
  const from = el._value ?? 0;
  el._value = to;
  cancelAnimationFrame(el._frame);
  if (reducedMotion.matches || from === to) {
    el.textContent = format(to);
    return;
  }
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / TWEEN_MS);
    const eased = 1 - (1 - t) ** 3;
    el.textContent = format(from + (to - from) * eased);
    if (t < 1) el._frame = requestAnimationFrame(step);
  };
  el._frame = requestAnimationFrame(step);
}

// Valor máximo "redondo" (2, 4, 8 ou 10 x 10^n) que cobre o pico com folga.
// Com ele a grade cai em quartos exatos (25/50/75/100%) e a linha não fica
// achatada no rodapé quando o consumo é pequeno perto do total do sistema.
function niceMax(peak, floor) {
  const m = Math.max(peak * 1.1, floor);
  const p = 10 ** Math.floor(Math.log10(m));
  return [2, 4, 8, 10].map((k) => k * p).find((v) => m <= v);
}

const plain = (n) => n.toLocaleString('pt-BR', { maximumFractionDigits: 1 });

// Memória em MB; passa a GB quando a escala ultrapassa 1000 MB.
const memoryScale = (peakKB) => {
  const peakMB = peakKB / 1024;
  const useGB = Math.max(peakMB * 1.1, 80) > 1000;
  const unit = useGB ? 'GB' : 'MB';
  const div = useGB ? 1024 * 1024 : 1024;
  return { unit, div, max: niceMax(peakKB / div, useGB ? 1 : 80), format: (v) => `${plain(v)} ${unit}` };
};
const cpuScale = (peak) => ({ unit: '%', div: 1, max: niceMax(peak, 8), format: (v) => `${plain(v)}%` });

function makeChart(prefix, scaleOf, formatCurrent) {
  const plot = document.getElementById(`${prefix}-plot`);
  const valueEl = document.getElementById(`${prefix}-value`);
  const area = plot.querySelector('.area');
  const line = plot.querySelector('.line');
  const labels = [0.25, 0.5, 0.75, 1].map((q) => {
    const grid = document.createElement('div');
    grid.className = 'grid';
    grid.style.top = `${(1 - q) * 100}%`;
    const label = document.createElement('span');
    grid.append(label);
    plot.append(grid);
    return { q, label };
  });
  const samples = [];
  const baseLabel = plot.getAttribute('aria-label');

  return {
    push(raw, title) {
      samples.push(raw);
      if (samples.length > MAX_SAMPLES) samples.shift();
      const peak = Math.max(...samples);
      const scale = scaleOf(peak);
      // A linha ocupa a largura toda desde as primeiras amostras e, depois de
      // MAX_SAMPLES, passa a andar para a esquerda.
      const step = 100 / (Math.max(samples.length, 2) - 1);
      const pts = samples.map((v, i) => {
        const x = i * step;
        const y = 100 - Math.min(1, v / scale.div / scale.max) * 100;
        return `${x.toFixed(2)},${y.toFixed(2)}`;
      });
      line.setAttribute('points', pts.join(' '));
      const first = pts[0].split(',')[0];
      const last = pts[pts.length - 1].split(',')[0];
      area.setAttribute('points', `${first},100 ${pts.join(' ')} ${last},100`);
      for (const { q, label } of labels) label.textContent = scale.format(scale.max * q);
      tweenText(valueEl, raw, formatCurrent);
      valueEl.title = title;
      plot.setAttribute('aria-label', `${baseLabel}: ${formatCurrent(raw)} agora, pico de ${formatCurrent(peak)} em ${samples.length * REFRESH_MS / 1000} segundos`);
    },
  };
}

const memoryChart = makeChart('mem', memoryScale, formatMemory);
const cpuChart = makeChart('cpu', cpuScale, formatPercent);

function renderCharts({ totalKB, systemTotalKB, cpuTotalPercent, cpuCores }) {
  const percent = systemTotalKB ? Math.round((totalKB / systemTotalKB) * 100) : 0;
  memoryChart.push(totalKB, `${percent}% da RAM · ${formatMemory(systemTotalKB)}`);
  cpuChart.push(cpuTotalPercent, `${cpuCores} ${cpuCores === 1 ? 'núcleo' : 'núcleos'}`);
}

// Reordena só quando a ordem muda: mover um nó reinsere o elemento e
// dispararia de novo a animação de entrada (@starting-style).
function syncOrder(list, nodes) {
  const current = [...list.children];
  if (current.length === nodes.length && current.every((n, i) => n === nodes[i])) return;
  list.append(...nodes);
}

function pruneMissing(map, keys) {
  for (const [key, node] of map) {
    if (!keys.has(key)) {
      node.li.remove();
      map.delete(key);
    }
  }
}

const tabRows = new Map();

function tabRowFor(id) {
  let row = tabRows.get(id);
  if (row) return row;
  const li = document.createElement('li');
  li.className = 'row';
  const tile = document.createElement('span');
  tile.className = 'tile';
  tile.setAttribute('aria-hidden', 'true');
  const main = document.createElement('div');
  main.className = 'row-main';
  const line = document.createElement('div');
  line.className = 'row-line';
  const title = document.createElement('span');
  title.className = 'row-title';
  const pill = document.createElement('span');
  pill.className = 'pill';
  pill.textContent = 'Ativa';
  line.append(title, pill);
  const track = document.createElement('div');
  track.className = 'bar-track';
  const bar = document.createElement('div');
  bar.className = 'bar';
  track.append(bar);
  const note = document.createElement('span');
  note.className = 'row-note';
  note.textContent = 'processo compartilhado';
  main.append(line, track, note);
  const value = document.createElement('span');
  value.className = 'row-value';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'row-close';
  close.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>';
  close.addEventListener('click', async () => {
    close.disabled = true;
    await window.memoryAPI.closeTab(id);
    refresh();
  });
  li.append(tile, main, value, close);
  row = { li, tile, title, pill, value, close, bar, note };
  tabRows.set(id, row);
  return row;
}

// Primeira letra do título (ou do endereço) para o ícone da linha.
function tileLetter(tab) {
  let text = tab.title || '';
  if (!text.trim()) {
    try { text = new URL(tab.url).hostname.replace(/^www\./, ''); } catch { text = tab.url || ''; }
  }
  const first = Array.from(text.trim())[0];
  return first ? first.toLocaleUpperCase('pt-BR') : '?';
}

function renderTabs(tabs) {
  const sorted = [...tabs].sort((a, b) => (b.memoryKB ?? -1) - (a.memoryKB ?? -1));
  const maxKB = Math.max(1, ...tabs.map((t) => t.memoryKB ?? 0));
  pruneMissing(tabRows, new Set(tabs.map((t) => t.id)));
  const nodes = sorted.map((tab) => {
    const row = tabRowFor(tab.id);
    // textContent e atributos (nunca innerHTML): título e URL vêm de páginas web.
    row.title.textContent = tab.title || tab.url;
    row.tile.textContent = tileLetter(tab);
    row.li.title = tab.title ? `${tab.title}\n${tab.url}` : tab.url;
    row.close.setAttribute('aria-label', `Fechar aba ${tab.title || tab.url}`);
    row.close.title = 'Fechar aba';
    row.li.classList.toggle('discarded', tab.discarded);
    row.pill.hidden = !tab.active;
    row.value.textContent = tab.memoryKB == null ? (tab.discarded ? 'Descartada' : '—') : formatMemory(tab.memoryKB);
    row.bar.style.width = `${tab.memoryKB == null ? 0 : (tab.memoryKB / maxKB) * 100}%`;
    row.note.hidden = !tab.sharedProcess;
    return row.li;
  });
  syncOrder(tabList, nodes);
}

async function refresh() {
  const usage = await window.memoryAPI.getUsage();
  renderCharts(usage);
  renderTabs(usage.tabs);
}

function start() {
  if (timer) return;
  refresh();
  timer = setInterval(refresh, REFRESH_MS);
}

function stop() {
  clearInterval(timer);
  timer = null;
}

window.memoryAPI.onVisibility((visible) => {
  if (visible) start();
  else stop();
});

start();
