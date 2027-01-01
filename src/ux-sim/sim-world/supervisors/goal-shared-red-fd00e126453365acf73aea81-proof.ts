import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { defaultGraphsDir } from '../../../self-implement/graph-templates.js';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-FD00E126453365ACF73AEA81-PROOF',
  title: 'Graph access changes peer API responses',
  async run(ctx) {
    const previous = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
      const mine = join(ctx.universeRoot, 'graphs');
      mkdirSync(mine, { recursive: true });
      const core = join(defaultGraphsDir(), 'research-loop.yaml');
      const coreBefore = readFileSync(core, 'utf8');
      const original = oldFormText(coreBefore, core).replace(/^graph_id:.*$/m, 'graph_id: w9c-peer');
      const graph = join(mine, 'w9c-peer.yaml');
      writeFileSync(graph, original);
      const unrelated = join(mine, 'unrelated.txt');
      writeFileSync(unrelated, 'unrelated pull request changes stay intact');
      const peer = `eg_${'a'.repeat(64)}`;
      const other = `eg_${'b'.repeat(64)}`;
      const request = async (token: string, method: string, path: string, body?: unknown) => {
        const bus = new NexusEventBus();
        const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
        state.bus = bus;
        return routeRequest(new Request(`http://localhost${path}`, {
          method, headers: { authorization: `Bearer ${token}`, 'sec-fetch-site': 'cross-site', ...(body ? { 'content-type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }), { state, registry: new TabRegistry(state), eventBus: bus, metaApi: { bearerToken: 'owner-secret', noAuth: false } },
        { requestIP: () => ({ address: '203.0.113.1' }) } as never, null, createDevProxyRuntimeRef());
      };
      const path = '/v1/graphs/w9c-peer/yaml';
      const grant = (permission: string) => request('owner-secret', 'PUT', '/v1/graphs/w9c-peer/access', { recipient: peer, permission });
      const statuses = [
        (await request(peer, 'GET', path))?.status,
        (await request(peer, 'PUT', path, { yaml: original }))?.status,
        (await request('owner-secret', 'PUT', '/v1/graphs/research-loop/access', { recipient: peer, permission: 'edit' }))?.status,
        (await grant('view'))?.status,
        (await request(peer, 'GET', path))?.status,
        (await request(peer, 'PUT', path, { yaml: original }))?.status,
        (await request(other, 'GET', path))?.status,
        (await grant('edit'))?.status,
        (await request(peer, 'PUT', path, { yaml: original }))?.status,
        (await request(other, 'PUT', path, { yaml: original }))?.status,
        (await grant('view'))?.status,
        (await request(peer, 'GET', path))?.status,
        (await request(peer, 'PUT', path, { yaml: original }))?.status,
      ];
      const expected = [401, 401, 403, 200, 200, 401, 401, 200, 200, 401, 200, 200, 401];
      ctx.recorder.event('graph.access.responses', { statuses });
      if (JSON.stringify(statuses) !== JSON.stringify(expected)) return { ok: false, reason: 'graph grant responses differ', diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(statuses)}` };
      if (readFileSync(graph, 'utf8') !== original || readFileSync(core, 'utf8') !== coreBefore) return { ok: false, reason: 'graph YAML changed', diff: 'expected original graph and core bytes' };
      if (readFileSync(unrelated, 'utf8') !== 'unrelated pull request changes stay intact') return { ok: false, reason: 'unrelated content changed', diff: 'expected unrelated content intact' };
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
    }
  },
}];
