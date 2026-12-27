// A synthetic relay cuts the answer after issuing a seat; the desktop client must retain its retry.
// This scene is not evidence that a signed Windows binary was run.
import { join } from 'node:path';
import { previewCode, readSeats, redeemCode } from '../../../kit/compute-grant/client.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-REDEEM-ANSWER-LOST-REST-REMAINING',
  title: 'A truncated redeem response reconnects with the same code',
  async run(ctx) {
    const store = new GrantStore(':memory:');
    const policy = loadGrantPolicy();
    const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null, peer: () => 'sim-peer', record: () => {} });
    try {
      const grant = store.createGrant({ label: 'Sim class', provider: 'sim-credit', secretRef: 'sim', budgetMicros: 6000000, perSeatMicros: 2000000, expiresAt: '2099-01-01T00:00:00.000Z', allow: [], runsPerHour: 0, concurrent: 0 });
      const code = store.share(grant.id, 1, null).code;
      const seatsPath = join(ctx.universeRoot, 'device-a', 'seats.json');
      const otherPath = join(ctx.universeRoot, 'device-b', 'seats.json');
      const relayUrl = 'http://relay.test';
      let cut = true;
      const keys: string[] = [];
      const send = async (url: string, init?: RequestInit) => {
        if (url.endsWith('/redeem')) keys.push(JSON.parse(String(init?.body)).redeemKey);
        const response = await relay.handle(new Request(url, init));
        if (cut && url.endsWith('/redeem')) {
          const body = await response.text();
          return new Response(body.slice(0, Math.floor(body.length / 2)), { status: response.status });
        }
        return response;
      };
      const redeem = (install: string, file: string) => redeemCode(code, { relay: relayUrl, install, name: 'PC', seatsPath: file, fetch: send });
      const lost = await redeem('device-aaaa', seatsPath);
      const afterCut = store.seatsUsed(code);
      const localAfterCut = readSeats(seatsPath).length;
      cut = false;
      const preview = await previewCode(code, { relay: relayUrl, seatsPath, fetch: send });
      const retry = await redeem('device-aaaa', seatsPath);
      const repeat = await redeem('device-aaaa', seatsPath);
      const other = await redeem('device-bbbb', otherPath);
      const evidence = { lost: lost.ok ? 'unexpected-success' : lost.code, afterCut, localAfterCut, previewHeld: preview.ok && preview.held, retry: retry.ok, repeat: repeat.ok, sameSeat: retry.ok && repeat.ok && retry.seat === repeat.seat, keyReused: !!keys[0] && keys[0] === keys[1] && keys[1] === keys[2], seats: store.seatsUsed(code), localSeats: readSeats(seatsPath).length, other: other.ok ? 'unexpected-success' : other.code };
      ctx.recorder.event('truncated-redeem', evidence);
      if (evidence.lost !== 'unreachable' || evidence.afterCut !== 1 || evidence.localAfterCut !== 0 || evidence.previewHeld !== true || evidence.retry !== true || evidence.repeat !== true || evidence.sameSeat !== true || evidence.keyReused !== true || evidence.seats !== 1 || evidence.localSeats !== 1 || evidence.other !== 'seats-full') {
        return simWorldFailure(`truncated redeem invariant: ${JSON.stringify(evidence)}`, 'truncated-redeem');
      }
      return { ok: true };
    } finally { store.close(); }
  },
}];
