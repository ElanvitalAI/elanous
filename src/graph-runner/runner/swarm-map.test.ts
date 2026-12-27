// WEAVE-SWARM-MAP proof (universe ops-synthetic): a real runGraph maps a weave node `call: elan:<template>@^1` over N items
// (the existing map: over · as · max_parallel), re-enters it on its own failed edge so only the failed shards run again, and
// reduces with `swarm-reduce@^1` (preset consensus · minority kept) through the production handler registry. Elans run on a
// fake template door (synthetic world).
//   E1: 2 of 5 shards fail → the retry runs exactly those 2 (3 reused) · U1: 5 shards + consensus → one decision, minority noted.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../runner.js';
import type { ArtifactEnvelope } from '../../kit/elan-organ/artifact.js';
import { draftElanBundle } from '../../loop-agent/v3/agent-draft.js';
import { readElanTemplate } from '../../loop-agent/v3/hire-checks.js';
import type { ElanRequest } from '../../loop-agent/v5/elan-life.js';
import { pickMapChildAttempt } from '../map-child-runs.js';
import { createElanUnitHandler, type ElanCellEnd, type ElanCellStart } from './elan-unit.js';
import { defaultProductionInProcessHandlers } from '../in-process-registry.js';
import { loadSwarmReducePolicy, parseSwarmReducePolicy, reduceSwarm } from './swarm-reduce.js';

setDefaultTimeout(120_000); // 출처: 내부 문서 `WEAVE-DYNAMIC-ELAN` — each scene runs up to 10 child runs on the remote gate host
const roots: string[] = [];
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });

const template = readElanTemplate('mission');

const weave = (preset: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: swarm-weave, version: 1.0.0, layer: flow, purpose: a swarm of analyst Elans with one consensus }
entry: shards
nodes:
  - id: shards
    type: subgraph
    call: 'elan:analyst@^1'
    budget: { inner_steps: 4 }
    max_visits: 2
    map: { over: $input.items, as: ask, max_parallel: 5 }
  - id: decide
    type: subgraph
    call: swarm-reduce@^1
    budget: { inner_steps: 2 }
    with: { ask: $shards.result.items, context: { preset: ${preset} } }
edges:
  - { from: shards, on: outcome, map: { done: decide, failed: shards } }
  - { from: decide, on: outcome, map: { done: done, needs-human: failed, failed: failed } }
