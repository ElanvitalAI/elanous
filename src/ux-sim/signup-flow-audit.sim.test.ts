import { expect, test } from 'bun:test';
import { memberSignupBody, memberSignupIntentFromSearch } from '../../apps/pwa/src/lib/member-signup-intent';
import { createFakeMemberOidcWorld, FAKE_MEMBER_OIDC_REDIRECT_URI } from './fake-member-oidc-world.js';

const origin = 'https://app.example.test';
const api = 'https://members.example.test/v1/members';

test('signup intent travels from link through OAuth to a member session; bad state fails closed', async () => {
  const world = createFakeMemberOidcWorld({ now: () => Date.parse('2026-11-14T01:00:00.000Z') });
  // 출처: #46891 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  world.memberStore.provisionEventCode({ code: 'KCB1114', maxUses: 10 });
  try {
    const intent = memberSignupIntentFromSearch('?code=kcb-1114');
    const start = await world.membersApi.handle(new Request(api, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(memberSignupBody(intent, 'declined')),
    }), '203.0.113.41');
    expect(start?.status).toBe(201);
    const { authorizationUrl } = await start!.json() as { authorizationUrl: string };
    expect(new URL(authorizationUrl).protocol).toBe('https:');
    const cookie = start!.headers.get('set-cookie')!.split(';', 1)[0]!;
    const authorization = world.googleWorld.authorize(authorizationUrl);
    const invalid = await world.membersApi.handle(new Request(
      `${FAKE_MEMBER_OIDC_REDIRECT_URI}?code=${authorization.code}&state=invalid`, { headers: { cookie } },
    ));
    expect(invalid!.status).not.toBe(303);
    expect(invalid!.headers.getSetCookie().some(value => value.startsWith('__Host-elanous_member_session='))).toBe(false);
    const complete = await world.membersApi.handle(new Request(
      `${FAKE_MEMBER_OIDC_REDIRECT_URI}?code=${authorization.code}&state=${authorization.state}`, { headers: { cookie } },
    ));
    expect(complete?.status).toBe(303);
    const session = complete!.headers.getSetCookie().find(value => value.startsWith('__Host-elanous_member_session='));
    expect(session).toContain('HttpOnly');
    const profile = await world.membersApi.handle(new Request(api, { headers: { cookie: session!.split(';', 1)[0]! } }));
    expect(profile?.status).toBe(200);
    expect((await profile!.json()).member.eventCode).toBe('KCB1114');
    expect(() => memberSignupIntentFromSearch('?code=%3Cscript%3E')).toThrow();
  } finally { world.close(); }
});
