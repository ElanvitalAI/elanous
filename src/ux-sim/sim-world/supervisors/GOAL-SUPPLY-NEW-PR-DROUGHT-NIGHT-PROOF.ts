import { councilMinutes, tableLine } from '../../../kit/stage-capacity/index.js';
import { loadStageCapacity, readLatestTable, stageCapacityTick, stageFlowRead } from '../../../kit/stage-capacity/live.js';
import { liveThroughputTargets } from '../../../kit/stage-slots/live.js';
import { seedNightSupply } from '../ops/supply-new-pr-drought-night.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SUPPLY-NEW-PR-DROUGHT-NIGHT-PROOF',
  title: 'DSP sees overnight PR drought despite claims and train retries, then verifies refill',
  async run(ctx) {
    const root = ctx.universeRoot;
    const { now, work, facts, writeFacts, refill } = seedNightSupply(root);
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

    // The tail covers the six-hour window, but not the original handoffs.
    // Thirty old PRs re-handed by another hand must not prove recovery.
    const originals = Array.from({ length: target }, (_, i) => work(500, i, 300 + i));
    const padding = { ...work(400, 999), padding: 'x'.repeat(policy.sources.factsTailBytes) };
    const boundary = work(350, 999);
    const repeats = Array.from({ length: target }, (_, i) => work(2, i + 1, 300 + i));
    writeFacts(...originals, padding, boundary, work(50, 1), work(40, 2), work(30, 1), work(-1, 3), ...repeats);
    const truncated = observe('truncated-originals');
    const readings = readLatestTable(root, now, policy.council.tableMaxAgeMin)?.readings;
    if (truncated.flow?.value !== null || truncated.table.aux.hand_prs_window !== null ||
        truncated.table.aux.hand_claims_per_hour !== 2 || readings?.handOutput?.prsPerHour !== null ||
        readings?.flow?.hands?.throughput !== 2) {
      return simWorldFailure(truncated.line, 'Truncated handoffs must be unmeasured while covered claims remain measured');
    }
    // A truncated tail that does not cover one hour cannot measure claims either.
    writeFacts(padding, work(30, 1), work(10, 2));
    const shortTail = observe('truncated-hour');
    if (shortTail.table.aux.hand_claims_per_hour !== null || shortTail.flow?.value !== null) {
      return simWorldFailure(shortTail.line, 'An uncovered claim window must remain unmeasured');
    }
    return { ok: true };
  },
}];
