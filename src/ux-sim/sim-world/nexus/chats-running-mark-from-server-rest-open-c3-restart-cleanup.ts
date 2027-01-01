// Exercise the session route and list projection before and after an empty server snapshot.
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
  id: 'CHATS-RUNNING-MARK-FROM-SERVER-REST-OPEN-C3-RESTART-CLEANUP',
  title: 'A rebooted client has no working row after the server returns an empty snapshot',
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
        assert.ok(card);
        const summary = cardToSummary(card);
        return { turn: summary.turn, rows: runningFromServer(true, [summary], [{ sessionId: id }]) };
      };
      end = beginRunningTurn(id);
      const active = await read();
      assert.equal(active.turn, 'running');
      assert.deepEqual(active.rows, [{ sessionId: id }]);
      answer = beginWaitingForYou(id);
      const waiting = await read();
      assert.equal(waiting.turn, 'waiting-for-you');
      assert.deepEqual(waiting.rows, [{ sessionId: id }]);
      const rebootEmpty = runningFromServer(true, [], [{ sessionId: id }]);
      assert.deepEqual(rebootEmpty, []);
      ctx.recorder.event('server-snapshots', { active, waiting, rebootEmpty });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally { answer?.(); end?.(); if (before) setElanousConfigDir(before); else resetElanousConfigDir(); }
  },
}];
