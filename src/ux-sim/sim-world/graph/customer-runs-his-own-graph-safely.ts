import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetUserConfig } from '../../../user-config.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import type { SimWorldScenario } from '../types.js';

// Partial evidence only: execution remains operator-only; this tests the refusal log, not customer execution.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CUSTOMER-RUNS-HIS-OWN-GRAPH-SAFELY',
  title: 'Refused graph runs do not log their URL',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'config');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ operator: { enabled: true } }));
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    const original = debug.log;
    const logs: unknown[] = [];
    setElanousConfigDir(dir);
    resetUserConfig();
    debug.log = ((...args: unknown[]) => { logs.push(args); }) as typeof debug.log;
    try {
      const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
      const opts = { state, registry: new TabRegistry(state), eventBus: new NexusEventBus(), metaApi: { bearerToken: 'owner-fixture', noAuth: false } };
      const response = await routeRequest(new Request('http://ops.test/v1/graphs/fixture-secret-value/run', { method: 'POST' }), opts, {} as never, null, createDevProxyRuntimeRef());
      const body = await response!.json();
      const refusal = logs.find(row => Array.isArray(row) && row[0] === 'graphs.run' && row[1] === 'refused');
      const ok = response!.status === 403 && JSON.stringify(body) === '{"error":"forbidden"}' && !!refusal && !JSON.stringify(logs).includes('fixture-secret-value');
      ctx.recorder.event('graph.refusal', { status: response!.status, secretInLog: JSON.stringify(logs).includes('fixture-secret-value') });
      // An authenticated owner is still not an operator on a customer install.
      // This is gate evidence only, not evidence of customer execution or isolation.
      writeFileSync(join(dir, 'config.json'), JSON.stringify({ operator: { enabled: false } }));
      resetUserConfig();
      const authenticated = await routeRequest(new Request('http://ops.test/v1/graphs/fixture-graph/run', {
        method: 'POST', headers: { authorization: 'Bearer owner-fixture' },
      }), opts, {} as never, null, createDevProxyRuntimeRef());
      const authenticatedBody = await authenticated!.json();
      ctx.recorder.event('graph.authenticated-non-operator-refusal', { status: authenticated!.status });
      if (authenticated!.status !== 403 || JSON.stringify(authenticatedBody) !== '{"error":"forbidden"}') {
        return { ok: false, reason: 'authenticated non-operator graph run was not refused', diff: `expected 403 forbidden; observed ${authenticated!.status} ${JSON.stringify(authenticatedBody)}` };
      }
      return ok ? { ok: true } : { ok: false, reason: 'refusal exposed the graph URL or did not refuse', diff: 'expected 403 forbidden and no graph URL in logs' };
    } finally {
      debug.log = original;
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
      resetUserConfig();
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
