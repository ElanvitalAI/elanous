import { test, expect } from 'bun:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { decodeInstallResult, runOfficeRollout } from '../../../platform/office-rollout.js';
import { simWorldScenarios } from './GOAL-OFFICE-ROLLOUT-SIM-EDGE-PACK-PROOF.js';

test('regular and linked checkout markers reject rollout storage before reading inventory', async () => {
  for (const linked of [true, false]) {
    const root = mkdtempSync(resolve(tmpdir(), 'rollout-storage-'));
    try {
      const marker = resolve(root, '.git');
      if (linked) writeFileSync(marker, 'gitdir: elsewhere');
      else {
        mkdirSync(marker);
        writeFileSync(resolve(marker, 'HEAD'), 'ref: refs/heads/main');
      }
      await expect(runOfficeRollout({ root })).rejects.toThrow('outside git');
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('native errors are scoped to setup failures', () => {
  const decode = (win32: number, reason = 'install-failed') =>
    decodeInstallResult(JSON.stringify({ status: 'failed', reason, win32 })).reason;
  expect(decode(39)).toBe('install-disk');
  expect(decode(226)).toBe('av-blocked');
  expect(decode(5)).toBe('install-failed');
  expect(decode(225, 'doctor-failed')).toBe('doctor-failed');
});

// Keep the full SimKit kernel out of the changed-file typecheck, as in the supervisor pack.
test('all five desktop rollout edges pass both SimKit engines', async () => {
  const ids = simWorldScenarios.map(s => s.id);
  expect(new Set(ids).size).toBe(5);
  const script = `
    import assert from 'node:assert/strict';
    import { mkdtempSync, rmSync } from 'node:fs';
    import { tmpdir } from 'node:os';
    import { join, resolve } from 'node:path';
    import { runSimWorldPackInProcess } from './src/ux-sim/sim-world/kernel.ts';
    const root = mkdtempSync(join(tmpdir(), 'rollout-edges-'));
    const packRoot = resolve('src/ux-sim/worlds');
    try {
      for (const only of ${JSON.stringify(ids)}) {
        const result = await runSimWorldPackInProcess({ world: 'desktop', packRoot,
          only, seed: 1, engine: 'both', runDir: join(root, only), expectBaseFile: null,
          expectFile: join(packRoot, 'expect/desktop/GOAL-OFFICE-ROLLOUT-SIM-EDGE-PACK-PROOF.json') });
        assert.deepEqual(result.rows.map(r => [r.engine, r.actual, r.verdict]),
          [['legacy','pass','pass'], ['graph','pass','pass']], JSON.stringify(result.rows));
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  `;
  await promisify(execFile)(process.execPath, ['--eval', script], { cwd: resolve(import.meta.dir, '../../../..') });
}, 35000);
