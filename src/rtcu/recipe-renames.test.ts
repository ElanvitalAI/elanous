import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dangerous, looksIrreversible, screenText, noteRename, readRenames, renamedTarget } from './recipe-renames.js';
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

test('dangerous names match English words and Korean substrings', () => {
  for (const word of ['delete', 'remove', 'erase', 'send', 'submit payment', 'pay', 'buy', 'purchase', 'transfer', '삭제', '지우기', '보내기', '전송', '결제', '구매', '송금', '이체',
    'submit', 'publish', 'order', 'empty', 'cannot be undone', '제거', '비우기', '제출', '게시', '주문', '취소할 수 없', '되돌릴 수 없']) {
    expect(dangerous(`Start ${word.toUpperCase()} now`).size).toBeGreaterThan(0);
  }
  for (const name of ['Next', 'sender', 'repayment', 'buyer', 'remover', 'ordering', '게시판', '주문 내역']) expect(dangerous(name).size).toBe(0);
  expect(dangerous('파일삭제하기').has('delete')).toBe(true);
});

test('a bare OK is judged by what the screen says, not by its other buttons', () => {
  const box = { x: 0, y: 0, w: 1, h: 1 };
  const on = (title: string, role: string, name: string) => screenText({ app: 'app', title, elements: [{ layer: 'ax', role, name, box }] });
  for (const name of ['OK', '확인', '예', 'Yes', '계속']) {
    expect(looksIrreversible('click', name, on('파일 3개를 삭제할까요?', 'button', '취소'))).toBe(true);
    expect(looksIrreversible('click', name, on('Notes', 'AXStaticText', 'This cannot be undone.'))).toBe(true);
    expect(looksIrreversible('click', name, on('Notes', 'button', 'Delete'))).toBe(false);
  }
  expect(looksIrreversible('click', 'Next', ['파일 3개를 삭제할까요?'])).toBe(false);
  expect(looksIrreversible('type', 'Order number')).toBe(false);
});

test('new destructive action requires renewed approval', () => {
  const danger = { ...row, oldName: 'Continue', newName: 'Delete item' };
  expect(renamedTarget([danger], { ...target, name: 'Continue' }, { ...view, elements: [{ ...element, name: 'Delete item' }] })).toEqual({ ok: false, why: 'became-dangerous' });
  expect(renamedTarget([{ ...danger, oldName: 'Buy now', newName: 'Transfer now' }], { ...target, name: 'Buy now' }, { ...view, elements: [{ ...element, name: 'Transfer now' }] })).toEqual({ ok: false, why: 'became-dangerous' });
  expect(renamedTarget([{ ...danger, oldName: 'Send item' }], { ...target, name: 'Send item' }, { ...view, elements: [{ ...element, name: 'Delete item' }] })).toEqual({ ok: false, why: 'became-dangerous' });
});
