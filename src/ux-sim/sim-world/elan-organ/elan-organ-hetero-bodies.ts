// Done-when 1: One organ binds subagent, child-harness, pod, hand-tab and resident bodies to five distinct leases.
// Done-when 2: Every assignment exposes aggregate row, heartbeat, lease, nexus signal and all seven verbs through one interface.
// Done-when 3: A failed body is replaced on the same lease with its unit and completed verb progress preserved.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyBoard, organTick, parseOrganSpec, withVerbCalls, type OrganNeed } from '../../../kit/elan-organ/index.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import type { SimWorldScenario } from '../types.js';

const declaration = `
apiVersion: elanous/elan-organ@1
id: hetero
title: Heterogeneous organ
goal: Complete units
level: shadow
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: convene }
  - { role: doctor, kind: resident, agent: run-doctor, duty: heal }
  - { role: worker, kind: task, template: land-repair-task, isolation: worktree, max: $policies.max, duty: work }
form: { source: land-ledger-refused, units_at_least: $policies.surge, window_min: $policies.window }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle }
budget: { elan_runs_max: $policies.runs, wall_min: $policies.wall }
members_fresh_min: $policies.fresh
captain: { order: [convener, worker, doctor] }
verbs:
  - { verb: watch }
  - { verb: research }
  - { verb: decide }
  - { verb: make }
  - { verb: execute }
  - { verb: verify }
  - { verb: remember }
signals: { topics: [organ.formed, organ.split], subscribers: [convener, worker] }
supervisor: { ref: run-doctor, arg: { max_edits: $policies.edits, allowed_kinds: [agent], authority: [repair, add-node] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }, { name: organ_members_down, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit], organ_members_down: [reap, rebind] }
policies: { priority: 2, max: 5, runs: 6, surge: 5, window: 120, idle: 60, wall: 600, fresh: 30, zero: 0, edits: 2 }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-HETERO-BODIES',
  title: 'Five heterogeneous bodies share an organ and take over on failure',
  async run(ctx) {
    const parsed = parseOrganSpec(declaration);
    if (!parsed.spec) return { ok: false, diff: `declaration rejected: ${parsed.errors.join('; ')}` };
    const spec = withVerbCalls(parsed.spec, shippedVerbCatalog().catalog);
    const pool = ['subagent:s1', 'child-harness:c1', 'pod:p1', 'hand-tab:h1', 'resident:r1', 'subagent:s2'];
    const used = new Set<string>();
    const needs: OrganNeed[] = [];
    const assign = (need: OrganNeed) => {
      needs.push(need);
      const body = pool.find(b => !used.has(b) && !need.exclude.includes(b)) ?? null;
      if (body) used.add(body);
      return body;
    };
    mkdirSync(join(ctx.universeRoot, 'devices'), { recursive: true });
    writeFileSync(join(ctx.universeRoot, 'devices', 'bodies.json'), JSON.stringify(pool));
    const pending = ['1', '2', '3', '4', '5'].map(id => ({ id, since: '2026-12-04T00:25:00.000Z' }));
    const members = { convener: 'up', doctor: 'up' } as const;
    const first = await organTick(spec, null, { pending, members, hands: null }, emptyBoard(), new Date('2026-12-04T00:30:00.000Z'), { assign });
    const progressed = await organTick(spec, first.state, { pending, members, hands: null, stages: { 'slot-1': 'done', 'slot-2': 'done', 'slot-3': 'done', 'slot-4': 'done', 'slot-5': 'done' } }, first.board, new Date('2026-12-04T00:31:00.000Z'), { assign });
    const recovered = await organTick(spec, progressed.state, { pending, members, hands: null, bodies: { 'child-harness:c1': 'down' } }, progressed.board, new Date('2026-12-04T00:32:00.000Z'), { assign });
    const binds = first.moves.filter(m => m.kind === 'bind').map(m => `${m.slot}=${m.body}`);
    const replacement = recovered.moves.filter(m => m.kind === 'rebind').map(m => `${m.slot}=${m.body}:${m.units?.join(',')}`);
    const needViews = needs.slice(0, 5).map(n => ({ lease: n.lease, verbs: n.verbs, aggregateRow: (n as unknown as Record<string, unknown>).aggregateRow, heartbeat: (n as unknown as Record<string, unknown>).heartbeat, nexusSignal: (n as unknown as Record<string, unknown>).nexusSignal }));
    ctx.recorder.event('hetero.observed', { binds, needs: needViews, replacement, slots: recovered.state.slots });
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    if (!same(binds, ['slot-1=subagent:s1', 'slot-2=child-harness:c1', 'slot-3=pod:p1', 'slot-4=hand-tab:h1', 'slot-5=resident:r1'])) return { ok: false, diff: `five binds: ${JSON.stringify(binds)}` };
    const slot = recovered.state.slots.find(s => s.id === 'slot-2');
    if (!same(replacement, ['slot-2=subagent:s2:2']) || slot?.verb !== 1 || recovered.state.runsUsed !== 5) return { ok: false, diff: `takeover: ${JSON.stringify({ replacement, slot, runs: recovered.state.runsUsed })}` };
    const expectedVerbs = ['watch', 'research', 'decide', 'make', 'execute', 'verify', 'remember'];
    if (needViews.length !== 5 || needViews.some((n, i) => n.lease !== `slot-${i + 1}` || !same(n.verbs, expectedVerbs) || !n.aggregateRow || !n.heartbeat || !n.nexusSignal)) {
      return { ok: false, diff: `assignment membrane: ${JSON.stringify(needViews)}`, reason: 'organ assignment lacks aggregate row, heartbeat and nexus signal in its shared interface' };
    }
    return { ok: true };
  },
}];
