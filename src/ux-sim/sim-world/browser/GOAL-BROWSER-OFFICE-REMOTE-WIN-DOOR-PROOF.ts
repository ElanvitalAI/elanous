import assert from 'node:assert/strict';
import { Command } from 'commander';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { pullLoop } from '../../../kit/compute-grant/spot-loop.js';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { resolveFacts, type ActorLike } from '../../../kit/resource-facts/facts.js';
import { browserCapabilities, browserMemberReady } from '../../../kit/compute-grant/browser-member.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { pullPolicy, spotJobs } from '../../../kit/compute-grant/spot-jobs.js';
import type { hqGateway, SpotResult } from '../../../kit/compute-grant/spot-hq.js';
import { runAssignment } from '../../../kit/compute-grant/spot-run.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  ['GOAL-BROWSER-OFFICE-REMOTE-WIN-DOOR-PROOF', 'Five Windows browser receipts match local execution'],
  ['BROWSER-OFFICE-WIN-OFFLINE', 'Offline member is refused before enqueue'],
  ['BROWSER-OFFICE-WIN-NO-BODY', 'Member without a desktop browser cannot lease the job'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, title]) => ({
  id, title,
  async run(ctx) {
    const offline = id.endsWith('OFFLINE'), missing = id.endsWith('NO-BODY');
    const host = 'synthetic-' + crypto.randomUUID();
    const actor: ActorLike = { id: 'host:' + host, kind: 'host', host, declaredState: 'active', state: 'active',
      reason: null, meta: { tags: ['role:browser', 'os:windows'], registryHealth: offline ? 'down' : 'ready',
        health: 'healthy', roles: [] } };
    const facts = () => resolveFacts({ actors: [actor], ledger: null, policy: null });
    const store = new GrantStore(':memory:');
    const policy = loadGrantPolicy(), p = policy.spot!;
    const jobs = spotJobs(store.db, pullPolicy(p));
    const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, peer: () => null,
      record() {}, keyFor: async () => null });
    let enqueued = 0, leased = 0, calls = 0;
    let worker: ReturnType<typeof pullLoop> | undefined;
    setDesktopBrowserDeps({
      platform: 'win32', home: () => ctx.universeRoot, paneId: () => undefined,
      readDir: () => missing ? [] : ['browser-bridge.json'],
      readText: () => JSON.stringify({ port: 45123, token: crypto.randomUUID() }),
      fetchImpl: async (url, init) => {
        calls++;
        return Response.json({ ok: true, action: new URL(url).pathname, received: JSON.parse(String(init.body)),
          output: 'Completed', nested: { tab: 1 } });
      },
    });
    try {
      const device = { pool: 'owned', kind: 'device-ed25519',
        capabilities: await browserCapabilities('win32', ['os:windows']) };
      const owner = { ...device, browserReady: browserMemberReady(device, true), host, seat: host, roles: ['browser'] };
      // W77 device enrollment seam. Exercise actual relay authorization, pull and receipt upload.
      const token = 'est_' + sha256(crypto.randomUUID()), now = Date.now();
      store.db.run('INSERT INTO expected_cells(instance,launch,created,lease,expires,heartbeat,token_sha256) VALUES(?,?,?,?,?,?,?)',
        [host, JSON.stringify({ ...device, instanceId: host, roles: [] }), now, now + p.lease, now + p.ttl, now, sha256(token)]);
      const gateway: ReturnType<typeof hqGateway> = {
        enqueue(_, input) {
          enqueued++;
          assert.equal(input.target, host);
          assert.equal(input.kind, 'browser');
          jobs.admin('enqueue', { ...input, version: 'sim', policyHash: sha256(id), sha256: sha256(id),
            bundle_url: '', deadline: Date.now() + input.budget });
          if (missing) {
            const job = jobs.lease(owner, owner.roles);
            if (job) leased++;
            return;
          }
          worker = pullLoop('https://relay.invalid', token, (url, init) => relay.handle(new Request(url, init)),
            async (job, signal, post, hooks) => {
              leased++;
              await runAssignment(job, signal, post, hooks);
            });
          void worker.tick(undefined);
        },
        result(key) {
          const row = jobs.admin('result', { id: key }) as SpotResult;
          return missing ? { ...row, expired: true } : row;
        },
        download() { throw Error('Browser jobs cannot download a bundle'); },
      };
      async function cli(verb: string, args: object, local = false) {
        const program = new Command();
        let result: Record<string, unknown> = {}, status = 0;
        registerDesktopVerbs(program.command('browser'), line => { result = JSON.parse(line); },
          code => { status = code; }, { facts, pullGateway: () => gateway });
        await program.parseAsync(['browser', verb, '--json', '--no-wait', '--args', JSON.stringify(args),
          ...(local ? ['--local'] : ['--host', host])], { from: 'user' });
        worker?.close();
        assert.equal(status, result.ok ? 0 : 1);
        return result;
      }
      if (offline || missing) {
        const refusal = await cli('state', {});
        assert.equal(refusal.code, offline ? 'member-offline' : 'browser-unavailable');
        assert.equal(enqueued, offline ? 0 : 1);
        assert.equal(leased, 0);
        assert.equal(calls, 0);
        ctx.recorder.event('browser.refused', { code: refusal.code, enqueued, leased });
      } else {
        for (const [verb, args] of [['open', { url: 'https://example.invalid/' }], ['state', {}],
          ['click', { selector: 'button' }], ['hover', { selector: 'a' }], ['scroll', { selector: 'main' }]] as const) {
          const local = await cli(verb, args, true);
          assert.equal(local.ok, true);
          assert.deepEqual(await cli(verb, args), local);
        }
        assert.deepEqual([enqueued, leased, calls], [5, 5, 10]);
        ctx.recorder.event('browser.receipts', { enqueued, leased, calls });
      }
      return { ok: true };
    } finally { worker?.close(); setDesktopBrowserDeps(null); store.close(); }
  },
}));
