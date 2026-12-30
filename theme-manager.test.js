import { test, expect } from 'bun:test';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { createThemeManager, normalizeAccent, accentVars, resolveTheme, sanitize, WINDOW_BACKGROUND } = require('./theme-manager.js');
import fs from 'node:fs';

const APP_DIR = '/opt/my app';
const pageUrl = (name) => `${pathToFileURL(APP_DIR).href}/${name}`;

function fakeSettings(initial = {}) {
  const data = { ...initial };
  return {
    get: (key, fallback) => (key in data ? structuredClone(data[key]) : fallback),
    set: (key, value) => { data[key] = structuredClone(value); },
    data,
  };
}

function fakeContents(url, { destroyed = false, fail = false } = {}) {
  return {
    scripts: [],
    getURL: () => url,
    isDestroyed: () => destroyed,
    executeJavaScript(script) {
      this.scripts.push(script);
      return fail ? Promise.reject(new Error('boom')) : Promise.resolve();
    },
  };
}

// Executes the script the manager sends against a minimal <html> stand-in.
function runScript(script) {
  const attrs = {};
  const style = {};
  const root = {
    setAttribute: (k, v) => { attrs[k] = v; },
    style: { removeProperty: (k) => { delete style[k]; }, setProperty: (k, v) => { style[k] = v; } },
  };
  new Function('document', `return ${script}`)({ documentElement: root });
  return { attrs, style };
}

function setup({ saved, systemDark = true, contents = [] } = {}) {
  const settings = fakeSettings(saved ? { theme: saved } : {});
  const nativeTheme = { shouldUseDarkColors: systemDark };
  const manager = createThemeManager({ settings, nativeTheme, getAllWebContents: () => contents, appDir: APP_DIR });
  return { settings, nativeTheme, manager, contents };
}

test('normalizeAccent accepts #rgb and #rrggbb in any case and rejects the rest', () => {
  expect(normalizeAccent('#FF3b5C')).toBe('#ff3b5c');
  expect(normalizeAccent('#f35')).toBe('#ff3355');
  expect(normalizeAccent('  #abcdef ')).toBe('#abcdef');
  for (const bad of ['ff3b5c', '#ff3b5', '#ff3b5cff', '#gg0000', 'red', '', null, undefined, 42]) {
    expect(normalizeAccent(bad)).toBeNull();
  }
});

test('accentVars picks dark text on light accents and white text on dark accents', () => {
  expect(accentVars('#ffe066')['--color-accent-ink']).toBe('#0b0b0f');
  expect(accentVars('#1a237e')['--color-accent-ink']).toBe('#ffffff');
  expect(accentVars('#ff3b5c')['--color-accent-soft']).toBe('rgba(255, 59, 92, 0.15)');
  expect(accentVars('#ff3b5c')['--color-accent']).toBe('#ff3b5c');
});

test('resolveTheme follows the system only in system mode', () => {
  expect(resolveTheme('system', true)).toBe('dark');
  expect(resolveTheme('system', false)).toBe('light');
  expect(resolveTheme('light', true)).toBe('light');
  expect(resolveTheme('dark', false)).toBe('dark');
});

test('sanitize falls back to defaults for anything unexpected', () => {
  expect(sanitize(undefined)).toEqual({ mode: 'system', accent: null });
  expect(sanitize('x')).toEqual({ mode: 'system', accent: null });
  expect(sanitize({ mode: 'sepia', accent: 'blue' })).toEqual({ mode: 'system', accent: null });
  expect(sanitize({ mode: 'light', accent: '#ABC' })).toEqual({ mode: 'light', accent: '#aabbcc' });
});

test('defaults to following the system with the theme accent', () => {
  const { manager } = setup({ systemDark: false });
  expect(manager.getState()).toEqual({ mode: 'system', accent: null, theme: 'light', system: 'light' });
});

test('a saved preference is restored', () => {
  const { manager } = setup({ saved: { mode: 'dark', accent: '#00ff88' }, systemDark: false });
  expect(manager.getState()).toEqual({ mode: 'dark', accent: '#00ff88', theme: 'dark', system: 'light' });
});

test('getState reports the system theme apart from the applied one', () => {
  const { manager } = setup({ saved: { mode: 'light' }, systemDark: true });
  expect(manager.getState()).toMatchObject({ mode: 'light', theme: 'light', system: 'dark' });
});

