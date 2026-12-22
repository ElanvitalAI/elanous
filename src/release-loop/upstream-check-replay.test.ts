import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import * as replay from './upstream-check-replay.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { addItem, listChecklist, setItem } from './checklist.js';

const realReplay = replay.replayUpstreamCheck;
let replaySpy: { mockRestore(): void } | undefined;
let root = '';
afterEach(() => { replaySpy?.mockRestore(); replaySpy = undefined; resetElanousConfigDir(); if (root) rmSync(root, { recursive: true, force: true }); root = ''; });

// Exercise real archives, dependency comparison, Bun assertions and receipts in a
// tiny repository. A moving product checkout cannot replay an old dependency tree.
function replayFixture() {
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'node_modules'), { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ private: true }));
  writeFileSync(join(repo, 'bun.lock'), '{}\n');
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
  writeFileSync(join(repo, 'value.ts'), 'export const value = false;\n');
  const check = "import { expect, test } from 'bun:test'; import { value } from './value'; test('repair catches historical defect', () => expect(value).toBe(true));\n";
  const unchanged = "import { expect, test } from 'bun:test'; test('unchanged', () => expect(true).toBe(true));\n";
  writeFileSync(join(repo, 'repair.test.ts'), check.replace('toBe(true)', 'toBe(false)'));
  writeFileSync(join(repo, 'unchanged.test.ts'), unchanged);
  git('init', '-q');
  git('add', 'package.json', 'bun.lock', '.gitignore', 'value.ts', 'repair.test.ts', 'unchanged.test.ts');
  git('-c', 'user.name=Replay Fixture', '-c', 'user.email=replay@example.test', 'commit', '-qm', 'historical fixture');
  const sha = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'value.ts'), 'export const value = true;\n');
  writeFileSync(join(repo, 'repair.test.ts'), check);
  // Only select the test repository; the complete replay implementation still runs.
  replaySpy = spyOn(replay, 'replayUpstreamCheck').mockImplementation(evidence => realReplay(evidence, repo));
  return { repo, sha };
}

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
  const { sha } = replayFixture();
  addItem('9.9.9', { id: 'AUTOPSY-HAND-RULE-CONFLICT', title: 'hand repair', source: 'loop:autopsy cell:EXAMPLE' });
  setItem('9.9.9', 'AUTOPSY-HAND-RULE-CONFLICT', { status: 'green', evidence: `upstream-replay: ${sha} repair.test.ts` }, 'OP');
  const item = listChecklist('9.9.9').items[0]!;
  expect(item.status).toBe('green');
  expect(item.evidence).toContain(`upstream-replay-receipt: commit=${sha} test=repair.test.ts`);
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
  const { sha, repo } = replayFixture();
  const dir = join(repo, '.elanous-test');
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
  const { sha } = replayFixture();
  addItem('9.9.9', { id: 'AUTOPSY-HAND-RULE-CONFLICT', title: 'hand repair' });
  expect(() => setItem('9.9.9', 'AUTOPSY-HAND-RULE-CONFLICT', { status: 'done', evidence: `upstream-replay: ${sha} unchanged.test.ts` }, 'OP')).toThrow('새로 만들거나 변경한 검사가 아니다');
  expect(listChecklist('9.9.9').items[0]?.status).toBe('yellow');
});
