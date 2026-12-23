import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { SIM_BRAIN_UPSTREAM } from './GOAL-WIN-OUTBOUND-PULL-WORKER-PROOF.js';
import { runSpotHeartbeat } from '../../../kit/compute-grant/spot-cell.js';
import { createSpotHeal } from '../../../kit/compute-grant/spot-heal.js';
import { spotJobs, pullPolicy, type SpotJob } from '../../../kit/compute-grant/spot-jobs.js';
import { bootstrapPolicy } from '../../../kit/compute-grant/spot-bootstrap.js';
import { activateSpotLeases, spotRuntimeReady } from '../../../kit/compute-grant/spot-bootstrap-runtime.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { expectSpot } from '../../../kit/compute-grant/spot.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import type { BootstrapRelay, RuntimeLease } from '../../../kit/compute-grant/spot-bootstrap.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GATEWAY-NO-LOGIN-COPY', title: 'A spot boots without a subscription login and reviews through the relay',
  async run(ctx) {
    const store = new GrantStore(':memory:');
    try {
      const policy = loadGrantPolicy(), identity = policy.spot!, now = Date.now();
      const instanceId = 'i-01234567', token = 'est_' + sha256(crypto.randomUUID());
      expectSpot(store.db, identity, { instanceId, region: Object.keys(identity.certificates)[0]!, accountId: '1'.repeat(12), roles: ['hand'], pool: 'sim' }, now);
      store.db.run('UPDATE expected_cells SET token_sha256=?,expires=lease WHERE instance=?', [sha256(token), instanceId]);
      let scopes: RuntimeLease['scope'][] = ['codex-mirror', 'github-read'];
      const bootstrap: BootstrapRelay = {
        bundle: async () => ({ bytes: new Uint8Array(), signature: new Uint8Array() }),
        leases: async (_, until) => scopes.map(scope => ({ scope, token: 'synthetic', expires: until })),
        nexus: async () => {}, retireOnce: async () => {},
      };
      let brainCalls = 0;
      const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null, peer: () => null, record: () => {}, bootstrap,
        spot: { url: () => SIM_BRAIN_UPSTREAM, token: async () => 'synthetic-upstream', send: async () => {
          brainCalls++;
          return new Response(JSON.stringify({ event: { type: 'text', delta: 'Reviewed' } }) + '\n' + JSON.stringify({ done: true }),
            { headers: { 'content-type': 'application/x-ndjson' } });
        } } });
      const request = () => relay.handle(new Request(policy.redeem.defaultRelay! + '/v1/spot/credentials', { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: '{}' }));
      const refused = await request();
      scopes = ['github-read'];
      const allowed = await request();
      const body = await allowed.text();
      ctx.recorder.event('gateway-credentials', { refused: refused.status, allowed: allowed.status });
      if (refused.ok || !allowed.ok || !body.includes('github-read') || body.includes('codex-mirror'))
        return { ok: false, reason: 'credential-scope', diff: JSON.stringify({ refused: refused.status, allowed: allowed.status }) };
      const boot = await bootAndReview(ctx.universeRoot, relay, store, policy, instanceId, token);
      ctx.recorder.event('gateway-boot-review', { ...boot, brainCalls });
      if (!boot.ok || brainCalls !== 1) return { ok: false, reason: 'boot-and-brain', diff: JSON.stringify({ ...boot, brainCalls }) };
      return { ok: true };
    } finally { store.close(); }
  },
}];

async function bootAndReview(root: string, relay: ReturnType<typeof makeGrantRelay>, store: GrantStore,
  policy: ReturnType<typeof loadGrantPolicy>, instanceId: string, token: string) {
  const now = Date.now(), id = 'review', head = sha256(id).slice(0, 40);
  const document = JSON.stringify({ instanceId });
  store.db.run('UPDATE expected_cells SET document=? WHERE instance=?', [sha256(document), instanceId]);
  const jobs = spotJobs(store.db, pullPolicy(policy.spot!));
  const job: SpotJob = { id, kind: 'review', host: instanceId, ref: 'main', head,
    budget: policy.spot!.ttl, deadline: now + policy.spot!.ttl, bundle_url: '', sha256: sha256(id),
    policyHash: sha256(id), version: 'sim', steps: [{ backend: 'sim', prompt: 'Review this change' }] };
  jobs.admin('enqueue', job);
  const base = policy.redeem.defaultRelay!, paths: string[] = [];
  let done = false;
  const send = async (url: string, init: RequestInit) => {
    const u = new URL(url);
    if (u.pathname.startsWith('/latest/')) return new Response(u.pathname.endsWith('/document') ? document : 'synthetic-identity');
    if (u.origin !== base) throw Error('unexpected outbound destination');
    paths.push(u.pathname);
    if (u.pathname.endsWith('/hello')) return Response.json({ token, expires: now + policy.spot!.ttl, heartbeatMs: policy.spot!.heartbeat });
    if (u.pathname.endsWith('/events')) return new Promise<Response>(resolve => {
      if (init.signal?.aborted) resolve(Response.json(null));
      else init.signal?.addEventListener('abort', () => resolve(Response.json(null)), { once: true });
    });
    const response = await relay.handle(new Request(url, init));
    if (u.pathname.endsWith('/result') && response.ok) done = true;
    return response;
  };
  // Only command execution is replaced; activation and readiness logic remain real.
  const pins = bootstrapPolicy().pins;
  const oldFetch = globalThis.fetch, oldHome = process.env.CODEX_HOME, oldGithub = process.env.GH_TOKEN;
  let cleanHome = false;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => send(String(input), init ?? {})) as typeof fetch;
  try {
    await runSpotHeartbeat(base, base + '/v1/spot/nonce', send, { turnkey: true,
      runtime: { activate: activateSpotLeases, ready: () => {
        cleanHome = !!process.env.CODEX_HOME && !existsSync(join(process.env.CODEX_HOME, 'auth.json'));
        if (!cleanHome || !process.env.GH_TOKEN) throw Error('unexpected bootstrap credentials');
        return spotRuntimeReady((cmd, args) => {
        const version = pins[cmd as keyof typeof pins];
        if (args.join(' ') === '--version' && version) return { status: 0, stdout: version };
        if ((cmd === 'eln' && args.join(' ') === 'mission run --help') || (cmd === 'gh' && args.join(' ') === 'auth status'))
          return { status: 0, stdout: '' };
        return { status: 1, stdout: '' };
      }); } },
      heal: createSpotHeal({ root, home: root, runtime: () => true }),
      notice: () => done ? { reason: 'simulation-complete' } : undefined,
      sleep: async () => { if (Date.now() - now > policy.spot!.nonce) throw Error('boot simulation deadline ' + JSON.stringify([...new Set(paths)])); await Bun.sleep(5); } });
    const saved = jobs.admin('result', { id }) as { result?: { seat: string; receipt: { steps: { stdout: string; rc: number }[] } } };
    return { ok: cleanHome && process.env.CODEX_HOME === oldHome && process.env.GH_TOKEN === oldGithub && saved.result?.seat === instanceId && saved.result.receipt.steps[0]?.stdout === 'Reviewed' &&
      saved.result.receipt.steps[0]?.rc === 0 && paths.includes('/v1/spot/brain') && paths.includes('/v1/spot/credentials'), paths };
  } finally { globalThis.fetch = oldFetch; }
}
