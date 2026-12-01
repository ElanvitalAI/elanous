// ENT-SIGNUP-ORG-STEP — end-to-end verification of:
//  (1) org ledger tables (`orgs`, `org_memberships`, `org_signup_codes`, `org_signup_requests`) + `validateCode(..., 'org')`,
//  (2) link `?code=<ORG_CODE>` & explicit `orgCode` signup -> 1 row in `org_memberships`,
//  (3) no-code org request -> personal signup succeeds + 1 row in `org_signup_requests` + CEO alert,
//  (4) signed-in member home «기업 코드 입력» card + `POST /v1/members/org-code` (origin + consent guards + inline script).
import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { debug } from '../../debug/log.js';
import { createFakeMemberOidcWorld, FAKE_MEMBER_OIDC_REDIRECT_URI } from '../../ux-sim/fake-member-oidc-world.js';
import { renderMemberHomePage } from './member-home-page.js';
import type { OrgSignupRequestAlert } from './members-api.js';

const worlds: Array<ReturnType<typeof createFakeMemberOidcWorld>> = [];
afterEach(() => {
  mock.restore();
  while (worlds.length > 0) worlds.pop()!.close();
});

async function completeOAuthSignup(
  world: ReturnType<typeof createFakeMemberOidcWorld>,
  body: Record<string, unknown>,
) {
  const start = await world.membersApi.handle(new Request('https://members.example.test/v1/members', {
    method: 'POST',
    headers: { origin: 'https://app.example.test', 'content-type': 'application/json' },
    body: JSON.stringify({ consents: { privacy: 'privacy-v1', terms: 'terms-v1' }, ...body }),
  }));
  expect(start?.status).toBe(201);
  const { authorizationUrl } = await start!.json() as { authorizationUrl: string };
  const stateCookie = start!.headers.get('set-cookie')!.split(';', 1)[0]!;
  const auth = world.googleWorld.authorize(authorizationUrl);
  const callback = await world.membersApi.handle(new Request(
    `${FAKE_MEMBER_OIDC_REDIRECT_URI}?code=${auth.code}&state=${auth.state}`,
    { headers: { cookie: stateCookie } },
  ));
  expect(callback?.status).toBe(303);
  const sessionCookie = callback!.headers.get('set-cookie')!.split(';', 1)[0]!;
  const me = await world.membersApi.handle(new Request('https://members.example.test/v1/members', {
    headers: { cookie: sessionCookie, origin: 'https://app.example.test' },
  }));
  expect(me?.status).toBe(200);
  const { member } = await me!.json() as { member: { id: string; email: string; name: string } };
  return { member, sessionCookie };
}

test('validateCode("org") enforces active window, maxUses, and leaves referral/event validation intact', () => {
  const world = createFakeMemberOidcWorld({ now: () => Date.parse('2026-12-01T06:00:00Z') });
  worlds.push(world);
  const org = world.memberStore.createOrg({
    slug: 'customer-k',
    displayName: '첫 기업 고객 K',
    plan: 'enterprise-trial',
    trialEndsAt: '2027-06-30T23:59:59+09:00',
    createdBy: 'ceo',
  });
  world.memberStore.issueOrgSignupCode({
    orgId: org.id,
    code: 'K-TEAM-2027',
    maxUses: 1,
    startsAt: '2026-12-01T00:00:00Z',
    endsAt: '2027-07-01T00:00:00Z',
  });

  expect(world.memberStore.validateCode('k-team-2027', 'org', '2026-12-01T06:00:00Z')).toEqual({
    valid: true,
    kind: 'org',
    referredReward: null,
    orgId: org.id,
    orgSlug: 'customer-k',
    orgDisplayName: '첫 기업 고객 K',
  });
  expect(world.memberStore.validateCode('K-TEAM-2027', 'org', '2026-11-30T23:59:59Z')).toEqual({
    valid: false,
    reason: 'inactive',
  });
  expect(world.memberStore.validateCode('K-TEAM-2027', 'event', '2026-12-01T06:00:00Z')).toEqual({
    valid: false,
    reason: 'invalid',
  });
  expect(world.memberStore.validateCode('K-TEAM-2027', 'referral', '2026-12-01T06:00:00Z')).toEqual({
    valid: false,
    reason: 'invalid',
  });
  // Unspecified kind falls through cleanly to org code.
  expect(world.memberStore.validateCode('K-TEAM-2027', undefined, '2026-12-01T06:00:00Z')).toMatchObject({
    valid: true,
    kind: 'org',
    orgSlug: 'customer-k',
  });
});

