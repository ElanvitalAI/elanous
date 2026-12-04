// Done when: the same assignment-door refusal for one unit is attempted exactly twice, not until the run budget is spent.
// Done when: the organ stops retrying that unit and leaves it unfinished rather than reporting success.
// Done when: the persistent missing-organ record identifies the refused role and the door's refusal reason.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { driveLiveOrgan, type LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import { parseOrganSpec, withVerbCalls } from '../../../kit/elan-organ/spec.js';
import { runOrganTick } from '../../../kit/elan-organ/store.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import type { SimWorldScenario } from '../types.js';

const declaration = `
apiVersion: elanous/elan-organ@1
id: refusal-scene
title: Refusal scene
goal: Complete one design unit
level: live
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: d }
  - { role: designer, kind: task, template: designer-task, isolation: none, max: $policies.one, duty: d }
form: { source: rfp-intake, units_at_least: $policies.one, window_min: $policies.window }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle }
budget: { elan_runs_max: $policies.runs, wall_min: $policies.wall }
members_fresh_min: $policies.fresh
captain: { order: [convener, designer] }
verbs:
  - { verb: research }
signals: { topics: [organ.formed], subscribers: [convener, designer] }
supervisor: { ref: captain, arg: { max_edits: $policies.one, allowed_kinds: [agent], authority: [repair, add-node] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit] }
policies: { priority: 3, one: 1, window: 120, idle: 60, runs: 8, wall: 600, fresh: 30, zero: 0 }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SAME-REFUSAL-STOP',
  title: 'Stop repeated identical refusals and record the missing organ',
  async run(ctx) {
    const parsed = parseOrganSpec(declaration);
    if (!parsed.spec) throw new Error(parsed.errors.join(' · '));
    const spec = withVerbCalls(parsed.spec, shippedVerbCatalog().catalog);
    const attempts: string[] = [];
    let clock = 0;
    const deps: LiveOrganDeps = {
      brainOf: () => ({ declared: null, grade: null, route: 'fake', family: 'fake', channel: 'native', model: 'fake', skipped: [] }),
      door: {
        async open(need) { attempts.push(need.lease); return { refused: 'designer capacity unavailable' }; },
        release() {},
      },
      async start() { throw new Error('refused door must not start an Elan'); },
      tick: (facts, now, ports) => runOrganTick(spec, ctx.universeRoot, facts, now, ports),
      emit: (line) => ctx.recorder.event('organ.event', line),
      now: () => new Date(Date.parse('2026-12-04T01:00:00Z') + clock++ * 30_000),
      sleep: async () => {},
    };
    const result = await driveLiveOrgan({ spec, units: [{ id: 'design-unit', role: 'designer', goal: 'Design a booth' }], maxTicks: 12, tickEveryMs: 1 }, deps);
    const path = join(ctx.universeRoot, 'elan', 'missing-organs.jsonl');
    const rows: Array<{ organ?: string; why?: string }> = existsSync(path)
      ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    const checks = [
      { name: 'same refusal stops after two attempts', ok: attempts.length === 2, observed: attempts },
      { name: 'refused unit stays unfinished', ok: result.dissolved && result.note?.unitsLeft.includes('design-unit') === true && result.note.unitsDone.includes('design-unit') === false, observed: result.note },
      { name: 'missing organ records role and refusal', ok: rows.some(row => JSON.stringify(row).includes('designer') && JSON.stringify(row).includes('designer capacity unavailable')), observed: rows },
    ];
    for (const check of checks) ctx.recorder.event('done-when', check);
    const failed = checks.find(check => !check.ok);
    if (failed) return { ok: false, reason: failed.name, diff: `${failed.name}: ${JSON.stringify(failed.observed)}` };
    return { ok: true };
  },
}];
