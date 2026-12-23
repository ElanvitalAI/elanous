import { join } from 'node:path';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORG-CODE-REDEEM-RETRY-LOST',
  title: 'Organization code retries recover the original seat',
  async run(ctx) {
    const store = new GrantStore(join(ctx.universeRoot, 'grant.db'), () => new Date('2026-12-20T10:00:00Z'));
    try {
      const grant = store.createGrant({ label: 'Synthetic grant', provider: 'test', secretRef: 'test', budgetMicros: 1000000, perSeatMicros: 100000, expiresAt: '2027-01-05T00:00:00Z', allow: [], runsPerHour: 1, concurrent: 1 });
      const code = store.share(grant.id, 1, null).code;
      store.db.query('INSERT INTO org_code_assignments (batch, member, code, grant_id) VALUES (?,?,?,?)').run('batch', 'member', code, grant.id);
      const first = store.redeem(code, 'device-one', 'Member', 'retry-key');
      // The first response is lost: the client has only its stable device and retry key.
      const wrongKey = store.redeem(code, 'device-one', 'Member', 'wrong-key');
      const other = store.redeem(code, 'device-two', 'Member', 'retry-key');
      const retry = store.redeem(code, 'device-one', 'Member', 'retry-key');
      const sameSeat = first.ok && retry.ok && first.seat.id === retry.seat.id && retry.retried && store.seatsUsed(code) === 1;
      const released = first.ok && store.releaseSeat(first.seat.id);
      const afterRelease = store.redeem(code, 'device-one', 'Member', 'retry-key');
      const otherAfterRelease = store.redeem(code, 'device-two', 'Member', 'retry-key');
      const refusal = (r: ReturnType<GrantStore['redeem']>) => r.ok ? 'ok' : r.refusal;
      const observed = { sameSeat, released, wrongKey: refusal(wrongKey), other: refusal(other), afterRelease: refusal(afterRelease), otherAfterRelease: refusal(otherAfterRelease), seats: store.seats(grant.id).length };
      ctx.recorder.event('org-code.retry', observed);
      const ok = observed.sameSeat === true && observed.released === true && observed.wrongKey === 'already-redeemed' && observed.other === 'already-redeemed' && observed.afterRelease === 'already-redeemed' && observed.otherAfterRelease === 'already-redeemed' && observed.seats === 1;
      return ok ? { ok: true } : { ok: false, reason: 'org-code-retry', diff: JSON.stringify(observed) };
    } finally { store.close(); }
  },
}];
