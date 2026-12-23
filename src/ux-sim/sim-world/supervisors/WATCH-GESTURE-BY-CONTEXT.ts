import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGraphDecisionRing, handleGraphApprovals } from '../../../nexus/api/graph-approvals.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sampleGraph = 'watch', sampleStep = 'ask';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WATCH-GESTURE-BY-CONTEXT',
  title: 'Only explicitly reversible graph approvals offer a gesture',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'watch-gesture');
      const dir = join(root, 'graph-runs', 'watch');
      mkdirSync(dir, { recursive: true });
      const entries = [
        ['reversible', 'Review a draft', false], ['graded', 'Another approval', true],
        ['ungraded', 'Ungraded work', undefined],
      ] as const;
      for (const [runId, message, grade] of entries) {
        writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ graphId: sampleGraph, runId, status: 'awaiting-approval',
          path: ['ask'], nodes: [], executed: 0, pending: { nodeId: sampleStep, message, since: '2026-12-23T00:00:00Z',
            ...(grade === undefined ? {} : { irreversible: grade }) } }));
      }
      const deps = { root, configDir: root, authorize: (req: Request) => req.headers.get('authorization') === 'Bearer synthetic-token',
        authReason: () => 'bearer-match', decisions: createGraphDecisionRing() };
      const call = (path: string, method = 'GET', body?: unknown) => handleGraphApprovals(new Request(`http://localhost${path}`, {
        method, headers: { authorization: 'Bearer synthetic-token' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), deps);
      const response = await call('/v1/graph-approvals');
      assert.equal(response.status, 200);
      const { items } = await response.json() as { items: Array<{ runId: string; nodeId: string; since: string; irreversible: boolean }> };
      assert.equal(items.length, entries.length);
      for (const [runId, , grade] of entries) assert.equal(items.find(item => item.runId === runId)?.irreversible, grade === false ? false : true, runId);
      const shown = items.find(item => item.runId === 'reversible')!;
      writeFileSync(join(dir, 'reversible.json'), JSON.stringify({ graphId: sampleGraph, runId: 'reversible', status: 'awaiting-approval',
        path: ['ask'], nodes: [], executed: 0, pending: { nodeId: sampleStep, message: 'A different draft', since: '2026-12-23T00:01:00Z', irreversible: false } }));
      const stale = await call('/v1/graph-approvals/watch/reversible', 'POST', { decision: 'approved', nodeId: shown.nodeId, since: shown.since });
      assert.equal(stale.status, 409);
      assert.equal((await stale.json() as { error: string }).error, 'changed');
      assert.equal(existsSync(join(dir, 'reversible.json.1.decision.json')), false);
      ctx.recorder.event('watch-gesture', { grades: items.map(({ runId, irreversible }) => ({ runId, irreversible })), stale: stale.status });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    }
  },
}];
