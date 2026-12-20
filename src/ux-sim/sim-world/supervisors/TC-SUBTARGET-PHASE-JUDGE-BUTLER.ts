import { join } from 'node:path';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveCaps, livePhasePolicy, standingTargets } from '../../../kit/op-phase/live.js';
import { judgeSub } from '../../../kit/elan-organ/subcoord-watch.js';
import { situationDir, writeSituation } from '../../../kit/liaison/live.js';
import { coordinatorKpi } from '../../../loop-agent/v3/tick-kpi.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-SUBTARGET-PHASE-JUDGE-BUTLER',
  title: 'Judge butler target follows the phase and TC sees no target gap',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'judge-phase');
    const now = new Date('2026-12-17T04:05:00Z');
    const standing = standingTargets();
    writeSituation(root, {
      now: now.toISOString(), targets: { landsPerH: standing.landsPerHour, greensPerH: standing.greensPerHour },
      landsLastHour: 0, greensLastHour: 3, land: null, hands: null, frozen: null, readyCells: null, awaitingPregate: null,
    }, situationDir(root), { resourceLedger: join(root, 'empty-resource-ledger.jsonl') });
    const before = coordinatorKpi('judge-butler', 'JUDGE-BUTLER', root, now);
    if (!before || before.target !== standing.greensPerHour) return simWorldFailure(JSON.stringify(before), 'standing target mismatch');
    const policy = livePhasePolicy();
    const set = decideSet({ phase: 'ACCEL', green: 30, budgets: {}, by: 'OP', why: 'phase target test' }, policy, standing, liveCaps(policy), new Date(now.getTime() - 60_000));
    if (!set.ok) return simWorldFailure(JSON.stringify(set), 'phase refused');
    appendRow(root, set.row);
    const flow = coordinatorKpi('judge-butler', 'JUDGE-BUTLER', root, now);
    if (!flow || flow.target !== 30 || flow.ok !== false || !flow.line.includes('(target ≥ 30)')) return simWorldFailure(JSON.stringify(flow), 'phase KPI mismatch');
    const tick = { ageMin: 1, kpiOk: flow.ok, kpiLine: flow.line, acted: 1 };
    const result = judgeSub('JUDGE-BUTLER', tick, { lands_per_hour: standing.landsPerHour, greens_per_hour: 30 }, 30, 0, 2);
    ctx.recorder.event('judge-phase', { before, flow, result });
    if (result.findings.some(f => f.kind === 'off-phase')) return simWorldFailure(JSON.stringify(result), 'watch mismatch');
    return { ok: true };
  },
}];
