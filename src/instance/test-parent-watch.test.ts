import { describe, expect, test } from 'bun:test';
import { prodInstanceRoot } from './resolve.js';
import { installTestParentWatch, shouldWatchTestParent } from './test-parent-watch.js';

const opsRoot = prodInstanceRoot();

describe('shouldWatchTestParent', () => {
  test('activates for test-launched command in its own test directory', () => {
    expect(shouldWatchTestParent({
      argv: ['bun', 'bin/elanous.mjs', '--test-state-dir', '/tmp/test-dir-1', 'land', 'graph', 'tick'],
      env: { NODE_ENV: 'test' },
      pid: 2000,
      isSessionLeader: () => false,
    })).toBe(true);
    expect(shouldWatchTestParent({
      argv: ['bun', 'bin/elanous.mjs', '--test', 'status'],
      env: { NODE_ENV: 'test' },
      cwd: process.cwd(),
      pid: 2001,
      isSessionLeader: () => false,
    })).toBe(true);
  });

  test('skips human and operational processes without test signals or test directory', () => {
    expect(shouldWatchTestParent({
      argv: ['bun', 'bin/elanous.mjs', 'land', 'graph', 'tick'],
      env: {},
      pid: 2002,
      isSessionLeader: () => false,
    })).toBe(false);
    expect(shouldWatchTestParent({
      argv: ['bun', 'bin/elanous.mjs', '--config-dir', opsRoot, 'land', 'graph', 'tick'],
      env: {},
      pid: 2003,
      isSessionLeader: () => false,
    })).toBe(false);
    expect(shouldWatchTestParent({
      argv: ['bun', 'bin/elanous.mjs', '--config-dir', opsRoot, 'status'],
      env: { NODE_ENV: 'test' },
      pid: 2004,
      isSessionLeader: () => false,
    })).toBe(false);
  });

  test('skips intentionally detached processes', () => {
    expect(shouldWatchTestParent({
      argv: ['bun', 'bin/elanous.mjs', '--test-state-dir', '/tmp/test-dir-1', 'nexus', 'run'],
      env: { NODE_ENV: 'test', ELANOUS_NEXUS_BG_PARENT: '1' },
      pid: 2005,
      isSessionLeader: () => false,
    })).toBe(false);
    expect(shouldWatchTestParent({
      argv: ['bun', 'bin/elanous.mjs', '--test-state-dir', '/tmp/test-dir-1', 'land', 'graph', 'tick'],
      env: { NODE_ENV: 'test', ELANOUS_DETACHED: '1' },
      pid: 2006,
      isSessionLeader: () => false,
    })).toBe(false);
    expect(shouldWatchTestParent({
      argv: ['bun', 'bin/elanous.mjs', '--test-state-dir', '/tmp/test-dir-1', 'land', 'graph', 'tick'],
      env: { NODE_ENV: 'test' },
      pid: 2007,
      isSessionLeader: () => true,
    })).toBe(false);
  });
});

describe('installTestParentWatch', () => {
  test('stays active without exiting while parent is alive, and exits with logged reason once parent disappears', () => {
    let alive = true;
    let currentPpid = 1000;
    const stderrLines: string[] = [];
    const diagnostics: Record<string, unknown>[] = [];
    const exitCodes: number[] = [];

    const handle = installTestParentWatch({
      argv: ['bun', 'bin/elanous.mjs', '--test-state-dir', '/tmp/test-dir-1', 'land', 'graph', 'tick'],
      env: { NODE_ENV: 'test' },
      pid: 2000,
      ppid: () => currentPpid,
      isAlive: () => alive,
      isSessionLeader: () => false,
      pollMs: 60_000,
      writeStderr: (text) => stderrLines.push(text),
      recordDiagnostic: (data) => diagnostics.push(data),
      exit: (code) => exitCodes.push(code),
    });

    try {
      expect(handle.active).toBe(true);
      expect(handle.checkNow()).toBe(false);
      expect(exitCodes).toEqual([]);
      expect(stderrLines).toEqual([]);

      alive = false;
      currentPpid = 1;
      expect(handle.checkNow()).toBe(true);
      expect(exitCodes).toEqual([1]);
      expect(stderrLines.length).toBe(1);
      expect(stderrLines[0]).toContain('[test-parent-watch] exiting: parent test process 1000 disappeared');
      expect(diagnostics.length).toBe(1);
      expect(diagnostics[0]?.initialParentPid).toBe(1000);
      expect(diagnostics[0]?.currentPpid).toBe(1);
      // Repeated check after exit is a no-op.
      expect(handle.checkNow()).toBe(false);
      expect(exitCodes).toEqual([1]);
    } finally {
      handle.stop();
    }
  });
});
