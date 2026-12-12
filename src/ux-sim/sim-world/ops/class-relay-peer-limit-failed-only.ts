import { join } from 'node:path';
import { parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-RELAY-PEER-LIMIT-FAILED-ONLY',
  title: 'A shared classroom peer redeems 100 seats and is limited after 10 failures',
  async run(ctx) {
    const now = () => Date.UTC(2026, 11, 12, 9);
    const store = new GrantStore(join(ctx.universeRoot, 'classroom-grants.sqlite'), () => new Date(now()));
    try {
      const policy = parseGrantPolicy({});
      const relay = makeGrantRelay({
        store, policy: () => policy, now, adapters: {}, keyFor: async () => null,
        peer: () => '203.0.113.7', record: () => {},
      });
      const grant = store.createGrant({
        label: 'Classroom credit', provider: 'sim-credit', secretRef: 'sim-credit',
        budgetMicros: 100_000_000, perSeatMicros: 1_000_000, expiresAt: '2099-01-01T00:00:00.000Z',
        allow: [], runsPerHour: 1, concurrent: 1,
      });
      const { code } = store.share(grant.id, 100, null);
      const redeem = (input: string, install: string) => relay.handle(new Request('http://relay.test/v1/grant/redeem', {
        method: 'POST', body: JSON.stringify({ code: input, install }),
      }));

      const seats = new Set<string>();
      for (let i = 0; i < 100; i++) {
        const preview = await relay.handle(new Request('http://relay.test/v1/grant/preview', {
          method: 'POST', body: JSON.stringify({ code }),
        }));
        if (preview.status !== 200) return { ok: false, diff: `Valid preview ${i + 1} returned HTTP ${preview.status}` };
        const response = await redeem(code, `class-device-${i}`);
        if (response.status !== 200) return { ok: false, diff: `Valid redeem ${i + 1} returned HTTP ${response.status}` };
        const body = await response.json() as { seat?: string };
        if (typeof body.seat !== 'string' || !body.seat) return { ok: false, diff: `Valid redeem ${i + 1} returned no seat` };
        seats.add(body.seat);
      }
      if (seats.size !== 100 || store.seatsUsed(code) !== 100) return { ok: false, diff: 'Expected 100 distinct persisted seats' };
      ctx.recorder.event('classroom-redemptions', { seats: seats.size });

      const wrongCode = code === 'ELN-2222-2222' ? 'ELN-3333-3333' : 'ELN-2222-2222';
      const wrong = await Promise.all(Array.from({ length: 11 }, (_, i) => redeem(wrongCode, `wrong-device-${i}`)));
      const statuses = wrong.map(response => response.status);
      const codes = await Promise.all(wrong.map(async response => (await response.json() as { error?: { code: string } }).error?.code));
      ctx.recorder.event('incorrect-code-attempts', { statuses, codes });
      if (statuses[10] !== 429 || codes[10] !== 'rate-limited'
        || statuses.slice(0, 10).some(status => status !== 404)
        || codes.slice(0, 10).some(code => code !== 'unknown-code')) {
        return { ok: false, diff: `Incorrect-code responses: ${JSON.stringify({ statuses, codes })}` };
      }
      return { ok: true };
    } finally {
      store.close();
    }
  },
}];
