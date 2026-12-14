// WEAVE-ORGAN-NODE proof (universe ops-synthetic · scene WEAVE-ORGAN-RUNGRAPH): a real runGraph meets a weave node
// `call: organ:<id>@^1`, drives the real organ engine (driveLiveOrgan ⊕ organTick) on a fake brain/door, and takes the dissolve
// memory back through organ.yaml `boundary.exits`. C1 · E1 (blocked unit → needs-human with remaining units) · E2 (refused at
// load: no organ · no boundary) · U1 (organ:research@1 over 3 topics → done ⊕ aggregate@1 ⊕ a unitCalls row) · seeded scenes.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../runner.js';
import type { ArtifactEnvelope } from '../../kit/elan-organ/artifact.js';
import type { LiveElanEnd, LiveOrganDeps } from '../../kit/elan-organ/live.js';
import { emptyBoard, organTick, type OrganState } from '../../kit/elan-organ/tick.js';
import { runAggregate } from '../../kit/elan-organ/aggregate-package.js';
import type { OrganSpec } from '../../kit/elan-organ/spec.js';
import { createOrganUnitHandler, resolveOrganUnit, advanceWeaveBreaker, loadWeaveBreakerPolicy } from './organ-unit.js';
import { runArgSupervisorTick, type ArgMutationState } from '../arg-supervisor.js';
import { resolve } from 'node:path';
import { DecisionLedger } from '../../decisions/decision-ledger.js';

test('WEAVE-BREAKER: two failed adaptations retain authority; third opens one card; one half-open success restores it', () => {
  const root = mkdtempSync(join(tmpdir(), 'weave-breaker-'));
  roots.push(root);
  const at = (hour: number) => new Date(Date.parse('2026-12-12T00:00:00.000Z') + hour * 3_600_000);
  const tick = (outcome: 'failed' | 'success' | 'before', hour: number) =>
    advanceWeaveBreaker({ root, graphId: 'weave-research', outcome, now: at(hour) });
  expect(tick('failed', 0)).toMatchObject({ authority: 'adaptive', consecutiveFailures: 1, cards: 0 });
  expect(tick('failed', 1)).toMatchObject({ authority: 'adaptive', consecutiveFailures: 2, cards: 0 });
  expect(tick('failed', 2)).toMatchObject({ authority: 'R0', consecutiveFailures: 3, cards: 1, phase: 'open' });
  expect(new DecisionLedger({ stateDir: root }).list({ status: 'all' }).filter(entry => entry.refs?.some(ref => ref.startsWith('weave-breaker:')))).toHaveLength(1);
  expect(tick('before', 3)).toMatchObject({ authority: 'R0', cards: 1, phase: 'open' });
  expect(tick('before', 27)).toMatchObject({ authority: 'adaptive', cards: 1, phase: 'half-open' });
  expect(tick('before', 27)).toMatchObject({ authority: 'R0', cards: 1, phase: 'half-open' });
  expect(tick('success', 27)).toMatchObject({ authority: 'adaptive', consecutiveFailures: 0, cards: 1, phase: 'closed' });
  expect(new DecisionLedger({ stateDir: root }).list({ status: 'all' }).filter(entry => entry.refs?.some(ref => ref.startsWith('weave-breaker:')))).toHaveLength(1);
});

