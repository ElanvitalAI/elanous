import { expect, test } from 'bun:test';
import { constants, fstatSync, openSync } from 'node:fs';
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
