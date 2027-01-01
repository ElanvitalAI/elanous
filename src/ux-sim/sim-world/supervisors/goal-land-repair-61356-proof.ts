import { graphRunFeedList } from '../../../nexus/api/graph-run-feed.js';
import type { GraphRunState } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61356-PROOF',
  title: 'A quality feed selects the latest result without ES2023 array methods',
  async run(ctx) {
    const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'findLast');
    try {
      Object.defineProperty(Array.prototype, 'findLast', { configurable: true, value: undefined });
      const result = { verdict: 'repair', why: 'Missing coverage', unmeasured: ['unsteady'], steps: {
        findings: { status: 'good', why: 'No findings', n: 0 }, tested: { status: 'bad', why: 'Missing coverage', n: 2 },
        breaks: { status: 'good', why: 'No breaks', n: 0 }, unsteady: { status: 'unmeasured', why: 'No samples' },
      } };
      const graphId = ctx.scenarioId;
      const nodeId = `${graphId}-quality`;
      const state = { graphId, runId: 'r', status: 'done', nodes: [
        { nodeId, output: '{broken' }, { nodeId, output: JSON.stringify({ result }) },
      ], unitCalls: [{ node: 'old', unit: 'quality', version: 1 }, { node: nodeId, unit: 'quality', version: 1 }, { node: 'ignored', unit: 'quality', version: 2 }] } as GraphRunState;
      const projected = graphRunFeedList([state], graphId)[0]?.quality;
      if (projected?.node !== nodeId || projected.result?.verdict !== 'repair' || projected.result.steps.tested.n !== 2 || projected.result.unmeasured[0] !== 'unsteady') {
        return simWorldFailure('quality feed did not retain the latest measured result', JSON.stringify(projected));
      }
      ctx.recorder.event('quality-feed-compatible', { node: projected.node, verdict: projected.result.verdict });
      return { ok: true };
    } finally {
      if (descriptor) Object.defineProperty(Array.prototype, 'findLast', descriptor);
      else Reflect.deleteProperty(Array.prototype, 'findLast');
    }
  },
}];
