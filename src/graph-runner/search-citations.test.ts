import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKnowledgeStoreReadRegistry, type KnowledgeSearchFn } from '../graph-unify/wf-data-bind.js';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import { registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from './capabilities.js';
import { runGraph } from './runner.js';

const GRAPH = [
  'apiVersion: elanous.dev/graph/v2',
  'graph: { id: search-cite, version: 1.0.0, layer: flow, purpose: search then cited summary }',
  'entry: search',
  'nodes:',
  '  - { id: search, type: store, with: { op: search, collection: knowledge, query: "$input.q", limit: 5 } }',
  '  - { id: digest, type: llm-judge, requires: summary.compose@1, with: { cite: true, citations: "$search.result.citations" } }',
  'edges:',
  '  - { from: search, on: outcome, map: { done: digest, failed: failed } }',
  '  - { from: digest, on: outcome, map: { done: done, failed: failed } }',
  'terminal: [done, failed]',
].join('\n');

async function run(search: KnowledgeSearchFn) {
  const root = mkdtempSync(join(tmpdir(), 'search-citations-'));
  try {
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const graphPath = join(root, 'graph.yaml');
    writeFileSync(graphPath, GRAPH);
    let registry = createKnowledgeStoreReadRegistry(search);
    registry = registerGraphCapabilityContract(registry, { id: 'summary.compose@1', input: { type: 'object' }, output: { type: 'object' } });
    registry = registerGraphCapabilityProviderDeclaration(registry, {
      id: 'fake-summary', provides: ['summary.compose@1'], tier: 'free',
      invoke: context => {
        const citations = (context.nodeInput as { citations?: unknown }).citations;
        return { ok: true, outcome: 'done', result: { summary: 'digest', citations: Array.isArray(citations) ? citations : [] } };
      },
    });
    const state = await runGraph(graphPath, { input: { q: 'graph runner' }, quiet: true, deps: { root, capabilityProviders: registry } });
    const out = (id: string) => {
      const record = state.nodes.find(node => node.nodeId === id);
      const payload = JSON.parse(String(record?.output ?? 'null')) as {
        outcome?: unknown;
        result?: unknown;
        error?: unknown;
      } | null;
      return { ...payload, ok: record?.ok };
    };
    return { status: state.status, search: out('search'), digest: out('digest') };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('v2 store op search lowers onto the store.read@1 contract', () => {
  const lowered = lowerGraphV2(GRAPH, { label: 'search-cite' });
  expect(lowered.errors).toEqual([]);
  expect(lowered.template?.nodes.find(node => node.nodeId === 'search')?.requires).toBe('store.read@1');
});

test('U1: synthetic query → search returns 2 citations{source, span, score} and the cite:true summary passes', async () => {
  const r = await run(async () => ({ output: '2 matches', matches: [
    { path: 'notes/graph.md', lineNumber: 12, snippet: 'The graph runner drives every node.' },
    { path: 'notes/runner.md', lineNumber: 3, snippet: 'runner owns retries' },
  ] }));
  expect(r.status).toBe('done');
  const result = r.search.result as { citations: unknown[] };
  expect(result.citations).toEqual([
    { source: 'notes/graph.md', span: { line: 12, text: 'The graph runner drives every node.' }, score: 1 },
    { source: 'notes/runner.md', span: { line: 3, text: 'runner owns retries' }, score: 0.5 },
  ]);
  expect(r.digest.ok).toBe(true);
  expect((r.digest.result as { citations: unknown[] }).citations).toHaveLength(2);
});

test('E1: zero hits → search done with empty citations and a reason; cite:true summary fails its post invariant', async () => {
  const r = await run(async () => ({ output: '0 matches', matches: [] }));
  expect(r.search.ok).toBe(true);
  expect(r.search.outcome).toBe('done');
  expect(r.search.result).toMatchObject({ items: [], citations: [], reason: 'no matches' });
  expect(r.digest.ok).toBe(false);
  expect(r.digest.outcome).toBe('failed');
  expect(r.digest.error).toBe('post-invariant: cite requires non-empty result.citations');
  expect(r.status).toBe('failed');
});
