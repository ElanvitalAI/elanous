import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './GOAL-JUDGE-BUTLER-SHARD-ELASTIC-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-BUTLER-SHARD-ELASTIC-THRESHOLD',
  title: 'Judge Butler scales decision workers at the yellow-cell threshold',
  async run(ctx) {
    // A repeated delivery at capacity must neither start a worker nor sign twice.
    const full = world(join(ctx.universeRoot, 'capacity'), 20, 0);
    const rows = [...full.cells.values()];
    const atLimit = await full.tick({}, [...rows, rows[0]!]);
    ctx.recorder.event('judge.capacity', { shards: atLimit.shards, writes: full.writes });
    if (atLimit.shards?.demand !== 20 || atLimit.shards.k !== 1 ||
        full.writes.length !== 20 || new Set(full.writes).size !== 20)
      return simWorldFailure('Expected one worker and 20 unique signatures after duplicate delivery');

    const burst = world(join(ctx.universeRoot, 'burst'), 21, 0);
    const { shards } = await burst.tick();
    ctx.recorder.event('judge.burst', { shards, writes: [...burst.writes] });
    if (shards?.demand !== 21 || shards.k !== 2 || shards.workers.length !== 2 ||
        shards.workers.some(w => !w.signed || w.claimed !== w.signed) ||
        burst.writes.length !== 21 || new Set(burst.writes).size !== 21)
      return simWorldFailure('Expected two active workers and 21 unique signatures');

    const drained = await burst.tick();
    ctx.recorder.event('judge.drain', { shards: drained.shards, signed: drained.signed });
    if (drained.shards?.demand !== 0 || drained.shards.k !== 1 ||
        drained.signed.length !== 0 || burst.writes.length !== 21)
      return simWorldFailure('Expected one idle worker and no repeat signatures after drain');
    return { ok: true };
  },
}];
