import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGraphRun, runGraph, type GraphRunOptions } from './runner.js';
import { CAP_REQUIREMENT, capChangeAllowed, graphRunCap, nodeEffectiveCap, parseCapLevel } from './cap-inherit.js';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from './capabilities.js';
import type { GraphVariantPlan } from '../self-implement/graph-variant.js';
import type { GraphTemplateSpec } from '../self-implement/graph-yaml.js';

/** GRAPH-CAP-ENFORCE — 층 RFC §1 상한 사다리의 가짜 세계 회귀.
 *  fixture: v2 unit 그래프(store.read@1 능력)가 매핑되지 않은 outcome 을 보고하면 growth 가
 *  제안되고, 유효 상한이 L2 미만이면 적용이 거부되며 L3 런은 판 diff·근거 원장을 남긴다. */
const dirs: string[] = [];

function v2Source(cap?: string, nodeCap?: string): string {
  return [
    'apiVersion: elanous.dev/graph/v2',
    'graph: { id: cap-enforce-sim, version: 1.0.0, layer: unit, purpose: GRAPH-CAP-ENFORCE fake regression }',
    'grow: on',
    ...(cap ? [`cap: ${cap}`] : []),
    'entry: probe',
    'nodes:',
    `  - { id: probe, type: store, requires: store.read@1${nodeCap ? `, cap: ${nodeCap}` : ''}, with: { op: list, collection: scraps } }`,
    'edges:',
    '  - { from: probe, on: outcome, map: { ok: done } }',
    'terminal: [done]',
    '',
  ].join('\n');
}

function capFixture(cap?: string, nodeCap?: string): { path: string; root: string } {
  const root = mkdtempSync(join(tmpdir(), 'graph-cap-enforce-'));
  dirs.push(root);
  const path = join(root, 'graph.yaml');
  writeFileSync(path, v2Source(cap, nodeCap));
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  return { path, root };
}

function fakeProviders() {
  return registerGraphCapabilityProviderDeclaration(
    registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), { id: 'store.read@1', input: { type: 'object' },
      output: { type: 'object', required: ['items'], properties: { items: { type: 'array' } } } }),
    { id: 'fake-store', provides: ['store.read@1'], tier: 'free',
      invoke: () => ({ ok: true, outcome: 'odd', result: { items: [] }, evidence: { source: 'fake-world' } }) });
}

const growthProposer = () => ({ node: { nodeId: 'arg-repair', kind: 'agent' as const, recipe: 'none', maxVisits: 1, // 근거: RFC-graph-over-workflow-layering-2026-10-18 §1 — 상한 사다리가 다루는 growth 제안(제안 노드 1회 방문)
  contract: { inputs: [], tools: 'read-only' as const, outputs: [] } }, returnTo: 'done', reason: 'ARG repair for odd outcome' });

function capDeps(root: string): NonNullable<GraphRunOptions['deps']> {
  return { root: join(root, 'state'), capabilityProviders: fakeProviders(), growthProposer,
    growthScope: 'task-agent' } as unknown as NonNullable<GraphRunOptions['deps']>;
}

test('GRAPH-CAP-ENFORCE unit: parseCapLevel·graphRunCap 층 기본값과 min 상속', () => {
  expect(parseCapLevel('L0')).toBe(0);
  expect(parseCapLevel('L3')).toBe(3);
  expect(parseCapLevel('L4')).toBeUndefined();
  const lowered = lowerGraphV2(v2Source('L2', 'L0'));
  expect(lowered.errors).toEqual([]);
  expect(lowered.template?.v2?.cap).toBe('L2');
  expect(lowered.template?.nodes.find((node) => node.nodeId === 'probe')?.cap).toBe('L0');
  const runCap = graphRunCap(lowered.template!);
  expect(runCap).toEqual({ declared: 'L2', effective: 2 });
  expect(nodeEffectiveCap(lowered.template!, runCap, 'probe')).toBe(0);
  expect(nodeEffectiveCap(lowered.template!, runCap, 'missing')).toBe(2);
  expect(graphRunCap({ nodes: [] } as unknown as GraphTemplateSpec)).toBeUndefined();
  const flowDefault = lowerGraphV2(v2Source().replace('layer: unit', 'layer: flow'));
  expect(graphRunCap(flowDefault.template!)).toEqual({ effective: 2 });
  const unitDefault = lowerGraphV2(v2Source());
  expect(graphRunCap(unitDefault.template!)).toEqual({ effective: 0 });
  expect(capChangeAllowed(undefined, CAP_REQUIREMENT.structureAppend)).toBe(true);
  expect(capChangeAllowed(1, CAP_REQUIREMENT.structureAppend)).toBe(false);
});

