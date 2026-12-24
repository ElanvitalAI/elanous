// Exercise the real grant relay entrance; only the upstream transport and search provider are synthetic.
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { expectSpot } from '../../../kit/compute-grant/spot.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-LAND-REPAIR-50490-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Relay cap blocks another seat brain turn but still allows search',
  async run() {
    const store = new GrantStore(':memory:');
    try {
      const policy = loadGrantPolicy(), identity = policy.spot!, brain = policy.spotBrain!;
      const seats = ['i-01234567', 'i-89abcdef'].map(instanceId => {
        expectSpot(store.db, identity, { instanceId, region: Object.keys(identity.certificates)[0]!,
          accountId: '1'.repeat(12), roles: ['hand'], pool: 'sim' });
        const token = 'est_' + sha256(instanceId);
        store.db.run('UPDATE expected_cells SET token_sha256=?,expires=lease WHERE instance=?', [sha256(token), instanceId]);
        return token;
      });
      const relay = makeGrantRelay({ policy: () => policy, store, adapters: {}, peer: () => null, record() {}, keyFor: async () => null,
        searchProviders: async () => [{ id: 'sim', displayName: 'Sim', available: () => true,
          search: async () => ({ providerName: 'Sim', durationMs: 1, hits: [] }) }],
        spot: { url: () => 'http://100.64.0.9', token: async () => 'synthetic', send: async () => {
          const wire = JSON.stringify({ done: { usage: { inputTokens: 100, outputTokens: 20 } } }) + '\n';
          return new Response(wire, { headers: { 'content-type': 'application/x-ndjson' } });
        } } });
      const call = async (path: string, seat: number, body: Record<string, unknown>) => {
        const r = await relay.handle(new Request(policy.redeem.defaultRelay + path, {
          method: 'POST', headers: { authorization: 'Bearer ' + seats[seat] },
          body: JSON.stringify(body),
        }));
        const text = await r.text();
        await Bun.sleep(0);
        return r.ok ? 'ok' : (JSON.parse(text) as { error: { code: string } }).error.code;
      };
      const first = await call('/v1/spot/brain', 0, { backend: 'x', capsule: 'c', messages: [{ role: 'user', content: 'synthetic' }] });
      const held = store.db.query<{ n: number }, []>('SELECT coalesce(sum(tokens),0) n FROM spot_brain_holds').get()!.n;
      brain.tokensAll = held;
      const otherBrain = await call('/v1/spot/brain', 1, { backend: 'x', capsule: 'c', messages: [{ role: 'user', content: 'synthetic' }] });
      const otherSearch = await call('/v1/spot/search', 1, { op: 'probe' });
      const ok = first === 'ok' && held === 120 && otherBrain === 'relay-cap-reached' && otherSearch === 'ok';
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ first, held, otherBrain, otherSearch }) };
    } finally { store.close(); }
  },
}];
