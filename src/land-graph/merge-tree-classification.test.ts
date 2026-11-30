import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { detectStaleBaseRevert } from '../land-guard/stale-base-revert.js';
import { guardErrorClass } from './red-receipt.js';

test('real conflict and silent execution failure are distinguished end-to-end', () => {
  const dir = mkdtempSync(join(tmpdir(), 'merge-status-'));
  const oldPath = process.env.PATH;
  const run = (...args: string[]) => {
    const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`setup ${args}: ${r.stderr}`);
    return r.stdout.trim();
  };
  try {
    run('init', '-q'); run('config', 'user.email', 'test@example.invalid'); run('config', 'user.name', 'Test');
    writeFileSync(join(dir, 'conflict.txt'), 'base\n'); run('add', '.'); run('commit', '-qm', 'base');
    run('branch', 'side');
    writeFileSync(join(dir, 'conflict.txt'), 'main\n'); run('commit', '-qam', 'main');
    const main = run('rev-parse', 'HEAD');
    run('checkout', '-q', 'side'); writeFileSync(join(dir, 'conflict.txt'), 'side\n'); run('commit', '-qam', 'side');
    const head = run('rev-parse', 'HEAD');
    const capture = () => { try { detectStaleBaseRevert(dir, main, head); throw new Error('unexpected success'); } catch (e) { return `guard error: ${String(e)}`; } };
    const conflict = capture();
    expect(conflict).toContain(`--write-tree ${main} ${head} failed: exit=1 signal=none`);
    expect(conflict).toContain('conflict.txt');
    expect(guardErrorClass(conflict)).toBe('merge-conflict');
    // Simulate a real process exiting 2 with no stderr, while other git calls work.
    const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
    const bin = join(dir, 'bin'); mkdirSync(bin);
    const shim = join(bin, 'git');
    writeFileSync(shim, `#!/bin/sh\nif [ "$3" = merge-tree ]; then exit 2; fi\nexec "${realGit}" "$@"\n`); chmodSync(shim, 0o755);
    process.env.PATH = `${bin}:${oldPath}`;
    const failure = capture();
    expect(failure).toContain('failed: exit=2 signal=none stdout="" stderr=""');
    expect(guardErrorClass(failure)).toBe('gh-error');
    console.log(`real conflict: ${conflict}\nsilent failure: ${failure}`);
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
});