test('org-code signup via ?code= (eventCode slot) or explicit orgCode creates exactly 1 org_memberships row', async () => {
  const world = createFakeMemberOidcWorld({ now: () => Date.parse('2026-12-01T06:00:00Z') });
  worlds.push(world);
  const org = world.memberStore.createOrg({
    slug: 'customer-k',
    displayName: '첫 기업 고객 K',
    createdBy: 'ceo',
  });
  world.memberStore.issueOrgSignupCode({ orgId: org.id, code: 'JOIN-K-2027', maxUses: 2 });

  // 1) Link `?code=JOIN-K-2027` passes through `eventCode` slot and creates 1 membership row.
  const viaLink = await completeOAuthSignup(world, { eventCode: 'JOIN-K-2027' });
  const linkMemberships = world.memberStore.listOrgsForMember(viaLink.member.id);
  expect(linkMemberships).toHaveLength(1);
  expect(linkMemberships[0]).toMatchObject({
    orgId: org.id,
    slug: 'customer-k',
    displayName: '첫 기업 고객 K',
    memberId: viaLink.member.id,
    role: 'member',
    viaCode: 'JOIN-K-2027',
  });

  // 2) Explicit 3-choice `orgCode` also creates 1 membership row.
  const viaChoice = await completeOAuthSignup(world, { orgCode: 'join-k-2027' });
  const choiceMemberships = world.memberStore.listOrgsForMember(viaChoice.member.id);
  expect(choiceMemberships).toHaveLength(1);
  expect(choiceMemberships[0]).toMatchObject({
    orgId: org.id,
    role: 'member',
    viaCode: 'JOIN-K-2027',
  });

  // 3) Third use is refused because maxUses=2 is exhausted.
  const exhausted = await world.membersApi.handle(new Request('https://members.example.test/v1/members', {
    method: 'POST',
    headers: { origin: 'https://app.example.test', 'content-type': 'application/json' },
    body: JSON.stringify({ consents: { privacy: 'privacy-v1', terms: 'terms-v1' }, orgCode: 'JOIN-K-2027' }),
  }));
  expect(exhausted?.status).toBe(400);
  expect(await exhausted!.json()).toEqual({ error: 'invalid-org-code' });
});

test('no-code org signup completes personal account, creates 1 org_signup_requests row, and fires CEO alert', async () => {
  const alerts: OrgSignupRequestAlert[] = [];
  const logEvents: Array<{ category: string; event: string; data: unknown }> = [];
  spyOn(debug, 'log').mockImplementation(((category: string, event: string, data?: unknown) => {
    logEvents.push({ category, event, data });
  }) as typeof debug.log);

  const world = createFakeMemberOidcWorld({
    now: () => Date.parse('2026-12-01T06:00:00Z'),
    onOrgSignupRequest: alert => { alerts.push(alert); },
  });
  worlds.push(world);

  const { member } = await completeOAuthSignup(world, {
    orgSignupRequest: { companyName: '예시 전시 기획사', contactNote: '교육 담당자' },
  });

  // Personal signup succeeded with zero org memberships yet.
  expect(world.memberStore.listOrgsForMember(member.id)).toEqual([]);
  // Exactly 1 pending request row persisted.
  const requests = world.memberStore.listOrgSignupRequests('pending');
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    memberId: member.id,
    companyName: '예시 전시 기획사',
    contactNote: '교육 담당자',
    status: 'pending',
  });
  // CEO alert hook and structured log both fired.
  expect(alerts).toHaveLength(1);
  expect(alerts[0]).toMatchObject({
    requestId: requests[0]!.id,
    memberId: member.id,
    companyName: '예시 전시 기획사',
    contactNote: '교육 담당자',
  });
  expect(logEvents).toContainEqual(expect.objectContaining({
    category: 'members.org',
    event: 'signup-request-created',
    data: expect.objectContaining({ companyName: '예시 전시 기획사', notify: 'ceo', status: 'pending' }),
  }));
});