terminal: [done, failed]
`;

function setup(preset = 'consensus'): { root: string; graph: string } {
  const root = mkdtempSync(join(tmpdir(), 'swarm-map-'));
  roots.push(root);
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  const bundle = draftElanBundle({ id: 'analyst', title: 'analyst cell', soul: 'judge the question from one angle' }, template);
  const dir = join(root, 'elans', 'analyst');
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(bundle.files)) writeFileSync(join(dir, name), text);
  const graph = join(root, 'weave.yaml');
  writeFileSync(graph, weave(preset));
  return { root, graph };
}

const envelope = (goal: string, verdict: string): ArtifactEnvelope => ({ apiVersion: 'elanous/elan-artifact@1', id: `analyst.${goal}`, kind: 'doc',
  title: goal, path: `/sim/${goal}.md`, producedBy: { elan: goal, template: 'analyst', role: 'analyst' }, version: 1, facts: { verdict } });

/** The synthetic world: per shard goal an opinion; the goals in `failFirst` die on their first attempt. */
function world(opinions: Record<string, string>, failFirst: ReadonlySet<string>) {
  const calls: string[] = [];
  const start: ElanCellStart = async (_template, req: ElanRequest) => {
    calls.push(req.goal);
    const attempt = calls.filter((g) => g === req.goal).length;
    const done: Promise<ElanCellEnd> = failFirst.has(req.goal) && attempt === 1
      ? Promise.reject(new Error(`body for ${req.goal} exited 137`))
      : Promise.resolve({ verdict: 'done', reason: 'ok', artifacts: opinions[req.goal] ? [envelope(req.goal, opinions[req.goal]!)] : [] });
    return { id: `${req.goal}-${attempt}`, done };
  };
  return { calls, start };
}

async function swarm(items: string[], opinions: Record<string, string>, failFirst: string[], preset = 'consensus') {
  const { root, graph } = setup(preset);
  const w = world(opinions, new Set(failFirst));
  const state = await runGraph(graph, { madeByUs: true, runId: `swarm-${items.length}-${failFirst.length}-${preset}`, quiet: true, input: { items },
    deps: { root: join(root, 'state'), inProcessHandlers: { ...defaultProductionInProcessHandlers(), 'elan-unit': createElanUnitHandler({ start: w.start }) } } });
  const decide = state.nodes.find((n) => n.nodeId === 'decide');
  const reduced = typeof decide?.output === 'string' ? JSON.parse(decide.output) as { outcome: string; result: Record<string, any> } : null;
  return { state, calls: w.calls, reduced };
}

describe('WEAVE-SWARM-MAP', () => {
  test('E1 · U1: 5 Elan shards, 2 fail → the retry runs only those 2 → consensus with the minority kept', async () => {
    const items = ['q1', 'q2', 'q3', 'q4', 'q5'];
    const opinions = { q1: 'ship', q2: 'ship', q3: 'hold', q4: 'ship', q5: 'hold' };
    const { state, calls, reduced } = await swarm(items, opinions, ['q2', 'q5']);
    expect(state.status).toBe('done');
    expect([...state.path]).toEqual(['shards', 'shards', 'decide', 'done']);
    // First visit: all five; the retry: exactly the two that failed.
    expect(calls.slice(0, 5).sort()).toEqual(items);
    expect(calls.slice(5).sort()).toEqual(['q2', 'q5']);
    expect(calls).toHaveLength(7);
    const second = JSON.parse(state.nodes.filter((n) => n.nodeId === 'shards')[1]!.output as string) as { evidence: { reusedCount: number; doneCount: number; children: Array<{ childRunId: string; reused: boolean }> } };
    expect(second.evidence.reusedCount).toBe(3);
    expect(second.evidence.doneCount).toBe(5);
    expect(second.evidence.children.filter((c) => !c.reused).every((c) => c.childRunId.endsWith('-retry2'))).toBe(true);
    expect(reduced?.outcome).toBe('done');
    expect(reduced?.result).toMatchObject({ kind: 'vote', decision: 'ship', majority: { value: 'ship', count: 3 }, minority: [{ value: 'hold', count: 2 }], answered: 5 });
  });

  test('seeded swarms: shard count · failures · opinions vary — only failed shards re-run, every opinion survives', async () => {
    let passed = 0;
    const seeds = 6;
    for (let seed = 0; seed < seeds; seed += 1) {
      const n = 3 + (seed % 4);
      const items = Array.from({ length: n }, (_, i) => `s${seed}q${i}`);
      const verdicts = ['ship', 'hold', 'drop'];
      const opinions = Object.fromEntries(items.map((item, i) => [item, verdicts[(i * (seed + 1)) % (seed % 3 === 0 ? 1 : 2)]!]));
      const failFirst = items.filter((_, i) => (i + seed) % 3 === 0);
      const { state, calls, reduced } = await swarm(items, opinions, failFirst);
      expect(calls).toHaveLength(n + failFirst.length);
      expect(calls.slice(n).sort()).toEqual([...failFirst].sort());
      const counts = new Map<string, number>();
      for (const item of items) counts.set(opinions[item]!, (counts.get(opinions[item]!) ?? 0) + 1);
      const kept = [reduced!.result.majority, ...reduced!.result.minority].filter(Boolean).map((o: { value: string; count: number }) => [o.value, o.count]);
      expect(new Map(kept as Array<[string, number]>)).toEqual(counts); // no opinion is lost
      expect(state.status).toBe(reduced!.outcome === 'done' ? 'done' : 'failed');
      passed += 1;
    }
    expect(passed).toBe(seeds);
    console.info(`[WEAVE-SWARM-MAP] seeded swarms=${seeds} passed=${passed}`);
  });

  test('a tie has no quorum → needs-human with every opinion listed, never a silent pick', async () => {
    const { state, reduced } = await swarm(['a', 'b', 'c', 'd'], { a: 'ship', b: 'hold', c: 'ship', d: 'hold' }, []);
    expect(reduced?.outcome).toBe('needs-human');
    expect(reduced?.result).toMatchObject({ decision: null, majority: null });
    expect(reduced?.result.minority.map((o: { value: string }) => o.value).sort()).toEqual(['hold', 'ship']);
    expect(state.status).toBe('failed');
  });

  test('merge through the real map → reduce path: a shard that ended with nothing makes the merge partial (needs-human · named)', async () => {
    const { state, reduced } = await swarm(['m1', 'm2', 'm3'], { m1: 'a', m2: '', m3: 'c' }, [], 'merge');
    expect(reduced?.outcome).toBe('needs-human');
    expect(reduced?.result).toMatchObject({ kind: 'merge', missing: [1], sources: [0, 2] });
    expect(reduced?.result.merged.map((e: { id: string }) => e.id)).toEqual(['analyst.m1', 'analyst.m3']);
    expect(state.status).toBe('failed');
  });

  test('merge preset joins every shard’s envelopes once (first copy wins)', () => {
    const presets = loadSwarmReducePolicy();
    const items = [{ envelopes: [{ id: 'a' }, { id: 'b' }] }, { envelopes: [{ id: 'b' }, { id: 'c' }] }];
    expect(reduceSwarm(items, 'merge', presets)).toMatchObject({ outcome: 'done', kind: 'merge', merged: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], sources: [0, 0, 1], missing: [], duplicates: 1 });
    // A shard that brought nothing makes the merge partial — named, never silently dropped.
    expect(reduceSwarm([...items, { envelopes: [] }, {}], 'merge', presets)).toMatchObject({ outcome: 'needs-human', missing: [2, 3], merged: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] });
    expect(reduceSwarm(items, 'no-such', presets).outcome).toBe('failed');
    expect(() => parseSwarmReducePolicy({ version: 1, presets: { x: { kind: 'vote', opinion: ['v'], quorum: 1.5, on_no_quorum: 'needs-human' } } })).toThrow(/quorum/u);
  });

  test('a re-entered map reuses ended-well children and gives a failed one the next attempt id', () => {
    const runs = new Map<string, { status: string; path: string[] }>([
      ['base', { status: 'failed', path: ['elan', 'failed'] }],
      ['base-retry2', { status: 'done', path: ['elan', 'failed'] }],
      ['ok', { status: 'done', path: ['elan', 'done'] }],
    ]);
    expect(pickMapChildAttempt('ok', (id) => runs.get(id))).toMatchObject({ childRunId: 'ok', attempt: 1, existing: { status: 'done' } });
    expect(pickMapChildAttempt('base', (id) => runs.get(id))).toEqual({ childRunId: 'base-retry3', attempt: 3 });
    expect(pickMapChildAttempt('fresh', (id) => runs.get(id))).toEqual({ childRunId: 'fresh', attempt: 1 });
  });
});
