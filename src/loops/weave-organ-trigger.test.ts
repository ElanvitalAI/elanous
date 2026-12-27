// WEAVE-ORGAN-SIGNAL-TRIGGER proof (universe ops-synthetic · WEAVE-DYNAMIC-ELAN §1 ⓖ · W11 → W24): real runGraph runs through the
// external-event ingress and its durable trigger registry. C1 — a weave end `weave:<id>.done` starts the weave that declared it,
// whose `call: organ:<id>@^1` node forms the organ (fake brain) · an organ event `organ:<id>.<type>` fires a declared weave.
// E1 — the same done event twice = one organ formation. U1 — the W11 → W24 chain on one synthetic earnings event. Seeds vary the
// topic count and the redelivery count.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchDeclaredGraphExternalEvent } from '../graph-runner/graph-events.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../graph-runner/capabilities.js';
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { createOrganUnitHandler } from '../graph-runner/runner/organ-unit.js';
import { runAggregate } from '../kit/elan-organ/aggregate-package.js';
import type { ArtifactEnvelope } from '../kit/elan-organ/artifact.js';
import type { LiveElanEnd, LiveOrganDeps } from '../kit/elan-organ/live.js';
import type { OrganSpec } from '../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../kit/elan-organ/tick.js';
import { weaveDoneUnits } from '../kit/elan-organ/weave-done.js';
import { announceWeaveDone, organSignalEvent, organSignalRouter, recordedOrganLines, replayOrganSignals, retryPendingWeaveSignals, routeWeaveSignal, weaveDoneEvent, type WeaveSignalRouting } from './weave-organ-trigger.js';
import { appendOrganEvent } from '../kit/elan-organ/store.js';
import { parseOrganSpec } from '../kit/elan-organ/spec.js';
import { liveOrganFacts } from '../kit/elan-organ/sources.js';

setDefaultTimeout(60_000);
const roots: string[] = [];
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });

const POLICIES = { priority: 3, per_role_max: 2, units_min: 1, window_min: 240, idle_min: 30, wall_min: 600, fresh_min: 30, max_edits: 2, zero: 0, runs_max: 12, max_reassign: 1 }; // 출처: 내부 문서 `WEAVE-DYNAMIC-ELAN` §5a — scene world, organ.yaml literals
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

/** W11 (earnings → deck): subscribed to the earnings calendar event · its capability hands the topics on as its result. */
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
/** W24 (video briefing): starts on W11's end · its organ node forms the research organ over the topics W11 handed on. */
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

interface World { readonly root: string; readonly graphs: string; readonly w11: string; formations: number; starts: number }

