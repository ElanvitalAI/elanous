// Full evidence: all four configured entry points are read from the wire, and the DNS-delegation view —
// a name-record (DNS-01) renewal is told at once through the name servers the world asks, even when they
// are not the ones the record is written to.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:tls';
import { certificateTargets, watchCertificates } from '../../../kit/cert-watch/index.js';
import type { LookupFunction } from 'node:net';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CERT-END-IS-TOLD-21-DAYS-BEFORE', title: 'External certificate expiry and DNS delegation monitoring',
  async run(ctx) {
    const server = createServer({ cert: readFileSync('src/nexus/members/fixtures/email-relay-test-cert.txt'), key: readFileSync('src/nexus/members/fixtures/email-relay-test-key.txt') }, s => s.end());
    try {
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      const address = server.address(); if (!address || typeof address === 'string') throw new Error('no TLS address');
      const target = { host: '127.0.0.1', port: address.port, renewal: 'DNS-01 Route 53' };
      const messages = new Map<string, string>();
      let calls = 0;
      const post = (key: string, to: string, body: string) => { assert.equal(to, 'OP'); calls++; messages.set(key, body); return 1; };
      const root = join(ctx.universeRoot, 'certificate-watch');
      for (const date of ['2036-11-30T23:44:28.000Z', '2036-11-30T23:44:28.000Z', '2036-12-14T23:44:28.000Z', '2036-12-18T23:44:28.000Z']) {
        await watchCertificates(root, [target], new Date(date), post);
      }
      assert.equal(messages.size, 3, '21, 7 and 3 day alerts once');
      assert.equal(calls, 3, 'repeat run does not post twice');
      for (const threshold of [21, 7, 3]) assert.ok([...messages.values()].some(s => s.includes(`${threshold}-day warning`) && s.includes('2036-12-21T23:44:28.000Z') && s.includes('DNS-01 Route 53') && s.includes('127.0.0.1')));
      assert.deepEqual(certificateTargets.map(t => t.host), ['relay.elanous.ai', 'api.elanous.ai', 'elanous.ai', 'pub.elanous.ai']);
      const lookup: LookupFunction = (_host, options, callback) => {
        if (typeof options === 'object' && options.all) callback(null, [{ address: '127.0.0.1', family: 4 }] as never, 4);
        else callback(null, '127.0.0.1', 4);
      };
      const allMessages: string[] = [];
      await watchCertificates(join(ctx.universeRoot, 'four-hosts'), certificateTargets.map(t => ({ ...t, port: address.port })), new Date('2036-11-30T23:44:28.000Z'), (_key, _to, body) => { allMessages.push(body); return 1; }, lookup);
      assert.equal(allMessages.length, 4, 'each public address is read and warned');
      for (const host of ['relay.elanous.ai', 'api.elanous.ai', 'elanous.ai', 'pub.elanous.ai']) {
        assert.ok(allMessages.some(body => body.includes(`Certificate ${host}:`) && body.includes('2036-12-21T23:44:28.000Z') && body.includes('renewal:')), `${host}: ${JSON.stringify(allMessages)}`);
      }
      // C2: the name record (DNS-01) is written to its own nameservers; the world asks a different one.
      // The certificate the wire shows at the address the foreign name server answers is still told at once —
      // first read, wire expiry, the record's own view is not consulted.
      const foreignLookup: LookupFunction = (_host, options, callback) => {
        if (typeof options === 'object' && options.all) callback(null, [{ address: '127.0.0.1', family: 4 }] as never, 4);
        else callback(null, '127.0.0.1', 4);
      };
      const c2Messages: string[] = [];
      let c2Calls = 0;
      const c2Post = (key: string, to: string, body: string) => { assert.equal(to, 'OP'); c2Calls++; c2Messages.push(body); return 1; };
      const nameRecord = certificateTargets.map(t => ({ ...t, port: address.port })).filter(t => t.renewal.includes('DNS-01'));
      assert.equal(nameRecord.length, 1, 'one name-record (DNS-01) renewal among the public addresses');
      await watchCertificates(join(ctx.universeRoot, 'delegation'), nameRecord, new Date('2036-11-30T23:44:28.000Z'), c2Post, foreignLookup);
      assert.equal(c2Calls, 1, 'told at once on the first read through the foreign name server');
      assert.ok(c2Messages[0]!.includes('Certificate relay.elanous.ai:') && c2Messages[0]!.includes('2036-12-21T23:44:28.000Z') && c2Messages[0]!.includes('DNS-01'), `wire expiry told through the foreign name server: ${JSON.stringify(c2Messages)}`);
      ctx.recorder.event('certificate-watch', { checks: 'four public hosts, TLS expiry, thresholds; name-record renewal told through a foreign name server (delegation view)' });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
    finally { server.close(); }
  },
}];