test('WEAVE-BREAKER real ARG supervisor uses R0 after the third failed path and closes on one successful probe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'weave-breaker-arg-'));
  roots.push(root);
  const loopPath = resolve(import.meta.dir, '../../../graphs/release/rla/loop.yaml');
  const now = Date.parse('2026-12-12T00:00:00.000Z');
  let observed = 0;
  let probe = false;
  const ok = () => ({ outcome: 'ok' as const, evidence: 'simulated gate evidence' });
  const run = (id: string, at: number) => {
    const mutableState: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [] };
    return runArgSupervisorTick({ loopPath, root, targetGraphId: 'release-loop', targetRunId: id,
      gateEventId: `gate-${id}`, graphRevision: 1, operation: 'reroute', mutableState,
      breakerNow: () => new Date(at), ports: {
        observe: () => { observed++; return ok(); },
        propose: () => ({ ...ok(), effect: { kind: 'retry-edge', from: 'gate-triage', to: 'gate',
          triggerEvent: 'release.gate.failed', rationale: 'simulated retry' } }),
        validate: ok, verify: () => probe ? ok() : ({ outcome: 'fail', evidence: 'simulated retry failed' }),
      } });
  };
  for (const id of ['first', 'second', 'third']) {
    const result = await run(id, now);
    expect(result.graphRun.path.at(-1)).toBe('failed');
  }
  const before = observed;
  const fixed = await run('fixed', now);
  expect(fixed.graphRun.path).toEqual(['R0']);
  expect(observed).toBe(before);
  const afterCooldown = now + loadWeaveBreakerPolicy().halfOpenAfterMs;
  probe = true;
  const halfOpen = await run('probe', afterCooldown);
  expect(halfOpen.graphRun.path.at(-1)).toBe('done');
  expect(advanceWeaveBreaker({ root, graphId: 'release-loop', outcome: 'before', now: new Date(afterCooldown) }))
    .toMatchObject({ phase: 'closed', authority: 'adaptive', cards: 1, consecutiveFailures: 0 });
});

// each scene drives a whole organ generation through a real runGraph — a loaded gate host needs more than the 5s default
setDefaultTimeout(60_000);

const roots: string[] = [];
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });

const POLICIES = { priority: 3, per_role_max: 2, units_min: 1, window_min: 240, idle_min: 30, wall_min: 600, fresh_min: 30, max_edits: 2, zero: 0, runs_max: 12, max_reassign: 1 }; // 출처: 내부 문서 `WEAVE-DYNAMIC-ELAN` §5a — scene world, organ.yaml literals
const BOUNDARY = `boundary:
  inputs: { units_from: "$input.topics", role_by: "$item.kind" }
  outputs: { package: aggregate@1 }
  exits:
    done: "unitsLeft == 0"
    needs-human: "unitsLeft > 0 && unitsDone > 0"
    failed: "unitsDone == 0"
  kpis: [organ_backlog, organ_members_down]
  slots: [collector, writer]`;
const organYaml = (id: string, withBoundary = true, withPackage = true): string => `
apiVersion: elanous/elan-organ@1
id: ${id}
title: ${id}
goal: weave organ ${id}
level: live
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: convene }
  - { role: doctor, kind: resident, agent: run-doctor, duty: reap }
  - { role: collector, kind: task, template: mission, isolation: none, max: $policies.per_role_max, label: "Collect", duty: collector }
  - { role: writer, kind: task, template: mice-analyst, isolation: none, max: $policies.per_role_max, label: "Write", duty: writer }
form: { source: weave-boundary, units_at_least: $policies.units_min, window_min: $policies.window_min }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle_min }
budget: { elan_runs_max: $policies.runs_max, wall_min: $policies.wall_min }
members_fresh_min: $policies.fresh_min
captain: { order: [convener, collector, writer, doctor] }
verbs:
  - { verb: collect }
  - { verb: research }
signals: { topics: [organ.formed, organ.dissolved], subscribers: [convener, doctor] }
${withPackage ? `package:
  package:
    id: research-package
    title: "Research package"
    parts:
      - { role: collector, artifact: collector.part, required: false }
      - { role: writer, artifact: writer.part, required: false }
  checks: []
  conflict: { site: elan.organ.aggregate-conflict, max_reassign: $policies.max_reassign }` : ''}
supervisor: { ref: run-doctor, arg: { max_edits: $policies.max_edits, allowed_kinds: [agent], authority: [repair] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }, { name: organ_members_down, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit], organ_members_down: [reap, rebind] }
policies: ${JSON.stringify(POLICIES)}
${withBoundary ? BOUNDARY : ''}
`;

