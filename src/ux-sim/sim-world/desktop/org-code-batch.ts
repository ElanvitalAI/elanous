import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { OrgCodeBatches } from '../../../kit/compute-grant/org-batch.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { issueOrgRollout, readOrgRollout, applyOrgCode } from '../../../../apps/desktop/src/credit-redeem/org-code-rollout.js';
import type { BenefitContext } from '../../../../apps/desktop/src/credit-redeem/code-benefits.js';
import type { SimWorldScenario } from '../types.js';

const scenes = ['ORG-CODE-BATCH-ISSUE-APPLY', 'ORG-CODE-BATCH-REUSE-REVOKED', 'ORG-CODE-BATCH-AUTH-CONCURRENT'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(id => ({
  id, title: id,
  async run(ctx) {
    const now = () => Date.parse('2026-12-22T12:00:00Z');
    const store = new GrantStore(':memory:', () => new Date(now()));
    const members = createMemberStore({ path: join(ctx.universeRoot, 'members.sqlite'), now });
    const policy = parseGrantPolicy({});
    const audit: unknown[] = [];
    const relay = makeGrantRelay({ store, orgMembers: () => members, policy: () => policy,
      adapters: {}, keyFor: async () => null, peer: () => 'fixture', record: row => audit.push(row), now });
    const origin = 'https://relay.example.test';
    const via = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
    const post = (action: string, token: string, body: unknown) => via(`${origin}/v1/grant/${action}`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    try {
      const people = ['admin', 'one', 'two', 'three', 'four'].map(name => {
        const member = members.register({ sub: name, email: `${name}@example.test`, emailVerified: true, name },
          { consents: { privacy: 'v1', terms: 'v1' } });
        return { id: member.id, token: members.createSession(member.id).token };
      });
      const admin = people[0]!;
      const org = members.createOrg({ slug: 'fixture-org', displayName: 'Fixture', createdBy: admin.id });
      for (const [index, person] of people.entries()) members.addOrgMember({ orgId: org.id, memberId: person.id, role: index ? 'member' : 'org-admin' });
      const expiresAt = '2026-12-23T12:00:00.000Z';
      const grant = store.createGrant({ label: 'Fixture credit', provider: 'fixture', secretRef: 'FIXTURE', budgetMicros: 4_000_000,
        perSeatMicros: 1_000_000, expiresAt, allow: [], runsPerHour: 1, concurrent: 1 });
      new OrgCodeBatches(store, () => members, now).bind(grant.id, org.id);
      const roster = people.slice(1).map((p, i) => ({ member: p.id, install: `fixture-device-${i}` }));
      const adminRoot = join(ctx.universeRoot, 'admin');
      assert.deepEqual(await issueOrgRollout({ userDataDir: adminRoot, relay: origin, adminSession: admin.token,
        grant: grant.id, expiresAt, roster, fetch: via }), { issued: 4 });
      const { assignments } = readOrgRollout(adminRoot) as { assignments: { member: string; code: string; install: string }[] };
      const apply = (index: number, install = roster[index]!.install) => applyOrgCode({ userDataDir: join(ctx.universeRoot, `pc-${index}`),
        relay: origin, memberSession: people[index + 1]!.token, assignment: assignments[index]!, install,
        ctx: { codex: {} as BenefitContext['codex'] }, locale: 'en', fetch: via, now: () => new Date(now()) });
      if (id === scenes[0]) {
        for (const index of [0, 1, 2]) {
          const result = await apply(index);
          assert.ok(result.ok);
          assert.equal('receiptPending' in result && result.receiptPending, false);
        }
        const receipt = await (await post('org-batch/receipt', admin.token, { grant: grant.id })).json();
        assert.deepEqual(receipt.members.map((r: { status: string }) => r.status).sort(), ['active', 'active', 'active', 'pending']);
        assert.equal(new Set(receipt.members.map((r: { batch: string }) => r.batch)).size, 1);
        for (const a of assignments) assert.ok(!JSON.stringify({ receipt, audit }).includes(a.code));
      } else if (id === scenes[1]) {
        assert.ok((await apply(0)).ok);
        const seat = store.seats(grant.id)[0]!;
        store.releaseSeat(seat.id);
        const reused = await post('redeem', people[1]!.token, { code: assignments[0]!.code, install: 'fixture-new-device' });
        assert.equal((await reused.json()).error.code, 'already-redeemed');
        store.revokeCode(grant.id, assignments[1]!.code);
        const revoked = await apply(1);
        assert.equal(revoked.ok, false);
        assert.ok(!revoked.ok && revoked.code === 'code-revoked' && revoked.message.length > 0);
      } else {
        const payload = { code: assignments[0]!.code, install: roster[0]!.install };
        assert.equal((await post('redeem', '', payload)).status, 404);
        assert.equal((await post('redeem', people[2]!.token, payload)).status, 404);
        // An administrator of another organization: no receipt of this batch, no seat from its codes.
        const other = members.register({ sub: 'other', email: 'other@example.test', emailVerified: true, name: 'other' },
          { consents: { privacy: 'v1', terms: 'v1' } });
        const otherToken = members.createSession(other.id).token;
        const otherOrg = members.createOrg({ slug: 'other-org', displayName: 'Other', createdBy: other.id });
        members.addOrgMember({ orgId: otherOrg.id, memberId: other.id, role: 'org-admin' });
        assert.equal((await post('org-batch/receipt', otherToken, { grant: grant.id })).status, 403);
        assert.equal((await post('redeem', otherToken, payload)).status, 404);
        assert.deepEqual(await apply(1, roster[0]!.install), { ok: false, message: 'This assignment belongs to another device.' });
        assert.equal(store.seats(grant.id).length, 0);
        const attempts = await Promise.all([post('redeem', people[1]!.token, payload), post('redeem', people[1]!.token, payload)]);
        assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
        assert.equal((await post('org-batch/issue', admin.token, { grant: grant.id, expiresAt, members: [people[1]!.id] })).status, 409);
        assert.equal(store.codes(grant.id).length, 4);
        assert.equal((await post('org-batch/receipt', people[1]!.token, { grant: grant.id })).status, 403);
      }
      ctx.recorder.event('org-code-batch.proof', { scene: id, verified: true });
      return { ok: true };
    } finally { members.close(); store.close(); }
  },
}));
