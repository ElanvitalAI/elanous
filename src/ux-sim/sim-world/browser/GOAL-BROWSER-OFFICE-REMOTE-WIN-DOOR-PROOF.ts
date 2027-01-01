import assert from 'node:assert/strict';
import { typeAction, BrowserActionError } from '../../../browser-shared/browser-agent-actions.js';
import { debug } from '../../../debug/log.js';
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
    const inserted: string[] = [], receipts: unknown[] = [], logs: string[] = [];
    const removeSink = debug.registerSink({ name: 'sim-browser-type', emit: record => logs.push(JSON.stringify(record)) });
    let worker: ReturnType<typeof pullLoop> | undefined;
    setDesktopBrowserDeps({
      platform: 'win32', home: () => ctx.universeRoot, paneId: () => undefined,
      readDir: () => missing ? [] : ['browser-bridge.json'],
      readText: () => JSON.stringify({ port: 45123, token: crypto.randomUUID() }),
      fetchImpl: async (url, init) => {
        calls++;
        if (new URL(url).pathname.endsWith('/type')) {
          const args = JSON.parse(String(init.body));
          try {
            const result = await typeAction(async (method, params) => {
              if (method === 'Input.insertText') inserted.push(String(params?.text));
              return method === 'Runtime.evaluate' && String(params?.expression).includes('scrollIntoView')
                ? { result: { value: { x: 100, y: 50, w: 80, h: 20, tag: 'input', type: args.selector === '#password' ? 'password' : 'text', editable: true } } }
                : { result: { value: true } };
            }, args, { actionTimeoutMs: 1000 });
            return Response.json({ ok: true, ...result });
          } catch (error) {
            if (!(error instanceof BrowserActionError)) throw error;
            return Response.json({ ok: false, code: error.code, error: error.message }, { status: 403 });
          }
        }
        // The words of a typed command are proof for the app on this computer only; they are not sent to another one.
        const { __personText: _words, ...received } = JSON.parse(String(init.body));
        return Response.json({ ok: true, action: new URL(url).pathname, received,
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
          worker = pullLoop('https://relay.invalid', token, (url, init) => {
              if (new URL(url).pathname.endsWith('/result')) receipts.push(JSON.parse(String(init.body)));
              return relay.handle(new Request(url, init));
            },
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
        cancel() {},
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
        const text = 'synthetic-type-' + crypto.randomUUID();
        const local = await cli('type', { selector: '#message', text }, true);
        assert.equal(local.ok, true, `Expected local type success; observed ${JSON.stringify(local)}`);
        assert.deepEqual(inserted, [text], `Expected one local insertion; observed ${inserted.length}`);
        inserted.length = 0;
        const remote = await cli('type', { selector: '#message', text });
        assert.deepEqual(remote, local, `Expected remote receipt ${JSON.stringify(local)}; observed ${JSON.stringify(remote)}`);
        assert.equal(remote.ok, true, `Expected remote type success; observed ${JSON.stringify(remote)}`);
        assert.deepEqual(inserted, [text], `Expected one remote insertion; observed ${inserted.length}`);
        assert.deepEqual([enqueued, leased, calls], [6, 6, 12], `Expected six remote jobs and twelve browser calls; observed ${JSON.stringify([enqueued, leased, calls])}`);
        assert.equal(receipts.length, 6, `Expected six uploaded receipts; observed ${receipts.length}`);
        assert.equal(JSON.stringify(local).includes(text) || JSON.stringify(remote).includes(text), false, 'Expected no typed text in CLI receipts; observed text present');
        assert.equal(JSON.stringify(receipts).includes(text), false, 'Expected no typed text in uploaded receipts; observed text present');
        assert.equal(logs.some(line => line.includes(text)), false, 'Expected no typed text in log lines; observed text present');
        inserted.length = 0;
        const password = { selector: '#password', text };
        const localRefusal = await cli('type', password, true);
        const remoteRefusal = await cli('type', password);
        assert.equal(localRefusal.ok, false, `Expected local password refusal; observed ${JSON.stringify(localRefusal)}`);
        assert.deepEqual(remoteRefusal, localRefusal, `Expected remote password refusal ${JSON.stringify(localRefusal)}; observed ${JSON.stringify(remoteRefusal)}`);
        assert.deepEqual(inserted, [], `Expected no password insertion; observed ${inserted.length}`);
        assert.equal(receipts.length, 7, `Expected seven uploaded receipts; observed ${receipts.length}`);
        assert.equal(JSON.stringify(localRefusal).includes(text) || JSON.stringify(remoteRefusal).includes(text), false, 'Expected no password text in CLI receipts; observed text present');
        assert.equal(JSON.stringify(receipts).includes(text), false, 'Expected no password text in receipts; observed text present');
        assert.equal(logs.some(line => line.includes(text)), false, 'Expected no password text in logs; observed text present');
        ctx.recorder.event('browser.receipts', { enqueued, leased, calls });
      }
      return { ok: true };
    } finally { worker?.close(); removeSink(); setDesktopBrowserDeps(null); store.close(); }
  },
}));
