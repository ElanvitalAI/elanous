import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectGraphEvents } from '../../../graph-runner/graph-notify.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65578-PROOF',
  title: 'Graph notifications keep v2 identity and legacy fallback',
  async run(ctx) {
    const graphsDir = join(ctx.universeRoot, 'graphs');
    const runRoot = join(ctx.universeRoot, 'graph-runs');
    mkdirSync(graphsDir, { recursive: true });
    writeFileSync(join(graphsDir, 'v2.yaml'), `apiVersion: elanous.dev/graph/v2
graph: { id: v2, version: 1.0.0, layer: flow, purpose: Notices }
entry: actual
terminal: [done]
nodes:
  - { id: actual, type: agent, notify: true }
edges:
  - { from: actual, on: outcome, map: { ok: done, fail: done, error: done } }
`);
    writeFileSync(join(graphsDir, 'legacy.yaml'), `graph: { id: legacy }
nodes:
  - { id: fallback, notify: true }
`);
    for (const [graphId, nodeId] of [['v2', 'actual'], ['legacy', 'fallback']]) {
      const dir = join(runRoot, graphId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'run.json'), JSON.stringify({ graphId, runId: 'run', status: 'done', path: [], nodes: [{ nodeId, ok: true }, { nodeId, ok: false }], dryRun: false }));
    }
    const events = collectGraphEvents({ root: ctx.universeRoot, graphsDir }).map(({ graphId, nodeId, status }) => [graphId, nodeId, status]);
    const expected = [['legacy', 'fallback', 'ok'], ['legacy', 'fallback', 'fail'], ['v2', 'actual', 'ok'], ['v2', 'actual', 'fail']];
    if (JSON.stringify(events) !== JSON.stringify(expected)) return { ok: false, diff: `Expected ${JSON.stringify(expected)}; got ${JSON.stringify(events)}` };
    ctx.recorder.event('notifications', { events });
    return { ok: true };
  },
}];
