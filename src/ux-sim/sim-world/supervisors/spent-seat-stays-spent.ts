// SPENT-SEAT-STAYS-SPENT: real grant redemption and relay with synthetic devices.
import { join } from 'node:path';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { OrgCodeBatches } from '../../../kit/compute-grant/org-batch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPENT-SEAT-STAYS-SPENT', title: 'Spent seats stay spent',
  async run(ctx) {
    const store = new GrantStore(join(ctx.universeRoot, 'spent-seat.sqlite'));
    const fail = (message: string, value: unknown) => simWorldFailure(message, JSON.stringify(value));
    try {
      const grant = store.createGrant({ label: 'Synthetic', provider: 'synthetic', secretRef: 'none', budgetMicros: 1000, perSeatMicros: 100, expiresAt: '2099-01-01T00:00:00Z', allow: ['job'], runsPerHour: 10, concurrent: 2 });
      const code = store.share(grant.id, 3, null).code;
      const first = store.redeem(code, 'synthetic-pc-a', 'A');
      if (!first.ok) return fail('initial redeem', first);
      const run = store.admitRun(first.token, { id: 'job', runnable: true, holdMicros: 100 });
      if (!run.ok) return fail('admit', run);
      store.settle(grant.id, run.jobRef, 100, 1);
      store.releaseSeat(first.seat.id);
      const again = store.redeem(code, 'synthetic-pc-a', 'A');
      if (again.ok || again.refusal !== 'seat-cap-reached' || store.seatsUsed(code) !== 0 || store.committed(grant.id, first.seat.id) !== 100) return fail('spent-seat-reactivated', again);
      ctx.recorder.event('spent-seat-refused', { refusal: again.refusal, committed: 100 });
      const relay = makeGrantRelay({ store, policy: loadGrantPolicy, adapters: {}, keyFor: async () => null, peer: () => 'synthetic', record: () => {} });
      const response = await relay.handle(new Request('http://relay.test/v1/grant/redeem', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, install: 'synthetic-pc-a', name: 'A' }) }));
      const body = await response.json() as { error?: { code?: string; message?: string } };
      if (response.status !== 402 || body.error?.code !== 'seat-cap-reached' || body.error.message !== 'You have used your share of this credit.') return fail('relay-exhaustion', { status: response.status, body });
      const orgGrant = store.createGrant({ label: 'Org', provider: 'synthetic', secretRef: 'none', budgetMicros: 1000, perSeatMicros: 100, expiresAt: '2099-01-01T00:00:00Z', allow: ['job'], runsPerHour: 10, concurrent: 2 });
      const members = () => ({ memberForSession: () => ({ id: 'member' }), activeForAuth: () => true, getOrg: () => ({ status: 'active' }), listOrgsForMember: () => [{ orgId: 'org', role: 'org-admin', leftAt: null }] }) as unknown as ReturnType<NonNullable<Parameters<typeof makeGrantRelay>[0]['orgMembers']>>;
      const batches = new OrgCodeBatches(store, members);
      batches.bind(orgGrant.id, 'org');
      const issued = await batches.handle(new Request('http://relay.test/v1/grant/org-batch/issue', { method: 'POST', headers: { authorization: 'Bearer synthetic' } }), async () => ({ grant: orgGrant.id, members: ['member'], expiresAt: '2098-01-01T00:00:00Z' }));
      const issueBody = await issued.json() as { assignments: { code: string }[] };
      if (issued.status !== 201) return fail('org issue', issueBody);
      const orgCode = issueBody.assignments[0]!.code;
      const orgSeat = store.redeem(orgCode, 'synthetic-org-pc', 'Org');
      if (!orgSeat.ok) return fail('org redeem', orgSeat);
      const orgRun = store.admitRun(orgSeat.token, { id: 'job', runnable: true, holdMicros: 100 });
      if (!orgRun.ok) return fail('org admit', orgRun);
      store.settle(orgGrant.id, orgRun.jobRef, 100, 1);
      if (store.committed(orgGrant.id, orgSeat.seat.id) !== 100 || !store.releaseSeat(orgSeat.seat.id)) return fail('org spend and release', orgSeat);
      const orgStore = store.redeem(orgCode, 'synthetic-org-pc', 'Org');
      const orgRelay = makeGrantRelay({ store, policy: loadGrantPolicy, adapters: {}, keyFor: async () => null, peer: () => 'synthetic-org', record: () => {}, orgMembers: members });
      const orgResponse = await orgRelay.handle(new Request('http://relay.test/v1/grant/redeem', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer synthetic' }, body: JSON.stringify({ code: orgCode, install: 'synthetic-org-pc', name: 'Org' }) }));
      const orgBody = await orgResponse.json() as { error?: { code?: string; message?: string } };
      if (orgStore.ok || orgStore.refusal !== 'already-redeemed' || orgResponse.status !== 409 || orgBody.error?.code !== 'already-redeemed' || orgBody.error.message !== 'This device already has a seat on this credit.' || store.seatsUsed(orgCode) !== 0 || store.committed(orgGrant.id, orgSeat.seat.id) !== 100) return fail('org-ticket-contract', { orgStore, status: orgResponse.status, orgBody });
      ctx.recorder.event('org-ticket-contract', { status: orgResponse.status, code: orgBody.error.code });
      const partial = store.redeem(code, 'synthetic-pc-b', 'B');
      if (!partial.ok) return fail('partial redeem', partial);
      const partialRun = store.admitRun(partial.token, { id: 'job', runnable: true, holdMicros: 30 });
      if (!partialRun.ok) return fail('partial admit', partialRun);
      store.settle(grant.id, partialRun.jobRef, 30, 1);
      store.releaseSeat(partial.seat.id);
      const back = store.redeem(code, 'synthetic-pc-b', 'B');
      if (!back.ok || back.seat.id !== partial.seat.id || store.committed(grant.id, back.seat.id) !== 30) return fail('partial-return', back);
      ctx.recorder.event('partial-return', { committed: 30 });
      const retryKey = 'synthetic-retry-key';
      const pair = await Promise.all([0, 1].map(async () => store.redeem(code, 'synthetic-pc-c', 'C', retryKey)));
      if (pair.some(r => !r.ok) || store.seats(grant.id).length !== 3 || store.seatsUsed(code) !== 2) return fail('concurrent-redeem', pair);
      ctx.recorder.event('concurrent-redeem', { seats: 2, deviceRecords: 3 });
      return { ok: true };
    } finally { store.db.close(); }
  },
}];
