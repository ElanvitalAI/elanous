import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-LANDED-SHARE-SMALL-LANE',
  title: 'On a lane of one or two slots a landed PR takes a turn after two open ones, passes on when one fits no host, and leaves a repair its own slot',
  async run(ctx) {
    const result = await runSimWorlds({
      worldId: 'judge',
      only: 'JUDGE-RECEIPT-LANE-SHARE',
      seed: ctx.seed,
      engine: ctx.engine,
      stateRoot: ctx.universeRoot,
      runId: 'judge-landed-share-small-lane',
      expectBaseFile: null,
      isolate: 'inline',
    });
    const row = result.scenarios[0];
    ctx.recorder.event('judge-landed-share-small-lane', {
      ok: result.ok,
      verdict: row?.verdict ?? null,
      diff: row?.diffFirstLine ?? null,
    });
    return result.ok && result.scenarios.length === 1 && row?.verdict === 'pass'
      ? { ok: true }
      : { ok: false, diff: row?.diffFirstLine ?? 'judge/JUDGE-RECEIPT-LANE-SHARE failed' };
  },
}];