test('inherited ceiling is the minimum for all levels, including legacy children', () => {
  for (const parent of [0, 1, 2, 3] as const) for (const own of [0, 1, 2, 3] as const) {
    const graph = lowerGraphV2(v2Source(`L${own}`)).template!;
    expect(Number(graphRunCap(graph, parent)?.effective)).toBe(Math.min(parent, own));
  }
  expect(graphRunCap({ nodes: [] } as unknown as GraphTemplateSpec, 0)?.effective).toBe(0);
  expect(() => graphRunCap(lowerGraphV2(v2Source('L3')).template!, 4 as 3)).toThrow();
});

test('parent ceiling blocks child variant even when child declares L3', async () => {
  const { path, root } = capFixture('L3');
  const variant = { overlayId: 'test', ops: [] } as unknown as GraphVariantPlan;
  await expect(runGraph(path, { inheritedCap: 0, variant: { goal: 'test', plan: variant }, deps: capDeps(root) })).rejects.toThrow('cap L0');
});

test('GRAPH-CAP-ENFORCE lower: v2 감독자 권한을 검증하여 보존하고 잘못된 선언을 거부한다', () => {
  const supervisor = 'supervisors: [{ ref: "loop:arg@1", role: primary, scope: run, authority: [reroute], requires: [elanous.dev/arg] }]\n';
  const lowered = lowerGraphV2(v2Source('L2') + supervisor);
  expect(lowered.errors).toEqual([]);
  expect(lowered.template?.supervisors).toEqual([{ ref: 'loop:arg@1', role: 'primary', scope: 'run', authority: ['reroute'], requires: ['elanous.dev/arg'] }]);
  const invalid = lowerGraphV2(v2Source('L2') + supervisor.replace('reroute', 'invented'));
  expect(invalid.errors.some(issue => issue.path.includes('/supervisors/'))).toBe(true);
  expect(invalid.template).toBeUndefined();
});

test('GRAPH-CAP-ENFORCE lower: cap 선언이 거부 없이 판에 내려간다', () => {
  const lowered = lowerGraphV2(v2Source('L3'));
  expect(lowered.errors).toEqual([]);
  expect(lowered.template?.v2?.cap).toBe('L3');
  expect(lowered.errors.some((issue) => issue.message.includes('안전 거부'))).toBe(false);
});

test('GRAPH-CAP-ENFORCE run: 유효 상한 L0(unit 기본값)은 변형 선택을 거부한다', async () => {
  const { path, root } = capFixture();
  await expect(runGraph(path, { quiet: true, deps: capDeps(root),
    variant: { goal: 'replan', plan: {} as GraphVariantPlan } } as never))
    .rejects.toThrow('graph variant rejected: cap L0 forbids variant selection (L1 required)');
});

test('GRAPH-CAP-ENFORCE run: L0 런은 growth 적용을 거부하고 원장에 상향 근거를 남긴다', async () => {
  const { path, root } = capFixture();
  const state = await runGraph(path, { quiet: true, deps: capDeps(root) });
  expect(state.path).not.toContain('arg-repair');
  expect(state.growth ?? []).toHaveLength(0);
  const rejected = state.growthEvents?.filter((event) => event.phase === 'rejected') ?? [];
  expect(rejected.at(-1)?.reason).toBe('cap L0 forbids structural growth (L2 required)');
  expect(state.capLedger).toHaveLength(1);
  expect(state.capLedger![0]).toMatchObject({ nodeId: 'probe', change: 'growth', requested: 'L2', effective: 'L0',
    outcome: 'refused', escalation: 'needs-human', reason: 'ARG repair for odd outcome',
    proposal: { nodeId: 'arg-repair', kind: 'agent' } });
});

test('GRAPH-CAP-ENFORCE run: L2 런은 growth 를 적용한다(판 원장 없음)', async () => {
  const { path, root } = capFixture('L2');
  const state = await runGraph(path, { quiet: true, deps: capDeps(root) });
  expect(state.path).toContain('arg-repair');
  expect(state.growth).toHaveLength(1);
  expect(state.status).toBe('done');
  expect(state.capLedger).toBeUndefined();
});

test('GRAPH-CAP-ENFORCE run: L3 런은 적용된 구조 변경의 판 diff·근거를 원장에 남긴다', async () => {
  const { path, root } = capFixture('L3');
  const state = await runGraph(path, { quiet: true, deps: capDeps(root) });
  expect(state.growth).toHaveLength(1);
  expect(state.capLedger).toHaveLength(1);
  const entry = state.capLedger![0]!;
  expect(entry).toMatchObject({ nodeId: 'probe', change: 'growth', requested: 'L2', effective: 'L3', outcome: 'applied',
    reason: 'ARG repair for odd outcome', edition: { addedNode: 'arg-repair', kind: 'agent' } });
  expect(entry.edition!.beforeGraphHash).toBeDefined();
  expect(entry.edition!.afterGraphHash).not.toBe(entry.edition!.beforeGraphHash);
});

