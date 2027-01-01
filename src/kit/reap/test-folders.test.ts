import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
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

test('the folder of a landing check goes only when its own mark says that check is gone', () => {
  const root = mkdtempSync(join(tmpdir(), 'check-scratch-'));
  try {
    const now = Date.parse('2026-12-29T12:00:00Z'), hour = 3_600_000;
    const lay = (name: string, mark: Record<string, unknown> | string | null, hours = 7) => {
      const dir = join(root, name), at = new Date(now - hours * hour);
      mkdirSync(join(dir, 'source'), { recursive: true });
      // the check's checkout is a worktree of the server's own copy, with key files that are test data
      writeFileSync(join(dir, 'source/.git'), 'gitdir: /home/x/repo.git/worktrees/source1'); writeFileSync(join(dir, 'source/sample.pem'), 'x');
      if (mark !== null) writeFileSync(join(dir, '.owner'), typeof mark === 'string' ? mark : JSON.stringify({ tool: 'A161', actualHost: hostname(), runnerPid: 41, rawDir: dir, ...mark }));
      for (const f of ['source/.git', 'source/sample.pem', ...(mark === null ? [] : ['.owner']), 'source', '']) utimesSync(join(dir, f), at, at);
      return dir;
    };
    const gone = lay('res-a161-aaaaaaaa', {});
    const stays = [lay('res-a161-bbbbbbbb', { runnerPid: 42 }), lay('res-a161-cccccccc', null), lay('res-a161-dddddddd', { rawDir: gone }), lay('res-a161-eeeeeeee', { actualHost: 'another' }),
      lay('res-a161-ffffffff', 'cut off in the mid'), lay('res-a161-mine-by-hand', {}), lay('res-a161-gggggggg', {}, 5), lay('res-a161-hhhhhhhh', {})];
    const policy = { ...loadTestFolderPolicy(), roots: [root], work_roots: [], sim_roots: [] };
    const r = runTestFolders({ apply: true, policy, stateRoot: join(root, 'state') }, { now: () => now, uid: process.getuid!(), inUse: () => 'cwd=/tmp/res-a161-hhhhhhhh', freeBytes: () => 0, alive: pid => pid === 42 });
    expect(r.folders).toEqual([gone]);
    expect(existsSync(gone)).toBe(false);
    expect(stays.every(dir => existsSync(join(dir, 'source/.git')))).toBe(true);
    expect(r.kept).toEqual({ 'its check still runs': 1, 'check folder without its mark': 5, 'used lately': 1, 'in use': 1 });
  } finally { rmSync(root, { recursive: true, force: true }); }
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

test('TEST-FOLDERS-IN-WORK-FOLDERS: they go when the work folder has no running body; its own files stay, and what a made-up world holds is no reason to keep one', () => {
  const root = mkdtempSync(join(tmpdir(), 'work-tests-'));
  try {
    const old = new Date('2020-01-01'), work = join(root, 'work');
    const put = (at: string, name: string, text = 'x') => {
      const file = join(work, at, name); mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text);
      for (let p = file; p !== work; p = join(p, '..')) utimesSync(p, old, old);
      return file;
    };
    put('fc-1/tree', 'src/a.ts'); put('fc-1/tree/.elanous-test', 'config.json'); put('fc-1/tree/.elanous-test/elt-1-a', 'data');
    put('fc-1/tree/.elanous-test/elt-2-b/sim-world/.universe/S/home', '.codex/auth.json', '{}'); put('fc-1/tree/.elanous-test/elt-2-b/sim-world/.universe/S/repo/.git', 'HEAD');
    put('fc-1/tree/.elanous-test/elt-2-b/sim-world/.universe/S/repo/.git', 'config', 'url = https://github.com/x/y');
    put('fc-1/tree/.elanous-test/elt-3-c', 'auth.json', '{}');   // a login that no scene made stays
    put('fc-2/tree/.elanous-test/elt-4-d', 'data');              // a body runs in this work folder
    const one = 1, policy = { roots: [], work_roots: [work], name_prefixes: ['elt-'], idle_hours: one, max_seconds: one, batch: one };
    const deps = { now: () => Date.parse('2026-01-01'), uid: process.getuid!(), inUse: () => `bun ${join(work, 'fc-2')}/launch.sh`, freeBytes: () => 0 };
    const seen = runTestFolders({ apply: false, policy, stateRoot: root }, deps);
    expect(seen.folders.map(f => f.slice(work.length + 1))).toEqual(['fc-1/tree/.elanous-test/elt-1-a', 'fc-1/tree/.elanous-test/elt-2-b']);
    const done = runTestFolders({ apply: true, policy, stateRoot: root }, deps);
    expect([done.removed, done.kept]).toEqual([2, { 'login or key file': 1, 'in use': 1 }]);
    expect(['fc-1/tree/src/a.ts', 'fc-1/tree/.elanous-test/config.json', 'fc-1/tree/.elanous-test/elt-3-c/auth.json', 'fc-2/tree/.elanous-test/elt-4-d/data', 'fc-1/tree/.elanous-test/elt-1-a', 'fc-1/tree/.elanous-test/elt-2-b']
      .map(f => existsSync(join(work, f)))).toEqual([true, true, true, true, false, false]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
