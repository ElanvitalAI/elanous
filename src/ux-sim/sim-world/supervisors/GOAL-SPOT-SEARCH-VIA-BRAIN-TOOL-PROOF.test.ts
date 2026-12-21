import { afterEach, expect, spyOn, test } from 'bun:test';
import { Command } from 'commander';
import { registerResearchCommand } from '../../../cli/research-cli.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { expectSpot } from '../../../kit/compute-grant/spot.js';
import { pullPolicy, spotJobs } from '../../../kit/compute-grant/spot-jobs.js';
import { makeGrantRelay, type GrantAuditRow } from '../../../kit/compute-grant/relay.js';
import { spotSearchTransport } from '../../../web-search/spot-relay.js';
import { _resetWebSearchProvidersForTests, addWebSearchProvider, probeResearchWebSearchProvidersAsync } from '../../../web-search/index.js';
import { _resetResearchOmniSearchReadinessForTests } from '../../../skills/tools/omni-search.js';

const previousUrl = process.env.ELANOUS_BRAIN_RELAY_URL;
afterEach(() => {
  if (previousUrl === undefined) delete process.env.ELANOUS_BRAIN_RELAY_URL;
  else process.env.ELANOUS_BRAIN_RELAY_URL = previousUrl;
  _resetWebSearchProvidersForTests();
  _resetResearchOmniSearchReadinessForTests();
  process.exitCode = 0;
});

async function scene() {
  const store = new GrantStore(':memory:');
  const policy = loadGrantPolicy();
  const identity = policy.spot!;
  const instanceId = 'i-01234567', id = 'search-scene';
  const base = 'https://gateway.invalid';
  const seat = 'est_' + sha256(id);
  expectSpot(store.db, identity, { instanceId, region: Object.keys(identity.certificates)[0]!,
    accountId: '1'.repeat(12), roles: ['hand'], pool: 'sim' });
  store.db.run('UPDATE expected_cells SET token_sha256=?,expires=lease', [sha256(seat)]);
  const jobs = spotJobs(store.db, pullPolicy(identity));
  jobs.admin('enqueue', { id, kind: 'fleet-goal', host: instanceId, ref: id, head: sha256(id).slice(0, 40),
    steps: [id], budget: identity.ttl, deadline: Date.now() + identity.ttl, version: id, policyHash: sha256(id),
    bundle_url: base, sha256: sha256(id) });
  const audit: GrantAuditRow[] = [], queries: unknown[] = [];
  let fail = false, stalled = false;
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null,
    peer: () => null, record: row => audit.push(row), searchProviders: async () => [{
      id: 'exa', displayName: 'Synthetic paid search', available: () => true,
      async search(q, signal) {
        signal?.throwIfAborted();
        queries.push(q);
        if (stalled) return new Promise<never>(() => {}); // Synthetic vendor ignores cancellation.
        if (fail) throw Error('synthetic upstream credential must not escape');
        return { providerName: 'exa', durationMs: 1,
          hits: [{ title: 'Synthetic source', url: 'https://source.invalid/result', snippet: 'Evidence from relay', metadata: { private: true } }] };
      },
    }] });
  const lease = await relay.handle(new Request(base + '/v1/spot/lease', { headers: { authorization: 'Bearer ' + seat } }));
  const job = await lease.json() as { brainToken: string; lease: string };
  const request = (body: unknown, token = job.brainToken, signal?: AbortSignal) => new Request(base + '/v1/spot/search', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  return { store, policy, relay, job, audit, queries, request, base,
    fail: () => { fail = true; },
    stall: (value: boolean) => { stalled = value; },
    complete: () => jobs.submit({ seat: instanceId, host: instanceId, roles: ['fleet-goal'] }, 'result',
      { id, lease: job.lease, artifact: { sha256: sha256(id) } }),
  };
}

