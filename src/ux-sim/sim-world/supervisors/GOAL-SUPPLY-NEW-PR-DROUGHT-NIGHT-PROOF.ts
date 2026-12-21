import { councilMinutes, tableLine } from '../../../kit/stage-capacity/index.js';
import { loadStageCapacity, stageCapacityTick, stageFlowRead } from '../../../kit/stage-capacity/live.js';
import { liveThroughputTargets } from '../../../kit/stage-slots/live.js';
import { seedNightSupply } from '../ops/supply-new-pr-drought-night.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SUPPLY-NEW-PR-DROUGHT-NIGHT-PROOF',
  title: 'DSP sees overnight PR drought despite claims and train retries, then verifies refill',
  async run(ctx) {
    const root = ctx.universeRoot;
    const { now, facts, writeFacts, refill } = seedNightSupply(root);
    const policy = loadStageCapacity(undefined, undefined, root);
    const target = liveThroughputTargets().landsPerHour;
    const kpi = 'hand_prs_per_hour';
    function observe(phase: string) {
      const table = stageCapacityTick(root, now, target, {
        idleWithWork: null, pregateWaiting: null, pregateRoom: null, landsPerHour: null,
      }, policy);
      const flow = stageFlowRead(root, 'DSP', kpi, new Date(now), policy.council.tableMaxAgeMin);
      const breach = councilMinutes(table, policy, now).find(row => row.owner === 'DSP' && row.kpi === kpi);
      const line = tableLine(table);
      ctx.recorder.event(phase, { flow, cause: breach?.cause ?? null, line });
      return { table, flow, breach, line };
    }

    writeFacts(...facts);
    const night = observe('drought');
    // Incident observations, independent of the KPI and its policy-derived target.
    if (night.table.stages.find(s => s.id === 'land')?.value !== 2 || night.table.aux.hand_prs_window !== 11 ||
        night.flow?.value !== 2 || night.flow.target !== target ||
        !night.breach?.cause.includes(`DSP handoffs/h 2/${target} · claims/h 24 · live hands 10`)) {
      return simWorldFailure(night.breach?.cause ?? night.line, 'Missing DSP drought evidence');
    }

    const additions = refill(target - night.flow.value);
    writeFacts(...facts, ...additions.slice(0, -1));
    const short = observe('one-short');
    if (!short.breach || short.flow?.value !== target - 1) return simWorldFailure(short.line, 'Premature clearance');
    writeFacts(...facts, ...additions);
    const met = observe('replenished');
    if (met.breach || met.flow?.value !== target) return simWorldFailure(met.line, 'Refill did not clear DSP breach');
    return { ok: true };
  },
}];