const weave = (id: string, organ: string, innerSteps = 4) => `apiVersion: elanous.dev/graph/v2
graph: { id: ${id}, version: 1.0.0, layer: flow, purpose: weave calls a federated organ }
entry: organ
nodes:
  - id: organ
    type: subgraph
    call: organ:${organ}@^1
    budget: { inner_steps: ${innerSteps} }
  - id: ask
    type: gate
edges:
  - { from: organ, on: outcome, map: { done: done, needs-human: ask, failed: failed } }
  - { from: ask, on: outcome, map: { ok: failed, failed: failed } }
terminal: [done, failed]
`;

function prng(seed: number): () => number { let s = seed >>> 0 || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }

interface World { readonly failUnit?: (unit: string) => boolean; readonly seed: number; readonly hang?: boolean }
interface Seen { starts: number; asks: number }

/** The fake brain/door/body world: every started Elan ends with one artifact envelope, or fails for a unit the world refuses. */
function fakeDeps(spec: OrganSpec, world: World, seen: Seen, root: string): LiveOrganDeps {
  let state: OrganState | null = null;
  let board = emptyBoard();
  let minutes = 0;
  const r = prng(world.seed);
  const T0 = Date.parse('2026-12-11T15:00:00.000Z');
  return {
    door: { async open(_need, _brain, start) { const h = await start(); return 'refused' in h ? h : { body: `body:${h.elan}`, handle: h }; }, release() {} },
    async start(req) {
      seen.starts += 1;
      const refused = req.units.some(u => world.failUnit?.(u.id));
      const artifact: ArtifactEnvelope = { apiVersion: 'elanous/elan-artifact@1', id: `${req.role}.part`, kind: 'doc',
        title: req.goal.slice(0, 40), path: `/sim/${req.lease}.md`, producedBy: { elan: req.lease, template: req.template, role: req.role }, version: 1,
        facts: { units: req.units.length, jitter: Math.round(r() * 100) } };
      const end: LiveElanEnd = refused ? { verdict: 'failed', reason: 'the world refuses this unit', artifacts: [] } : { verdict: 'done', reason: 'ok', artifacts: [artifact] };
      return { elan: `elan-${req.lease}`, done: world.hang ? new Promise<LiveElanEnd>(() => {}) : Promise.resolve(end) };
    },
    brainOf: () => ({ declared: null, grade: null, route: 'fake-route', family: 'fake', channel: 'native', model: 'fake:brain', skipped: [] }),
    async tick(facts, now, deps) { const next = await organTick(spec, state, facts, board, now, deps); state = next.state; board = next.board; return next; },
    emit(line) { if (line.type === 'human.needed') seen.asks += 1; },
    // the owner's card is delivered (a decision id) but never answered — the organ then dissolves on its idle window
    human: { ask: (q) => ({ id: `card:${q.node}`, options: q.choices.map(c => ({ key: c.key, label: c.label })) }), answer: () => null },
    aggregate: input => runAggregate({ ...input, root }),
    markBlockedNotified(_gen, unit, decision) { const u = state?.units[unit]; if (u?.retry) u.retry.notification = decision; },
    now: () => new Date(T0 + minutes * 60_000),
    async sleep(ms) { minutes += Math.max(1, Math.round(ms / 60_000)); },
  };
}

function setup(organ: string, withBoundary = true, withPackage = true): { root: string; graph: string } {
  const root = mkdtempSync(join(tmpdir(), 'organ-unit-'));
  roots.push(root);
  mkdirSync(join(root, 'organs', organ), { recursive: true });
  writeFileSync(join(root, 'organs', organ, 'organ.yaml'), organYaml(organ, withBoundary, withPackage));
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  const graph = join(root, 'weave.yaml');
  writeFileSync(graph, weave('weave-organ', organ));
  return { root, graph };
}

