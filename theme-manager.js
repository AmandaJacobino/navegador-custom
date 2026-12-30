const path = require('path');
const { pathToFileURL } = require('url');

const MODES = ['system', 'light', 'dark'];
const SETTINGS_KEY = 'theme';
const SOFT_ALPHA = 0.15;
const DARK_INK = '#0b0b0f';
const LIGHT_INK = '#ffffff';
// Propriedades que o gerenciador escreve em <html>; ficam todas aqui para
// poder limpá-las juntas quando a cor de destaque volta ao padrão.
// Fundo das janelas do SO enquanto a página ainda não carregou. Espelha
// --color-bg de theme.css (o teste confere); sem isso a janela pisca branca.
const WINDOW_BACKGROUND = { dark: '#0b0b0f', light: '#f3f3f7' };
const ACCENT_PROPS = ['--color-accent', '--color-accent-ink', '--color-accent-soft'];

// Aceita #rgb e #rrggbb (sem alfa) e devolve sempre #rrggbb minúsculo; null se inválido.
function normalizeAccent(value) {
  if (typeof value !== 'string') return null;
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  let hex = match[1].toLowerCase();
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
  return `#${hex}`;
}

function channels(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

function luminance(hex) {
  const [r, g, b] = channels(hex).map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Variáveis CSS que a cor de destaque escolhida sobrescreve. O texto sobre o
// destaque (botões, etiquetas) é escuro ou branco, o que tiver mais contraste,
// então continua legível qualquer que seja a cor.
function accentVars(hex) {
  const ink = contrast(hex, DARK_INK) >= contrast(hex, LIGHT_INK) ? DARK_INK : LIGHT_INK;
  const [r, g, b] = channels(hex);
  return {
    '--color-accent': hex,
    '--color-accent-ink': ink,
    '--color-accent-soft': `rgba(${r}, ${g}, ${b}, ${SOFT_ALPHA})`,
  };
}

function resolveTheme(mode, systemIsDark) {
  if (mode === 'light' || mode === 'dark') return mode;
  return systemIsDark ? 'dark' : 'light';
}

// Lê a preferência salva; qualquer coisa inesperada volta ao padrão (segue o
// sistema, cor de destaque do tema) em vez de impedir o app de abrir.
function sanitize(saved) {
  const raw = saved && typeof saved === 'object' ? saved : {};
  return {
    mode: MODES.includes(raw.mode) ? raw.mode : 'system',
    accent: normalizeAccent(raw.accent),
  };
}

// Dono da preferência de tema (modo + cor de destaque). Guarda a escolha no
// settings.json e aplica o resultado em todas as páginas da interface do app,
// que são as carregadas de arquivos da pasta do app. As abas, que mostram
// sites, nunca são tocadas.
function createThemeManager({ settings, nativeTheme, getAllWebContents, appDir }) {
  let state = sanitize(settings.get(SETTINGS_KEY));
  const appPagePrefix = pathToFileURL(appDir + path.sep).href;

  function effectiveTheme() {
    return resolveTheme(state.mode, nativeTheme.shouldUseDarkColors);
  }

  // `theme` é o que está aplicado agora; `system` é o que o sistema pede, que a
  // tela de configurações mostra na opção "Sistema" mesmo com o tema fixado.
  function getState() {
    return {
      mode: state.mode,
      accent: state.accent,
      theme: effectiveTheme(),
      system: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
    };
  }

  function getWindowBackground() {
    return WINDOW_BACKGROUND[effectiveTheme()];
  }

  function isAppPage(wc) {
    return !wc.isDestroyed() && wc.getURL().startsWith(appPagePrefix);
  }

  function buildScript() {
    const payload = {
      theme: effectiveTheme(),
      props: ACCENT_PROPS,
      vars: state.accent ? accentVars(state.accent) : {},
    };
    return `(() => {
      const p = ${JSON.stringify(payload)};
      const root = document.documentElement;
      root.setAttribute('data-theme', p.theme);
      for (const name of p.props) root.style.removeProperty(name);
      for (const [name, value] of Object.entries(p.vars)) root.style.setProperty(name, value);
    })()`;
  }

  function applyTo(wc) {
    if (!isAppPage(wc)) return;
    wc.executeJavaScript(buildScript()).catch((err) => {
      // A página pode fechar entre a checagem e a execução; qualquer outra falha aparece no log.
      if (!wc.isDestroyed()) console.error('Theme apply failed:', err);
    });
  }

  function applyAll() {
    for (const wc of getAllWebContents()) applyTo(wc);
  }

  function setMode(mode) {
    if (!MODES.includes(mode)) throw new TypeError(`Invalid theme mode: ${mode}`);
    state = { ...state, mode };
    settings.set(SETTINGS_KEY, state);
    applyAll();
  }

  // null devolve a cor de destaque ao padrão do tema.
  function setAccent(value) {
    const accent = value === null ? null : normalizeAccent(value);
    if (value !== null && !accent) throw new TypeError(`Invalid accent color: ${value}`);
    state = { ...state, accent };
    settings.set(SETTINGS_KEY, state);
    applyAll();
  }

  return { getState, getWindowBackground, setMode, setAccent, applyTo, applyAll };
}

module.exports = { createThemeManager, normalizeAccent, accentVars, resolveTheme, sanitize, WINDOW_BACKGROUND };
