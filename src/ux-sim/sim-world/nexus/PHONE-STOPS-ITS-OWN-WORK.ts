// The stop button of a watch. Real listener, real keys of two phones, both real roads of a chat (the sentence of the share door, which the watch uses, and the line
// of the chat page), the real store of handed-over work. Made up: the brain, which writes until somebody ends it.
import assert from 'node:assert/strict';
import { spyOn } from 'bun:test';
import { join } from 'node:path';
import { runAcpServer } from '../../../acp/server.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { claimPhoneInvite, endPhone, makePhoneInvite } from '../../../auth/phone-keys.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import * as coreTurn from '../../../core-turn/run-core-turn.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { PHONE_WORK_PATH, PHONE_WORK_STOP_PATH } from '../../../nexus/api/phone-work.js';
import { buildNexusWsBridgeAuth } from '../../../nexus/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { chat, until } from './PHONE-CHAT-YES-IS-REFUSED-HERE.js';
import { shareWorld } from './share-needs-the-key.js';

const id = 'PHONE-STOPS-ITS-OWN-WORK';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'One press on the watch ends what this phone started; the other phone, the computer itself and handed-over work go on',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const root = ctx.universeRoot, abort = new AbortController(), writes = new Set<string>(), open: { close(): void }[] = [];
    const brain = spyOn(coreTurn, 'runCoreTurn').mockImplementation(async (turn) => {
      const words = JSON.stringify(turn.messages ?? turn), name = /say-[a-z]+/u.exec(words)?.[0] ?? 'unknown';
      writes.add(name);
      await new Promise<void>((resolve) => { for (const end of [turn.signal, abort.signal]) { if (end?.aborted) resolve(); end?.addEventListener('abort', () => resolve(), { once: true }); } });
      writes.delete(name);
      return { stopReason: 'aborted', finalText: '' };
    });
    let accept!: (handler: AcpConnectionHandler) => void;
    const accepted = new Promise<AcpConnectionHandler>((resolve) => { accept = resolve; });
    const line = runAcpServer({ shutdownSignal: abort.signal, hasSession: () => true,
      transportFactory: async (handler) => { accept(handler); return { kind: 'websocket', address: 'loopback', close: async () => {} }; },
      runTurn: async (turn) => {
        const name = /say-[a-z]+/u.exec(turn.userText)?.[0] ?? 'unknown';
        writes.add(name);
        while (!turn.isAborted() && !abort.signal.aborted) await Bun.sleep(10); // wait-reason: the made-up brain writes until somebody ends it
        writes.delete(name);
      } });
    const store = new ExecRequestStore(join(root, 'handed-over'));
    const w = await shareWorld(root, (key) => buildNexusWsBridgeAuth(key, { configDir: root }).wsAuthVerifier!, await accepted,
      { history: new DaemonSessionHistory({ diskDir: join(root, 'chats') }), toolCwd: root }, { execRequests: { store } });
    try {
      const work = store.create('the night report', undefined, 'phone'); work.status = 'running'; store.save(work);
      const phone = (name: string) => claimPhoneInvite(makePhoneInvite({ dir: root }).code, name, { dir: root })!;
      const mine = phone('Mine'), other = phone('Other');
      const ask = async (path: string, key: string | null, body?: unknown) => { const r = await fetch(w.own + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: r.status, body: await r.json().catch(() => ({})) as Record<string, any> }; };
      let n = 0;
      const share = async (key: string, said: string) => { const r = await ask('/v1/share', key, { key: `watch-${ctx.seed}-${n += 1}`, to: { kind: 'new' }, said, things: [{ kind: 'text', title: 'said' }] }); assert.equal(r.status, 200, `${said}: ${JSON.stringify(r.body)}`); return r.body.id as string; };
      const page = async (key: string) => { const c = await chat(w.own, key); open.push(c); return { ...c, prompt: (sessionId: string, said: string) => { const done = c.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: said }], _meta: { elanous: { chatWidgets: true } } }); void done.catch(() => undefined); return done; } }; };
      const writing = (...names: string[]) => until(() => JSON.stringify([...writes].sort()) === JSON.stringify([...names].sort()), `writing ${names.join()}, now ${[...writes].join()}`);

      // Nothing runs: the button says so, and does nothing.
      assert.deepEqual((await ask(PHONE_WORK_STOP_PATH, mine.key, {})).body, { stopped: 0, still: 0 });

      // Five answers at once: two of this phone (the watch's sentence, the chat page), one of another phone, two of the computer.
      const said = await share(mine.key, 'say-watch'); await share(other.key, 'say-other'); await share(w.key, 'say-computer');
      const myPage = await page(mine.key), computerPage = await page(w.key);
      const { sessionId } = await computerPage.call('session/new', { cwd: root, mcpServers: [] }) as { sessionId: string };
      const two = await computerPage.call('session/new', { cwd: root, mcpServers: [] }) as { sessionId: string };
      for (const one of [sessionId, two.sessionId]) await myPage.call('session/load', { sessionId: one, cwd: root, mcpServers: [] });
      const ended = myPage.prompt(sessionId, 'say-page');
      void computerPage.prompt(two.sessionId, 'say-desk');
      await writing('say-watch', 'say-other', 'say-computer', 'say-page', 'say-desk');
      // My own sentence waits behind the computer's answer in the same chat: it is mine too, the answer before it is not.
      const waits = myPage.prompt(two.sessionId, 'say-behind');
      for (let i = 0; i < 300 && (await ask(PHONE_WORK_PATH, mine.key)).body.items.length < 3; i += 1) await Bun.sleep(10);

      const list = (await ask(PHONE_WORK_PATH, mine.key)).body.items as { id: string }[];
      assert.deepEqual(list.map((one) => one.id).sort(), [said, sessionId, two.sessionId].sort(), 'the phone sees what it started and nothing else');

      // No key, a key of the computer itself, and words that point at somebody else's work.
      assert.equal((await ask(PHONE_WORK_STOP_PATH, null, {})).status === 200, false);
      assert.equal((await ask(PHONE_WORK_STOP_PATH, w.key, {})).status, 403, 'only a phone has «its own» work');
      assert.equal(writes.size, 5);

      const pressed = await ask(PHONE_WORK_STOP_PATH, mine.key, { all: true, phone: other.phone.id, id: work.id });
      assert.deepEqual(pressed.body, { stopped: 3, still: 0 });
      await writing('say-other', 'say-computer', 'say-desk');
      assert.equal((await ended).stopReason, 'cancelled'); assert.equal((await waits).stopReason, 'cancelled');
      assert.equal(store.get(work.id)?.status, 'running', 'handed-over work goes on');
      assert.deepEqual((await ask(PHONE_WORK_PATH, mine.key)).body.items, []);

      // Pressed again, and twice at once: nothing more ends. The phone can ask again at once.
      for (const again of await Promise.all([ask(PHONE_WORK_STOP_PATH, mine.key, {}), ask(PHONE_WORK_STOP_PATH, mine.key, {})])) assert.deepEqual(again.body, { stopped: 0, still: 0 });
      await share(mine.key, 'say-again'); await writing('say-other', 'say-computer', 'say-desk', 'say-again');

      // A phone that was ended stops nothing any more.
      endPhone(mine.phone.id, { dir: root });
      assert.equal((await ask(PHONE_WORK_STOP_PATH, mine.key, {})).status === 200, false);
      assert.ok(writes.has('say-again'));
      ctx.recorder.event('phone.work', { started: 7, stopped: 3, others: 3 });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); }
    finally {
      for (const one of open) one.close();
      abort.abort(); brain.mockRestore(); w.stop(); await line;
    }
  },
}];
