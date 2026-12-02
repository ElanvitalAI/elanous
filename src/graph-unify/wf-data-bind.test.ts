import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HARNESS_CORE_KINDS } from '../graph-kinds/registry.js';
import {
  emptyGraphCapabilityRegistry,
  registerGraphCapabilityContract,
  registerGraphCapabilityProviderDeclaration,
} from '../graph-runner/capabilities.js';
import { runGraph } from '../graph-runner/runner.js';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import type { WorkflowDefinition } from '../workflow-runtime/types.js';
import { lowerWorkflowDataToGraphV2, runWf2gDataBindEquivalence, type KnowledgeSearchFn } from './wf-to-graph.js';

const EXPECTED_CORE_KINDS = [
  'agent', 'gate', 'git', 'judge', 'observe', 'hitl', 'subgraph', 'prompt', 'classify', 'capability', 'memory', 'decision',
] as const;

function fourKindWorkflow(itemsJson: string): WorkflowDefinition {
  return {
    name: 'wf-data-bind-sample',
    description: 'Four data node kinds lowered via WF2G',
    nodes: [
      {
        id: 'prep',
        set: {
          fields: {
            topic: '$ARGUMENTS',
            query: 'guide $ARGUMENTS',
            items: itemsJson,
          },
        },
      },
      {
        id: 'only-admin',
        depends_on: ['prep'],
        filter: {
          items: '$prep.output.items',
          condition: "$item.role == 'admin'",
        },
      },
      {
        id: 'lookup',
        depends_on: ['prep'],
        knowledge: {
          query: '$prep.output.query',
        },
      },
      {
        id: 'render',
        depends_on: ['prep', 'only-admin', 'lookup'],
        template: {
          template: 'Topic={{ARGUMENTS}}|Admins={{only-admin.output}}|Notes={{lookup.output}}',
        },
      },
    ],
  };
}

test('GRAPH-DATA-BIND: WF2G lowers set/template/filter(map.where)/knowledge(cap:store) with identical outputs and 0 new kinds/engines', async () => {
  expect([...HARNESS_CORE_KINDS]).toEqual([...EXPECTED_CORE_KINDS]);
  const workflow = fourKindWorkflow(JSON.stringify([
    { name: 'alice', role: 'admin' },
    { name: 'bob', role: 'guest' },
    { name: 'carol', role: 'admin' },
  ]));
  const searchObsidian: KnowledgeSearchFn = async ({ query, limit }) => ({
    output: '',
    matches: [
      { path: 'notes/graph.md', lineNumber: 12, snippet: `Matched ${query} (limit=${limit})` },
      { path: 'notes/bind.md', lineNumber: 4, snippet: 'Zero new kinds and zero expression engines' },
    ],
  });

  const lowered = lowerWorkflowDataToGraphV2(workflow);
  expect(lowered.ok).toBe(true);
  if (!lowered.ok) return;
  expect(lowered.newKindsAdded).toBe(0);
  expect(lowered.expressionEnginesAdded).toBe(0);
  expect(lowered.template.nodes.every(node => (HARNESS_CORE_KINDS as readonly string[]).includes(node.kind))).toBe(true);
  expect(lowered.yaml).toContain('$input.arguments');
  expect(lowered.yaml).toContain('$prep.result.items');
  expect(lowered.yaml).toContain('$prep.result.query');
  expect(lowered.yaml).toContain('$only-admin.result');
  expect(lowered.yaml).toContain('$lookup.result.output');
  expect(lowered.yaml).toContain('requires: store.read@1');

  const receipt = await runWf2gDataBindEquivalence({
    workflow,
    arguments: 'data-binding',
    searchObsidian,
  });
  expect(receipt.verdict).toBe('PASS');
  expect(receipt.outputsMatch).toBe(true);
  expect(receipt.newKindsAdded).toBe(0);
  expect(receipt.expressionEnginesAdded).toBe(0);
  expect(receipt.inputReferences.hasInputRef).toBe(true);
  expect(receipt.inputReferences.hasNodeResultRef).toBe(true);
  expect(receipt.filterMapWhere).toEqual([
    { nodeId: 'only-admin', where: { left: '$item.role', op: '==', right: 'admin' } },
  ]);
  expect(receipt.knowledgeContract).toEqual([{ nodeId: 'lookup', requires: 'store.read@1' }]);
  expect(receipt.perNodeComparison.map(item => ({ id: item.nodeId, kind: item.sourceKind, equal: item.equal }))).toEqual([
    { id: 'prep', kind: 'set', equal: true },
    { id: 'only-admin', kind: 'filter', equal: true },
    { id: 'lookup', kind: 'knowledge', equal: true },
    { id: 'render', kind: 'template', equal: true },
  ]);
  const renderRow = receipt.perNodeComparison.find(item => item.nodeId === 'render');
  expect(String(renderRow?.graphResult)).toContain('Topic=data-binding');
  expect(String(renderRow?.graphResult)).toContain('"alice"');
  expect(String(renderRow?.graphResult)).not.toContain('"bob"');
  expect(String(renderRow?.graphResult)).toContain('— notes/graph.md:12');
});

