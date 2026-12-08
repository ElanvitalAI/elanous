import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { addItem, listChecklist, setItem } from './checklist.js';

let root = '';
afterEach(() => { resetElanousConfigDir(); if (root) rmSync(root, { recursive: true, force: true }); root = ''; });

test('an autopsy hand-repair cell cannot complete without a replay receipt', () => {
  root = mkdtempSync(join(tmpdir(), 'upstream-replay-'));
  setElanousConfigDir(root);
  addItem('9.9.9', { id: 'AUTOPSY-HAND-RULE-CONFLICT', title: 'hand repair', source: 'loop:autopsy cell:EXAMPLE' });
  expect(() => setItem('9.9.9', 'AUTOPSY-HAND-RULE-CONFLICT', { status: 'green' }, 'OP')).toThrow('재생 영수');
  expect(listChecklist('9.9.9').items[0]?.status).toBe('yellow');
  expect(() => setItem('9.9.9', 'AUTOPSY-HAND-RULE-CONFLICT', { status: 'done' }, 'OP')).toThrow('재생 영수');
});

test('unrelated checklist cells keep their existing completion path', () => {
  root = mkdtempSync(join(tmpdir(), 'upstream-replay-'));
  setElanousConfigDir(root);
  addItem('9.9.9', { id: 'AUTOPSY-LAND-STALE-HEAD', title: 'land repair' });
  setItem('9.9.9', 'AUTOPSY-LAND-STALE-HEAD', { status: 'done' }, 'OP');
  expect(listChecklist('9.9.9').items[0]?.status).toBe('done');
});

test('a changed check catches the historical commit and attaches a receipt on completion', () => {
  root = mkdtempSync(join(tmpdir(), 'upstream-replay-'));
  setElanousConfigDir(root);
  const sha = 'c8531082d63ba0ba08357b2dd4715b29600e5975';
  addItem('9.9.9', { id: 'AUTOPSY-HAND-RULE-CONFLICT', title: 'hand repair', source: 'loop:autopsy cell:EXAMPLE' });
  setItem('9.9.9', 'AUTOPSY-HAND-RULE-CONFLICT', { status: 'green', evidence: `upstream-replay: ${sha} src/loop-agent/bodies/autopsy.test.ts` }, 'OP');
  const item = listChecklist('9.9.9').items[0]!;
  expect(item.status).toBe('green');
  expect(item.evidence).toContain(`upstream-replay-receipt: commit=${sha} test=src/loop-agent/bodies/autopsy.test.ts`);
  expect(item.evidence).toContain('base=fail head=pass');
  expect(item.evidence).toContain('upstream-replay-failure: (fail)');
  expect(item.evidence!.split('\n').filter(line => line.startsWith('upstream-replay: '))).toHaveLength(1);
  expect(item.evidence!.split('\n').filter(line => line.startsWith('upstream-replay-receipt: '))).toHaveLength(1);
  expect(item.evidence!.split('\n').filter(line => line.startsWith('upstream-replay-failure: '))).toHaveLength(1);
  expect(() => setItem('9.9.9', item.id, { evidence: 'removed' }, 'OP')).toThrow('재생 영수를 제거할 수 없다');
  const evidence = item.evidence!;
  expect(() => setItem('9.9.9', item.id, { evidence: evidence.replace(/^upstream-replay-failure:.*$/m, 'upstream-replay-failure: forged') }, 'OP')).toThrow('재생 영수를 제거할 수 없다');
  expect(() => setItem('9.9.9', item.id, { evidence: evidence.replace(/^upstream-replay:.*$/m, 'upstream-replay: forged') }, 'OP')).toThrow('재생 영수를 제거할 수 없다');
}, 240_000);

test('a new check that passes on the historical commit does not permit completion', () => {
  root = mkdtempSync(join(tmpdir(), 'upstream-replay-'));
  setElanousConfigDir(root);
  const sha = 'c8531082d63ba0ba08357b2dd4715b29600e5975';
  const dir = join(process.cwd(), '.elanous-test');
  mkdirSync(dir, { recursive: true });
  const filename = `upstream-no-catch-${process.pid}.test.ts`;
  const path = join(dir, filename);
  writeFileSync(path, "import { test, expect } from 'bun:test'; test('does not catch', () => expect(1).toBe(1));\n");
  try {
    addItem('9.9.9', { id: 'AUTOPSY-HAND-RULE-CONFLICT', title: 'hand repair' });
    expect(() => setItem('9.9.9', 'AUTOPSY-HAND-RULE-CONFLICT', { status: 'done', evidence: `upstream-replay: ${sha} .elanous-test/${filename}` }, 'OP')).toThrow('과거 실패를 잡지 못했다');
    expect(listChecklist('9.9.9').items[0]?.status).toBe('yellow');
  } finally { rmSync(path, { force: true }); }
}, 240_000);

test('an unchanged old check cannot count as a repair replay', () => {
  root = mkdtempSync(join(tmpdir(), 'upstream-replay-'));
  setElanousConfigDir(root);
  const sha = 'c8531082d63ba0ba08357b2dd4715b29600e5975';
  addItem('9.9.9', { id: 'AUTOPSY-HAND-RULE-CONFLICT', title: 'hand repair' });
  expect(() => setItem('9.9.9', 'AUTOPSY-HAND-RULE-CONFLICT', { status: 'done', evidence: `upstream-replay: ${sha} src/release-loop/checklist.test.ts` }, 'OP')).toThrow('새로 만들거나 변경한 검사가 아니다');
  expect(listChecklist('9.9.9').items[0]?.status).toBe('yellow');
});
