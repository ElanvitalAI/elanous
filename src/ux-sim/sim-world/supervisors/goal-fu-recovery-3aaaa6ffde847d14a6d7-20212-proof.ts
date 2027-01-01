// A synthetic receipt cannot establish the state of a live pull request.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as publicationProof } from './goal-fu-recovery-f568b7629620b56238c1-20029-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-3AAAA6FFDE847D14A6D7-20212-PROOF',
  title: 'Land guard tests and landing evidence survive the recorded failure',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const tmp = join(ctx.universeRoot!, 'test-tmp');
    mkdirSync(tmp, { recursive: true });
    // source: 내부 문서 `SIMKIT` — allow the focused child test to complete and surface its own failure.
    const test = spawnSync(process.execPath, ['test', 'src/cli/pr-cli-base-guard.test.ts'], {
      cwd: repo, encoding: 'utf8', timeout: 120_000, env: { ...process.env, TMPDIR: tmp },
    });
    const output = `${test.stdout ?? ''}${test.stderr ?? ''}`;
    if (test.status !== 0 || !output.includes('24 pass') || !output.includes('0 fail')) {
      return simWorldFailure(`focused land tests failed: ${output.slice(-3000)} ${test.error ?? ''}`);
    }
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 62518, head: 'b'.repeat(40), receiptHead: 'a'.repeat(40), focused: { pass: 24, fail: 0 } });
      await world.tick();
      if (world.lastClass(62518) !== 'stale-head' || world.merges.size !== 0) {
        return simWorldFailure(`old receipt was admitted: ${JSON.stringify(world.ledger())}`);
      }
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      if (world.merges.get(62518) !== 1 || world.violations.length !== 0) {
        return simWorldFailure(`repaired head did not land exactly once: ${JSON.stringify(world.ledger())}`);
      }
      ctx.recorder.event('land-guard.recovery', { focusedPass: 24, stale: 'blocked', greenMerges: 1 });
    } finally { world.dispose(); }
    return await publicationProof[0]!.run(ctx);
  },
}];
