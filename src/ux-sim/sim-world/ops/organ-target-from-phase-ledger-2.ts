// The live phase reader, coordinator KPI record and shared COS Rx entry on one synthetic universe.
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveCaps, livePhasePolicy, phasePolicies, standingTargets } from '../../../kit/op-phase/live.js';
import { situationDir, writeSituation } from '../../../kit/liaison/live.js';
import { coordinatorTickRecord } from '../../../loop-agent/v3/tick-kpi.js';
import { appendRx, loadElanLedgerPolicy, readRx, rxRow, run } from '../../../kit/elan-ledger/index.js';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORGAN-TARGET-FROM-PHASE-LEDGER-2',
  title: 'Phase targets and overdue COS Rx succession',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'phase-target-'));
    const now = new Date('2026-12-17T04:05:00.000Z');
    const fail = (reason: string, actual: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(actual) });
    writeSituation(root, { now: now.toISOString(), targets: { landsPerH: 50, greensPerH: 10 }, landsLastHour: 8, greensLastHour: 12,
      land: null, hands: null, frozen: null, readyCells: null, awaitingPregate: null }, situationDir(root), { resourceLedger: join(root, 'empty-resource.jsonl') });
    const policy = livePhasePolicy();
    const set = decideSet({ phase: 'ACCEL', green: 15, budgets: {}, by: 'OP', why: 'Set a green target' }, policy, standingTargets(), liveCaps(policy), new Date('2026-12-17T04:00:00.000Z'));
    if (!set.ok) return fail('phase set refused', set);
    appendRow(root, set.row);
    const dsp = phasePolicies('DSP', { max_per_tick: 7 }, root, now.getTime());
    const desk = phasePolicies('GATE-DESK', { scale_slots_max: 8 }, root, now.getTime());
    const control = { kpiOk: true, kpiLine: 'control' };
    const judge = await coordinatorTickRecord('judge-butler', 'JUDGE-BUTLER', root, now, async () => control);
    ctx.recorder.event('phase-targets', { dsp, desk, judge });
    if (dsp.max_per_tick !== 10 || desk.scale_slots_max !== 27) return fail('DSP and GATE-DESK must use ACCEL policies', { dsp, desk });
    if (judge.kpiLine !== 'greens_per_hour 12 /h (target ≥ 15)' || judge.kpiOk !== false) return fail('judge KPI must use phase green target and reject 12', judge);
    const row = { id: 'cos-scene-1', elan: 'COS', kpi: 'greens_per_hour', symptom: 'judge throughput low', actor: 'JUDGE-BUTLER', door: 'judge.repair',
      due: '2026-12-17T04:06:00.000Z', verify: 'greens_per_hour >= 15', succession: ['TC'] };
    appendRx(join(root, 'cos/prescriptions.jsonl'), [rxRow(row, now, loadElanLedgerPolicy())]);
    const before = await run({ universeRoot: root, family: 'op', vars: {}, now, triage: [], read: () => 12 });
    if (before.steps.length !== 0) return fail('not-yet-due Rx must not advance', before.steps);
    const after = await run({ universeRoot: root, family: 'op', vars: {}, now: new Date('2026-12-17T04:07:00.000Z'), triage: [], read: () => 12 });
    const stored = readRx(join(root, 'cos/prescriptions.jsonl'));
    ctx.recorder.event('cos-rx', { steps: after.steps, stored });
    if (after.steps.length !== 1 || after.steps[0]?.to !== 'handoff' || stored[0]?.actor !== 'TC' || stored[0]?.step !== 1 || stored[0]?.status !== 'handoff') return fail('overdue COS Rx must hand off at step 1', { steps: after.steps, stored });
    return { ok: true, reason: 'phase green target is the judge KPI and overdue COS Rx advances' };
  },
}];
