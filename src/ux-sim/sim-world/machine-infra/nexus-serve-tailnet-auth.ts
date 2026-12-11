import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import type { TailnetAccessPolicy } from '../../../nexus/api/tailnet-auth-contract.js';
import { tailnetPolicyHasLoopbackGate } from '../../../nexus/api/tailnet-auth.js';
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
}, {
  // NEXUS-TAILNET-LOOPBACK-GATE — the sandboxed macOS Tailscale app cannot dial `serve unix:` (502), so the
  // policy may bind the gate on a loopback TCP port beside the main listener. Done-when: (1) through the gate a
  // granted Serve identity passes, a missing identity / ungranted login / unlisted route is 403; (2) the main
  // listener is unchanged — /hq/* still 403 even with a forged identity, the admin routes stay bearer-only
  // (HQ-local mcp-reload / pwa-dev-proxy keep working); (3) a passThrough gate is the whole Tailnet front
  // door — unlisted routes reach the ordinary handler (bearer rules intact) while /hq/* keeps its grant check.
  id: 'NEXUS-TAILNET-LOOPBACK-GATE',
  title: 'Nexus Tailnet gate on a loopback port beside the main listener',
  async run(ctx) {
    const dir = mkdtempSync('/tmp/nexus-gate-');
    const reader = `reader-${ctx.seed}@example.test`;
    const stranger = `stranger-${ctx.seed}@example.test`;
    const query = '/hq/q';
    const admin = '/v1/nexus/admin/pwa-dev-proxy';
    const token = 'synthetic-owner-token';
    const previousPolicy = process.env.ELANOUS_NEXUS_TAILNET_POLICY;
    try {
      for (const passThrough of [false, true]) {
        // startPort 0 reports port 0 — reserve two concrete loopback ports instead.
        const probes = [0, 1].map(() => Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') }));
        const [gatePort, mainPort] = probes.map(probe => probe.port as number);
        for (const probe of probes) probe.stop(true);
        const policyPath = join(dir, `policy-${passThrough ? 'front' : 'gate'}.yaml`);
        writeFileSync(policyPath, stringify({
          listen: { host: '127.0.0.1', port: gatePort, ...(passThrough ? { passThrough } : {}) },
          routes: [
            { path: query, method: 'GET', logins: [reader] },
            { path: '/hq/mail/stream/stats', method: 'GET', logins: [reader] },
          ],
        } satisfies TailnetAccessPolicy));
        process.env.ELANOUS_NEXUS_TAILNET_POLICY = policyPath;
        if (!tailnetPolicyHasLoopbackGate(policyPath)) {
          return { ok: false, reason: 'A loopback gate policy must be recognised', diff: 'hasLoopbackGate=false' };
        }
        const state = createNexusState({ nexusVersion: 'sim', phase: 'test' });
        const eventBus = new NexusEventBus();
        state.bus = eventBus;
        const server = startNexusHttpServer({
          state, eventBus, registry: new TabRegistry(state), startPort: mainPort, portRange: 1,
          metaApi: { bearerToken: token },
          execRequests: {} as never,
        });
        try {
          const gate = `http://127.0.0.1:${gatePort}`;
          const main = `http://127.0.0.1:${mainPort}`;
          const mode = passThrough ? 'front' : 'gate';
          const events = [
            { via: mode, base: gate, path: query, login: reader, bearer: false, expected: 400 },
            { via: mode, base: gate, path: query, login: '', bearer: false, expected: 403 },
            { via: mode, base: gate, path: query, login: stranger, bearer: true, expected: 403 },
            { via: mode, base: gate, path: admin, login: reader, bearer: true, expected: 403 },
            // gate only: unlisted = 403 · front door: the ordinary handler with its own bearer rule
            { via: mode, base: gate, path: '/v1/projects', login: reader, bearer: false, expected: passThrough ? 401 : 403 },
            ...(passThrough ? [{ via: mode, base: gate, path: '/v1/projects', login: '', bearer: true, expected: 200 }] : []),
            { via: 'main', base: main, path: query, login: reader, bearer: true, expected: 403 },
            { via: 'main', base: main, path: '/hq/mail/stream/stats', login: reader, bearer: true, expected: 403 },
            { via: 'main', base: main, path: admin, login: '', bearer: false, expected: 401 },
            { via: 'main', base: main, path: admin, login: '', bearer: true, expected: 200 },
          ];
          for (const { via, base, path, login, bearer, expected } of events) {
            const suffix = path === query ? '?seat=HAND-07&a=work&a=claim&a=C-1' : '';
            const response = await fetch(`${base}${path}${suffix}`, {
              headers: {
                ...(login ? { 'tailscale-user-login': login } : {}),
                ...(bearer ? { authorization: `Bearer ${token}` } : {}),
              },
            });
            const body = await response.text();
            ctx.recorder.event('nexus-tailnet-gate-request', { via, path, expected, status: response.status });
            if (response.status !== expected ||
                (path === query && expected === 400 && body !== 'not a gate query: work claim\n')) {
              return { ok: false, reason: 'Unexpected Nexus loopback gate outcome', diff: `${via} GET ${path}: expected ${expected}, got ${response.status} ${body.slice(0, 200)}` };
            }
          }
        } finally {
          server.stop();
        }
      }
      return { ok: true };
    } finally {
      if (previousPolicy === undefined) delete process.env.ELANOUS_NEXUS_TAILNET_POLICY;
      else process.env.ELANOUS_NEXUS_TAILNET_POLICY = previousPolicy;
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