test('C1/U1: research CLI → job token → grant relay → paid search, without local keys', async () => {
  const s = await scene();
  process.env.ELANOUS_BRAIN_RELAY_URL = s.base + '/v1/spot/brain';
  _resetWebSearchProvidersForTests(false);
  let localCalls = 0;
  addWebSearchProvider({ id: 'exa', displayName: 'Forbidden worker provider', available: () => { localCalls++; return false; },
    async search() { localCalls++; throw Error('Worker must not search directly'); } });
  const token = spyOn(spotSearchTransport, 'token').mockImplementation(() => s.job.brainToken);
  const sent: string[] = [];
  const transport = spyOn(spotSearchTransport, 'send').mockImplementation(async request => {
    expect(request.headers.get('authorization')).toBe('Bearer ' + s.job.brainToken);
    expect(request.redirect).toBe('error');
    sent.push(await request.clone().text());
    return s.relay.handle(request);
  });
  try {
    const out: string[] = [], errors: string[] = [];
    const cli = new Command();
    registerResearchCommand(cli, { out: { log: s => out.push(s), error: s => errors.push(s) },
      log() {}, registerLogSink: async () => {}, maxDetailOn: () => false });
    await cli.parseAsync(['research', 'synthetic query', '--engines', 'exa', '--json'], { from: 'user' });
    expect(errors).toEqual([]);
    expect(out.join('')).toContain('https://source.invalid/result');
    expect(s.queries).toEqual([{ query: 'synthetic query', limit: 5 }]); // Source: R-TST36 — fixture from src/cli/research-cli.ts — research CLI default result count.
    expect(localCalls).toBe(0);
    expect(sent.join('')).not.toContain(s.job.brainToken);
    expect(s.audit.some(r => r.job === 'search' && r.outcome === 'ok')).toBe(true);
    expect(s.complete()).toBe(true);
    await expect(probeResearchWebSearchProvidersAsync()).rejects.toThrow('401');
    expect(localCalls).toBe(0);
  } finally { token.mockRestore(); transport.mockRestore(); s.store.db.close(); }
});

test('E1: relay search admission, bounds, cancellation and recovery are real', async () => {
  const s = await scene();
  const body = { op: 'search', provider: 'exa', query: { query: 'synthetic', limit: 2, allowDomains: ['source.invalid'] } }; // Source: R-TST36 — fixture from src/cli/research-cli.ts — synthetic caller request within the CLI 1–20 contract.
  const call = (b: unknown = body) => s.relay.handle(s.request(b));
  try {
    expect((await s.relay.handle(s.request(body, 'invalid'))).status).toBe(401);
    const roles = s.policy.spotBrain!.roles;
    s.policy.spotBrain!.roles = [];
    expect((await call()).status).toBe(403);
    s.policy.spotBrain!.roles = roles;
    const cap = s.policy.spot!.hourly.brainTokens;
    s.policy.spot!.hourly.brainTokens = 0;
    expect((await call()).status).toBe(429);
    s.policy.spot!.hourly.brainTokens = cap;
    expect((await call({ ...body, query: { query: 'synthetic', limit: 21 } })).status).toBe(502); // Source: R-TST36 — fixture from src/cli/research-cli.ts — CLI maximum result count plus one.
    expect(s.queries).toHaveLength(0);
    const result = await call();
    expect(result.status).toBe(200);
    expect(await result.text()).not.toContain('private');
    expect(s.queries).toEqual([body.query]);
    const turns = s.policy.spotBrain!.turns;
    s.policy.spotBrain!.turns = 0;
    expect((await call()).status).toBe(429);
    s.policy.spotBrain!.turns = turns;
    const aborted = AbortSignal.abort();
    expect((await s.relay.handle(s.request(body, s.job.brainToken, aborted))).status).toBe(502);
    expect(s.queries).toHaveLength(1);
    s.fail();
    const failure = await call();
    expect(failure.status).toBe(502);
    expect(await failure.text()).not.toContain('credential');
    expect(s.audit.some(r => r.job === 'search' && r.code === 'search-unavailable')).toBe(true);
    expect(s.store.db.query<{ n: number }, []>('SELECT count(*) n FROM spot_brain_holds WHERE active_until>0').get()!.n).toBe(0);
    s.store.db.run('UPDATE expected_cells SET expires=0');
    expect((await call()).status).toBe(401);
  } finally { s.store.db.close(); }
});

test('a stalled provider times out, releases admission and permits recovery', async () => {
  const s = await scene();
  try {
    s.policy.spotBrain!.timeoutMs = 1; // Source: R-TST36 — fixture at runSearchWithDeadline minimum accepted timeout — synthetic immediate deadline; production remains YAML-clamped.
    s.stall(true);
    const body = { op: 'search', provider: 'exa', query: { query: 'timeout scene' } };
    expect((await s.relay.handle(s.request(body))).status).toBe(502);
    expect(s.store.db.query<{ n: number }, []>('SELECT count(*) n FROM spot_brain_holds WHERE active_until>0').get()!.n).toBe(0);
    s.stall(false);
    s.policy.spotBrain!.timeoutMs = loadGrantPolicy().spotBrain!.timeoutMs;
    expect((await s.relay.handle(s.request(body))).status).toBe(200);
  } finally { s.store.db.close(); }
});

// E2–E7: setsid, double-fork, sync-busy, reaper, Windows and inherited-fd are n/a:
// this adapter creates no process or file descriptor; it uses the existing HTTP transport.