test('GRAPH-DATA-BIND failure path: injected knowledge store.read@1 failure surfaces explicitly in receipt', async () => {
  const workflow = fourKindWorkflow(JSON.stringify([{ name: 'alice', role: 'admin' }]));
  const failingSearch: KnowledgeSearchFn = async () => ({
    output: '',
    matches: [],
    error: 'vault index unreadable (EIO)',
  });

  const receipt = await runWf2gDataBindEquivalence({
    workflow,
    arguments: 'broken-store',
    searchObsidian: failingSearch,
  });
  expect(receipt.verdict).toBe('FAIL');
  expect(receipt.graphStatus).toBe('failed');
  expect(receipt.failureObserved).toBeDefined();
  expect(receipt.failureObserved?.nodeId).toBe('lookup');
  expect(receipt.failureObserved?.error).toContain('STORE_READ_FAILED');
  expect(receipt.failureObserved?.cause).toContain('vault index unreadable (EIO)');

  const throwingReceipt = await runWf2gDataBindEquivalence({
    workflow,
    arguments: 'thrown-store',
    searchObsidian: async () => { throw new Error('disk offline'); },
  });
  expect(throwingReceipt.verdict).toBe('FAIL');
  expect(throwingReceipt.graphStatus).toBe('failed');
  expect(throwingReceipt.failureObserved?.nodeId).toBe('lookup');
  expect(throwingReceipt.failureObserved?.error).toContain('STORE_READ_FAILED');
  expect(throwingReceipt.failureObserved?.cause).toContain('disk offline');
});

test('GRAPH-DATA-BIND edge paths: empty input and large input preserve exact WF2G output equivalence', async () => {
  const emptyWorkflow = fourKindWorkflow('[]');
  const emptySearch: KnowledgeSearchFn = async () => ({ output: '', matches: [] });
  const emptyReceipt = await runWf2gDataBindEquivalence({
    workflow: emptyWorkflow,
    arguments: '',
    searchObsidian: emptySearch,
  });
  expect(emptyReceipt.verdict).toBe('PASS');
  expect(emptyReceipt.outputsMatch).toBe(true);
  expect(emptyReceipt.perNodeComparison.find(item => item.nodeId === 'only-admin')?.graphResult).toEqual([]);
  expect(emptyReceipt.perNodeComparison.find(item => item.nodeId === 'lookup')?.graphResult).toBe('');
  expect(emptyReceipt.perNodeComparison.find(item => item.nodeId === 'render')?.graphResult).toBe('Topic=|Admins=[]|Notes=');

  const largeItems = Array.from({ length: 120 }, (_, idx) => ({
    id: idx,
    role: idx % 3 === 0 ? 'admin' : 'member',
  }));
  const largeWorkflow = fourKindWorkflow(JSON.stringify(largeItems));
  const largeReceipt = await runWf2gDataBindEquivalence({
    workflow: largeWorkflow,
    arguments: 'large-batch',
    searchObsidian: async ({ query }) => ({
      output: '',
      matches: [{ path: 'notes/large.md', lineNumber: 1, snippet: `ok:${query}` }],
    }),
  });
  expect(largeReceipt.verdict).toBe('PASS');
  expect(largeReceipt.outputsMatch).toBe(true);
  const filtered = largeReceipt.perNodeComparison.find(item => item.nodeId === 'only-admin')?.graphResult as unknown[];
  expect(filtered).toHaveLength(40);
});