async function run(organ: string, topics: unknown[], world: World, extra: Record<string, unknown> = {}) {
  const { root, graph } = setup(organ);
  const seen: Seen = { starts: 0, asks: 0 };
  const handler = createOrganUnitHandler({ deps: (spec) => fakeDeps(spec, world, seen, join(root, 'state')), tickEveryMs: 60_000 });
  const state = await runGraph(graph, { runId: `w-${world.seed}`, quiet: true, input: { ask: 'research these topics', context: { topics, ...extra } },
    deps: { root: join(root, 'state'), inProcessHandlers: { 'organ-unit': handler } } });
  const rec = state.nodes.find(n => n.nodeId === 'organ');
  if (typeof rec?.output !== 'string') throw new Error(`organ node: ${state.status} ${rec?.error ?? state.reason ?? ''}`);
  const out = JSON.parse(rec.output) as { outcome: string; result: Record<string, any>; evidence: Record<string, any> };
  return { state, out, seen };
}

test('U1: weave with one organ:research@1 node over 3 topics → organ forms, dissolves, node exits done with aggregate@1 and a unitCalls row', async () => {
  const { state, out, seen } = await run('research', [{ id: 't1', goal: 'topic one', kind: 'collector' }, { id: 't2', goal: 'topic two', kind: 'writer' }, 'topic three'], { seed: 1 });
  expect(state.status).toBe('done');
  expect([...state.path]).toEqual(['organ', 'done']);
  expect(out.outcome).toBe('done');
  expect(out.evidence.dissolved).toBe(true);
  expect([...out.evidence.unitsDone].sort()).toEqual(['t1', 't2', 'unit-3']);
  expect(out.evidence.unitsLeft).toEqual([]);
  expect(out.result.remaining).toEqual([]);
  expect(seen.starts).toBeGreaterThan(0);
  // the captain's aggregate@1 package comes back as the node result
  expect(out.result.package).toMatchObject({ id: 'research-package', title: 'Research package' });
  expect(out.result.package.parts.map((p: { id: string }) => p.id).sort()).toEqual(['collector.part', 'writer.part']);
  const call = state.unitCalls?.[0];
  expect(call).toMatchObject({ node: 'organ', unit: 'organ-unit-research', exit: 'done' });
  expect(call!.childRunId).toMatch(/^organ:research#g\d+$/u);
  expect((call as { graphRunId?: string }).graphRunId).toBeTruthy();
});

test('E1: a blocked unit whose owner card is not answered → exit needs-human with the remaining units (no silent done)', async () => {
  const { state, out, seen } = await run('research', ['topic one', 'topic two', 'topic three'], { seed: 2, failUnit: (u) => u === 'unit-2' });
  expect(out.outcome).toBe('needs-human');
  expect(out.evidence.unitsLeft).toEqual(['unit-2']);
  expect(out.result.remaining.map((u: { id: string }) => u.id)).toEqual(['unit-2']);
  expect(seen.asks).toBeGreaterThan(0);
  expect([...state.path]).toEqual(['organ', 'ask', 'failed']);
  expect(state.unitCalls?.[0]?.exit).toBe('needs-human');
});

test('every unit refused → exit failed', async () => {
  const { out } = await run('research', ['a', 'b'], { seed: 3, failUnit: () => true });
  expect(out.outcome).toBe('failed');
});

test('budget = min(weave, organ): the caller can only tighten elan_runs_max / wall_min', async () => {
  const { out } = await run('research', ['a', 'b', 'c'], { seed: 4 }, { budget: { elan_runs_max: 2, wall_min: 100000 } });
  expect(out.evidence.budget).toEqual({ elanRunsMax: 2, wallMin: POLICIES.wall_min });
  expect(out.evidence.taskElans).toBeLessThanOrEqual(2);
});

test('E2: organ not found, or organ.yaml without boundary: → refused when the weave loads, no run', async () => {
  const missing = setup('research');
  writeFileSync(missing.graph, weave('weave-missing', 'nowhere'));
  await expect(runGraph(missing.graph, { runId: 'e2a', quiet: true, input: {}, deps: { root: join(missing.root, 'state') } })).rejects.toThrow(/organ unit refused: organ:nowhere@\^1 — no organ/u);
  const bare = setup('bare', false);
  writeFileSync(bare.graph, weave('weave-bare', 'bare'));
  await expect(runGraph(bare.graph, { runId: 'e2b', quiet: true, input: {}, deps: { root: join(bare.root, 'state') } })).rejects.toThrow(/no boundary: block/u);
  expect(() => resolveOrganUnit('organ:research@2', missing.graph)).toThrow(/boundary contract is @1/u);
  // boundary promises aggregate@1 but the organ declares no package: → refused at load
  const nopkg = setup('nopkg', true, false);
  writeFileSync(nopkg.graph, weave('weave-nopkg', 'nopkg'));
  await expect(runGraph(nopkg.graph, { runId: 'e2c', quiet: true, input: {}, deps: { root: join(nopkg.root, 'state') } })).rejects.toThrow(/needs organ.yaml package:/u);
});

test('a role the caller names that the organ does not have is refused — never given to another member', async () => {
  const { out, seen } = await run('research', [{ id: 'x1', goal: 'topic', kind: 'colector' }], { seed: 9 });
  expect(out.outcome).toBe('failed');
  expect(out.evidence.refused).toMatch(/«?colector»?|"colector" is not a task role/u);
  expect(seen.starts).toBe(0);
});

test('no dissolve memory note → no generation is invented: organRun null, the row keeps the child graph run id', async () => {
  const { state, out } = await run('research', ['a', 'b'], { seed: 10, hang: true });
  expect(out.outcome).toBe('failed');
  expect(out.evidence.organRun).toBeNull();
  expect(out.evidence.generation).toBeNull();
  const call = state.unitCalls?.[0];
  expect(call?.childRunId).not.toMatch(/^organ:/u);
  expect((call as { graphRunId?: string } | undefined)?.graphRunId).toBeUndefined();
}, 60_000);

// ── 대표 «시뮬 많이» — seeded scenes: topic count · a blocked unit or not ───────────────────────────────────────────────────
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
const table: Array<{ seed: number; topics: number; blocked: boolean; exit: string; pass: boolean }> = [];
for (const seed of SEEDS) {
  test(`seeded scene ${seed}: topics 2..6 · blocked unit on even seeds → exit follows boundary.exits`, async () => {
    const r = prng(seed * 7919);
    const n = 2 + Math.floor(r() * 5);
    const blocked = seed % 2 === 0;
    const topics = Array.from({ length: n }, (_, i) => ({ id: `s${seed}-${i + 1}`, goal: `topic ${i + 1}`, kind: i % 2 ? 'writer' : 'collector' }));
    const failId = blocked ? topics[Math.floor(r() * n)]!.id : null;
    const { state, out } = await run('research', topics, { seed, failUnit: (u) => u === failId });
    const expected = blocked ? 'needs-human' : 'done';
    const pass = out.outcome === expected && state.unitCalls?.[0]?.exit === expected
      && (blocked ? JSON.stringify(out.evidence.unitsLeft) === JSON.stringify([failId]) : out.evidence.unitsLeft.length === 0)
      && out.evidence.unitsDone.length + out.evidence.unitsLeft.length === n;
    table.push({ seed, topics: n, blocked, exit: out.outcome, pass });
    expect(pass).toBe(true);
  }, 30_000);
}

test('seeded scene table', () => {
  console.log(`[organ-unit] scenes=${table.length} passed=${table.filter(t => t.pass).length}\n${table.map(t => `seed ${t.seed} topics ${t.topics} blocked ${t.blocked} exit ${t.exit} ${t.pass ? 'ok' : 'FAIL'}`).join('\n')}`);
  expect(table.length).toBe(SEEDS.length);
});
