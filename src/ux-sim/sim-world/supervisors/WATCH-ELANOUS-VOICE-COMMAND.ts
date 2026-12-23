import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import type { GraphRunState } from '../../../graph-runner/runner.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sampleGraph = 'synthetic', sampleStep = 'answer';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WATCH-ELANOUS-VOICE-COMMAND',
  title: 'A watch sentence reaches HQ and its result returns',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'watch-voice');
    mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource();
    const oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root);
    _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    try {
      const store = new ExecRequestStore(root);
      const runner = new ExecRequestRunner({ store, root,
        graphs: async () => [{ id: 'synthetic', title: 'Synthetic', description: '', path: join(root, 'synthetic.yaml') }],
        plan: async () => [{ seat: 'COO', title: 'Status', graphId: sampleGraph, inputs: {} }],
        run: (async (_path: string, opts: { runId: string; deps: { root: string } }) => {
          const dir = join(opts.deps.root, 'graph-runs', 'synthetic');
          mkdirSync(dir, { recursive: true });
          const state: GraphRunState = { graphId: sampleGraph, runId: opts.runId, status: 'done', path: ['answer'], executed: 1, dryRun: false,
            statePath: join(dir, `${opts.runId}.json`), nodes: [{ nodeId: sampleStep, ok: true, exit: 0, executed: true,
              output: JSON.stringify({ summary: 'Synthetic answer', url: 'https://example.invalid/result', title: 'Result' }) }] };
          writeFileSync(state.statePath, JSON.stringify(state));
          return state;
        }) as typeof import('../../../graph-runner/runner.js').runGraph,
      });
      const bus = new NexusEventBus();
      const state = createNexusState({ nexusVersion: 'sim', phase: 'test' });
      state.bus = bus;
      const options = { state, registry: new TabRegistry(state), eventBus: bus, metaApi: { bearerToken: 'synthetic-token', noAuth: false }, execRequests: runner };
      const call = async (path: string, method = 'GET', body?: unknown, token = 'synthetic-token') => {
        const response = await routeRequest(new Request(`http://localhost${path}`, { method,
          headers: { 'sec-fetch-site': 'cross-site', ...(token ? { authorization: `Bearer ${token}` } : {}) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }), options, { requestIP: () => ({ address: '203.0.113.1' }) } as never, null, createDevProxyRuntimeRef());
        assert.ok(response); return response;
      };
      const text = 'Please report the current status.';
      for (const token of ['', 'wrong-token']) {
        for (const [path, method, body] of [
          ['/v1/exec-requests', 'POST', { text }], ['/v1/exec-requests', 'GET', undefined],
          ['/v1/exec-requests/missing', 'GET', undefined], ['/v1/graph-approvals', 'GET', undefined],
          ['/v1/graph-approvals/watch/run', 'POST', { decision: 'approved' }],
          ['/v1/decisions?status=open', 'GET', undefined], ['/v1/decisions/D-1/decide', 'POST', { choice: 'a' }],
          ['/v1/harness/stop', 'POST', { spaceId: 'ended' }],
        ] as const) assert.equal((await call(path, method, body, token)).status, 401);
      }
      assert.equal(store.list().length, 0, 'unauthorized submission must not create a request');
      assert.equal((await call('/v1/graph-approvals')).status, 200);
      const decisions = await call('/v1/decisions?status=open');
      assert.equal(decisions.status, 200);
      assert.deepEqual((await decisions.json() as { decisions: unknown[] }).decisions, []);
      assert.equal((await call('/v1/harness/stop', 'POST', {})).status, 400);
      const accepted = await call('/v1/exec-requests', 'POST', { text });
      assert.equal(accepted.status, 202);
      const { id } = await accepted.json() as { id: string };
      for (let i = 0; i < 200 && store.get(id)?.status !== 'done'; i++) await Bun.sleep(5);
      const response = await call('/v1/exec-requests');
      assert.equal(response.status, 200);
      const { items } = await response.json() as { items: Array<{ id: string; text: string; createdAt: string; status: string; seats: Array<{ status: string }> }> };
      assert.equal(items[0]?.id, id);
      assert.equal(items[0]?.text, text);
      assert.ok(items[0]?.createdAt && Number.isFinite(Date.parse(items[0].createdAt)));
      assert.equal(items[0]?.status, 'done');
      assert.deepEqual(items[0]?.seats.map(seat => seat.status), ['done']);
      const detail = await call(`/v1/exec-requests/${id}`);
      assert.equal(detail.status, 200);
      const result = await detail.json() as { summary: string; results: Array<{ title: string }> };
      assert.equal(result.summary, 'Synthetic answer');
      assert.equal(result.results[0]?.title, 'Result');
      ctx.recorder.event('watch-voice', { accepted: accepted.status, status: items[0]?.status, results: result.results.length });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally {
      _setPushSubsPathForTest(null);
      if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir();
    }
  },
}];
