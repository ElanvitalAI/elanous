import { expect, test } from 'bun:test';
import { GRAPH_EDITOR_NODE_GROUPS, graphEditorHref, graphEditorNodeGroups, resolveGraphEditorMode } from './graph-editor-mode';
import { createNexusClient, type GraphKindEntry } from '@/nexus/client';
import { CORE_GRAPH_KINDS, CORE_WORKFLOW_KINDS } from '@/lib/run-graph-yaml-edit';

test('mode query selects harness and defaults unknown or absent values to workflow', () => {
  expect(resolveGraphEditorMode('harness')).toBe('harness');
  expect(resolveGraphEditorMode('workflow')).toBe('workflow');
  expect(resolveGraphEditorMode('other')).toBe('workflow');
  expect(resolveGraphEditorMode(null)).toBe('workflow');
});

test('mode links preserve the chosen graph vocabulary in the address', () => {
  expect(graphEditorHref('workflow')).toBe('/app/editor/?mode=workflow');
  expect(graphEditorHref('harness')).toBe('/app/editor/?mode=harness');
});

test('node groups put workflow tasks and harness steps on one palette without losing wire graph identity', () => {
  const workflow: GraphKindEntry = { graph: 'workflow', kind: 'task', description: 'task', plugin: null, core: true };
  const harness: GraphKindEntry = { graph: 'harness', kind: 'agent', description: 'agent', plugin: null, core: true };
  const plugin: GraphKindEntry = { graph: 'harness', kind: 'p:custom', description: 'custom', plugin: 'p', core: false };
  const groups = graphEditorNodeGroups([harness, plugin, workflow]);
  expect(GRAPH_EDITOR_NODE_GROUPS.map(({ graph, label }) => ({ graph, label }))).toEqual([
    { graph: 'workflow', label: 'Work nodes' },
    { graph: 'harness', label: 'Run step nodes' },
  ]);
  expect(groups).toEqual([
    { graph: 'workflow', label: 'Work nodes', kinds: [workflow], known: [workflow], fallback: false },
    { graph: 'harness', label: 'Run step nodes', kinds: [harness, plugin], known: [harness, plugin], fallback: false },
  ]);
  expect(groups[1]?.kinds[1]).toBe(plugin);
});

test('node groups fall back independently to existing core graph kinds', () => {
  const workflow: GraphKindEntry = { graph: 'workflow', kind: 'p:task', description: 'plugin task', plugin: 'p', core: false };
  const groups = graphEditorNodeGroups([workflow]);
  expect(groups[0]).toEqual({ graph: 'workflow', label: 'Work nodes', kinds: [workflow], known: [workflow], fallback: false });
  expect(groups[1]?.fallback).toBe(true);
  expect(groups[1]?.kinds.map((entry) => entry.kind)).toEqual([...CORE_GRAPH_KINDS]);
  expect(groups[1]?.kinds.every((entry) => entry.graph === 'harness' && entry.plugin === null && entry.core)).toBe(true);
  const empty = graphEditorNodeGroups([]);
  expect(empty.map((group) => group.kinds.map((entry) => entry.kind))).toEqual([
    [...CORE_WORKFLOW_KINDS], [...CORE_GRAPH_KINDS],
  ]);
  expect(empty.map((group) => group.fallback)).toEqual([true, true]);
});

test('WEAVE-PALETTE-NO-HQ-KITS-1213 — hq kinds (kit:*) stay off a normal palette and come back with Settings → Advanced', () => {
  const agent: GraphKindEntry = { graph: 'harness', kind: 'agent', description: 'agent', plugin: null, core: true, audience: 'product' };
  const kitH: GraphKindEntry = { graph: 'harness', kind: 'kit:receipt', description: 'receipts', plugin: 'kit', core: false, audience: 'hq' };
  const kitW: GraphKindEntry = { graph: 'workflow', kind: 'kit:reap', description: 'reap', plugin: 'kit', core: false, audience: 'hq' };
  const bash: GraphKindEntry = { graph: 'workflow', kind: 'bash', description: 'bash', plugin: null, core: true, audience: 'product' };
  const older: GraphKindEntry = { graph: 'harness', kind: 'p:custom', description: 'custom', plugin: 'p', core: false }; // older daemon: no audience
  const normal = graphEditorNodeGroups([agent, kitH, kitW, bash, older]);
  expect(normal.flatMap((g) => g.kinds.map((k) => k.kind))).toEqual(['bash', 'agent', 'p:custom']);
  expect(normal.map((g) => g.fallback)).toEqual([false, false]);
  const advanced = graphEditorNodeGroups([agent, kitH, kitW, bash, older], { advanced: true });
  expect(advanced.flatMap((g) => g.kinds.map((k) => k.kind))).toEqual(['kit:reap', 'bash', 'agent', 'kit:receipt', 'p:custom']);
  // Only hq kinds for a graph: the core kinds show (no «could not load» notice — the daemon did answer).
  const onlyKits = graphEditorNodeGroups([kitW, agent]);
  expect(onlyKits[0]!.kinds.map((k) => k.kind)).toEqual([...CORE_WORKFLOW_KINDS]);
  expect(onlyKits[0]!.fallback).toBe(false);
  // Validation keeps every kind: a kit added in Advanced mode stays valid after Advanced is turned off.
  expect(normal[1]!.known.map((k) => k.kind)).toEqual(['agent', 'kit:receipt', 'p:custom']);
  expect(normal[0]!.known.map((k) => k.kind)).toEqual(['kit:reap', 'bash']);
});

test('graph vocabulary and validation use mode-scoped wire endpoints; 422 returns blocking errors', async () => {
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  const client = createNexusClient({ baseUrl: 'http://localhost', fetchImpl: (async (input, init) => {
    const path = new URL(String(input)).pathname + new URL(String(input)).search;
    calls.push({ path, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    return Response.json(path === '/v1/graphs/validate'
      ? { ok: false, errors: [{ path: 'nodes', message: 'bad kind' }], ignoredKeys: ['extra'] }
      : { kinds: [{ graph: 'harness', kind: 'p:custom', plugin: 'p', description: 'custom', core: false }] },
    { status: path === '/v1/graphs/validate' ? 422 : 200 });
  }) as typeof fetch });
  expect((await client.getGraphKinds('harness')).kinds[0]?.plugin).toBe('p');
  expect(await client.validateGraph('harness', 'graph_id: demo')).toEqual({
    ok: false, errors: [{ path: 'nodes', message: 'bad kind' }], ignoredKeys: ['extra'],
  });
  expect(calls).toEqual([
    { path: '/v1/graph/kinds?graph=harness', method: 'GET', body: null },
    { path: '/v1/graphs/validate', method: 'POST', body: { graph: 'harness', yaml: 'graph_id: demo' } },
  ]);
});
