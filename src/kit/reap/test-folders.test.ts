import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readMacProcesses, processText, runTestFolders, loadTestFolderPolicy } from './test-folders.js';

describe('macOS process reading', () => {
  test('combines commands, environments and open files', () => {
    const read = ((_command: string, args: string[]) => ({ status: 0, stdout: args.includes('ps') ? '42 bun TMPDIR=/run-a/tmp' : 'p42\nn/run-a/file', stderr: '' })) as never;
    expect(readMacProcesses(true, read).stdout).toContain('TMPDIR=/run-a/tmp');
    expect(readMacProcesses(true, read).stdout).toContain('/run-a/file');
  });
  test('refuses if either command fails or reports an error', () => {
    const read = ((_command: string, args: string[]) => ({ status: args.includes('lsof') ? 1 : 0, stdout: '', stderr: '' })) as never;
    expect(() => processText(root => readMacProcesses(root, read))).toThrow('not every process');
  });
});

test('a timed out pass resumes after the oldest run', () => {
  const root = mkdtempSync(join(tmpdir(), 'body-reap-'));
  try {
    const runs = join(root, 'elans/runs'), old = new Date('2020-01-01'), newer = new Date('2021-01-01');
    for (const [name, date] of [['old', old], ['new', newer]] as const) {
      const tmp = join(runs, name, 'bodies/b/tmp/elanous-test-one');
      mkdirSync(tmp, { recursive: true });
      writeFileSync(join(tmp, 'data'), 'x');
      utimesSync(join(tmp, 'data'), date, date); utimesSync(tmp, date, date); utimesSync(join(runs, name), date, date);
    }
    const second = 1;
    const policy = { roots: [], name_prefixes: ['elanous-test-'], idle_hours: second, max_seconds: second, batch: second };
    let time = Date.parse('2026-01-01');
    const deps = { now: () => time, uid: process.getuid!(), inUse: () => { time += 2000; return ''; }, freeBytes: () => 0 };
    const first = runTestFolders({ apply: true, policy, stateRoot: root }, deps);
    expect(first.stopped).toBe('time limit');
    expect(first.folders[0]).toContain('/old/');
    const next = runTestFolders({ apply: true, policy, stateRoot: root, cursor: first.cursor }, { ...deps, now: () => Date.parse('2026-01-01') });
    expect(next.folders[0]).toContain('/new/');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('listing stops and resumes, and preview ignores a saved cursor', () => {
  const root = mkdtempSync(join(tmpdir(), 'body-scan-'));
  try {
    const date = new Date('2020-01-01'), runs = join(root, 'elans/runs');
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const dir = join(runs, name, 'bodies/body/tmp/elanous-test-data');
      mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'data'), name);
      utimesSync(join(dir, 'data'), date, date); utimesSync(dir, date, date); utimesSync(join(runs, name), date, date);
    }
    const second = 1, policy = { roots: [], name_prefixes: ['elanous-test-'], idle_hours: second, max_seconds: second, batch: second };
    let calls = 0;
    const now = Date.parse('2026-01-01'), deps = { now: () => now + (calls++ >= 6 ? 2000 : 0), uid: process.getuid!(), inUse: () => '', freeBytes: () => 0 };
    const first = runTestFolders({ apply: true, policy, stateRoot: root }, deps);
    expect(first.stopped).toBe('time limit');
    expect(first.removed).toBe(0);
    expect(JSON.parse(first.cursor!).phase).toBe('scan');
    const preview = runTestFolders({ apply: false, policy, stateRoot: root, cursor: first.cursor }, { ...deps, now: () => now });
    expect(preview.folders).toHaveLength(6);
    let cursor = first.cursor, removed = 0;
    for (let pass = 0; cursor && pass < 20; pass++) { // 출처: src/kit/reap/test-folders.test.ts synthetic six-run fixture
      calls = 0;
      const result = runTestFolders({ apply: true, policy, stateRoot: root, cursor }, deps);
      removed += result.removed; cursor = result.cursor;
    }
    expect(cursor).toBeUndefined();
    expect(removed).toBe(6);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the pass requires an explicit instance root', () => {
  expect(() => runTestFolders({ apply: true, policy: {} } as never)).toThrow('stateRoot is required');
});

test('macrophage-hygiene.yaml test_folders policy loads and includes elt-', () => {
  const policy = loadTestFolderPolicy();
  expect(policy.name_prefixes).toContain('elt-');
});