function fakeOrganDeps(spec: OrganSpec, world: World): LiveOrganDeps {
  world.formations += 1;
  let state: OrganState | null = null; let board = emptyBoard(); let minutes = 0;
  const T0 = Date.parse('2026-12-12T03:00:00.000Z');
  return {
    door: { async open(_n, _b, start) { const h = await start(); return 'refused' in h ? h : { body: `body:${h.elan}`, handle: h }; }, release() {} },
    async start(req) {
      world.starts += 1;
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

function setup(topics: readonly string[]): { world: World; routing: WeaveSignalRouting; handlers: Record<string, InProcessHandler> } {
  const root = mkdtempSync(join(tmpdir(), 'weave-signal-'));
  roots.push(root);
  const graphs = join(root, 'graphs');
  mkdirSync(join(graphs, 'organs', 'research'), { recursive: true });
  writeFileSync(join(graphs, 'recipes.yaml'), '{}\n');
  writeFileSync(join(graphs, 'organs', 'research', 'organ.yaml'), ORGAN);
  writeFileSync(join(graphs, 'w11.yaml'), W11);
  writeFileSync(join(graphs, 'w24.yaml'), W24);
  const world: World = { root, graphs, w11: join(graphs, 'w11.yaml'), formations: 0, starts: 0 };
  const handlers: Record<string, InProcessHandler> = {
    'organ-unit': createOrganUnitHandler({ deps: (spec) => fakeOrganDeps(spec, world), tickEveryMs: 60_000 }),
  };
  const contract = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), { id: 'earnings.deck@1', input: { type: 'object' }, output: { type: 'object' } });
  const capabilityProviders = registerGraphCapabilityProviderDeclaration(contract, { id: 'synthetic-earnings', provides: ['earnings.deck@1'], tier: 'free',
    invoke: async () => ({ ok: true, outcome: 'done', result: { topics: [...topics] }, evidence: { deck: 'synthetic' } }) });
  const state = join(root, 'state');
  const routing: WeaveSignalRouting = { targetDirs: [graphs], registryRoot: state, stateRoot: state, graphRunOptions: { quiet: true, deps: { inProcessHandlers: handlers, capabilityProviders } } };
  return { world, routing, handlers };
}

const earnings = (id: string) => ({ eventId: id, type: 'calendar.earnings', dedupeKey: `earnings:${id}`, at: '2026-12-12T03:00:00.000Z', payload: { ticker: 'SYN' } });

async function fireW11(world: World, routing: WeaveSignalRouting, id = 'e1') {
  return dispatchDeclaredGraphExternalEvent(world.w11, earnings(id), { registryRoot: routing.registryRoot, stateRoot: routing.stateRoot,
    runRoot: routing.stateRoot, weaveSignalDirs: routing.targetDirs, graphRunOptions: routing.graphRunOptions });
}

const runsOf = (stateRoot: string, graphId: string): string[] => { try { return readdirSync(join(stateRoot, 'graph-runs', graphId)).filter(f => f.endsWith('.json')); } catch { return []; } };

test('U1 · C1: one synthetic earnings event → W11 done → weave:w11-earnings.done → W24 starts → its organ node forms the organ once', async () => {
  const { world, routing } = setup(['revenue', 'margin', 'guidance']);
  const w11 = await fireW11(world, routing);
  expect(w11.disposition).toBe('started');
  expect('state' in w11 && w11.state?.status).toBe('done');
  expect(runsOf(routing.stateRoot, 'w24-briefing')).toHaveLength(1);
  expect(world.formations).toBe(1);
  const w24 = JSON.parse(readFileSync(join(routing.stateRoot, 'graph-runs', 'w24-briefing', runsOf(routing.stateRoot, 'w24-briefing')[0]!), 'utf8'));
  expect(w24.status).toBe('done');
  expect(w24.unitCalls[0]).toMatchObject({ node: 'organ', exit: 'done' });
  expect(w24.unitCalls[0].childRunId).toMatch(/^organ:research#g\d+$/u);
  // the done is also an organ form source row (organ.yaml form.source: weave:w11-earnings.done)
  const units = weaveDoneUnits(routing.stateRoot, 'w11-earnings');
  expect(Array.isArray(units) && units.length).toBe(1);
});

test('E1: the same done event twice → one organ formation (registry dedupe) · the same earnings event twice → one W11 run', async () => {
  const { world, routing } = setup(['revenue', 'margin']);
  const first = await fireW11(world, routing);
  if (!('state' in first) || !first.state) throw new Error('W11 did not run');
  // a redelivered done (the same W11 run) and a redelivered earnings event
  const again = await announceWeaveDone(first.state, routing);
  expect(again.map(r => r.result?.disposition)).toEqual(['duplicate']);
  const replay = await fireW11(world, routing);
  expect(replay.disposition).toBe('duplicate');
  expect(world.formations).toBe(1);
  expect(runsOf(routing.stateRoot, 'w24-briefing')).toHaveLength(1);
  expect(runsOf(routing.stateRoot, 'w11-earnings')).toHaveLength(1);
  const units = weaveDoneUnits(routing.stateRoot, 'w11-earnings');
  expect(Array.isArray(units) && units.length).toBe(1);
  // a new earnings event is a new W11 run → a new W24 run → a second formation
  await fireW11(world, routing, 'e2');
  expect(world.formations).toBe(2);
});

test('an organ event fires the weave that declared it — once per line (organ:<id>.<type> · dedupe = organ ⊕ generation ⊕ seq)', async () => {
  const { world, routing } = setup(['x']);
  writeFileSync(join(world.graphs, 'notify.yaml'), `apiVersion: elanous.dev/graph/v2
graph: { id: research-dissolved-notify, version: 1.0.0, layer: flow, purpose: tell the owner the research organ dissolved }
loop: { trigger: { events: ['organ:research.organ.dissolved'] } }
entry: tell
nodes:
  - { id: tell, type: gate }
edges:
  - { from: tell, on: outcome, map: { ok: done, failed: failed } }
terminal: [done, failed]
`);
  const route = organSignalRouter(routing);
  const line = { v: 1, organ: 'research', gen: 3, seq: 41, type: 'organ.dissolved', at: '2026-12-12T04:00:00.000Z' };
  expect(organSignalEvent(line)).toMatchObject({ type: 'organ:research.organ.dissolved', dedupeKey: 'organ:research#g3:41' });
  const first = await route(line);
  expect(first.map(r => r.result?.disposition)).toEqual(['started']);
  const second = await route(line);
  expect(second.map(r => r.result?.disposition)).toEqual(['duplicate']);
  expect(await route({ ...line, seq: 42, type: 'member.joined' })).toEqual([]); // nobody declared it
  expect(runsOf(routing.stateRoot, 'research-dissolved-notify')).toHaveLength(1);
});

test('a chain that comes back to a weave stops there (A → B → A does not loop)', async () => {
  const { world, routing } = setup(['x']);
  const ping = (id: string, on: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: ${id}, version: 1.0.0, layer: flow, purpose: chain loop guard }
loop: { trigger: { events: ['${on}'] } }
entry: step
nodes:
  - { id: step, type: gate }
edges:
  - { from: step, on: outcome, map: { ok: done, failed: failed } }
terminal: [done, failed]
`;
  writeFileSync(join(world.graphs, 'loop-a.yaml'), ping('loop-a', 'weave:loop-b.done').replace("events: ['weave:loop-b.done']", "events: ['weave:loop-b.done', kick]"));
  writeFileSync(join(world.graphs, 'loop-b.yaml'), ping('loop-b', 'weave:loop-a.done'));
  const kick = await dispatchDeclaredGraphExternalEvent(join(world.graphs, 'loop-a.yaml'), { eventId: 'k1', type: 'kick', dedupeKey: 'kick:1', at: '2026-12-12T03:00:00.000Z', payload: {} },
    { registryRoot: routing.registryRoot, stateRoot: routing.stateRoot, runRoot: routing.stateRoot, weaveSignalDirs: routing.targetDirs, graphRunOptions: routing.graphRunOptions });
  expect(kick.disposition).toBe('started');
  expect(runsOf(routing.stateRoot, 'loop-a')).toHaveLength(1);
  expect(runsOf(routing.stateRoot, 'loop-b')).toHaveLength(1);
  // B's done carries chain [loop-a] → A starts again? no: A is in the chain, the second A announces nothing — and B ran once
  const bState = { graphId: 'loop-b', runId: 'r', status: 'done' as const, nodes: [], input: { weave: { graphId: 'loop-a', chain: [] } } };
  expect(weaveDoneEvent(bState, new Date())?.payload).toMatchObject({ weave: { chain: ['loop-a'] } });
  const aAgain = { graphId: 'loop-a', runId: 'r2', status: 'done' as const, nodes: [], input: { weave: { graphId: 'loop-b', chain: ['loop-a'] } } };
  expect(weaveDoneEvent(aAgain, new Date())).toBeNull();
});

test('a weave that did not end done announces nothing; an undeclared event reaches no weave', async () => {
  const { routing } = setup(['x']);
  expect(weaveDoneEvent({ graphId: 'w', runId: 'r', status: 'failed', nodes: [], input: undefined }, new Date())).toBeNull();
  expect(await routeWeaveSignal({ eventId: 'z', type: 'weave:nobody.done', dedupeKey: 'z', at: '2026-12-12T03:00:00.000Z', payload: {} }, routing)).toEqual([]);
});

test('a target that failed to start is recovered by the next delivery of the source start (the early return re-announces)', async () => {
  const { world, routing } = setup(['revenue']);
  const organFile = join(world.graphs, 'organs', 'research', 'organ.yaml');
  rmSync(organFile); // W24 cannot load its organ node → the target fails this time
  const first = await fireW11(world, routing);
  expect(first.disposition).toBe('started');
  expect(world.formations).toBe(0);
  writeFileSync(organFile, ORGAN); // fixed — the calendar redelivers the same earnings event
  const replay = await fireW11(world, routing);
  expect(replay.disposition).toBe('duplicate');
  expect(world.formations).toBe(1);
  const again = await fireW11(world, routing); // and once more: still one
  expect(again.disposition).toBe('duplicate');
  expect(world.formations).toBe(1);
});

test('a failed target stays in the outbox until a later delivery succeeds — no source redelivery needed', async () => {
  const { world, routing } = setup(['revenue']);
  const organFile = join(world.graphs, 'organs', 'research', 'organ.yaml');
  rmSync(organFile);
  await fireW11(world, routing);
  expect(world.formations).toBe(0);
  writeFileSync(organFile, ORGAN);
  // any later signal traffic drains the outbox; here the drain is called directly
  const drained = await retryPendingWeaveSignals(routing);
  expect(drained.map((r) => r.result?.disposition)).toEqual(['started']);
  expect(world.formations).toBe(1);
  expect(await retryPendingWeaveSignals(routing)).toEqual([]); // resolved: nothing pending
  expect(world.formations).toBe(1);
});

test('a restarted organ driver replays every recorded line of every generation from the real store — once (registry dedupe)', async () => {
  const { world, routing } = setup(['x']);
  writeFileSync(join(world.graphs, 'notify.yaml'), `apiVersion: elanous.dev/graph/v2
graph: { id: research-formed-notify, version: 1.0.0, layer: flow, purpose: tell the owner the research organ formed }
loop: { trigger: { events: ['organ:research.organ.formed'] } }
entry: tell
nodes:
  - { id: tell, type: gate }
edges:
  - { from: tell, on: outcome, map: { ok: done, failed: failed } }
terminal: [done, failed]
`);
  // the driver recorded these lines (two generations) and stopped before routing them
  for (const line of [{ v: 1, organ: 'research', gen: 1, seq: 1, type: 'organ.formed', at: '2026-12-12T04:00:00.000Z' },
    { v: 1, organ: 'research', gen: 1, seq: 2, type: 'member.joined', at: '2026-12-12T04:00:01.000Z' },
    { v: 1, organ: 'research', gen: 2, seq: 1, type: 'organ.formed', at: '2026-12-12T06:00:00.000Z' }]) appendOrganEvent(routing.stateRoot, line);
  const lines = recordedOrganLines(routing.stateRoot, 'research');
  expect(lines.map((l) => `g${l.gen}:${l.seq}`)).toEqual(['g1:1', 'g1:2', 'g2:1']);
  const restarted = organSignalRouter(routing);
  expect(await replayOrganSignals(restarted, lines)).toBe(2);
  expect(runsOf(routing.stateRoot, 'research-formed-notify')).toHaveLength(2);
  await replayOrganSignals(organSignalRouter(routing), lines); // a second restart
  expect(runsOf(routing.stateRoot, 'research-formed-notify')).toHaveLength(2);
});

test('form.source weave:<id>.done feeds the real organ tick: one announced done (delivered twice) = one pending unit = one formation', async () => {
  const { world, routing } = setup(['revenue', 'margin']);
  const first = await fireW11(world, routing);
  if (!('state' in first) || !first.state) throw new Error('W11 did not run');
  await announceWeaveDone(first.state, routing);
  const { spec, errors } = parseOrganSpec(ORGAN);
  if (!spec) throw new Error(errors.join(' · '));
  expect(spec.form.source).toBe('weave:w11-earnings.done');
  const now = new Date(); // the announce stamps its row with the wall clock — the formation window reads it
  const facts = await liveOrganFacts(spec, routing.stateRoot, now);
  expect(facts.unreadable).toBeUndefined();
  expect(facts.pending?.map((u) => u.id)).toEqual([`w11-earnings#${first.state.runId}`]);
  const tick = await organTick(spec, null, { ...facts, members: { convener: 'up', doctor: 'up' } }, emptyBoard(), now);
  expect(tick.state.generation).toBe(1);
  expect(Object.keys(tick.state.units)).toEqual([`w11-earnings#${first.state.runId}`]);
  // a third delivery adds no unit, and the organ ticking on it stays the one generation it formed
  await announceWeaveDone(first.state, routing);
  const again = await liveOrganFacts(spec, routing.stateRoot, now);
  expect(again.pending).toHaveLength(1);
  const next = await organTick(spec, tick.state, { ...again, members: { convener: 'up', doctor: 'up' } }, tick.board, new Date(now.getTime() + 60_000));
  expect(next.state.generation).toBe(1);
  expect(next.moves.filter((m) => m.kind === 'convene')).toEqual([]);
});

// ── 대표 «시뮬 많이» — seeds: topic count 1..5 × redeliveries 1..4 of the same done ──────────────────────────────────────
function prng(seed: number): () => number { let s = seed >>> 0 || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
const table: Array<{ seed: number; topics: number; redeliveries: number; formations: number; pass: boolean }> = [];
for (const seed of SEEDS) {
  test(`seeded scene ${seed}: one W11 done delivered k times → exactly one W24 run and one organ formation over all topics`, async () => {
    const r = prng(seed * 7919);
    const topics = Array.from({ length: 1 + Math.floor(r() * 5) }, (_, i) => `topic-${seed}-${i + 1}`);
    const redeliveries = 1 + Math.floor(r() * 4);
    const { world, routing } = setup(topics);
    const first = await fireW11(world, routing);
    if (!('state' in first) || !first.state) throw new Error('W11 did not run');
    for (let i = 1; i < redeliveries; i++) await announceWeaveDone(first.state, routing);
    const w24Runs = runsOf(routing.stateRoot, 'w24-briefing');
    const w24 = JSON.parse(readFileSync(join(routing.stateRoot, 'graph-runs', 'w24-briefing', w24Runs[0]!), 'utf8'));
    const organOut = JSON.parse(w24.nodes.find((n: { nodeId: string }) => n.nodeId === 'organ').output);
    const pass = world.formations === 1 && w24Runs.length === 1 && w24.status === 'done'
      && [...organOut.evidence.unitsDone].length === topics.length && organOut.evidence.unitsLeft.length === 0;
    table.push({ seed, topics: topics.length, redeliveries, formations: world.formations, pass });
    expect(pass).toBe(true);
  });
}

test('seeded scene table', () => {
  console.log(`[weave-organ-trigger] scenes=${table.length} passed=${table.filter(t => t.pass).length}\n${table.map(t => `seed ${t.seed} topics ${t.topics} redeliveries ${t.redeliveries} formations ${t.formations} ${t.pass ? 'ok' : 'FAIL'}`).join('\n')}`);
  expect(table.length).toBe(SEEDS.length);
});
