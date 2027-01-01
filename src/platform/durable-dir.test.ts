import { expect, test } from 'bun:test';
import { constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { openForFlush, syncDirectoryFd, syncParentDirectory } from './durable-dir.js';

test('Windows never opens or flushes a directory', () => {
  const denied = (): never => { throw new Error('EPERM'); };
  const deps = { platform: 'win32', open: denied, fsync: denied } as const;
  syncParentDirectory('file', deps);
  syncDirectoryFd(-1, deps);
});

// This probe opens a real directory descriptor, which Windows refuses.
test.skipIf(process.platform === 'win32')('POSIX preserves no-follow flags, propagates fsync errors and closes the parent', () => {
  let opened = -1;
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW;
  const failure = new Error('directory fsync failed');
  expect(() => syncParentDirectory(join(tmpdir(), 'file'), {
    platform: 'linux', flags,
    open(path, mode) {
      expect(path).toBe(resolve(tmpdir()));
      expect(mode).toBe(flags);
      return opened = openSync(path, mode);
    },
    fsync(fd) {
      expect(fd).toBe(opened);
      expect(fstatSync(fd).isDirectory()).toBe(true);
      throw failure;
    },
  })).toThrow(failure);
  expect(opened).not.toBe(-1);
  expect(() => fstatSync(opened)).toThrow();
});

test('POSIX open failure is observable', () => {
  expect(() => syncParentDirectory('file', {
    platform: 'darwin', open() { throw new Error('EACCES'); },
  })).toThrow('EACCES');
});

test('file flush requires write access on Windows and preserves POSIX read access', () => {
  for (const [platform, expected] of [['win32', 'r+'], ['linux', 'r'], ['darwin', 'r']] as const) {
    expect(openForFlush('file', {
      platform,
      open(path, flags) {
        expect(path).toBe('file');
        expect(flags).toBe(expected);
        return 42;
      },
    })).toBe(42);
  }
});

// 12-30, a clean Windows 11: a program died without a word after its first checkpoint, because it flushed its folder. Windows refuses to
// flush a folder, and a file opened only for reading. New code goes through syncDirectory · syncParentDirectory · openForFlush.
const HEADQUARTERS_ONLY = [ // these run on headquarters' Mac and its Linux servers · the list only gets shorter
  'src/kit/elan-organ/guardian-levers.ts', 'src/kit/elan-organ/guardian-pod-pool-gate.ts', 'src/kit/reap/worktree-reclaim.ts',
  'src/kit/smart-merge/v2.ts', 'src/land-graph/one-clone.ts', 'src/release-loop/waiver-events.ts',
  'src/task-orchestrator/surfaces/pod-warm-worker-pod.ts',
];
const GUARDED_HERE = ['src/platform/durable-dir.ts', 'src/nexus/config/secrets/file-backend.ts', 'src/seat-memory/memory-files.ts']; // skip it on Windows themselves

/** A handle opened with 'r' and flushed a few lines later. */
function flushesReadOnlyHandle(text: string): boolean {
  return [...text.matchAll(/(\w+) = (?:fs\.)?openSync\([^;\n]*, *'r'\);/g)].some((m) =>
    new RegExp(`\\b\\w*(?:[fF]sync|syncSecret)\\w*\\(${m[1]}\\)`).test(text.slice(m.index!, m.index! + 300)));
}

test('nobody flushes a folder, or a file opened for reading, without the shared doors', () => {
  expect(flushesReadOnlyHandle("const dir = openSync(dirname(file), 'r');\n  try { fsyncSync(dir); }")).toBe(true);
  expect(flushesReadOnlyHandle("const fd = openSync(tmp, 'w');\n  try { fsyncSync(fd); }")).toBe(false);
  const repo = resolve(import.meta.dir, '../..');
  const found = ['src', 'apps/desktop/src'].flatMap((root) => [...new Bun.Glob('**/*.ts').scanSync({ cwd: join(repo, root) })].map((path) => `${root}/${path}`))
    .filter((path) => !/\.test\.ts$|\/ux-sim\//.test(path)).filter((path) => { const text = readFileSync(join(repo, path), 'utf8'); return text.includes('sync') && flushesReadOnlyHandle(text); }).sort();
  expect(found).toEqual([...HEADQUARTERS_ONLY, ...GUARDED_HERE].filter((path) => path !== 'src/platform/durable-dir.ts').sort());
});
