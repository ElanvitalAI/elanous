import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('PR #54305 proof keeps both desktop probe behaviors and lands only on a green same-head receipt', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-54305-'));
  try {
    const env: Record<string, string> = {};
    for (const key of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL']) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }
    env.ELANOUS_STATE_DIR = stateRoot;
    env.ELANOUS_STATE_DIR_SOURCE = 'derived';
    const run = spawnSync(process.execPath, [
      resolve(import.meta.dir, '../../scripts/sim-ci-check.ts'),
      '--suite', 'supervisors', '--only', 'GOAL-LAND-REPAIR-54305-PROOF', '--engine', 'both', '--seed', '1',
    ], { cwd: resolve(import.meta.dir, '../..'), env, encoding: 'utf8' });
    expect(run.status, run.stderr || run.stdout).toBe(0);
    const receipt = JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '{}') as { verdict?: string; counts?: { total?: number; pass?: number; blocking?: number } };
    expect(receipt).toMatchObject({ verdict: 'PASS', counts: { total: 2, pass: 2, blocking: 0 } });
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240_000);