test('setMode persists the choice and rejects unknown modes', () => {
  const { manager, settings } = setup();
  manager.setMode('light');
  expect(settings.data.theme.mode).toBe('light');
  expect(() => manager.setMode('sepia')).toThrow(TypeError);
  expect(settings.data.theme.mode).toBe('light');
});

test('setAccent normalizes, persists, clears with null and rejects invalid colors', () => {
  const { manager, settings } = setup();
  manager.setAccent('#ABC');
  expect(settings.data.theme.accent).toBe('#aabbcc');
  expect(() => manager.setAccent('blue')).toThrow(TypeError);
  expect(settings.data.theme.accent).toBe('#aabbcc');
  manager.setAccent(null);
  expect(manager.getState().accent).toBeNull();
});

test('the script sets data-theme and the accent variables, and clears them on reset', () => {
  const wc = fakeContents(pageUrl('index.html'));
  const { manager } = setup({ contents: [wc] });
  manager.setAccent('#ff3b5c');
  let result = runScript(wc.scripts.at(-1));
  expect(result.attrs['data-theme']).toBe('dark');
  expect(result.style['--color-accent']).toBe('#ff3b5c');
  expect(result.style['--color-accent-ink']).toBe('#0b0b0f');

  manager.setAccent(null);
  result = runScript(wc.scripts.at(-1));
  expect(result.style).toEqual({});
});

test('in system mode the theme follows the system when applied again', () => {
  const wc = fakeContents(pageUrl('history.html'));
  const { manager, nativeTheme } = setup({ systemDark: true, contents: [wc] });
  manager.applyAll();
  expect(runScript(wc.scripts.at(-1)).attrs['data-theme']).toBe('dark');
  nativeTheme.shouldUseDarkColors = false;
  manager.applyAll();
  expect(runScript(wc.scripts.at(-1)).attrs['data-theme']).toBe('light');
});

test('a fixed mode ignores the system', () => {
  const wc = fakeContents(pageUrl('index.html'));
  const { manager, nativeTheme } = setup({ saved: { mode: 'light' }, systemDark: true, contents: [wc] });
  manager.applyAll();
  expect(runScript(wc.scripts.at(-1)).attrs['data-theme']).toBe('light');
  nativeTheme.shouldUseDarkColors = false;
  manager.applyAll();
  expect(runScript(wc.scripts.at(-1)).attrs['data-theme']).toBe('light');
});

test('only pages from the app folder are touched, never sites or destroyed views', () => {
  const ui = fakeContents(pageUrl('index.html'));
  const site = fakeContents('https://example.com/');
  const lookalike = fakeContents(`${pathToFileURL(APP_DIR).href}-other/index.html`);
  const devtools = fakeContents('devtools://devtools/bundled/inspector.html');
  const gone = fakeContents(pageUrl('memory.html'), { destroyed: true });
  const { manager } = setup({ contents: [ui, site, lookalike, devtools, gone] });
  manager.applyAll();
  expect(ui.scripts.length).toBe(1);
  for (const other of [site, lookalike, devtools, gone]) expect(other.scripts.length).toBe(0);
});

test('a failing page does not break the others or the call', async () => {
  const bad = fakeContents(pageUrl('a.html'), { fail: true });
  const good = fakeContents(pageUrl('b.html'));
  const { manager } = setup({ contents: [bad, good] });
  const original = console.error;
  console.error = () => {};
  try {
    manager.applyAll();
    await Promise.resolve();
  } finally {
    console.error = original;
  }
  expect(good.scripts.length).toBe(1);
});

test('the window background follows the effective theme', () => {
  const dark = setup({ saved: { mode: 'dark' }, systemDark: false }).manager;
  const light = setup({ saved: { mode: 'light' }, systemDark: true }).manager;
  expect(dark.getWindowBackground()).toBe(WINDOW_BACKGROUND.dark);
  expect(light.getWindowBackground()).toBe(WINDOW_BACKGROUND.light);
});

test('WINDOW_BACKGROUND matches --color-bg in theme.css, so a window does not flash another color', () => {
  const css = fs.readFileSync(new URL('./theme.css', import.meta.url), 'utf8');
  const bgIn = (block) => new RegExp(`${block}\\s*\\{[^}]*--color-bg:\\s*(#[0-9a-f]{6})`, 'i').exec(css)?.[1].toLowerCase();
  expect(bgIn(':root')).toBe(WINDOW_BACKGROUND.dark);
  expect(bgIn(':root\\[data-theme="light"\\]')).toBe(WINDOW_BACKGROUND.light);
});
