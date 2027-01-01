import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  getElanousConfigDirOverride,
  getElanousConfigDirOverrideSource,
  resetElanousConfigDir,
  setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { createHqGate } from '../../../kit/hq-query-gate/index.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SPOT = '100.64.1.2';
const TOKEN = 'sim-token';
const ALLOWED_HQ_TOOLS = ['seat-mail-receipts', 'msg_post', 'msg_ack'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-NEXUS-31415-TAG-PATH-ALLOW',
  title: 'tag:spot Nexus ingress permits the literal HQ and write allowlist and rejects other paths',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'spot-nexus-'));
    const previousConfig = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    const previousTokenFile = process.env.ELANOUS_ELAN_REMOTE_TOKEN_FILE;
    const tokenFile = join(root, 'token');
    writeFileSync(tokenFile, TOKEN, { mode: 0o600 });

    const gate = createHqGate({
      run: async query => ({
        kind: 'answered',
        code: 0,
        source: 'ledger',
        ageMs: 0,
        stderr: '',
        stdout: query.query === 'hq-tool' ? query.runtime : query.query,
      }),
    });
    let peer = SPOT;
    let identity: unknown = { Node: { Tags: ['tag:worker', 'tag:spot'] } };
    const lookups: string[] = [];
    const opts = {
      peerWhois: async (ip: string) => {
        lookups.push(ip);
        if (identity === 'timeout') throw new Error('WhoIs timeout');
        if (identity === null) throw new Error('WhoIs unavailable');
        return identity;
      },
      hqQueryHandler: gate.handle,
      metaApi: { bearerToken: TOKEN },
      usageHandler: async () => new Response('ordinary'),
    } as unknown as NexusHttpServerOpts;

    const request = (path: string, body?: unknown, bearer = TOKEN): Request => new Request('http://nexus.test' + path, {
      headers: {
        authorization: 'Bearer ' + bearer,
        'x-forwarded-for': '127.0.0.1',
        'tailscale-user-login': 'sim',
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
    const call = async (path: string, expectedStatus: number, body?: unknown, bearer = TOKEN): Promise<string> => {
      const response = await routeRequest(
        request(path, body, bearer),
        opts,
        { requestIP: () => ({ address: peer }) } as never,
        null,
        createDevProxyRuntimeRef(),
      );
      const status = response?.status;
      ctx.recorder.event('spot-nexus.ingress', { path, peer, status });
      assert.equal(status, expectedStatus, `${path} returned ${status}, expected ${expectedStatus}`);
      return response!.text();
    };
    const deliverRemember = {
      action: 'deliver',
      envelope: {
        id: 'spot-memory-1',
        mutation: {
          kind: 'remember',
          address: { template: 'sim', area: 'test', instance: 'spot' },
          key: 'spot-key',
          text: 'spot memory',
          forgetAfterD: 1,
        },
      },
    };

    try {
      setElanousConfigDir(root, 'flag');
      process.env.ELANOUS_ELAN_REMOTE_TOKEN_FILE = tokenFile;

      // C1/U1: tag:spot enters the real routeRequest door and gets the literal HQ read result.
      assert.equal(await call('/hq/q?a=side&a=ls&a=--json', 200), 'side-ls');
      const concurrentReads = await Promise.all([
        call('/hq/q?a=side&a=ls&a=--json', 200),
        call('/hq/q?a=side&a=ls&a=--json', 200),
      ]);
      assert.deepEqual(concurrentReads, ['side-ls', 'side-ls']);
      ctx.recorder.event('spot-nexus.hq-read', { result: 'side-ls', concurrent: 2 });

      // The allowlist includes the receipt and mail tools, all through the same real /hq/q ingress.
      for (const tool of ALLOWED_HQ_TOOLS) {
        const path = `/hq/q?seat=SIM&host=sim&a=work&a=hq-tool&a=${tool}&a=--args-b64&a=e30%3D`;
        assert.equal(await call(path, 200), tool);
      }
      ctx.recorder.event('spot-nexus.hq-writes', { tools: [...ALLOWED_HQ_TOOLS] });

      // /v1/elan/remote reaches the real handler and is narrowed to the remember mutation.
      assert.deepEqual(JSON.parse(await call('/v1/elan/remote', 200, deliverRemember)), { accepted: true });
      ctx.recorder.event('spot-nexus.memory-write', { accepted: true, mutation: 'remember' });
      await call('/v1/elan/remote', 401, deliverRemember, 'wrong');

      // E1: tag:spot is denied outside the exact path and operation allowlist.
      for (const path of [
        '/hq/q/stats',
        '/hq/q/',
        '/hq/mail/stream',
        '/v1/usage',
        '/v1/nexus/admin/mcp-reload',
      ]) await call(path, 403);
      await call('/hq/q?seat=SIM&host=sim&a=work&a=hq-tool&a=checklist_set&a=--args-b64&a=e30%3D', 403);
      await call('/v1/elan/remote', 403, { action: 'recall' });
      await call('/v1/elan/remote', 403, { ...deliverRemember, envelope: { ...deliverRemember.envelope, mutation: { ...deliverRemember.envelope.mutation, kind: 'promote' } } });
      await call('/v1/elan/remote', 403, { ...deliverRemember, envelope: { ...deliverRemember.envelope, mutation: { ...deliverRemember.envelope.mutation, kind: 'signal' } } });
      ctx.recorder.event('spot-nexus.forbidden', { status: 403, paths: 9 });

      // Failed, empty and malformed WhoIs answers remain denial, never a successful default.
      identity = {};
      await call('/v1/usage', 403);
      identity = 'timeout';
      await call('/v1/usage', 403);
      identity = { Node: { Tags: ['tag:other'] } };
      await call('/hq/q?a=side&a=ls&a=--json', 403);
      identity = null;
      await call('/v1/usage', 403);
      ctx.recorder.event('spot-nexus.fail-closed', { empty: 1, malformed: 1, timeout: 1, wrongTag: 1 });

      // A cut in the identity stream is denied, then the real path works again after recovery.
      identity = { Node: { Tags: ['tag:worker', 'tag:spot'] } };
      peer = '::ffff:100.64.1.2';
      assert.equal(await call('/hq/q?a=side&a=ls&a=--json', 200), 'side-ls');
      peer = 'fd7a:115c:a1e0::2';
      await call('/hq/q?a=side&a=ls&a=--json', 200);
      assert.deepEqual(lookups.slice(-2), ['100.64.1.2', 'fd7a:115c:a1e0::2']);
      ctx.recorder.event('spot-nexus.recovered', { hosts: 2 });
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(error.message, 'Unexpected Nexus tag:spot authorization result');
      throw error;
    } finally {
      if (previousConfig === undefined) resetElanousConfigDir();
      else setElanousConfigDir(previousConfig, previousSource);
      if (previousTokenFile === undefined) delete process.env.ELANOUS_ELAN_REMOTE_TOKEN_FILE;
      else process.env.ELANOUS_ELAN_REMOTE_TOKEN_FILE = previousTokenFile;
    }
  },
}];
