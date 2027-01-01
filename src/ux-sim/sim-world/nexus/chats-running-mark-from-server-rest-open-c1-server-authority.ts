// Two devices read the same turn through the real Nexus HTTP route.
import assert from 'node:assert/strict';
import { beginRunningTurn } from '../../../acp/running-turns.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createSession, appendMessage } from '../../../session/index.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHATS-RUNNING-MARK-FROM-SERVER-REST-OPEN-C1-SERVER-AUTHORITY',
  title: 'A second device reads the same server-owned active turn and sees it clear',
  async run(ctx) {
    const before = getElanousConfigDirOverride();
    setElanousConfigDir(ctx.universeRoot);
    let end: (() => void) | undefined;
    try {
      const { id } = createSession({ source: 'pwa', origin: 'pwa' });
      appendMessage(id, { role: 'user', content: 'Hello', ts: new Date().toISOString() });
      const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
      const eventBus = new NexusEventBus(); state.bus = eventBus;
      const opts = { state, eventBus, registry: new TabRegistry(state), metaApi: { bearerToken: 'scene', noAuth: false } } as never;
      const read = async () => {
        const response = await routeRequest(new Request('http://localhost/v1/sessions/store', { headers: { authorization: 'Bearer scene' } }), opts, {} as never, null, createDevProxyRuntimeRef());
        assert.equal(response?.status, 200);
        const body = await response!.json() as { sessions: Array<{ id: string; turn: string | null }> };
        const row = body.sessions.find((session) => session.id === id);
        assert.ok(row, 'session must appear in the list');
        return row.turn;
      };
      const idle = await Promise.all([read(), read()]);
      assert.deepEqual(idle, [null, null]);
      end = beginRunningTurn(id);
      const running = await Promise.all([read(), read()]);
      assert.deepEqual(running, ['running', 'running']);
      end(); end = undefined;
      const ended = await Promise.all([read(), read()]);
      assert.deepEqual(ended, [null, null]);
      ctx.recorder.event('two-device-turn-snapshots', { idle, running, ended });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally { end?.(); if (before) setElanousConfigDir(before); else resetElanousConfigDir(); }
  },
}];
