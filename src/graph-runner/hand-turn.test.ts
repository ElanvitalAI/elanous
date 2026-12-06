import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from './runner.js';
import { createHandTurnHandler, type HandTurnTerminal } from './hand-turn.js';

const cases: Array<[HandTurnTerminal, string]> = [
  [{ status: 'completed', disposition: 'reusable' }, 'completed'],
  [{ status: 'failed', disposition: 'broken', failure: { class: 'crash' } }, 'broken'],
  [{ status: 'failed', disposition: 'broken', failure: { class: 'gatekeeper' } }, 'broken'],
  [{ status: 'failed', disposition: 'broken', failure: { class: 'usage_limit', resetAt: '2030-01-01T00:00:00Z' } }, 'usage_limit'],
];
for (const [terminal, route] of cases) test(`hand turn graph routes ${route}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-graph-'));
  try {
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const graph = join(root, 'graph.yaml');
    // 출처: #41064 — 이 fixture는 비순환 그래프이므로 경로마다 각 노드를 최대 한 번 방문한다.
    const maxVisits = 1;
    writeFileSync(graph, `graph_id: hand-test
version: 1
entry_node: hand
terminal_nodes: [done, failed]
nodes:
  - { node_id: hand, kind: agent, recipe: 'handler:hand-turn', max_visits: ${maxVisits} }
  - { node_id: completed, kind: agent, recipe: 'handler:finish', max_visits: ${maxVisits} }
  - { node_id: broken, kind: agent, recipe: 'handler:finish', max_visits: ${maxVisits} }
  - { node_id: usage-limit, kind: agent, recipe: 'handler:finish', max_visits: ${maxVisits} }
  - { node_id: invalid, kind: gate, recipe: none, max_visits: ${maxVisits} }
  - { node_id: done, kind: gate, recipe: none, max_visits: ${maxVisits} }
  - { node_id: failed, kind: gate, recipe: none, max_visits: ${maxVisits} }
edges:
  - { from: hand, on: outcome, map: { completed: completed, broken: broken, usage_limit: usage-limit, invalid: failed } }
  - { from: completed, on: outcome, map: { ok: done } }
  - { from: broken, on: outcome, map: { ok: done } }
  - { from: usage-limit, on: outcome, map: { ok: done } }
`);
    let calls = 0;
    const state = await runGraph(graph, { input: { task: 'fake hand' }, deps: { root, inProcessHandlers: {
      finish: async () => ({ ok: true, outcome: 'ok' }),
      'hand-turn': createHandTurnHandler(async context => { calls++; expect(context.input).toEqual({ task: 'fake hand' }); return terminal; }),
    } } });
    expect(calls).toBe(1);
    expect(state.status).toBe('done');
    expect(state.path).toEqual(['hand', route === 'usage_limit' ? 'usage-limit' : route, 'done']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('malformed limits and thrown executions fail closed', async () => {
  const context = { graphId: 'g', runId: 'r', nodeId: 'n', input: {}, outputs: {} };
  const missingReset = createHandTurnHandler(async () => ({ status: 'failed', disposition: 'broken', failure: { class: 'usage_limit' } }));
  expect(await missingReset(context)).toMatchObject({ ok: false, outcome: 'invalid' });
  const throws = createHandTurnHandler(async () => { throw new Error('unknown effect'); });
  expect(await throws(context)).toMatchObject({ ok: false, outcome: 'invalid' });
});
