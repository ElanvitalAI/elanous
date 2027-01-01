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
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-SEARCH-VIA-BRAIN-TOOL',
  title: 'Research uses the grant search relay rather than a worker provider',
  async run(ctx) {
    const store = new GrantStore(':memory:');
    const policy = loadGrantPolicy(), identity = policy.spot!;
    const id = 'scene-search', instanceId = 'i-01234567', base = 'https://gateway.invalid';
    const seat = 'est_' + sha256(id), oldUrl = process.env.ELANOUS_BRAIN_RELAY_URL;
    const oldToken = spotSearchTransport.token, oldSend = spotSearchTransport.send;
    const oldExit = process.exitCode;
    try {
      expectSpot(store.db, identity, { instanceId, region: Object.keys(identity.certificates)[0]!,
        accountId: '111111111111', roles: ['hand'], pool: 'sim' });
      store.db.run('UPDATE expected_cells SET token_sha256=?,expires=lease', [sha256(seat)]);
      const jobs = spotJobs(store.db, pullPolicy(identity));
      jobs.admin('enqueue', { id, kind: 'fleet-goal', host: instanceId, ref: id, head: sha256(id).slice(0, 40),
        steps: [id], budget: identity.ttl, deadline: Date.now() + identity.ttl, version: id,
        policyHash: sha256(id), bundle_url: base, sha256: sha256(id) });
      const audit: GrantAuditRow[] = [], queries: unknown[] = [], sent: string[] = [];
      let localCalls = 0;
      const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null,
        peer: () => null, record: row => audit.push(row), searchProviders: async () => [{
          id: 'exa', displayName: 'Synthetic paid search', available: () => true,
          async search(query) {
            queries.push(query);
            return { providerName: 'exa', durationMs: 1, hits: [{ title: 'Synthetic source',
              url: 'https://source.invalid/result', snippet: 'Evidence from relay' }] };
          },
        }] });
      const lease = await relay.handle(new Request(base + '/v1/spot/lease', { headers: { authorization: 'Bearer ' + seat } }));
      if (lease.status !== 200) return simWorldFailure(`lease status ${lease.status}, expected 200`);
      const job = await lease.json() as { brainToken: string; lease: string };
      process.env.ELANOUS_BRAIN_RELAY_URL = base + '/v1/spot/brain';
      _resetWebSearchProvidersForTests(false);
      addWebSearchProvider({ id: 'exa', displayName: 'Forbidden worker provider', available: () => { localCalls++; return false; },
        async search() { localCalls++; throw Error('Worker must not search directly'); } });
      spotSearchTransport.token = () => job.brainToken;
      spotSearchTransport.send = async request => {
        sent.push(await request.clone().text());
        if (request.headers.get('authorization') !== 'Bearer ' + job.brainToken || request.redirect !== 'error')
          throw Error('invalid relay transport');
        return relay.handle(request);
      };
      const out: string[] = [], errors: string[] = [];
      const cli = new Command();
      registerResearchCommand(cli, { out: { log: s => out.push(s), error: s => errors.push(s) },
        log() {}, registerLogSink: async () => {}, maxDetailOn: () => false });
      await cli.parseAsync(['research', 'synthetic query', '--engines', 'exa', '--json'], { from: 'user' });
      const completed = jobs.submit({ seat: instanceId, host: instanceId, roles: ['fleet-goal'] }, 'result',
        { id, lease: job.lease, artifact: { sha256: sha256(id) } });
      let refused = false;
      try { await probeResearchWebSearchProvidersAsync(); } catch (e) { refused = String(e).includes('401'); }
      const observed = { errors, result: out.join('').includes('https://source.invalid/result'), queries,
        localCalls, tokenInBody: sent.some(body => body.includes(job.brainToken)),
        relaySearch: audit.some(row => row.job === 'search' && row.outcome === 'ok'), completed, refused };
      ctx.recorder.event('spot.research.search', observed);
      const expected = { errors: [], result: true, queries: [{ query: 'synthetic query', limit: 5 }],
        localCalls: 0, tokenInBody: false, relaySearch: true, completed: true, refused: true };
      if (JSON.stringify(observed) !== JSON.stringify(expected))
        return simWorldFailure(`expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}`);
      return { ok: true };
    } finally {
      spotSearchTransport.token = oldToken; spotSearchTransport.send = oldSend;
      if (oldUrl === undefined) delete process.env.ELANOUS_BRAIN_RELAY_URL; else process.env.ELANOUS_BRAIN_RELAY_URL = oldUrl;
      _resetWebSearchProvidersForTests(); _resetResearchOmniSearchReadinessForTests();
      process.exitCode = oldExit; store.db.close();
    }
  },
}];
