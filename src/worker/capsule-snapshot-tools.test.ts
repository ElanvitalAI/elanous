import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import isolationPolicy from '../../graphs/policies/capsule-isolation.yaml';
import { runSnapshotTool } from './capsule-snapshot-tools.js';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'capsule-snapshot-tools-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

test('truncated Read names the next offset and resumes at the following line', () => {
  writeFileSync(join(root, 'lines.txt'), 'zero\none\ntwo\nthree\nfour');
  // 출처: #50092 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  expect(runSnapshotTool(root, 'Read', { file_path: 'lines.txt', offset: 1, limit: 2 }))
    .toBe('one\ntwo\n[truncated: 2 more lines, continue with offset 3]');
  // 출처: #50092 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  expect(runSnapshotTool(root, 'Read', { file_path: 'lines.txt', offset: 3, limit: 1 }))
    .toBe('three\n[truncated: 1 more lines, continue with offset 4]');
});

test('truncated ListDir does not offer an offset', () => {
  for (let i = 0; i <= isolationPolicy.snapshot_tools.max_lines; i++) {
    writeFileSync(join(root, `file-${i}`), '');
  }
  expect(runSnapshotTool(root, 'ListDir', {})).toEndWith('[truncated: 1 more lines]');
});

test('inverted Glob pattern is refused', () => {
  writeFileSync(join(root, 'example.txt'), 'needle');
  expect(runSnapshotTool(root, 'Glob', { pattern: '!*.ts' })).toBeNull();
});

test('inverted Grep glob is refused', () => {
  writeFileSync(join(root, 'example.txt'), 'needle');
  expect(runSnapshotTool(root, 'Grep', { pattern: 'needle', glob: '!*.ts' })).toBeNull();
});

test('normal Glob and Grep still match', () => {
  writeFileSync(join(root, 'example.txt'), 'needle\nother');
  writeFileSync(join(root, 'example.ts'), 'needle');
  expect(runSnapshotTool(root, 'Glob', { pattern: '*.txt' })).toBe('example.txt');
  expect(runSnapshotTool(root, 'Grep', { pattern: 'needle', glob: '*.txt' })).toBe('example.txt:1:needle');
});
