import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { holdWorkersInProcess } from '../../../worker/stall-door.js';
import { stopDesktopCapsule } from '../../../../apps/pwa/src/lib/desktop-capsule-stop.js';
import { clickCapsuleStop } from '../../../../apps/pwa/src/test-devices/capsule-stop-click.js';
import { stopLedgerPath } from '../../../agent/stop-request.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  ['GOAL-FLEET-DESKTOP-STOP-CAPSULE-PROOF', 'working', true, 'stopped'],
  ['FLEET-DESKTOP-STOP-FINISHED', 'done', true, 'finished'],
  ['FLEET-DESKTOP-STOP-NON-OWNER', 'working', false, 'refused'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, initial, owner, expected]) => ({
  id, title: `Desktop capsule stop: ${expected}`,
  async run(ctx) {
    const root = join(ctx.universeRoot, id);
    const store = new WorkerRegistryStore(join(root, 'workers.sqlite'));
    store.registerWorker({ id: 'fixture-capsule', kind: 'inline-agent', owner: 'fixture-session' });
    store.setActualState('fixture-capsule', initial);
    const signals: string[] = [];
    const held = holdWorkersInProcess({ owns: key => key === 'fixture-capsule', stop: key => {
      signals.push(key); store.setActualState(key, 'failed'); return true;
    } }, store);
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      const options = { metaApi: { bearerToken: 'fixture-owner-token', noAuth: false },
        workerRegistrySnapshot: () => store.snapshot() } as NexusHttpServerOpts;
      const proxy = createDevProxyRuntimeRef();
      const responses: number[] = [];
      let noAuth = false;
      const client = { async fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
        const headers = new Headers(init?.headers);
        headers.set('authorization', owner ? 'Bearer fixture-owner-token' : 'Bearer fixture-foreign-token');
        const response = await routeRequest(new Request(`http://nexus.sim${path}`, { ...init, headers }), { ...options, metaApi: { ...options.metaApi!, noAuth } }, {} as never, null, proxy);
        assert.ok(response);
        responses.push(response.status);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<T>;
      } };
      if (!owner) {
        await assert.rejects(() => stopDesktopCapsule(client, 'fixture-capsule'));
        noAuth = true; // Generic no-auth read access must not grant the owner-only stop action.
        await assert.rejects(() => stopDesktopCapsule(client, 'fixture-capsule'));
        assert.deepEqual(responses, [401, 403]);
        assert.deepEqual(signals, []);
        assert.equal(store.getWorker('fixture-capsule')?.actualState, 'working');
      } else {
        assert.deepEqual(await clickCapsuleStop(client, 'fixture-capsule'), {
          text: expected === 'stopped' ? 'Stopped' : 'Finished', rowUpdated: expected === 'stopped',
        });
        assert.deepEqual(signals, initial === 'done' ? [] : ['fixture-capsule']);
        assert.equal(store.getWorker('fixture-capsule')?.actualState, initial === 'done' ? 'done' : 'failed');
        const rows = readFileSync(stopLedgerPath(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        assert.equal(rows.length, 1); // Contract: one synthetic click, one canonical stop request.
        assert.equal(rows[0].target, 'worker:fixture-capsule');
        assert.equal(rows[0].stopped, initial !== 'done');
        assert.equal(rows[0].alreadyEnded, initial === 'done');
      }
      ctx.recorder.event('desktop.stop', { expected, signals });
      return { ok: true };
    } finally {
      held.release(); store.close();
      if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, source);
    }
  },
}));
