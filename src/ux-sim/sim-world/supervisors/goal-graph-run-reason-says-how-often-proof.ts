import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FailureNodeRecord } from '../../../graph-runner/failure-reason.js';
import { failedRunReason } from '../../../graph-runner/failure-reason.js';
import { runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GRAPH-RUN-REASON-SAYS-HOW-OFTEN-PROOF',
  title: 'Repeated graph failure reasons',
  async run(ctx) {
    const graph = join(ctx.universeRoot, 'graph.yaml');
    writeFileSync(graph, [
      'graph_id: repeat-reason', 'version: 1', 'entry_node: push', 'terminal_nodes: [failed]', 'nodes:',
      "  - { node_id: push, kind: observe, recipe: 'handler:push', max_visits: 3 }",
      "  - { node_id: repair, kind: gate, recipe: 'handler:repair', max_visits: 2 }",
      '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }', 'edges:',
      '  - { from: push, on: outcome, map: { fail: repair, error: failed } }',
      '  - { from: repair, on: outcome, map: { ok: push } }',
    ].join('\n'));
    writeFileSync(join(ctx.universeRoot, 'recipes.yaml'), '{}\n');
    let visits = 0;
    const state = await runGraph(graph, { quiet: true, deps: { root: join(ctx.universeRoot, 'state'), inProcessHandlers: {
      push: () => { visits++; const outcome = visits === 3 ? 'error' : 'fail'; return { ok: true, outcome, error: `type error pid ${visits}` }; },
      repair: () => ({ ok: true, outcome: 'ok' }),
    } } });
    assert.equal(state.status, 'failed', `state ${JSON.stringify(state)}`);
    assert.equal(state.path.at(-1), 'failed');
    assert.equal(visits, 3);
    assert.equal(state.reason, 'push: type error pid 3 (3 times in this run)', `reason: ${state.reason}; state ${JSON.stringify(state)}`);
    const step = 'push';
    const rec = (ok: boolean, extra: Omit<FailureNodeRecord, 'nodeId' | 'ok'> = {}): FailureNodeRecord => ({ nodeId: step, ok, ...extra });
    assert.equal(failedRunReason([
      rec(false, { reason: 'type error pid 1' }),
      rec(true, { output: { outcome: 'fail', why: 'type error pid 2' } }),
    ], 'failed'), 'push: type error pid 1 (2 times in this run)');
    assert.equal(failedRunReason([rec(false, { reason: 'network error' }), rec(false, { reason: 'type error' })], 'failed'), 'push: type error');
    assert.equal(failedRunReason([rec(false), rec(false)], 'failed'), 'no-reason: node push failed without a reason');
    ctx.recorder.event('failure.reason', { reason: state.reason, visits });
    return { ok: true };
  },
}];
