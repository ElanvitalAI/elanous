// PREGATE-MERGE-RED-ASKS-AGAIN — «does not merge with main» is true of one main. When main has moved on and the conflict is gone, the
// same head is checked anew; a head that still conflicts, or that broke a step of its own, keeps its red.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const fixture = resolve(import.meta.dir, '../../../../seat-state/RES/tools/test_pregate_merge_red_asks_again.py');
interface Attempt { rc: number; dispatches: string[]; status?: string | null }

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-MERGE-RED-ASKS-AGAIN',
  title: 'A red for not merging with main is asked again once main no longer conflicts; a red of the change itself stands',
  async run(ctx) {
    const run = spawnSync('python3', ['-B', fixture, ctx.universeRoot], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.error?.message ?? run.stderr);
    const seen = JSON.parse(run.stdout) as Record<string, { first: Attempt; again: Attempt; after: Attempt }>;
    ctx.recorder.event('sup:pregate-merge-red', { seen });
    for (const [name, { first }] of Object.entries(seen)) assert.deepEqual([first.rc, first.dispatches], [1, ['defective-host']], name);
    // The server is not to blame: it may be asked again. After the green the head is not checked a third time.
    assert.deepEqual([seen.gone!.again.rc, seen.gone!.again.dispatches.length, seen.gone!.again.status], [0, 1, 'LIGHT_PASS_NOT_FULL_GATE']);
    assert.deepEqual([seen.gone!.after.rc, seen.gone!.after.dispatches], [0, []]);
    for (const name of ['still', 'own-fault', 'unreadable']) for (const next of [seen[name]!.again, seen[name]!.after])
      assert.deepEqual([next.rc, next.dispatches], [1, []], name);
    return { ok: true };
  },
}];
