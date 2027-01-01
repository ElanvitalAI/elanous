import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchDeclaredGraphExternalEvent } from '../../../graph-runner/graph-events.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../../../graph-runner/capabilities.js';
import type { InProcessHandler } from '../../../graph-runner/in-process-registry.js';
import { createOrganUnitHandler } from '../../../graph-runner/runner/organ-unit.js';
import { runAggregate } from '../../../kit/elan-organ/aggregate-package.js';
import type { ArtifactEnvelope } from '../../../kit/elan-organ/artifact.js';
import type { LiveElanEnd, LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import type { OrganSpec } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import { weaveDoneUnits } from '../../../kit/elan-organ/weave-done.js';
import { announceWeaveDone, type WeaveSignalRouting } from '../../../loops/weave-organ-trigger.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic graphs and fake workers; event dispatch, graph execution and dedupe are real.
const POLICIES = { priority: 3, per_role_max: 2, units_min: 1, window_min: 240, idle_min: 30, wall_min: 600, fresh_min: 30, max_edits: 2, zero: 0, runs_max: 12, max_reassign: 1 };
const ORGAN = `apiVersion: elanous/elan-organ@1
id: research
title: research
goal: research what the earnings weave hands over
level: live
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: convene }
  - { role: doctor, kind: resident, agent: run-doctor, duty: reap }
  - { role: collector, kind: task, template: mission, isolation: none, max: $policies.per_role_max, label: "Collect", duty: collector }
form: { source: weave:w11-earnings.done, units_at_least: $policies.units_min, window_min: $policies.window_min }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle_min }
budget: { elan_runs_max: $policies.runs_max, wall_min: $policies.wall_min }
members_fresh_min: $policies.fresh_min
captain: { order: [convener, collector, doctor] }
verbs:
  - { verb: collect }
signals: { topics: [organ.formed, organ.dissolved], subscribers: [convener, doctor] }
package:
  package:
    id: research-package
    title: "Research package"
    parts:
      - { role: collector, artifact: collector.part, required: false }
  checks: []
  conflict: { site: elan.organ.aggregate-conflict, max_reassign: $policies.max_reassign }
supervisor: { ref: run-doctor, arg: { max_edits: $policies.max_edits, allowed_kinds: [agent], authority: [repair] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }, { name: organ_members_down, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit], organ_members_down: [reap, rebind] }
policies: ${JSON.stringify(POLICIES)}
boundary:
  inputs: { units_from: "$input.topics" }
  outputs: { package: aggregate@1 }
  exits:
    done: "unitsLeft == 0"
    needs-human: "unitsLeft > 0 && unitsDone > 0"
    failed: "unitsDone == 0"
`;
const W11 = `apiVersion: elanous.dev/graph/v2
graph: { id: w11-earnings, version: 1.0.0, layer: flow, purpose: earnings release to analysis deck }
loop: { trigger: { events: [calendar.earnings] } }
entry: deck
nodes:
  - { id: deck, type: capability, requires: earnings.deck@1 }
edges:
  - { from: deck, on: outcome, map: { done: done, failed: failed } }
terminal: [done, failed]
`;
const W24 = `apiVersion: elanous.dev/graph/v2
graph: { id: w24-briefing, version: 1.0.0, layer: flow, purpose: earnings video briefing from the w11 deck }
loop: { trigger: { events: ['weave:w11-earnings.done'] } }
entry: organ
nodes:
  - { id: organ, type: subgraph, call: 'organ:research@^1', with: { ask: $input.weave.graphId, context: { topics: $input.weave.result.topics } }, budget: { inner_steps: 4 } }
  - { id: ask, type: gate }
edges:
  - { from: organ, on: outcome, map: { done: done, needs-human: ask, failed: failed } }
  - { from: ask, on: outcome, map: { ok: failed, failed: failed } }
terminal: [done, failed]
`;

interface World { readonly root: string; readonly w11: string; formations: number }
function fakeOrganDeps(spec: OrganSpec, world: World): LiveOrganDeps {
  world.formations += 1;
  let state: OrganState | null = null; let board = emptyBoard(); let minutes = 0;
  const T0 = Date.parse('2026-12-12T03:00:00.000Z');
  return {
    door: { async open(_n, _b, start) { const h = await start(); return 'refused' in h ? h : { body: `body:${h.elan}`, handle: h }; }, release() {} },
    async start(req) {
      const artifact: ArtifactEnvelope = { apiVersion: 'elanous/elan-artifact@1', id: `${req.role}.part`, kind: 'doc', title: req.goal.slice(0, 40),
        path: `/sim/${req.lease}.md`, producedBy: { elan: req.lease, template: req.template, role: req.role }, version: 1, facts: { units: req.units.length } };
      return { elan: `elan-${req.lease}`, done: Promise.resolve<LiveElanEnd>({ verdict: 'done', reason: 'ok', artifacts: [artifact] }) };
    },
    brainOf: () => ({ declared: null, grade: null, route: 'fake-route', family: 'fake', channel: 'native', model: 'fake:brain', skipped: [] }),
    async tick(facts, now, deps) { const next = await organTick(spec, state, facts, board, now, deps); state = next.state; board = next.board; return next; },
    emit() {},
    aggregate: input => runAggregate({ ...input, root: join(world.root, 'agg') }),
    now: () => new Date(T0 + minutes * 60_000),
    async sleep(ms) { minutes += Math.max(1, Math.round(ms / 60_000)); },
  };
}
function setup(): { world: World; routing: WeaveSignalRouting } {
  const root = mkdtempSync(join(tmpdir(), 'weave-signal-scene-'));
  const graphs = join(root, 'graphs');
  mkdirSync(join(graphs, 'organs', 'research'), { recursive: true });
  writeFileSync(join(graphs, 'recipes.yaml'), '{}\n');
  writeFileSync(join(graphs, 'organs', 'research', 'organ.yaml'), ORGAN);
  writeFileSync(join(graphs, 'w11.yaml'), W11);
  writeFileSync(join(graphs, 'w24.yaml'), W24);
  const world: World = { root, w11: join(graphs, 'w11.yaml'), formations: 0 };
  const handlers: Record<string, InProcessHandler> = { 'organ-unit': createOrganUnitHandler({ deps: spec => fakeOrganDeps(spec, world), tickEveryMs: 60_000 }) };
  const contract = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), { id: 'earnings.deck@1', input: { type: 'object' }, output: { type: 'object' } });
  const capabilityProviders = registerGraphCapabilityProviderDeclaration(contract, { id: 'synthetic-earnings', provides: ['earnings.deck@1'], tier: 'free',
    invoke: async () => ({ ok: true, outcome: 'done', result: { topics: ['topic-2-1', 'topic-2-2'] }, evidence: { deck: 'synthetic' } }) });
  const state = join(root, 'state');
  return { world, routing: { targetDirs: [graphs], registryRoot: state, stateRoot: state, graphRunOptions: { quiet: true, deps: { inProcessHandlers: handlers, capabilityProviders } } } };
}
async function fireW11(world: World, routing: WeaveSignalRouting, id = 'e1') {
  const event = { eventId: id, type: 'calendar.earnings', dedupeKey: `earnings:${id}`, at: '2026-12-12T03:00:00.000Z', payload: { ticker: 'SYN' } };
  return dispatchDeclaredGraphExternalEvent(world.w11, event, { registryRoot: routing.registryRoot, stateRoot: routing.stateRoot,
    runRoot: routing.stateRoot, weaveSignalDirs: routing.targetDirs, graphRunOptions: routing.graphRunOptions });
}
const runsOf = (root: string, graph: string) => readdirSync(join(root, 'graph-runs', graph)).filter(f => f.endsWith('.json'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-949325F66660A8A91DB9-REST-REMAINING',
  title: 'One W11 completion delivered four times forms one organ across both topics',
  async run(ctx) {
    const { world, routing } = setup();
    try {
      const first = await fireW11(world, routing);
      assert.ok('state' in first && first.state, 'W11 must complete');
      assert.equal(first.state.status, 'done');
      for (let i = 1; i < 4; i++) {
        const answer = await announceWeaveDone(first.state, routing);
        assert.deepEqual(answer.map(r => r.result?.disposition), ['duplicate']);
      }
      const replay = await fireW11(world, routing);
      assert.equal(replay.disposition, 'duplicate');
      assert.equal(world.formations, 1);
      assert.equal(runsOf(routing.stateRoot, 'w11-earnings').length, 1);
      const w24runs = runsOf(routing.stateRoot, 'w24-briefing');
      assert.equal(w24runs.length, 1);
      const w24 = JSON.parse(readFileSync(join(routing.stateRoot, 'graph-runs', 'w24-briefing', w24runs[0]!), 'utf8'));
      assert.equal(w24.status, 'done');
      assert.equal(w24.nodes[0].nodeId, 'organ');
      const organ = JSON.parse(w24.nodes[0].output);
      assert.equal(organ.evidence.unitsDone.length, 2);
      assert.equal(organ.evidence.unitsLeft.length, 0);
      const units = weaveDoneUnits(routing.stateRoot, 'w11-earnings');
      assert.ok(Array.isArray(units), `weave units unavailable: ${units}`);
      assert.equal(units.length, 1);
      await fireW11(world, routing, 'e2');
      assert.equal(world.formations, 2);
      assert.equal(runsOf(routing.stateRoot, 'w11-earnings').length, 2);
      assert.equal(runsOf(routing.stateRoot, 'w24-briefing').length, 2);
      ctx.recorder.event('weave.organ.redelivery', { deliveries: 4, duplicates: 3, topics: 2, formations: 1, newEventFormations: 2 });
      return { ok: true };
    } finally {
      rmSync(world.root, { recursive: true, force: true });
    }
  },
}];