test('GRAPH-CAP-ENFORCE run: 노드 선언 L0 은 런 상한 L3 보다 우선한다(min 상속)', async () => {
  const { path, root } = capFixture('L3', 'L0');
  const state = await runGraph(path, { quiet: true, deps: capDeps(root) });
  expect(state.growth ?? []).toHaveLength(0);
  expect(state.capLedger![0]).toMatchObject({ effective: 'L0', outcome: 'refused' });
});

test('GRAPH-CAP-ENFORCE regression: v1 그래프는 상한 해석 없이 기존 growth 동작을 유지한다', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-cap-v1-regression-'));
  dirs.push(root);
  const graph = join(root, 'graph.yaml');
  writeFileSync(join(root, 'recipes.yaml'), 'probe:\n  command: "printf probe"\n');
  writeFileSync(graph, [
    'grow: on',
    'graph_id: cap-v1-regression', 'version: 1', 'entry_node: first', 'terminal_nodes: [done, failed]', 'nodes:',
    "  - { node_id: first, kind: agent, recipe: 'cmd:probe', max_visits: 1 }",
    "  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }",
    "  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }", 'edges:',
    '  - { from: first, on: outcome, map: { ok: done, fail: failed } }', '',
  ].join('\n'));
  const state = await runGraph(graph, { quiet: true, deps: { root, growthScope: 'task-agent', growthProposer,
    runBash: async () => ({ stdout: '{"outcome":"new"}', stderr: '', exitCode: 0 }) } });
  expect(state.growth).toHaveLength(1);
  expect(state.path).toContain('arg-repair');
  expect(state.capLedger).toBeUndefined();
  const saved = JSON.parse(readFileSync(state.statePath, 'utf8')) as { capLedger?: unknown };
  expect(saved.capLedger).toBeUndefined();
});

test('GRAPH-CAP-ENFORCE rejects invalid cap declarations and inherited cap', () => {
  const graph = { v2: { layer: 'flow', cap: 'L4' }, nodes: [{ nodeId: 'n', cap: 'L9' }] } as unknown as GraphTemplateSpec;
  expect(() => graphRunCap(graph)).toThrow('invalid graph cap');
  expect(() => graphRunCap(graph, 4 as never)).toThrow('invalid inherited graph cap');
  expect(() => nodeEffectiveCap(graph, { effective: 2 }, 'n')).toThrow('invalid cap for node n');
});

test("fan-out children inherit the completing node's narrowed cap", async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-fanout-cap-'));
  dirs.push(root);
  const graph = join(root, 'graph.yaml');
  const once = 1; // each node runs once (YAML max_visits)
  writeFileSync(join(root, 'recipes.yaml'), 'start:\n  command: start\nbranch:\n  command: branch\n');
  writeFileSync(graph, `grow: on
graph_id: fanout-cap
version: 1
entry_node: start
terminal_nodes: [done, failed]
nodes:
  - { node_id: start, kind: agent, recipe: 'cmd:start', max_visits: ${once}, cap: L0 }
  - { node_id: left, kind: agent, recipe: 'cmd:branch', max_visits: ${once}, needs: [start] }
  - { node_id: right, kind: agent, recipe: 'cmd:branch', max_visits: ${once}, needs: [start] }
  - { node_id: joined, kind: gate, recipe: none, max_visits: ${once}, needs: [left, right] }
  - { node_id: done, kind: gate, recipe: none, max_visits: ${once} }
  - { node_id: failed, kind: gate, recipe: none, max_visits: ${once} }
edges:
  - { from: start, on: outcome, map: { fail: failed } }
  - { from: joined, on: outcome, map: { ok: done, fail: failed } }
`);
  const result = await runGraph(graph, { quiet: true, inheritedCap: 3, deps: {
    root, growthScope: 'task-agent', growthProposer,
    runBash: async (command: string) => ({ stdout: JSON.stringify({ outcome: command === 'branch' ? 'odd' : 'ok' }), stderr: '', exitCode: 0 }),
  } });
  expect(result.effectiveCap).toBe(3);
  const branches = Object.values(result.fanOuts?.['start:ok']?.branches ?? {});
  expect(branches).toHaveLength(2);
  // Fan-out branches are single-node subruns with no outgoing edges, so growth
  // is not attempted here. Verify the inherited ceiling directly instead.
  for (const branch of branches) {
    const child = readGraphRun('fanout-cap', branch.runId, root);
    expect(child.effectiveCap).toBe(0);
  }
});
