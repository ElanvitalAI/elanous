import { world } from '../supervisors/GOAL-JUDGE-BUTLER-SHARD-ELASTIC-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-BUTLER-SHARD-ELASTIC',
  title: 'Judge-Butler scales active decision shards with queued demand',
  async run(ctx) {
    const board = world(ctx.universeRoot, 21, 0);
    const waiting = Array.from({ length: 161 }, (_, i) => ({
      id: 'WAIT-' + i, status: 'yellow', evidence: '',
    }));
    const boundary = [...waiting.slice(0, 20), waiting[0]!];
    const before = await board.tick({}, boundary);
    const burst = await board.tick();
    const after = await board.tick({}, [...boundary, ...board.cells.values()]);
    const spike = await board.tick({}, waiting);
    const drained = await board.tick();
    const ticks = [before, burst, after, spike, drained];
    ctx.recorder.event('judge.resize', { reports: ticks.map(t => t.shards), writes: board.writes });

    // Duplicate yellow rows and the 21 already signed cells must not inflate demand.
    const expected = [[20, 1], [21, 2], [20, 1], [161, 8], [0, 1]] as const;
    for (const [i, [demand, k]] of expected.entries()) {
      const report = ticks[i]!.shards;
      if (report?.demand !== demand || report.k !== k || report.workers.length !== k)
        return simWorldFailure(`Tick ${i} expected demand ${demand} and ${k} shards, got ${JSON.stringify(report)}`);
    }
    if (!burst.shards?.workers.every(worker => worker.signed > 0) ||
        burst.signed.length !== 21 || board.writes.length !== 21 || new Set(board.writes).size !== 21)
      return simWorldFailure('Both shards must commit signatures, exactly once per eligible cell');
    return { ok: true };
  },
}];
