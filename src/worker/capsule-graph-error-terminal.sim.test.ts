import { expect, test } from 'bun:test';
import { judgeGraphRunEnd, parseGraphRunEnd } from './child-harness-graph.js';

// Fleet capsule abort: the graph runner reports an error, including the failing git node.
test('runner abort retains its cause instead of treating error as an unknown terminal', () => {
  const end = parseGraphRunEnd(JSON.stringify({ stage: 'error', ok: false, runId: 'sim-run', engine: 'graph', detail: 'failed node open-pr (git): network timeout' }));
  const judged = judgeGraphRunEnd(end, 1, { done: 'done' }, null);
  expect(judged.reason).toContain('failed node open-pr (git): network timeout');
});
