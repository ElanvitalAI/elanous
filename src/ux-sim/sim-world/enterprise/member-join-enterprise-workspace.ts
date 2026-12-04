// Done when: An existing personal account accepts a company code and becomes a member.
// Done when: A joined member can read the company bucket's shared asset.
// Done when: Leaving revokes company bucket access while the company retains its asset.
import { join } from 'node:path';
import { createFakeMemberOidcWorld, FAKE_MEMBER_OIDC_REDIRECT_URI } from '../../fake-member-oidc-world.js';
import { createEnterpriseBucketApi } from '../../../nexus/members/enterprise-bucket.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MEMBER-JOIN-ENTERPRISE-WORKSPACE',
  title: 'Existing personal member joins and leaves an enterprise workspace with isolated assets',
  async run(ctx) {
    const world = createFakeMemberOidcWorld();
    const bucket = createEnterpriseBucketApi({ dbPath: join(ctx.universeRoot, 'bucket.sqlite'), memberStore: world.memberStore });
    try {
      const org = world.memberStore.createOrg({ slug: 'example-company', displayName: 'Example Company', createdBy: 'owner' });
      world.memberStore.issueOrgSignupCode({ orgId: org.id, code: 'TEAM-CODE' });
      const admin = world.memberStore.register({ sub: 'admin', email: 'admin@example.test', emailVerified: true, name: 'Admin' }, { consents: { privacy: 'v1', terms: 'v1' } });
      const adminSession = world.memberStore.createSession(admin.id);
      bucket.setOrgQuota(org.id, { maxBytes: 1000, maxFiles: 10, maxFileBytes: 1000 });
      bucket.setOrgMembership({ orgId: org.id, memberId: admin.id, role: 'org-admin', status: 'active' });
      const file = `https://members.example.test/v1/orgs/${org.id}/bucket/files/shared.txt`;
      const callBucket = (token: string, method: string, body?: string) => bucket.handle(new Request(file, {
        method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body }),
      }));
      const put = await callBucket(adminSession.token, 'PUT', 'company asset');
      const start = await world.membersApi.handle(new Request('https://members.example.test/v1/members', {
        method: 'POST', headers: { origin: 'https://app.example.test', 'content-type': 'application/json' },
        body: JSON.stringify({ consents: { privacy: 'privacy-v1', terms: 'terms-v1' } }),
      }));
      if (!start || start.status !== 201) return { ok: false, diff: `personal signup start: expected 201, got ${start?.status}`, reason: 'personal signup did not start' };
      const { authorizationUrl } = await start.json() as { authorizationUrl: string };
      const auth = world.googleWorld.authorize(authorizationUrl);
      const stateCookie = start.headers.get('set-cookie')!.split(';', 1)[0]!;
      const callback = await world.membersApi.handle(new Request(`${FAKE_MEMBER_OIDC_REDIRECT_URI}?code=${auth.code}&state=${auth.state}`, { headers: { cookie: stateCookie } }));
      if (!callback || callback.status !== 303) return { ok: false, diff: `personal signup callback: expected 303, got ${callback?.status}`, reason: 'personal signup did not complete' };
      const cookie = callback.headers.get('set-cookie')!.split(';', 1)[0]!;
      const me = await world.membersApi.handle(new Request('https://members.example.test/v1/members', { headers: { cookie, origin: 'https://app.example.test' } }));
      if (!me || me.status !== 200) return { ok: false, diff: `personal account: expected 200, got ${me?.status}`, reason: 'personal account is unavailable' };
      const { member } = await me.json() as { member: { id: string } };
      const before = world.memberStore.listOrgsForMember(member.id).length;
      const response = await world.membersApi.handle(new Request('https://members.example.test/v1/members/org-code', {
        method: 'POST', headers: { cookie, origin: 'https://members.example.test', 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'TEAM-CODE', consentAdminVisibility: true }),
      }));
      const joined = response ? await response.json() as { outcome?: string; membership?: { role?: string } } : {};
      const joinedRead = await bucket.handle(new Request(file, { headers: { cookie } }));
      const readText = joinedRead?.status === 200 ? await joinedRead.text() : '';
      const removed = world.memberStore.removeOrgMember(org.id, member.id);
      const afterLeave = await bucket.handle(new Request(file, { headers: { cookie } }));
      const retained = await callBucket(adminSession.token, 'GET');
      const retainedText = retained?.status === 200 ? await retained.text() : '';
      const checks = [
        { name: 'personal-code-join', ok: before === 0 && response?.status === 200 && joined.outcome === 'joined' && joined.membership?.role === 'member', detail: { before, status: response?.status, outcome: joined.outcome, role: joined.membership?.role }, reason: 'existing personal account does not join as member with a company code' },
        { name: 'company-bucket-read', ok: put?.status === 201 && joinedRead?.status === 200 && readText === 'company asset', detail: { put: put?.status, read: joinedRead?.status, readText }, reason: 'code-joined member cannot read the enterprise bucket' },
        { name: 'leave-retains-company-asset', ok: removed && afterLeave?.status === 403 && retained?.status === 200 && retainedText === 'company asset', detail: { removed, afterLeave: afterLeave?.status, retained: retained?.status, retainedText }, reason: 'leaving does not revoke access while retaining the company asset' },
      ];
      for (const check of checks) ctx.recorder.event('member-join.check', check);
      const failed = checks.find((check) => !check.ok);
      return failed ? { ok: false, reason: failed.reason, diff: `${failed.reason}: ${JSON.stringify(failed.detail)}` } : { ok: true };
    } finally {
      bucket.close();
      world.close();
    }
  },
}];
