import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import type { TailnetAccessPolicy } from '../../../nexus/api/tailnet-auth-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NEXUS-SERVE-TAILNET-AUTH',
  title: 'Nexus Serve verifies identity and grants access by route and method',
  async run(ctx) {
    // Short path for sockaddr_un on macOS. Requests simulate HTTP Serve output.
    const dir = mkdtempSync('/tmp/nexus-serve-');
    const unix = join(dir, 'serve.sock');
    const policyPath = join(dir, 'policy.yaml');
    const reader = `reader-${ctx.seed}@example.test`;
    const operator = `operator-${ctx.seed}@example.test`;
    const query = '/hq/q';
    const admin = '/v1/nexus/admin/pwa-dev-proxy';
    const token = 'synthetic-owner-token';
    writeFileSync(policyPath, stringify({
      socket: unix,
      routes: [
        { path: query, method: 'GET', logins: [reader] },
        { path: admin, method: 'GET', logins: [operator] },
      ],
    } satisfies TailnetAccessPolicy));
    const previousPolicy = process.env.ELANOUS_NEXUS_TAILNET_POLICY;
    process.env.ELANOUS_NEXUS_TAILNET_POLICY = policyPath;
    let server: ReturnType<typeof startNexusHttpServer> | undefined;
    try {
      const state = createNexusState({ nexusVersion: 'sim', phase: 'test' });
      const eventBus = new NexusEventBus();
      state.bus = eventBus;
      server = startNexusHttpServer({
        state, eventBus, registry: new TabRegistry(state), startPort: 0,
        metaApi: { bearerToken: token },
        execRequests: {} as never,
      });
      const events = [
        { path: query, login: '', method: 'GET', bearer: false, expected: 403 },
        { path: query, login: operator, method: 'GET', bearer: true, expected: 403 },
        { path: query, login: `${reader}, ${operator}`, method: 'GET', bearer: true, expected: 403 },
        { path: query + '/stats', login: reader, method: 'GET', bearer: false, expected: 403 },
        { path: query, login: reader, method: 'POST', bearer: false, expected: 403 },
        { path: query, login: reader, method: 'GET', bearer: false, expected: 400 },
        { path: admin, login: reader, method: 'GET', bearer: true, expected: 403 },
        { path: admin, login: operator, method: 'GET', bearer: false, expected: 401 },
        { path: admin, login: operator, method: 'GET', bearer: true, expected: 200 },
        { path: admin, login: operator, method: 'DELETE', bearer: true, expected: 403 },
      ];
      for (const { path, login, method, bearer, expected } of events) {
        const suffix = path === query ? '?seat=HAND-07&a=work&a=claim&a=C-1' : '';
        const response = await fetch(`http://nexus.test${path}${suffix}`, {
          unix, method,
          headers: {
            ...(login ? { 'tailscale-user-login': login } : {}),
            ...(bearer ? { authorization: `Bearer ${token}` } : {}),
          },
        });
        const body = await response.text();
        ctx.recorder.event('nexus-tailnet-request', { path, method, expected, status: response.status });
        if (response.status !== expected ||
            (path === query && expected === 400 && body !== 'not a gate query: work claim\n')) {
          return { ok: false, reason: 'Unexpected Nexus authorization outcome', diff: `${method} ${path}: expected ${expected}, got ${response.status} ${body}` };
        }
      }
      return { ok: true };
    } finally {
      server?.stop();
      if (previousPolicy === undefined) delete process.env.ELANOUS_NEXUS_TAILNET_POLICY;
      else process.env.ELANOUS_NEXUS_TAILNET_POLICY = previousPolicy;
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