test('signed-in member home renders «기업 코드 입력» card, enforces consent/origin, and joins org via POST /v1/members/org-code', async () => {
  const world = createFakeMemberOidcWorld({ now: () => Date.parse('2026-12-01T06:00:00Z') });
  worlds.push(world);
  const org = world.memberStore.createOrg({ slug: 'design-lab', displayName: '디자인 랩', createdBy: 'ceo' });
  world.memberStore.issueOrgSignupCode({ orgId: org.id, code: 'DLAB2027', maxUses: 10 });

  const { member, sessionCookie } = await completeOAuthSignup(world, {});

  // Initial home page shows «기업 코드 입력» card and empty org state.
  const homeBefore = await world.membersApi.handle(new Request('https://members.example.test/v1/members/home', {
    headers: { cookie: sessionCookie },
  }));
  expect(homeBefore?.status).toBe(200);
  const htmlBefore = await homeBefore!.text();
  expect(htmlBefore).toContain('기업 소속 · 기업 코드 입력');
  expect(htmlBefore).toContain('id="org-code-form"');
  expect(htmlBefore).toContain('이 기업의 관리자에게 이름·이메일이 보입니다');

  // Foreign origin refused 403.
  const foreign = await world.membersApi.handle(new Request('https://members.example.test/v1/members/org-code', {
    method: 'POST',
    headers: { cookie: sessionCookie, origin: 'https://evil.example.test', 'content-type': 'application/json' },
    body: JSON.stringify({ code: 'DLAB2027', consentAdminVisibility: true }),
  }));
  expect(foreign?.status).toBe(403);

  // Missing visibility consent refused 400.
  const noConsent = await world.membersApi.handle(new Request('https://members.example.test/v1/members/org-code', {
    method: 'POST',
    headers: { cookie: sessionCookie, origin: 'https://members.example.test', 'content-type': 'application/json' },
    body: JSON.stringify({ code: 'DLAB2027', consentAdminVisibility: false }),
  }));
  expect(noConsent?.status).toBe(400);
  expect(await noConsent!.json()).toEqual({ error: 'consent-required' });

  // Same-origin home POST succeeds and writes 1 membership row.
  const ok = await world.membersApi.handle(new Request('https://members.example.test/v1/members/org-code', {
    method: 'POST',
    headers: { cookie: sessionCookie, origin: 'https://members.example.test', 'content-type': 'application/json' },
    body: JSON.stringify({ code: 'DLAB2027', consentAdminVisibility: true }),
  }));
  expect(ok?.status).toBe(200);
  expect(await ok!.json()).toMatchObject({
    ok: true,
    outcome: 'joined',
    membership: { orgId: org.id, slug: 'design-lab', displayName: '디자인 랩', role: 'member' },
  });
  expect(world.memberStore.listOrgsForMember(member.id)).toHaveLength(1);

  // Home page now renders the joined organization name.
  const homeAfter = await world.membersApi.handle(new Request('https://members.example.test/v1/members/home', {
    headers: { cookie: sessionCookie },
  }));
  expect(await homeAfter!.text()).toContain('data-org-membership="design-lab"');

  // Verify the home page inline script submits /v1/members/org-code and updates status cleanly.
  const page = renderMemberHomePage({
    name: '회원 A',
    email: 'a@example.test',
    publicId: 'membera',
    referralUrl: 'https://elanous.ai/r/membera',
    membership: { label: '무료 멤버', note: '유료 멤버십은 2027년 2월 시작 예정입니다' },
    connection: { linked: false, recheckUrl: '/v1/members/home' },
    siteUrl: 'https://elanous.ai/',
    handleStepUrl: 'https://elanous.ai/v1/members/handle',
    devices: [],
    orgs: [],
    nonce: 'nonce-1',
  });
  const scriptMatch = page.match(/<script nonce="nonce-1">([\s\S]*?)<\/script>/);
  expect(scriptMatch).not.toBeNull();
  const listeners = new Map<string, (event: unknown) => Promise<void> | void>();
  const appended: Array<{ textContent: string }> = [];
  const els: Record<string, Record<string, unknown>> = {
    feedback: { textContent: '' },
    'telegram-issue': { disabled: false, addEventListener: () => {} },
    'telegram-copy': { disabled: true, addEventListener: () => {} },
    'telegram-command': { textContent: '' },
    'telegram-instructions': { hidden: true },
    'telegram-expiry': { textContent: '' },
    'telegram-feedback': { textContent: '' },
    'org-code-form': { addEventListener: (ev: string, fn: (e: unknown) => void) => listeners.set(ev, fn) },
    'org-code-input': { value: 'DLAB2027' },
    'org-code-consent': { checked: true },
    'org-code-save': { disabled: false },
    'org-code-feedback': { textContent: '' },
    'org-membership-list': { hidden: true, appendChild: (node: { textContent: string }) => appended.push(node) },
    'org-membership-empty': { hidden: false },
  };
  let fetchedUrl = '';
  runInNewContext(scriptMatch![1]!, {
    window: { addEventListener: () => {}, clearInterval: () => {}, setInterval: () => 0 },
    document: {
      getElementById: (id: string) => els[id] ?? null,
      addEventListener: () => {},
      createElement: () => ({ textContent: '' }),
    },
    fetch: async (url: string) => {
      fetchedUrl = url;
      return new Response(JSON.stringify({
        ok: true,
        outcome: 'joined',
        membership: { displayName: '디자인 랩' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
    navigator: { clipboard: { writeText: async () => {} } },
  });
  await listeners.get('submit')?.({ preventDefault: () => {} });
  expect(fetchedUrl).toBe('/v1/members/org-code');
  expect(els['org-code-feedback']!.textContent).toBe('디자인 랩 소속으로 등록했어요.');
  expect(appended).toEqual([{ textContent: '디자인 랩 · 기업 구성원' }]);
});
