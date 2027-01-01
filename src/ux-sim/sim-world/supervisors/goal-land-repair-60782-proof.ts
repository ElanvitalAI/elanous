import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-60782-PROOF',
  title: 'PR #60782 keepalive scene and always-ratchets stay green on the merged main head',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-60782-scene-'));
    try {
      const keepalive = await runSimWorlds({
        worldId: 'ops',
        seed: 1,
        engine: 'both',
        only: 'BROWSER-LOGIN-SESSION-KEEPALIVE',
        stateRoot,
        runId: 'land-repair-60782-keepalive',
        expectBaseFile: null,
        isolate: 'inline',
      });
      if (!keepalive.ok || keepalive.scenarios.length !== 2 || keepalive.scenarios.some(row => row.verdict !== 'pass')) {
        return simWorldFailure('BROWSER-LOGIN-SESSION-KEEPALIVE did not pass on both engines', JSON.stringify(keepalive.scenarios));
      }
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }

    const ratchetCheck = spawnSync(
      process.execPath,
      ['test', '--timeout', '60000', 'scripts/ratchets/sim-pack-scene-has-expect.test.ts', 'scripts/ratchets/sim-pack-no-duplicate-scene.test.ts'],
      { cwd: root, encoding: 'utf8', timeout: 120_000 },
    );
    const output = ratchetCheck.stdout + ratchetCheck.stderr;
    if (ratchetCheck.status !== 0 || !output.includes('0 fail')) {
      return simWorldFailure('The sim-pack ratchet check did not pass', output.slice(-4000));
    }

    ctx.recorder.event('land-repair-60782', { keepaliveEngines: 2, ratchetFiles: 2, status: 'passed' });
    return { ok: true };
  },
}];
