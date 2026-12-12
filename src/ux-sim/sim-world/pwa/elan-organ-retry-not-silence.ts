import { parseOrganSpec } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick } from '../../../kit/elan-organ/tick.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic declaration follows weave-elan-union.sim.test.ts.
const yaml = `
apiVersion: elanous/elan-organ@1
id: retry-sim
title: retry
goal: retry
level: live
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: convene }
  - { role: doctor, kind: resident, agent: run-doctor, duty: reap }
  - { role: worker, kind: task, template: mission, isolation: none, max: $policies.per_role_max, duty: work }
form: { source: weave-boundary, units_at_least: $policies.units_min, window_min: $policies.window_min }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle_min }
budget: { elan_runs_max: $policies.runs_max, wall_min: $policies.wall_min }
members_fresh_min: $policies.fresh_min
captain: { order: [convener, worker, doctor] }
verbs:
  - { verb: collect }
signals: { topics: [organ.formed, organ.split], subscribers: [convener, doctor] }
supervisor: { ref: run-doctor, arg: { max_edits: $policies.max_edits, allowed_kinds: [agent], authority: [repair, add-node] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }, { name: organ_members_down, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit], organ_members_down: [reap, rebind] }
policies: { priority: 3, per_role_max: 2, units_min: 1, window_min: 240, idle_min: 120, runs_max: 8, wall_min: 600, fresh_min: 30, max_edits: 2, zero: 0 }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-RETRY-NOT-SILENCE',
  title: 'A retry wait is an explained decline',
  async run(ctx) {
    const parsed = parseOrganSpec(yaml);
    if (!parsed.spec) return { ok: false, reason: 'spec', diff: parsed.errors.join(' · ') };
    const now = new Date('2026-12-11T15:00:00.000Z'); // Source: weave-elan-union.sim.test.ts clock.
    const facts = { pending: [{ id: 'work', since: now.toISOString() }], members: { convener: 'up', doctor: 'up' } as const, hands: null };
    const first = await organTick(parsed.spec, null, facts, emptyBoard(), now);
    const slot = first.state.slots[0]!.id;
    const failed = await organTick(parsed.spec, first.state, { ...facts, stages: { [slot]: 'failed' } }, first.board, now);
    const retryAt = failed.state.units.work!.retry!.nextAt;
    const waiting = await organTick(parsed.spec, failed.state, facts, failed.board, now);
    const evidence = { deferred: failed.moves.some(m => m.kind === 'unit.retry-deferred'), defects: waiting.contract!.defects,
      reason: waiting.contract!.records.some(r => r.kind === 'missing-organ' && r.why.includes(retryAt)) };
    ctx.recorder.event('pwa.elan-organ-retry-not-silence', evidence);
    return evidence.deferred && evidence.defects === 0 && evidence.reason ? { ok: true } : { ok: false, reason: 'retry-contract', diff: JSON.stringify(evidence) };
  },
}];
