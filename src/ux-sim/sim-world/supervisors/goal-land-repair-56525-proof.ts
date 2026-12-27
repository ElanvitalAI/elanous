import { join } from 'node:path';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56525-PROOF', title: 'Closed codes take precedence over spent seats',
  async run(ctx) {
    let now = new Date('2026-01-01T00:00:00Z');
    const store = new GrantStore(join(ctx.universeRoot, 'repair-56525.sqlite'), () => now);
    try {
      const relay = makeGrantRelay({ store, policy: loadGrantPolicy, adapters: {}, keyFor: async () => null, peer: () => 'synthetic', record: () => {} });
      for (const mode of ['revoked', 'expired'] as const) {
        const grant = store.createGrant({ label: mode, provider: 'synthetic', secretRef: 'none', budgetMicros: 1000, perSeatMicros: 100, expiresAt: '2026-01-02T00:00:00Z', allow: ['job'], runsPerHour: 10, concurrent: 2 });
        const code = store.share(grant.id, 1, null).code;
        const seat = store.redeem(code, 'synthetic-device', 'A');
        if (!seat.ok) return simWorldFailure('initial redeem failed', JSON.stringify(seat));
        const run = store.admitRun(seat.token, { id: 'job', runnable: true, holdMicros: 100 });
        if (!run.ok) return simWorldFailure('admission failed', JSON.stringify(run));
        store.settle(grant.id, run.jobRef, 100, 1);
        if (!store.releaseSeat(seat.seat.id)) return simWorldFailure('release failed');
        if (mode === 'revoked' && !store.revokeCode(grant.id, code)) return simWorldFailure('revoke failed');
        if (mode === 'expired') now = new Date('2026-01-02T00:00:00Z');
        const expected = mode === 'revoked' ? 'code-revoked' : 'grant-expired';
        const result = store.redeem(code, 'synthetic-device', 'A');
        if (result.ok || result.refusal !== expected) return simWorldFailure(`store ${mode}: expected ${expected}`, JSON.stringify(result));
        const response = await relay.handle(new Request('http://relay.test/v1/grant/redeem', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, install: 'synthetic-device', name: 'A' }) }));
        const body = await response.json() as { error?: { code?: string; message?: string } };
        const status = mode === 'revoked' ? 410 : 403;
        const message = mode === 'revoked' ? 'This code was withdrawn by the person who shared it.' : 'This credit has expired.';
        if (response.status !== status || body.error?.code !== expected || body.error.message !== message || store.seatsUsed(code) !== 0 || store.committed(grant.id, seat.seat.id) !== 100)
          return simWorldFailure(`relay ${mode}: expected ${status} ${expected}`, JSON.stringify({ status: response.status, body }));
        ctx.recorder.event('closed-spent-seat', { mode, status, code: body.error.code });
      }
      return { ok: true };
    } finally { store.db.close(); }
  },
}];
