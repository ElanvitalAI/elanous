import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removedCwdProcesses } from './hygiene.js';

test('reports deleted cwd with host and owner without reporting live cwd on repeated reads', () => {
  const root = mkdtempSync(join(tmpdir(), 'removed-cwd-'));
  try {
    for (const pid of [12, 13]) mkdirSync(join(root, String(pid)));
    symlinkSync('/gone (deleted)', join(root, '12', 'cwd'));
    symlinkSync('/live', join(root, '13', 'cwd'));
    const deps = { platform: 'linux', procRoot: root, ps: () => '12 alice 0\n13 bob 5\n' };
    for (const host of ['aws8', 'aws9']) for (let n = 0; n < 2; n++) {
      expect(removedCwdProcesses(host, deps)).toEqual({ processes: [{ host, pid: 12, owner: 'alice', ageSeconds: 0 }], errors: [] });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('unknown inventory, malformed rows, failed reads and unsupported OS are not success', () => {
  const root = mkdtempSync(join(tmpdir(), 'removed-cwd-'));
  try {
    for (const ps of [() => '', () => { throw Error('timeout'); }, () => 'broken\n1 unknown nope', () => '42 alice 5']) {
      const result = removedCwdProcesses('host', { platform: 'linux', procRoot: root, ps });
      expect(result.processes).toEqual([]);
      expect(result.errors.length === 0).toBe(false);
    }
    expect(removedCwdProcesses('host', { platform: 'darwin' }).errors.length === 0).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
