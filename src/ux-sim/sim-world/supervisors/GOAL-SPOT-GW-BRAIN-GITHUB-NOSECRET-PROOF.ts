// Exercise the real grant relay entrance; only the upstream transport is synthetic.
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { expectSpot } from '../../../kit/compute-grant/spot.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-SPOT-GW-BRAIN-GITHUB-NOSECRET-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Spot brain holds, settles measured usage, and enforces both caps',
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
      const measured = { inputTokens: 100, outputTokens: 20 };
      let reportUsage = true;
      const relay = makeGrantRelay({ policy: () => policy, store, adapters: {}, peer: () => null, record() {}, keyFor: async () => null,
        spot: { url: () => 'http://100.64.0.9', token: async () => 'synthetic', send: async () => {
          const wire = JSON.stringify({ done: reportUsage ? { usage: measured } : {} }) + '\n';
          const bytes = new TextEncoder().encode(wire), middle = Math.floor(bytes.length / 2);
          return new Response(new ReadableStream<Uint8Array>({ start(c) {
            c.enqueue(bytes.slice(0, middle)); c.enqueue(bytes.slice(middle)); c.close();
          } }), { headers: { 'content-type': 'application/x-ndjson' } });
        } } });
      const turn = async (seat: number) => {
        const r = await relay.handle(new Request(policy.redeem.defaultRelay + '/v1/spot/brain', {
          method: 'POST', headers: { authorization: 'Bearer ' + seats[seat] },
          body: JSON.stringify({ backend: 'x', capsule: 'c', messages: [{ role: 'user', content: 'synthetic' }] }),
        }));
        const text = await r.text();
        await Bun.sleep(0);
        return r.ok ? 'ok' : (JSON.parse(text) as { error: { code: string } }).error.code;
      };
      const held = () => store.db.query<{ n: number }, []>('SELECT coalesce(sum(tokens),0) n FROM spot_brain_holds').get()!.n;
      const first = await turn(0), settled = held();
      reportUsage = false;
      const second = await turn(0), estimate = held() - settled;
      identity.hourly.brainTokens = held();
      const seatCap = await turn(0), otherSeat = await turn(1);
      identity.hourly.brainTokens *= 3;
      brain.tokensAll = held();
      const relayCap = await turn(1);
      const ok = first === 'ok' && settled === measured.inputTokens + measured.outputTokens && second === 'ok' &&
        estimate > brain.maxOutput && seatCap === 'seat-cap-reached' && otherSeat === 'ok' && relayCap === 'relay-cap-reached';
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ first, settled, second, estimate, seatCap, otherSeat, relayCap }) };
    } finally { store.close(); }
  },
}];
