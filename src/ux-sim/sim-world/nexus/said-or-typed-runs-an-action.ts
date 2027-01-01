import assert from 'node:assert/strict';
import { spyOn } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markShared } from '../../../acp/nobody-to-ask.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import * as coreTurn from '../../../core-turn/run-core-turn.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { endActions } from '../../../nexus/api/actions.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { registerRelayHostChannelRequest } from '../../../nexus/api/meta-auth.js';
import { handlePromptStreamPost } from '../../../nexus/api/meta-api.js';
import { nexusRootDir } from '../../../nexus/paths.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SAID-OR-TYPED-RUNS-AN-ACTION',
  title: 'Only the owner’s complete sentence presses an action, with approval where needed',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const before = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const oldSessions = process.env.ELANOUS_SESSION_ROOT;
    setElanousConfigDir(ctx.universeRoot);
    process.env.ELANOUS_SESSION_ROOT = join(ctx.universeRoot, 'sessions');
    const brain = spyOn(coreTurn, 'runCoreTurn').mockImplementation(async () => ({ stopReason: 'end_turn', finalText: 'The model answered.' }) as never);
    try {
      const dir = join(nexusRootDir(), 'actions'); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'send.yaml'), 'version: action@1\nid: send-scene\ntitle: { ko: 보내기, en: Send scene }\nkind: send-out\nrun:\n  work: { ko: 보내 주세요, en: Please send }\n');
      const history = new DaemonSessionHistory();
      const opts = { metaApi: { bearerToken: 'owner-secret', history }, execRequests: { store: { list: () => [] } } } as never;
      let n = 0;
      const talk = async (text: string, mark?: 'shared' | 'relay', extra?: object) => {
        const req = new Request('http://127.0.0.1/v1/prompt/stream', { method: 'POST', headers: { authorization: 'Bearer owner-secret', 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: `scene-${++n}`, userText: text, ...extra }) });
        if (mark === 'shared') markShared(req);
        if (mark === 'relay') registerRelayHostChannelRequest(req, 'other');
        const res = await routeRequest(req, opts, {} as never, null, createDevProxyRuntimeRef());
        assert.ok(res); assert.equal(res.status, 200);
        return res.text();
      };
      const status = await talk('Status');
      assert.match(status, /\d+ waiting for you · 0 running/); assert.equal(brain.mock.calls.length, 0);
      const approval = await talk('Send scene');
      assert.match(approval, /Please allow it first/); assert.match(approval, /"ask"/); assert.equal(brain.mock.calls.length, 0);
      const partial = await talk('Please check Status today');
      assert.match(partial, /The model answered/); assert.equal(brain.mock.calls.length, 1);
      const plain = await routeRequest(new Request('http://127.0.0.1/v1/prompt', { method: 'POST', headers: { authorization: 'Bearer owner-secret', 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'plain-scene', userText: 'Status' }) }), opts, {} as never, null, createDevProxyRuntimeRef());
      assert.ok(plain); assert.match(await plain.text(), /waiting for you/); assert.equal(brain.mock.calls.length, 1);
      const shared = await talk('Status', 'shared');
      assert.match(shared, /The model answered/); assert.equal(brain.mock.calls.length, 2);
      const relay = await talk('Status', 'relay');
      assert.match(relay, /The model answered/); assert.equal(brain.mock.calls.length, 3);
      const attached = await talk('Status', undefined, { userContent: [{ type: 'text', text: 'Status' }, { type: 'text', text: 'shared page' }] });
      assert.match(attached, /The model answered/); assert.equal(brain.mock.calls.length, 4);
      const machine = await talk('Status', undefined, { source: { kind: 'scheduled' } });
      assert.match(machine, /The model answered/); assert.equal(brain.mock.calls.length, 5);
      const unverified = await handlePromptStreamPost(new Request('http://127.0.0.1/v1/prompt/stream', { method: 'POST', body: JSON.stringify({ sessionId: 'unverified', userText: 'Status' }) }), { noAuth: true, history }, async () => { throw new Error('unverified request reached action'); });
      assert.match(await unverified.text(), /The model answered/); assert.equal(brain.mock.calls.length, 6);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally {
      brain.mockRestore(); endActions();
      if (oldSessions === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = oldSessions;
      if (before) setElanousConfigDir(before, source ?? undefined); else resetElanousConfigDir();
    }
  },
}];
