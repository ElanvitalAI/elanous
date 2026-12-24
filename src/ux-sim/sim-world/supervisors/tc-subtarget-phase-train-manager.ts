// The existing real CLI tick scene exercises the TRAIN-MANAGER body and persisted tick.
// This cell additionally checks the phase ledger against TC's subcoord watch.
import { join } from 'node:path';
import { simWorldScenarios as targetScenes } from './ORGAN-TARGET-FROM-PHASE-LEDGER.js';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveActive, liveCaps, livePhasePolicy, standingTargets } from '../../../kit/op-phase/live.js';
import { writeSituation, situationDir } from '../../../kit/liaison/live.js';
import { coordinatorKpi } from '../../../loop-agent/v3/tick-kpi.js';
import { judgeSub, subWatchStep } from '../../../kit/elan-organ/subcoord-watch.js';
import { loadStageJamPolicy } from '../../../kit/elan-organ/stage-jam.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { loadElanLedgerPolicy } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadCellDoorPolicy, planCellNew } from '../../../kit/cell-door/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeGoal, verifyGoal } from '../../../kit/fleet-conductor/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-SUBTARGET-PHASE-TRAIN-MANAGER',
  title: 'Train manager follows the phase ledger',
  async run(ctx) {
    const tick = await targetScenes[0]!.run(ctx);
    if (!tick.ok) return tick;
    const root = join(ctx.universeRoot, 'fleet-phase-watch');
    const now = new Date('2026-12-17T04:05:00Z');
    const policy = livePhasePolicy();
    const set = decideSet({ phase: 'ACCEL', land: 30, budgets: {}, by: 'OP', why: 'Phase landing goal' }, policy, standingTargets(), liveCaps(policy), new Date(now.getTime() - 60_000));
    if (!set.ok) return { ok: false, reason: 'Phase goal refused', diff: JSON.stringify(set) };
    appendRow(root, set.row);
    writeSituation(root, { now: now.toISOString(), targets: { landsPerH: 50, greensPerH: 10 }, landsLastHour: 8, greensLastHour: 1, land: null, hands: null, frozen: null, readyCells: null, awaitingPregate: null }, situationDir(root), { resourceLedger: join(root, 'empty.jsonl') });
    const phase = liveActive(root, now.getTime()).active;
    const line = coordinatorKpi('train-manager', 'TRAIN-MANAGER', root, now);
    // Replay the old tick through the actual watch, whose filing port is the external board.
    // The fake board invokes the real cell contract planner and fleet-conductor authoring path.
    const spec = loadOrgans().find(x => x.spec?.id === 'tc')?.spec;
    const stage = loadStageJamPolicy('tc');
    if (!spec || !stage) return simWorldFailure('TC watch policy unavailable');
    const filed: Array<{ cell: string; source: string; goal: string; errors: string[] }> = [];
    const conductor = loadFleetConductorPolicy();
    const mail = { unread: () => [], reply: () => {}, ack: () => {}, notify: () => true,
      fileGoal: (cell: string, title: string, _owner: string, source: number | string, _body: string, claim: string) => {
        const ref = String(source);
        const contract = planCellNew({ id: cell, claims: [claim], edges: [`${ref} boundary`], proofs: [`new-scene:supervisors/${cell}`], world: 'supervisors', universeEvent: `Synthetic ${ref} request processed` }, loadCellDoorPolicy(), new Map()).contract;
        const goal = writeGoal({ id: cell, title, done: claim, version: '0.4.26', priority: 'P1', kind: 'implement', world: 'supervisors', contract }, claim, conductor);
        filed.push({ cell, source: ref, goal, errors: verifyGoal(cell, goal, conductor) });
        return cell;
      } };
    const step = (kpiLine: string, kpiOk: boolean) => subWatchStep({ spec, now, rxFile: prescriptionsPath(root, 'tc'), policy: stage,
      ticks: { 'TRAIN-MANAGER': { ageMin: 1, kpiOk, kpiLine, acted: 1 } }, targets: { lands_per_hour: phase.targets.landsPerHour },
      ledger: loadElanLedgerPolicy(), mail, link: () => ({ deputy: null, up: null }) });
    const detected = step('lands_per_hour 8 /h (target ≥ 50)', false);
    const repeated = step('lands_per_hour 8 /h (target ≥ 50)', false);
    const aligned = step(line?.line ?? '', line?.ok ?? false);
    ctx.recorder.event('request-to-fleet-goal', { detected, repeated, aligned, filed });
    if (filed.length !== 1 || filed[0]?.cell !== 'TC-SUBTARGET-PHASE-TRAIN-MANAGER' || filed[0].source !== 'ledger:tc:subcoord:off-phase:TRAIN-MANAGER' || filed[0].errors.length || !filed[0].goal.includes('TRAIN-MANAGER') || !filed[0].goal.includes('ledger:tc:subcoord:off-phase:TRAIN-MANAGER') || !detected?.findings.some(f => f.kind === 'off-phase') || aligned?.findings.some(f => f.kind === 'off-phase')) {
      return { ok: false, reason: 'Off-phase request must reach fleet-conductor authoring once and clear on the real phase line', diff: JSON.stringify({ detected, repeated, aligned, filed }) };
    }
    const watch = judgeSub('TRAIN-MANAGER', { ageMin: 1, kpiOk: line?.ok ?? null, kpiLine: line?.line ?? null, acted: 1 }, { lands_per_hour: phase.targets.landsPerHour }, 30, 0, 2);
    ctx.recorder.event('fleet-phase-watch', { phase, line, watch });
    if (phase.by !== 'OP' || phase.targets.landsPerHour !== 30 || line?.line !== 'lands_per_hour 8 /h (target ≥ 30)' || line.ok !== false || watch.findings.some(f => f.kind === 'off-phase') || watch.facts['subcoord_target_gap:TRAIN-MANAGER'] !== 0) {
      return { ok: false, reason: 'TRAIN-MANAGER and TC watch must follow the phase goal 30', diff: JSON.stringify({ phase, line, watch }) };
    }
    return { ok: true };
  },
}];
