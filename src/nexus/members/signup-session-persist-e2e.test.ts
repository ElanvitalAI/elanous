import { afterEach, describe, expect, test } from 'bun:test';
import { createFakeMemberOidcWorld, FAKE_MEMBER_OIDC_REDIRECT_URI } from '../../ux-sim/fake-member-oidc-world.js';

const WEB_ORIGIN = 'https://app.example.test';
const API_ORIGIN = new URL(FAKE_MEMBER_OIDC_REDIRECT_URI).origin;
const worlds: Array<ReturnType<typeof createFakeMemberOidcWorld>> = [];

afterEach(() => {
  while (worlds.length > 0) worlds.pop()!.close();
});

async function completeOAuthSignup(world: ReturnType<typeof createFakeMemberOidcWorld>) {
  const start = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members`, {
    method: 'POST',
    headers: { origin: WEB_ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ consents: { privacy: 'privacy-v1', terms: 'terms-v1' } }),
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
  const me = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members`, {
    headers: { cookie: sessionCookie, origin: WEB_ORIGIN },
  }));
  expect(me?.status).toBe(200);
  const body = await me!.json() as { member: { id: string; email: string; name: string; handle: string } };
  return { member: body.member, sessionCookie };
}

describe('SIGNUP-SESSION-PERSIST (3 consecutive E2E boundary runs)', () => {
  for (const runIndex of [1, 2, 3]) {
    test(`cycle ${runIndex}: refresh/revisit, cross-account isolation, logout -> 401, and expiry -> 401`, async () => {
      let nowMs = Date.parse('2026-12-01T12:00:00.000Z') + runIndex * 60_000;
      const revokedDerived: string[] = [];
      const world = createFakeMemberOidcWorld({
        now: () => nowMs,
        webChatHandoff: {
          issue: () => 'https://alice.elanous.app/app/chat/handoff?handoff-token=unused',
          revokeDerivedForMember: (memberId) => { revokedDerived.push(memberId); },
        },
      });
      worlds.push(world);

      // 1) Signup auto-claims a handle; confirming it is idempotent across refresh/revisit.
      const alice = await completeOAuthSignup(world);
      const aliceHandle = alice.member.handle;
      expect(aliceHandle).toMatch(/^[a-z][a-z0-9]{2,19}$/);
      const claimRes = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members/handle`, {
        method: 'PUT',
        headers: { cookie: alice.sessionCookie, origin: WEB_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ handle: aliceHandle }),
      }));
      expect(claimRes?.status).toBe(200);
      world.memberStore.createMemberKey(alice.member.id, `alice-device-${runIndex}`, undefined, () => {});

      for (const _visit of ['refresh', 'revisit'] as const) {
        const me = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members`, {
          headers: { cookie: alice.sessionCookie, origin: WEB_ORIGIN },
        }));
        expect(me?.status).toBe(200);
        const meBody = await me!.json() as { member: { id: string; handle: string } };
        expect(meBody.member.id).toBe(alice.member.id);
        expect(meBody.member.handle).toBe(aliceHandle);

        const home = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members/home`, {
          headers: { cookie: alice.sessionCookie },
        }));
        expect(home?.status).toBe(200);
        const homeHtml = await home!.text();
        expect(homeHtml).toContain(`alice-device-${runIndex}`);
      }

      // 2) Cross-account isolation: Bob's cookie never reads Alice's home/handle/devices or claims Alice's handle.
      const bob = await completeOAuthSignup(world);
      expect(bob.member.id).not.toBe(alice.member.id);
      const bobMe = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members`, {
        headers: { cookie: bob.sessionCookie, origin: WEB_ORIGIN },
      }));
      expect(bobMe?.status).toBe(200);
      const bobMeText = await bobMe!.text();
      expect(bobMeText).toContain(bob.member.id);
      expect(bobMeText).not.toContain(alice.member.id);
      expect(bobMeText).not.toContain(aliceHandle);

      const bobHome = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members/home`, {
        headers: { cookie: bob.sessionCookie },
      }));
      expect(bobHome?.status).toBe(200);
      const bobHomeHtml = await bobHome!.text();
      expect(bobHomeHtml).not.toContain(aliceHandle);
      expect(bobHomeHtml).not.toContain(`alice-device-${runIndex}`);

      const stealHandle = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members/handle`, {
        method: 'PUT',
        headers: { cookie: bob.sessionCookie, origin: WEB_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ handle: aliceHandle }),
      }));
      expect(stealHandle?.status).toBe(409);

      // 3) Untrusted origin logout is refused (403) and does not revoke Alice's active session.
      const evilLogout = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members/logout`, {
        method: 'POST',
        headers: { cookie: alice.sessionCookie, origin: 'https://evil.example.test' },
      }));
      expect(evilLogout?.status).toBe(403);
      const stillAlive = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members`, {
        headers: { cookie: alice.sessionCookie, origin: WEB_ORIGIN },
      }));
      expect(stillAlive?.status).toBe(200);

      // 4) Authorized logout revokes Alice's session + derived webchat sessions, clears cookie, and returns 401 on replay.
      const logoutOrigin = runIndex % 2 === 0 ? API_ORIGIN : WEB_ORIGIN;
      const logoutRes = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members/logout`, {
        method: 'POST',
        headers: { cookie: alice.sessionCookie, origin: logoutOrigin },
      }));
      expect(logoutRes?.status).toBe(200);
      expect(await logoutRes!.json()).toEqual({ loggedOut: true });
      expect(logoutRes!.headers.get('set-cookie')).toContain('Max-Age=0');
      expect(revokedDerived).toEqual([alice.member.id]);

      const replayMe = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members`, {
        headers: { cookie: alice.sessionCookie, origin: WEB_ORIGIN },
      }));
      expect(replayMe?.status).toBe(401);
      const replayHome = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members/home`, {
        headers: { cookie: alice.sessionCookie },
      }));
      expect(replayHome?.status).toBe(401);
      const replayLogout = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members/logout`, {
        method: 'POST',
        headers: { cookie: alice.sessionCookie, origin: WEB_ORIGIN },
      }));
      expect(replayLogout?.status).toBe(401);

      // Bob's session stays unaffected by Alice's logout.
      const bobStillAlive = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members`, {
        headers: { cookie: bob.sessionCookie, origin: WEB_ORIGIN },
      }));
      expect(bobStillAlive?.status).toBe(200);

      // 5) Session expiry: advancing clock past 30-day TTL forces 401 on /v1/members, /v1/members/home, and /v1/members/logout.
      const thirtyOneDaysMs = 31 * 24 * 60 * 60 * 1_000;
      nowMs += thirtyOneDaysMs;
      const expiredMe = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members`, {
        headers: { cookie: bob.sessionCookie, origin: WEB_ORIGIN },
      }));
      expect(expiredMe?.status).toBe(401);
      const expiredHome = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members/home`, {
        headers: { cookie: bob.sessionCookie },
      }));
      expect(expiredHome?.status).toBe(401);
      const expiredLogout = await world.membersApi.handle(new Request(`${API_ORIGIN}/v1/members/logout`, {
        method: 'POST',
        headers: { cookie: bob.sessionCookie, origin: WEB_ORIGIN },
      }));
      expect(expiredLogout?.status).toBe(401);
    });
  }
});
