// CLEAR-SUITE-3F599EBDDDAF — Keep SIM-ISOLATION-STRIP-LAND-TRAIN-QUEUE longDir within PATH_MAX
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CLEAR-SUITE-3F599EBDDDAF',
    title: 'Keep SIM-ISOLATION-STRIP-LAND-TRAIN-QUEUE longDir within PATH_MAX',
    async run(ctx) {
      const startedAt = Date.now();
      const queue = await runSimWorlds({
        worldId: 'graph',
        only: 'SIM-ISOLATION-STRIP-LAND-TRAIN-QUEUE',
        stateRoot: ctx.universeRoot,
        runId: 'queue',
        seed: ctx.seed,
        engine: ctx.engine,
        isolate: 'inline',
        expectBaseFile: null,
      });
      const proof = await runSimWorlds({
        worldId: 'supervisors',
        only: 'GOAL-REPAIR-48544-PROOF',
        stateRoot: ctx.universeRoot,
        runId: 'repair',
        seed: ctx.seed,
        engine: ctx.engine,
        isolate: 'inline',
        expectBaseFile: null,
      });
      const qRow = queue.scenarios[0];
      const pRow = proof.scenarios[0];
      const completed = Number(qRow?.verdict === 'pass') + Number(pRow?.verdict === 'pass');
      ctx.recorder.event('clear-suite.verified', {
        queue: qRow ? { verdict: qRow.verdict, actual: qRow.actual, diff: qRow.diffFirstLine } : null,
        proof: pRow ? { verdict: pRow.verdict, actual: pRow.actual, diff: pRow.diffFirstLine } : null,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 2,
        completed,
        hints: 0,
        calls: 2,
        costUsd: 0,
        timeMs: Date.now() - startedAt,
      });
      if (qRow?.verdict !== 'pass') return { ok: false, diff: qRow?.diffFirstLine ?? 'SIM-ISOLATION-STRIP-LAND-TRAIN-QUEUE did not pass' };
      if (pRow?.verdict !== 'pass') return { ok: false, diff: pRow?.diffFirstLine ?? 'GOAL-REPAIR-48544-PROOF did not pass' };
      return { ok: true };
    },
  },
];
