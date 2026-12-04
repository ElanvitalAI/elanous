// The rejected calibration's judge-bound situation, reproduced with the shipped phase policy,
// agent definitions and fed-org dry-run. Synthetic ledger and verdicts stay in the universe.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideSet } from '../../../kit/op-phase/index.js';
import { calibrate } from '../../../kit/op-phase/calibrate.js';
import { appendRow, liveActive, liveAgentDefs, liveCaps, livePhasePolicy, liveVerdicts, resourcePlanRow, signResourcePlans, standingTargets } from '../../../kit/op-phase/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-PHASE-CALIBRATE-V4-KNOBS',
  title: 'Calibration chooses gate desk and evidence-command levers in the rejected dry run',
  async run(ctx) {
    const root = ctx.universeRoot;
    const t0 = Date.parse('2026-12-01T12:00:00.000Z');
    const min = 60_000;
    const policy = livePhasePolicy();
    const desired = decideSet({ phase: 'ACCEL', budgets: {}, by: 'OP', why: 'synthetic acceleration', land: 20, green: 10, untilMs: t0 + 240 * min }, policy, standingTargets(), liveCaps(policy), new Date(t0));
    if (!desired.row) throw new Error('synthetic ACCEL phase refused');
    if (desired.row.type !== 'desired') throw new Error('synthetic ACCEL phase was not approved');
    // Leave headroom below the signed ACCEL gate cap, so a slot increase is possible.
    appendRow(root, { ...desired.row, knobs: { 'GATE-DESK': { scale_slots_max: 8 } } });
    appendRow(root, resourcePlanRow(root, new Date(t0 + min)));
    signResourcePlans(root, new Date(t0 + 2 * min));
    const verdicts = [
      { at: new Date(t0 - 50 * min).toISOString(), verdict: 'land-slots', lands: 8, greens: 3 },
      { at: new Date(t0 - 20 * min).toISOString(), verdict: 'land-slots', lands: 8, greens: 3 },
      { at: new Date(t0 + 20 * min).toISOString(), verdict: 'green-judge', lands: 8, greens: 3 },
      { at: new Date(t0 + 50 * min).toISOString(), verdict: 'green-judge', lands: 8, greens: 2 },
    ];
    mkdirSync(join(root, 'loops'), { recursive: true });
    writeFileSync(join(root, 'loops', 'throughput-controller.jsonl'), verdicts.map(v => JSON.stringify(v)).join('\n') + '\n');
    const { active, rows } = liveActive(root, t0 + 60 * min);
    const defs = liveAgentDefs(policy);
    if (defs.errors.length) throw new Error(`agent definitions: ${defs.errors.join('; ')}`);
    const out = calibrate({ policy, active, rows, subs: defs.subs, bases: defs.bases, verdicts: liveVerdicts(root), now: new Date(t0 + 60 * min), sources: { verdicts: 'synthetic verdict ledger', ledger: 'synthetic phase ledger' } }).row;
    const changes = Object.entries(out.diff ?? {}).flatMap(([actor, knobs]) => Object.keys(knobs).map(knob => `${actor}.${knob}`));
    const candidates = (out.plans ?? []).flatMap(p => Object.entries(p.knobs).flatMap(([actor, knobs]) => Object.keys(knobs).map(knob => `${actor}.${knob}`)));
    const mappings = policy.simKnobs.map(k => ({ owner: k.owner, knob: k.knob, field: k.field }));
    ctx.recorder.event('calibration', { bottleneck: out.bottleneck, best: out.best, changes, candidates, mappings });
    // Independent literals: a gate slot / evidence-kind priority or a knob explicitly
    // mapped to evidenceShare is an acceptable best lever; the old tick runner is not.
    const allowed = new Set(['GATE-DESK.scale_slots_max', 'GATE-DESK.prio_shift_e4_evidence']);
    for (const m of mappings) if (m.field === 'evidenceShare') allowed.add(`${m.owner}.${m.knob}`);
    const bestOk = changes.length > 0 && changes.every(k => allowed.has(k));
    const checks = [
      { ok: bestOk, reason: 'best dry-run plan does not change a gate desk or evidence-command lever', got: changes },
      { ok: !candidates.includes('JUDGE-BUTLER.e4_runs_per_tick'), reason: 'e4_runs_per_tick remains a calibration candidate', got: candidates },
      { ok: mappings.some(m => m.owner === 'GATE-DESK' && m.knob === 'scale_slots_max') && mappings.some(m => m.owner === 'GATE-DESK' && m.knob === 'prio_shift_e4_evidence') && mappings.some(m => m.field === 'evidenceShare'), reason: 'judge throughput lacks gate slots, kind priority or evidence-command coverage mapping', got: mappings },
    ];
    for (const check of checks) ctx.recorder.event('check', { reason: check.reason, ok: check.ok, got: check.got });
    const failed = checks.find(check => !check.ok);
    return failed ? { ok: false, reason: failed.reason, diff: `${failed.reason}: ${JSON.stringify(failed.got)}` } : { ok: true };
  },
}];