test('GRAPH-DATA-BIND zero expression engine: rejects compound filter conditions and invalid map.where', () => {
  const compound: WorkflowDefinition = {
    name: 'compound-filter',
    description: 'reject compound',
    nodes: [
      { id: 'bad', filter: { items: '["a","b"]', condition: "$item == 'a' && $index == 0" } },
    ],
  };
  const lowered = lowerWorkflowDataToGraphV2(compound);
  expect(lowered.ok).toBe(false);
  if (!lowered.ok) expect(lowered.reason).toContain('zero expression engine');

  const badYaml = [
    'apiVersion: elanous.dev/graph/v2',
    'graph: { id: bad-where, version: 1.0.0, layer: flow, purpose: reject compound where }',
    'entry: pick',
    'nodes:',
    '  - id: pick',
    '    type: observe',
    '    map: { over: "$input.items", as: item, where: { left: "$item.a && $item.b", op: "==", right: true } }',
    'edges:',
    '  - { from: pick, to: done }',
    'terminal: [done, failed]',
  ].join('\n');
  expect(lowerGraphV2(badYaml).errors.some(issue => issue.path.endsWith('/map/where'))).toBe(true);
});

test('GRAPH-DATA-BIND: static capability map.where filters items before capability invocation and join', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-v2-map-where-'));
  try {
    const graphPath = join(root, 'graph.yaml');
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    writeFileSync(graphPath, [
      'apiVersion: elanous.dev/graph/v2',
      'graph: { id: static-map-where, version: 1.0.0, layer: flow, purpose: map.where static filter }',
      'entry: collect',
      'nodes:',
      '  - { id: collect, type: store, requires: store.read@1, with: { op: list, collection: scraps } }',
      '  - id: extract',
      '    type: extract',
      '    requires: extract.item@1',
      '    map:',
      '      over: "$collect.result.items"',
      '      as: scrap',
      '      max_parallel: 4', // 출처: .rules/30-harness/testing-gates.md R-TST36 · src/graph-v2/lower.ts 정적 map 상한.
      '      where: { left: "$scrap.keep", op: "==", right: true }',
      '    with: { target: "$scrap.id", tag: "$input.tag" }',
      'edges:',
      '  - { from: collect, to: extract }',
      '  - { from: extract, on: outcome, map: { ok: done, done: done, fail: failed } }',
      'terminal: [done, failed]',
    ].join('\n'));
    const seen: Array<{ target: unknown; tag: unknown }> = [];
    let registry = emptyGraphCapabilityRegistry();
    registry = registerGraphCapabilityContract(registry, { id: 'store.read@1', input: { type: 'object' }, output: { type: 'object' } });
    registry = registerGraphCapabilityContract(registry, { id: 'extract.item@1', input: { type: 'object' }, output: { type: 'object' } });
    registry = registerGraphCapabilityProviderDeclaration(registry, {
      id: 'fake-store',
      provides: ['store.read@1'],
      tier: 'free',
      invoke: () => ({
        ok: true,
        outcome: 'ok',
        result: {
          items: [
            { id: 's-1', keep: true },
            { id: 's-2', keep: false },
            { id: 's-3', keep: true },
          ],
        },
      }),
    });
    registry = registerGraphCapabilityProviderDeclaration(registry, {
      id: 'fake-extract',
      provides: ['extract.item@1'],
      tier: 'free',
      invoke: context => {
        const req = context.nodeInput as Record<string, unknown>;
        seen.push({ target: req.target, tag: req.tag });
        return { ok: true, outcome: 'ok', result: { extracted: `${req.target}:${req.tag}` } };
      },
    });

    const state = await runGraph(graphPath, {
      input: { tag: 'v2' },
      quiet: true,
      deps: { root, capabilityProviders: registry },
    });
    expect(state.status).toBe('done');
    expect([...seen].sort((a, b) => String(a.target).localeCompare(String(b.target)))).toEqual([
      { target: 's-1', tag: 'v2' },
      { target: 's-3', tag: 'v2' },
    ]);
    const joined = state.nodes.find(record => record.nodeId === 'extract');
    const parsed = joined?.output ? JSON.parse(String(joined.output)) as { result?: { items?: unknown[] } } : undefined;
    expect(parsed?.result?.items).toEqual([{ extracted: 's-1:v2' }, { extracted: 's-3:v2' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
