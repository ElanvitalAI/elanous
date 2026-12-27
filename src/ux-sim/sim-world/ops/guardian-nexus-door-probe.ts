import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { guardianFacts } from '../../../guardian-agent/voice.js';
import { createHqGate } from '../../../kit/hq-query-gate/index.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../../nexus/default-port.js';
import { resolveDaemonEndpoint, setResolveDaemonEndpointForTest } from '../../../nexus/daemon-endpoint.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-NEXUS-DOOR-PROBE',
  title: 'Guardian Nexus door and client probe',
  async run(ctx) {
    const gate = createHqGate({ run: async () => ({ kind: 'answered', code: 0, stdout: '[]\n', stderr: '', ageMs: 0, source: 'sim' }) });
    const opts = { hqQueryHandler: gate.handle, metaApi: { bearerToken: 'sim-token' },
      peerWhois: async () => ({ Node: { Tags: ['tag:worker', 'tag:spot'] } }) } as unknown as NexusHttpServerOpts;
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    const previousToken = process.env.ELANOUS_ELAN_REMOTE_TOKEN_FILE;
    const token = join(ctx.universeRoot, 'nexus-token');
    writeFileSync(token, 'sim-token', { mode: 0o600 });
    try {
      setElanousConfigDir(ctx.universeRoot, 'flag');
      process.env.ELANOUS_ELAN_REMOTE_TOKEN_FILE = token;
      const baseUrl = `http://127.0.0.1:${DEFAULT_NEXUS_HTTP_PORT}`;
      setResolveDaemonEndpointForTest(() => ({ baseUrl, healthUrl: `${baseUrl}/v1/health`, pwaUrl: baseUrl, source: 'registry' }));
      const endpoint = resolveDaemonEndpoint();
      assert.ok(endpoint, 'simulated daemon endpoint must resolve');
      const policyPort = Number(new URL(endpoint.baseUrl).port);
      const secondPort = policyPort + 1;
      for (const port of [policyPort, secondPort]) {
        const req = new Request(`http://127.0.0.1:${port}/hq/q?a=side&a=ls&a=--json`, { headers: { authorization: 'Bearer sim-token', 'x-eln-version': '0.4.27' } });
        const res = await routeRequest(req, opts, { requestIP: () => ({ address: '100.64.1.2' }) } as never, null, createDevProxyRuntimeRef(), { hostname: '127.0.0.1', port });
        ctx.recorder.event('nexus.request', { port, status: res?.status });
        assert.equal(res?.status, 200);
      }
      const facts = guardianFacts({ now: new Date('2026-12-26T00:00:00Z'), probes: [], procs: new Map(), registry: new Map(), ready: null, hands: null });
      assert.match(facts, new RegExp(`Nexus port.*${policyPort}.*policy.*${policyPort}`, 'i'));
      assert.match(facts, /remote.*\/hq\/q.*200/i);
      assert.match(facts, new RegExp(`${policyPort}.*1.*${secondPort}.*1.*ssh.*0`, 'i'));
      assert.match(facts, /ssh.*(?:bypass|우회).*0%/i);
      assert.match(facts, /0\.4\.27/);
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(error.message, 'Guardian Nexus door evidence missing');
      throw error;
    } finally {
      setResolveDaemonEndpointForTest(null);
      if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, source);
      if (previousToken === undefined) delete process.env.ELANOUS_ELAN_REMOTE_TOKEN_FILE;
      else process.env.ELANOUS_ELAN_REMOTE_TOKEN_FILE = previousToken;
    }
  },
}];
