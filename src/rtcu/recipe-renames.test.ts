import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noteRename, readRenames, renamedTarget } from './recipe-renames.js';
import type { ScreenElement, ScreenTarget, ScreenView } from '../graph-runner/capability-providers/computer-use-recipe.js';

const row = { dataEl: 'submit', oldName: 'Send request', newName: 'Submit request', boardId: 'board', at: '2026-01-01T00:00:00Z' };
const target: ScreenTarget = { layer: 'dom', role: 'button', name: 'Send request' };
const element: ScreenElement = { layer: 'dom', role: 'button', name: 'Submit request', box: { x: 50, y: 30, w: 80, h: 20 } };
const view: ScreenView = { app: 'app', title: 'Form', elements: [element] };

test('rename map persists exact rows and rejects corrupt data', () => {
  const project = mkdtempSync(join(tmpdir(), 'recipe-renames-'));
  try {
    expect(readRenames(project)).toEqual([]);
    noteRename(project, row);
    expect(JSON.parse(readFileSync(join(project, '.elanous/design/renames.json'), 'utf8'))).toEqual([row]);
    writeFileSync(join(project, '.elanous/design/renames.json'), '{');
    expect(() => readRenames(project)).toThrow();
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test('matches exact old name, role and layer without old coordinates', () => {
  expect(renamedTarget([row], target, view)).toEqual({ ok: true, element, rename: row });
  expect(renamedTarget([row], { ...target, name: 'send request' }, view)).toEqual({ ok: false, why: 'none' });
  expect(renamedTarget([row], target, { ...view, elements: [{ ...element, role: 'link' }] })).toEqual({ ok: false, why: 'none' });
  expect(renamedTarget([row], target, { ...view, elements: [] })).toEqual({ ok: false, why: 'none' });
  expect(renamedTarget([row], target, { ...view, elements: [element, { ...element }] })).toEqual({ ok: false, why: 'two-match' });
});

test('new destructive action requires renewed approval', () => {
  const danger = { ...row, oldName: 'Continue', newName: 'Delete item' };
  expect(renamedTarget([danger], { ...target, name: 'Continue' }, { ...view, elements: [{ ...element, name: 'Delete item' }] })).toEqual({ ok: false, why: 'became-dangerous' });
  expect(renamedTarget([{ ...danger, oldName: 'Send item' }], { ...target, name: 'Send item' }, { ...view, elements: [{ ...element, name: 'Delete item' }] })).toEqual({ ok: false, why: 'became-dangerous' });
});
