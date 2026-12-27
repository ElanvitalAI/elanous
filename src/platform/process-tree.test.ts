import { expect, spyOn, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as shells from './default-shell.js';
import { anyProcessStartMs, killTree, needsShellMessage, runnerShell, treeProcessStartMs } from './process-tree.js';

test('taskkill uses a literal PID, skips unsafe PIDs and falls back on failure', () => {
  const calls: unknown[] = [];
  const deps = { platform: 'win32' as const, spawnSync: (file: string, args: string[]) => {
    calls.push([file, ...args]);
    return { status: 1 };
  }, fallback: () => calls.push('fallback') };
  for (const pid of [undefined, -1, 0, 1, 2.5, Infinity, 321]) killTree(pid, 'SIGTERM', deps);
  expect(calls).toEqual([['taskkill', '/T', '/F', '/PID', '321'], 'fallback']);
});

test('POSIX signals the group, falling back only when the group is gone', () => {
  const calls: unknown[] = [];
  killTree(321, 'SIGKILL', { platform: 'linux', kill(pid, signal) {
    calls.push([pid, signal]); throw new Error('gone');
  }, fallback: () => calls.push('fallback') });
  expect(calls).toEqual([[-321, 'SIGKILL'], 'fallback']);
  expect(runnerShell('bash', { platform: 'darwin', existsSync: p => p === '/bin/sh' })).toEqual({ found: false, reason: 'needs-sh' });
  expect(needsShellMessage()).toBeTruthy();
});

test.skipIf(process.platform === 'win32')('runnerShell skips missing and non-executable POSIX candidates without throwing', () => {
  const root = mkdtempSync(join(tmpdir(), 'runner-shell-'));
  const lookup = shells.scriptShell;
  const errors: string[] = [];
  // Redirect policy paths to real files and record errors before shellLookup can catch a throw.
  const spy = spyOn(shells, 'scriptShell').mockImplementation(deps => lookup({
    ...deps, existsSync(path) {
      try {
        return deps!.existsSync!(join(root, path));
      } catch (error) {
        errors.push((error as NodeJS.ErrnoException).code ?? String(error));
        throw error;
      }
    },
  }));
  try {
    mkdirSync(join(root, 'usr/bin'), { recursive: true });
    const second = join(root, 'usr/bin/bash');
    writeFileSync(second, '', { mode: 0o600 });
    expect(runnerShell('bash', { platform: 'linux' })).toEqual({ found: false, reason: 'needs-sh' });
    expect(errors).toEqual([]);

    chmodSync(second, 0o700);
    expect(runnerShell('bash', { platform: 'linux' })).toEqual({ found: true, path: '/usr/bin/bash', args: ['-c'] });
  } finally {
    spy.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test('native process identity converts Windows FILETIME and rejects missing or truncated PIDs', () => {
  const deps = { platform: 'win32' as const, creationTime: (pid: number) => pid === 321 ? 133444736001230000n : null };
  expect(treeProcessStartMs(321, deps)).toBe(1700000000123);
  expect(treeProcessStartMs(322, deps)).toBeNull();
  expect(treeProcessStartMs(0x100000141, deps)).toBeNull();
});

test('taskkill failures propagate for external stop, already gone is safe', () => {
  const stop = (status: number) => killTree(321, 'SIGTERM', { platform: 'win32', spawnSync: () => ({ status }) });
  expect(() => stop(1)).toThrow('taskkill exit 1');
  expect(() => stop(128)).not.toThrow();
});

test('windowsCreationTime returns null when GetProcessTimes reports a non-zero exitTime and closes handles', () => {
  const closed: string[] = [];
  const dllPaths: string[] = [];
  const makeKernel = (created: bigint, exited: bigint) => (dllPath: string) => {
    dllPaths.push(dllPath);
    return {
      symbols: {
        OpenProcess: (_access: number, _inherit: number, pid: number) => pid === 321 ? 99n : 0n,
        GetProcessTimes: (_h: unknown, c: BigUint64Array, e: BigUint64Array) => {
          c[0] = created;
          e[0] = exited;
          return 1;
        },
        CloseHandle: () => { closed.push('handle'); return 1; },
      },
      close: () => { closed.push('lib'); },
    };
  };
  const winEnv = { ...process.env, NODE_ENV: 'test', SystemRoot: 'C:\\Windows' };
  const live = treeProcessStartMs(321, {
    platform: 'win32',
    env: winEnv,
    openKernel32: makeKernel(133444736001230000n, 0n),
  });
  expect(live).toBe(1700000000123);

  const exited = treeProcessStartMs(321, {
    platform: 'win32',
    env: winEnv,
    openKernel32: makeKernel(133444736001230000n, 133444736009990000n),
  });
  expect(exited).toBeNull();
  expect(dllPaths).toEqual(['C:\\Windows\\System32\\kernel32.dll', 'C:\\Windows\\System32\\kernel32.dll']);
  expect(closed).toEqual(['handle', 'lib', 'handle', 'lib']);
});

test('a program this account may not open says when it began through the list of programs', () => {
  const row = (pid: number, ms: number, next: number): Buffer => {
    const b = Buffer.alloc(0x108);
    b.writeUInt32LE(next, 0); b.writeBigInt64LE((BigInt(ms) + 11644473600000n) * 10000n, 0x20); b.writeBigUInt64LE(BigInt(pid), 0x50);
    return b;
  };
  const list = Buffer.concat([row(4, 1, 0x108), row(9028, 1700000000123, 0x108), row(9100, 1700000000999, 0)]);
  const deps = { platform: 'win32' as const, creationTime: () => null, programList: () => list };
  expect(anyProcessStartMs(9028, deps)).toBe(1700000000123);
  expect(anyProcessStartMs(9100, deps)).toBe(1700000000999);
  expect(anyProcessStartMs(77, deps)).toBeNull();
  expect(anyProcessStartMs(9100, { ...deps, programList: () => list.subarray(0, 0x120) })).toBeNull();
  expect(anyProcessStartMs(9028, { ...deps, programList: () => null })).toBeNull();
  expect(anyProcessStartMs(9028, { ...deps, programList: () => { throw new Error('no ntdll'); } })).toBeNull();
  // what may be opened is not looked up in the list
  expect(anyProcessStartMs(9028, { ...deps, creationTime: () => (5n + 11644473600000n) * 10000n, programList: () => { throw new Error('asked'); } })).toBe(5);
});
