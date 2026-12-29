import { test, expect } from 'bun:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { migrateToFlatFolders, canMoveTo } = require('./bookmarks-model.js');

const folder = (id, title, parentId = null) => ({ id, type: 'folder', title, parentId, createdAt: id });
const mark = (id, parentId = null, extra = {}) => ({ id, type: 'bookmark', title: `b${id}`, url: `https://e${id}.test`, parentId, createdAt: id, ...extra });

test('a list that is already flat is left as it is', () => {
  const list = [folder(1, 'Dev'), mark(2, 1), mark(3)];
  const result = migrateToFlatFolders(list);
  expect(result.changed).toBe(false);
  expect(result.removed).toBe(0);
  expect(result.items).toEqual(list);
});

test('removes subfolders and everything inside them, at any depth', () => {
  const list = [
    folder(1, 'Dev'),
    folder(2, 'Refs', 1),
    folder(3, 'Deep', 2),
    mark(4, 1),
    mark(5, 2),
    mark(6, 3),
    mark(7),
  ];
  const result = migrateToFlatFolders(list);
  expect(result.items.map((i) => i.id)).toEqual([1, 4, 7]);
  expect(result.removed).toBe(4);
  expect(result.changed).toBe(true);
});

test('drops speedDial from every item and reports the change', () => {
  const result = migrateToFlatFolders([folder(1, 'Dev'), mark(2, 1, { speedDial: true }), mark(3, null, { speedDial: false })]);
  expect(result.items.some((i) => 'speedDial' in i)).toBe(false);
  expect(result.removed).toBe(0);
  expect(result.changed).toBe(true);
});

test('a bookmark whose folder no longer exists goes to the root', () => {
  const result = migrateToFlatFolders([mark(1, 99)]);
  expect(result.items).toEqual([mark(1, null)]);
  expect(result.changed).toBe(true);
});

test('folders that point at each other (a cycle) are removed with their contents', () => {
  const result = migrateToFlatFolders([folder(1, 'A', 2), folder(2, 'B', 1), mark(3, 1), mark(4)]);
  expect(result.items.map((i) => i.id)).toEqual([4]);
});

test('does not change the list it receives, and a second run is a no-op', () => {
  const list = [folder(1, 'Dev'), folder(2, 'Refs', 1), mark(3, 2, { speedDial: true }), mark(4, 1, { speedDial: true })];
  const snapshot = JSON.parse(JSON.stringify(list));
  const first = migrateToFlatFolders(list);
  expect(list).toEqual(snapshot);
  const second = migrateToFlatFolders(first.items);
  expect(second.changed).toBe(false);
  expect(second.items).toEqual(first.items);
});

test('keeps the order of the items that stay', () => {
  const result = migrateToFlatFolders([mark(5), folder(1, 'A'), folder(2, 'B', 1), mark(3, 1), mark(4)]);
  expect(result.items.map((i) => i.id)).toEqual([5, 1, 3, 4]);
});

test('a bookmark can move to the root or to a root folder', () => {
  const list = [folder(1, 'Dev'), mark(2), mark(3, 1)];
  expect(canMoveTo(list, 2, 1)).toBe(true);
  expect(canMoveTo(list, 3, null)).toBe(true);
});

test('a folder cannot be moved anywhere', () => {
  const list = [folder(1, 'Dev'), folder(2, 'Other')];
  expect(canMoveTo(list, 1, 2)).toBe(false);
  expect(canMoveTo(list, 1, null)).toBe(false);
});

test('a bookmark cannot move to something that is not a root folder', () => {
  const list = [folder(1, 'Dev'), folder(2, 'Nested', 1), mark(3), mark(4)];
  expect(canMoveTo(list, 3, 2)).toBe(false);
  expect(canMoveTo(list, 3, 4)).toBe(false);
  expect(canMoveTo(list, 3, 99)).toBe(false);
  expect(canMoveTo(list, 99, 1)).toBe(false);
});
