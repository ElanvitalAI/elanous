import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { planBodyLifecycle, type BodyObservation, type BodyPolicy, type Demand } from '../../../kit/elan-stem/bodies.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const policy = parse(readFileSync(resolve(import.meta.dir, '../../../../graphs/elans/hsc-bodies.yaml'), 'utf8')) as BodyPolicy;
const now = 1_800_000;
const zero: Demand = { queue: 0, stale: 0, review: 0, must_fix: 0, antigens: 0, zero_since: 0 };
const body = (id: string, kind: BodyObservation['kind'] = 'capsule', changes: Partial<BodyObservation> = {}): BodyObservation => ({ id, kind, host: 'fleet', status: 'idle', reset: 'success', reuse_count: 1, contaminated: false, orphan_minutes: 0, worktree: false, credentials: false, ...changes });
const plan = (observed: BodyObservation[], demand: Demand = zero) => planBodyLifecycle({ bodies: policy, demand, observed, now });
async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  let ok = true;
  if (ctx.scenarioId === 'HSC-BODIES') {
    for (const decl of policy.bodies) {
      const b = body(decl.kind, decl.kind);
      const dirty = plan([{ ...b, contaminated: true, orphan_minutes: 1, worktree: true, credentials: true }]);
      ok &&= plan([], { ...zero, queue: 1 }).warm.some(x => x.kind === decl.kind)
        && plan([b], { ...zero, antigens: 3 }).differentiate.some(x => x.id === b.id && x.lineage === 'immune' && x.recipe === 'patrol-queue')
        && plan([{ ...b, status: 'finished' }]).reset.some(x => x.id === b.id && JSON.stringify(x.steps) === JSON.stringify(['clean_worktree', 'revoke_temporary_credentials', 'release_actor']))
        && plan([b], { ...zero, antigens: 3 }).differentiate.length === 1
        && dirty.retire.some(x => x.reason === 'contaminated') && dirty.residue.length === 1
        && plan([{ ...b, reuse_count: decl.reuse_max }]).retire.some(x => x.reason === 'reuse-max')
        && plan([]).residue.length === 0;
    }
  } else if (ctx.scenarioId === 'HSC-BODIES-EDGE') {
    const rows = [body('a'), body('b'), body('hq', 'capsule', { host: 'hq', reset: 'failed' }), body('failed', 'capsule', { reset: 'failed' })];
    const p = plan(rows);
    const demand = plan(rows, { ...zero, queue: 2 });
    ok = p.retire.some(x => x.id === 'failed' && x.reason === 'reset-failed') && p.retire.some(x => x.id === 'b' && x.reason === 'idle')
      && !p.retire.some(x => x.id === 'hq') && !p.reset.some(x => x.id === 'hq')
      && !demand.retire.some(x => x.id === 'hq') && !demand.reset.some(x => x.id === 'hq')
      && !demand.warm.some(x => x.existing_ids.includes('hq'))
      && !demand.differentiate.some(x => x.id === 'hq' || x.id === 'a') && demand.differentiate.some(x => x.id === 'b');
  } else {
    ok = plan([body('immune')], { ...zero, antigens: 3 }).differentiate.some(x => x.id === 'immune' && x.lineage === 'immune' && x.recipe === 'patrol-queue');
  }
  ctx.recorder.event('hsc-bodies.plan', { scenario: ctx.scenarioId, llm_calls: 0, ok });
  return ok ? { ok: true } : { ok: false, reason: 'hsc-body-lifecycle', diff: `scenario ${ctx.scenarioId} failed` };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'HSC-BODIES', title: 'Five body lifecycles', engines: ['graph'], run },
  { id: 'HSC-BODIES-EDGE', title: 'Body lifecycle boundaries', engines: ['graph'], run },
  { id: 'HSC-BODIES-EVENT', title: 'Open antigens recruit immune bodies', engines: ['graph'], run },
];
