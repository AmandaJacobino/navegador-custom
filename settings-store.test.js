import { test, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createSettingsStore, SCHEMA_VERSION } = require('./settings-store.js');

let dir;
let file;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-store-'));
  file = path.join(dir, 'settings.json');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test('starts empty when the file does not exist and does not create it', () => {
  const store = createSettingsStore(file);
  expect(store.all()).toEqual({});
  expect(fs.existsSync(file)).toBe(false);
});

test('get returns the fallback for an unknown key', () => {
  const store = createSettingsStore(file);
  expect(store.get('missing')).toBeUndefined();
  expect(store.get('missing', 'x')).toBe('x');
});

test('set persists and a new store reads it back', () => {
  createSettingsStore(file).set('theme', { mode: 'dark', accent: '#ff3b5c' });
  const reread = createSettingsStore(file);
  expect(reread.get('theme')).toEqual({ mode: 'dark', accent: '#ff3b5c' });
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).version).toBe(SCHEMA_VERSION);
});

test('values are copied, so mutating a result does not change the store', () => {
  const store = createSettingsStore(file);
  const input = { list: [1] };
  store.set('k', input);
  input.list.push(2);
  store.get('k').list.push(3);
  expect(store.get('k')).toEqual({ list: [1] });
});

test('a falsy stored value is returned, not the fallback', () => {
  const store = createSettingsStore(file);
  store.set('enabled', false);
  expect(store.get('enabled', true)).toBe(false);
});

test('an invalid JSON file is moved aside and the store starts empty', () => {
  fs.writeFileSync(file, '{ not json');
  const store = createSettingsStore(file);
  expect(store.all()).toEqual({});
  const kept = fs.readdirSync(dir).filter((n) => n.startsWith('settings.json.corrupt-'));
  expect(kept.length).toBe(1);
  expect(fs.readFileSync(path.join(dir, kept[0]), 'utf8')).toBe('{ not json');
  expect(fs.existsSync(file)).toBe(false);
});

test('a file with an unexpected shape is moved aside', () => {
  fs.writeFileSync(file, JSON.stringify(['a']));
  expect(createSettingsStore(file).all()).toEqual({});
  expect(fs.readdirSync(dir).some((n) => n.startsWith('settings.json.corrupt-'))).toBe(true);
});

test('a file from a newer version is moved aside instead of being overwritten', () => {
  fs.writeFileSync(file, JSON.stringify({ version: SCHEMA_VERSION + 1, values: { a: 1 } }));
  const store = createSettingsStore(file);
  expect(store.all()).toEqual({});
  expect(fs.readdirSync(dir).some((n) => n.startsWith('settings.json.corrupt-'))).toBe(true);
});

test('a write leaves no temporary file behind', () => {
  createSettingsStore(file).set('a', 1);
  expect(fs.readdirSync(dir)).toEqual(['settings.json']);
});

test('set creates the directory when it is missing', () => {
  const nested = path.join(dir, 'sub', 'settings.json');
  createSettingsStore(nested).set('a', 1);
  expect(createSettingsStore(nested).get('a')).toBe(1);
});
