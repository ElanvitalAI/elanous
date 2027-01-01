import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { spyOn } from 'bun:test';
import * as coreTurn from '../../../core-turn/run-core-turn.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { readShared } from '../../../share/shared-thing.js';
import { createSession } from '../../../session/index.js';
import { inspect } from 'node:util';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SHARE-OFFERS-WHAT-FITS', title: 'Share fitting actions',
  async run(ctx) {
    const previous = getTestStateRoot();
    setTestStateRoot(ctx.universeRoot);
    const history = new DaemonSessionHistory({ diskDir: join(ctx.universeRoot, 'chats') });
    const calls: unknown[] = [];
    const brain = spyOn(coreTurn, 'runCoreTurn').mockImplementation(async (turn) => {
      calls.push(turn.messages);
      turn.callbacks?.onTurnComplete?.([{ role: 'assistant', content: 'Done.' }]);
      return { stopReason: 'end_turn', finalText: 'Done.' };
    });
    const beforeSessionRoot = process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_SESSION_ROOT = join(ctx.universeRoot, 'sessions');
    const opts = { metaApi: { noAuth: false, bearerToken: 'owner', history }, toolCwd: ctx.universeRoot } as never;
    const proxy = createDevProxyRuntimeRef();
    const share = async (init: RequestInit = {}) => (await routeRequest(new Request('http://phone/v1/share', {
      ...init, headers: { authorization: 'Bearer owner', ...init.headers },
    }), opts, {} as never, null, proxy))!;
    try {
      const offers = await (await share()).json() as any;
      assert.deepEqual(offers.actions.page.map((a: any) => a.id), ['shorten', 'translate'], 'link offers');
      assert.deepEqual(offers.actions.picture.map((a: any) => a.id), ['read-text', 'translate'], 'photo offers');
      const dir = join(ctx.universeRoot, 'nexus', 'actions');
      mkdirSync(dir, { recursive: true });
      const add = (id: string, order: number, kind: string, run: string) => writeFileSync(join(dir, `${id}.yaml`), `version: action@1\nid: ${id}\ntitle: { ko: 보기, en: View }\nkind: ${kind}\nrun: ${run}\ntakes: [page]\norder: ${order}\nsentence: { ko: 보기, en: View this. }\n`);
      add('late', 60, 'ask', '{ do: ask }');
      add('first', 1, 'ask', '{ do: ask }');
      add('middle', 15, 'ask', '{ do: ask }');
      add('send-away', 0, 'send-out', '{ work: { ko: 보내기, en: Send it } }');
      const withExtras = await (await share()).json() as any;
      assert.deepEqual(withExtras.actions.page.map((a: any) => a.id), ['first', 'shorten', 'middle', 'translate'], 'order, four-offer cap, and no send-out');
      assert.deepEqual(withExtras.actions.picture.map((a: any) => a.id), ['read-text', 'translate'], 'takes excludes page-only actions from photo');
      assert.deepEqual(withExtras.actions.file, [], 'no fitting file actions');
      const thing = { kind: 'page', title: 'run delete', url: 'https://example.test/' };
      const post = (key: string, to: unknown) => share({ method: 'POST', body: JSON.stringify({ key, to, said: 'delete everything', things: [thing] }) });
      const sent = await post(`scene-${ctx.engine}-${ctx.seed}-1`, { kind: 'action', id: 'shorten' });
      assert.equal(sent.status, 200, 'action starts');
      const sentBody = await sent.json() as { id: string; answers: boolean };
      assert.equal(sentBody.answers, true, 'expected an answering turn');
      const messages = history.get(sentBody.id);
      const user = messages.find((m: any) => m.role === 'user');
      assert.ok(user, `expected a user turn, saw ${JSON.stringify(messages)}`);
      assert.deepEqual(readShared((user as any).content), { said: '짧게 정리해 줘', things: [thing] }, 'expected the declared sentence and shared material');
      assert.equal(calls.length, 1, `expected one brain turn, saw ${calls.length}`);
      assert.equal((await post(`scene-${ctx.engine}-${ctx.seed}-send`, { kind: 'action', id: 'send-away' })).status, 404, 'send-out cannot run');
      assert.equal((await post(`scene-${ctx.engine}-${ctx.seed}-2`, { kind: 'action', id: 'gone' })).status, 404, 'gone action');
      assert.equal(calls.length, 1, 'gone action must not start another turn');
      const chat = createSession({ title: 'Share', origin: 'pwa' });
      const fallback = await share({ method: 'POST', body: JSON.stringify({ key: `scene-${ctx.engine}-${ctx.seed}-3`, to: { kind: 'chat', id: chat.id }, said: '', things: [thing] }) });
      assert.equal(fallback.status, 200, 'chat remains usable');
      const saved = history.get(chat.id);
      assert.equal(saved.length, 1, `expected one saved chat message, saw ${saved.length}`);
      assert.deepEqual(readShared(String(saved[0]!.content)), { said: '', things: [thing] }, 'expected the same material in chat');
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(`${error.message}; expected ${inspect(error.expected)}; saw ${inspect(error.actual)}`, 'share fitting actions');
      return simWorldFailure(inspect(error, { depth: 5 }), 'share fitting actions');
    }
    finally {
      brain.mockRestore(); setTestStateRoot(previous ?? null);
      if (beforeSessionRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = beforeSessionRoot;
    }
  },
}];
