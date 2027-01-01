import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nextNode, runGraph, selectNextEdge } from './runner.js';
import type { GraphEdgeSpec } from '../self-implement/graph-yaml.js';

const FALLBACK_EDGES: readonly GraphEdgeSpec[] = [{
  from: 'gate',
  on: 'outcome',
  map: { fail: 'failed', pass: 'review' },
  fallback: [
    { node: 'main-sync', requires: ['mergeMain', 'commitWork'] },
    { node: 'pr-ready', requires: ['openPr'] },
    { node: 'open-pr', requires: [] },
  ],
}];

test('selectNextEdge skips fallback nodes whose required capabilities are unavailable', () => {
  expect(selectNextEdge(FALLBACK_EDGES, 'gate', 'ok', 'ok', {}, ['mergeMain', 'commitWork']).to).toBe('main-sync');
  expect(selectNextEdge(FALLBACK_EDGES, 'gate', 'ok', 'ok', {}, ['mergeMain', 'openPr']).to).toBe('pr-ready');
  expect(selectNextEdge(FALLBACK_EDGES, 'gate', 'ok', 'ok', {}, ['mergeMain']).to).toBe('open-pr');
  expect(nextNode(FALLBACK_EDGES, 'gate', 'ok', 'ok')).toBe('open-pr');
});

test('selectNextEdge returns undefined when all fallback candidates are blocked', () => {
  const blockedOnly: readonly GraphEdgeSpec[] = [{
    from: 'gate',
    on: 'outcome',
    map: { fail: 'failed' },
    fallback: [
      { node: 'main-sync', requires: ['mergeMain', 'commitWork'] },
      { node: 'pr-ready', requires: ['openPr'] },
    ],
  }];
  expect(selectNextEdge(blockedOnly, 'gate', 'ok', 'ok', {}, ['mergeMain']).to).toBeUndefined();
});

test('runGraph honors inProcessHandlers as runtime capabilities and retains no-outgoing-edge when exhausted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'runner-routing-fallback-'));
  try {
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const graphPath = join(root, 'graph.yaml');
    writeFileSync(graphPath, [
      'graph_id: fallback-handlers-test',
      'version: 1',
      'entry_node: gate',
      'terminal_nodes: [done, failed]',
      'nodes:',
      '  - { node_id: gate, kind: gate, recipe: none, max_visits: 1 }',
      '  - { node_id: main-sync, kind: gate, recipe: none, max_visits: 1 }',
      '  - { node_id: open-pr, kind: gate, recipe: none, max_visits: 1 }',
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
      '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
      'edges:',
      '  - from: gate',
      '    on: outcome',
      '    map: { fail: failed }',
      '    fallback:',
      '      - { node: main-sync, requires: [mergeMain, commitWork] }',
      '      - { node: open-pr, requires: [openPr] }',
      '  - { from: main-sync, to: done }',
      '  - { from: open-pr, to: done }',
      '',
    ].join('\n'));

    const withHandlers = await runGraph(graphPath, {
      quiet: true,
      deps: {
        root,
        inProcessHandlers: {
          mergeMain: () => ({ ok: true, outcome: 'ok' }),
          commitWork: () => ({ ok: true, outcome: 'ok' }),
        },
      },
    });
    expect(withHandlers.status).toBe('done');
    expect(withHandlers.path).toEqual(['gate', 'main-sync', 'done']);

    const exhausted = await runGraph(graphPath, {
      quiet: true,
      deps: { root, availableCapabilities: ['mergeMain'] },
    });
    expect(exhausted.status).toBe('failed');
    expect(exhausted.reason).toBe('no-outgoing-edge');
    expect(exhausted.path).toEqual(['gate']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
