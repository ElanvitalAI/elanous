import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { graphHookInTriggers, handlePluginGraphWebhook } from '../../../graph-runner/plugin-graph-entry.js';
import { createWebhookSource } from '../../../workflow-runtime/triggers/webhook-source.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-D1C61677E3F58E97B4DA-REST-REMAINING',
  title: 'Webhook graph entry rejects retired plugin declarations while preserving direct routes',
  async run(ctx) {
    const source = createWebhookSource();
    try {
      const file = join(ctx.universeRoot, 'plugin.yaml');
      writeFileSync(file, 'graph_id: fixture\ntriggers:\n  hook_in:\n    hook: fixture-hook\n    secret_ref: fixture.secret\n    danger: read\n');
      const calls: string[] = [];
      const recordCall = (body: string) => { calls.push(body); };
      source.subscribeGraph(file, async () => { calls.push('unexpected'); return { ok: true, runId: 'unexpected' }; });
      await source.start();
      assert.deepEqual(source.subscriptions(), []);
      for (const response of await Promise.all([1, 2].map(() => source.dispatch({ method: 'POST', path: '/hooks/fixture', headers: {}, body: '{}' })))) {
        assert.equal(response?.status, 404);
      }
      assert.deepEqual(calls, []);
      const result = await handlePluginGraphWebhook(file, { method: 'POST', path: '/hooks/fixture', body: '{}' });
      assert.equal(result.ok, false);
      assert.match(result.error ?? '', /TRIGGER-WEBHOOK-ONE-DOOR/);
      assert.throws(() => graphHookInTriggers(parseYaml('graph_id: fixture\ntriggers:\n  webhook:\n    method: POST\n    path: /hooks/legacy\n    auth: { type: bearer, token: x }\n')), /TRIGGER-WEBHOOK-ONE-DOOR/);
      const direct = join(ctx.universeRoot, 'direct.yaml');
      writeFileSync(direct, 'graph_id: direct\ntriggers:\n  webhook:\n    method: POST\n    path: /hooks/direct\n    auth: { type: bearer, token: test-token }\n');
      source.subscribeGraph(direct, async request => { recordCall(request.body); return { ok: true, runId: 'direct-run' }; });
      assert.equal((await source.dispatch({ method: 'POST', path: '/hooks/direct', headers: {}, body: 'denied' }))?.status, 401);
      assert.equal((await source.dispatch({ method: 'POST', path: '/hooks/direct', headers: { authorization: 'Bearer test-token' }, body: 'accepted' }))?.status, 202);
      assert.deepEqual(calls, ['accepted']);
      ctx.recorder.event('webhook-one-door.checked', { refused: 2, directCalls: calls.length });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`webhook one-door: ${String(error)}`);
    } finally {
      await source.stop();
    }
  },
}];
