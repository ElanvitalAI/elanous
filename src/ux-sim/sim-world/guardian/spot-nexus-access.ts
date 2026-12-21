import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createHqGate } from '../../../kit/hq-query-gate/index.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-NEXUS-HQ-PORT-TAG-PATH-ALLOW-PROOF',
  title: 'Direct spot peers can query HQ and deliver only permitted writes',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'spot-nexus-'));
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    const tokenFile = process.env.ELANOUS_ELAN_REMOTE_TOKEN_FILE;
    const token = join(root, 'token');
    writeFileSync(token, 'sim-token', { mode: 0o600 });
    const gate = createHqGate({
      run: async q => ({ kind: 'answered', code: 0, source: 'ledger', ageMs: 0, stderr: '',
        stdout: q.query === 'hq-tool' ? q.runtime : q.query }),
    });
    let peer = '100.64.1.2';
    let identity: unknown = { Node: { Tags: ['tag:worker', 'tag:spot'] } };
    const lookups: string[] = [];
    const opts = {
      peerWhois: async (ip: string) => {
        lookups.push(ip);
        if (!identity) throw new Error('WhoIs unavailable');
        return identity;
      },
      hqQueryHandler: gate.handle,
      metaApi: { bearerToken: 'sim-token' },
      usageHandler: async () => new Response('ordinary'),
    } as unknown as NexusHttpServerOpts;
    const call = async (path: string, expected: number, body?: unknown, bearer = 'sim-token') => {
      const req = new Request('http://nexus.test' + path, {
        headers: { authorization: 'Bearer ' + bearer, 'x-forwarded-for': '127.0.0.1', 'tailscale-user-login': 'sim' },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      });
      const res = await routeRequest(req, opts, { requestIP: () => ({ address: peer }) } as never,
        null, createDevProxyRuntimeRef());
      ctx.recorder.event('spot.nexus', { path, peer, status: res?.status });
      assert.equal(res?.status, expected, path + ' returned ' + res?.status);
      return res!.text();
    };
    try {
      setElanousConfigDir(root, 'flag');
      process.env.ELANOUS_ELAN_REMOTE_TOKEN_FILE = token;
      await call('/v1/usage', 403);
      assert.deepEqual(lookups, [peer]);
      for (const path of ['/hq/q/stats', '/hq/q/', '/hq/mail/stream', '/v1/elan/remote', '/v1/nexus/admin/mcp-reload'])
        await call(path, 403);
      await call('/hq/q', 403, {});
      assert.equal(await call('/hq/q?a=side&a=ls&a=--json', 200), 'side-ls');
      const tool = (id: string) => '/hq/q?seat=SIM&host=sim&a=work&a=hq-tool&a=' + id + '&a=--args-b64&a=e30%3D';
      for (const id of ['seat-mail-receipts', 'msg_post', 'msg_ack']) assert.equal(await call(tool(id), 200), id);
      await call(tool('checklist_set'), 403);
      const remote = '/v1/elan/remote';
      const address = { template: 'sim', area: 'test', instance: 'one' };
      const deliver = (kind: string) => ({ action: 'deliver', envelope: { id: 'one',
        mutation: { kind, address, key: 'example', text: 'spot memory', forgetAfterD: 1 } } });
      await call(remote, 401, deliver('remember'), 'wrong');
      assert.deepEqual(JSON.parse(await call(remote, 200, deliver('remember'))), { accepted: true });
      await call(remote, 403, deliver('promote'));
      await call(remote, 403, { action: 'recall' });
      await call(remote, 403, deliver('signal'));
      identity = { Node: { Tags: ['tag:other'] } };
      assert.equal(await call('/v1/usage', 200), 'ordinary');
      await call('/hq/q?a=side&a=ls&a=--json', 403);
      identity = {};
      await call('/v1/usage', 403);
      identity = null;
      for (peer of ['100.127.0.1', '::ffff:100.64.1.2', 'fd7a:115c:a1e0::2']) await call('/v1/usage', 403);
      const count = lookups.length;
      peer = '127.0.0.1';
      await call('/v1/usage', 200);
      assert.equal(lookups.length, count);
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(error.message, 'Unexpected Nexus authorization result');
      throw error;
    } finally {
      if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, source);
      if (tokenFile === undefined) delete process.env.ELANOUS_ELAN_REMOTE_TOKEN_FILE;
      else process.env.ELANOUS_ELAN_REMOTE_TOKEN_FILE = tokenFile;
    }
  },
}];
