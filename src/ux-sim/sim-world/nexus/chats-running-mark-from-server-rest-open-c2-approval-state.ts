// Two clients read approval and completion through the real session route and picker conversion.
import assert from 'node:assert/strict';
import { beginRunningTurn, beginWaitingForYou } from '../../../acp/running-turns.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createSession, appendMessage } from '../../../session/index.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { cardToSummary } from '../../../../apps/pwa/src/lib/sessions-service';
import { runningFromServer } from '../../../../apps/pwa/src/lib/running-from-server';
import type { SessionStoreCard } from '../../../../apps/pwa/src/lib/sessions-store-api';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHATS-RUNNING-MARK-FROM-SERVER-REST-OPEN-C2-APPROVAL-STATE',
  title: 'Two devices read an approval wait and a finished chat',
  async run(ctx) {
    const before = getElanousConfigDirOverride();
    setElanousConfigDir(ctx.universeRoot);
    let end: (() => void) | undefined;
    let answer: (() => void) | undefined;
    try {
      const { id } = createSession({ source: 'pwa', origin: 'pwa' });
      appendMessage(id, { role: 'user', content: 'Hello', ts: new Date().toISOString() });
      const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
      const eventBus = new NexusEventBus(); state.bus = eventBus;
      const opts = { state, eventBus, registry: new TabRegistry(state), metaApi: { bearerToken: 'scene', noAuth: false } } as never;
      const read = async () => {
        const response = await routeRequest(new Request('http://localhost/v1/sessions/store', { headers: { authorization: 'Bearer scene' } }), opts, {} as never, null, createDevProxyRuntimeRef());
        assert.equal(response?.status, 200);
        const body = await response!.json() as { sessions: SessionStoreCard[] };
        const card = body.sessions.find((session) => session.id === id);
        assert.ok(card, 'session must appear in the list');
        const summary = cardToSummary(card);
        return { turn: summary.turn, rows: runningFromServer(true, [summary], [{ sessionId: id }]) };
      };
      end = beginRunningTurn(id);
      answer = beginWaitingForYou(id);
      const waiting = await Promise.all([read(), read()]);
      assert.deepEqual(waiting.map((one) => one.turn), ['waiting-for-you', 'waiting-for-you']);
      assert.deepEqual(waiting.map((one) => one.rows), [[{ sessionId: id }], [{ sessionId: id }]]);
      answer(); answer = undefined; end(); end = undefined;
      const finished = await Promise.all([read(), read()]);
      assert.deepEqual(finished.map((one) => one.turn), [null, null]);
      assert.deepEqual(finished.map((one) => one.rows), [[], []]);
      ctx.recorder.event('two-client-approval-and-completion', { waiting, finished });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally { answer?.(); end?.(); if (before) setElanousConfigDir(before); else resetElanousConfigDir(); }
  },
}];
