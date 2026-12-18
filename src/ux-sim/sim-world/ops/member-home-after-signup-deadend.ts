import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createFakeMemberOidcWorld, FAKE_MEMBER_OIDC_REDIRECT_URI } from '../../fake-member-oidc-world.js';
import { createRelayWebChatLedger, createWebChatHandoffLedger, membersApiWebChatServingGate } from '../../../nexus/api/http-server.js';
import { routeBareWebChatHostRequest, routeRequest } from '../../../nexus/api/http-server.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MEMBER-HOME-AFTER-SIGNUP-DEADEND',
  title: 'Signup, honest home status and first web chat',
  async run(ctx) {
    const keys = ['ELANOUS_WEBCHAT_HANDOFF_HMAC_KEY', 'ELANOUS_TEST_FAKE_LLM', 'ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM_RESPONSE', 'ELANOUS_SESSION_ROOT'];
    const saved = keys.map(key => process.env[key]);
    Object.assign(process.env, { ELANOUS_WEBCHAT_HANDOFF_HMAC_KEY: 'fake-member-journey-hmac-key-at-least-32-bytes', ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_LLM_MODE: 'fake', ELANOUS_TEST_FAKE_LLM_RESPONSE: 'Hello from the fake model.', ELANOUS_SESSION_ROOT: join(ctx.universeRoot, 'sessions') });
    const host = {};
    const pins = createRelayWebChatLedger(host);
    pins.setPinQueryChannel(async (handle, memberId) => pins.pinOwners.get(handle) === memberId);
    const handoffs = createWebChatHandoffLedger(host);
    const world = createFakeMemberOidcWorld({
      memberDbPath: join(ctx.universeRoot, 'members.sqlite'), now: () => Date.parse('2026-11-14T01:00:00.000Z'), reservedJoosungGoogleEmailSha256: createHash('sha256').update('member-1@example.test').digest('hex'),
      pinPublicHandle: (handle, memberId) => pins.recordPin(handle, memberId, Promise.resolve()),
      webChatServing: input => membersApiWebChatServingGate(host, host)(input),
      webChatHandoff: { issue: ({ handle, memberId }) => {
        const token = handoffs.issue(memberId, handle);
        return token ? `https://${handle}.elanous.app/app/chat/handoff?handoff-token=${encodeURIComponent(token)}` : undefined;
      }, revokeDerivedForMember: memberId => handoffs.revokeDerivedForMember(memberId) },
    });
    const fail = (diff: string) => ({ ok: false as const, reason: 'signup journey mismatch', diff });
    try {
      const api = world.membersApi;
      const homeUrl = 'https://members.example.test/v1/members/home';
      if ((await api.handle(new Request(homeUrl)))?.status !== 401) return fail('anonymous home must be 401');
      world.memberStore.provisionEventCode({ code: 'KAIST-2026', maxUses: 1 });
      const start = await api.handle(new Request('https://members.example.test/v1/members', { method: 'POST', headers: { origin: 'https://app.example.test', 'content-type': 'application/json' }, body: JSON.stringify({ eventCode: 'KAIST-2026', consents: { privacy: 'privacy-v1', terms: 'terms-v1' } }) }));
      if (start?.status !== 201) return fail(`signup ${start?.status}, expected 201`);
      const auth = world.googleWorld.authorize((await start.json() as { authorizationUrl: string }).authorizationUrl);
      const callback = await api.handle(new Request(`${FAKE_MEMBER_OIDC_REDIRECT_URI}?code=${auth.code}&state=${auth.state}`, { headers: { cookie: start.headers.get('set-cookie')!.split(';', 1)[0]! } }));
      const cookie = callback?.headers.getSetCookie().find(value => value.startsWith('__Host-elanous_member_session='))?.split(';', 1)[0];
      if (callback?.status !== 303 || !cookie) return fail('signup callback did not create session');
      const getHome = async () => (await api.handle(new Request(homeUrl, { headers: { cookie } })))!;
      const initial = await (await getHome()).text();
      if (!initial.includes('연결 전 · 먼저 이 계정에 기기를 연결하세요') || !initial.includes('아직 연결된 기기가 없어요') || !initial.includes('href="#connect-guide"') || !initial.includes('id="connect-guide"') || !initial.includes('class="brand" href="https://app.example.test/"') || initial.includes('/app/connect') || initial.includes('연결 상태를 아직 확인하지 못했어요')) return fail('new member home status or destinations incorrect');
      const profile = await api.handle(new Request('https://members.example.test/v1/members', { headers: { cookie } }));
      const memberId = ((await profile!.json()) as { member: { id: string } }).member.id;
      world.memberStore.createMemberKey(memberId, 'sim-terminal');
      await Promise.resolve();
      const linked = await (await getHome()).text();
      if (!linked.includes('이 계정에 기기를 연결했어요') || !linked.includes('sim-terminal') || !linked.includes('member1.elanous.app') || !linked.includes('data-member-webchat-entry href="https://members.example.test/v1/members/webchat-handoff"')) return fail('linked home missing device, My Elanus, or chat');
      const handoff = await api.handle(new Request('https://members.example.test/v1/members/webchat-handoff', { headers: { cookie } }));
      const location = handoff?.headers.get('location') ?? '';
      if (handoff?.status !== 303 || !location.startsWith('https://member1.elanous.app/app/chat/handoff?handoff-token=wch_')) return fail('handoff destination incorrect');
      const bare = await routeBareWebChatHostRequest(new Request(location), { pinnedHandles: pins.handles, pinOwners: pins.pinOwners, webChatHandoff: handoffs });
      const chatCookie = bare?.headers.getSetCookie().find(value => value.startsWith('__Secure-elanous_webchat_session='))?.split(';', 1)[0] ?? '';
      if (bare?.status !== 303 || !chatCookie.startsWith('__Secure-elanous_webchat_session=wcs_')) return fail('chat exchange failed');
      const first = await routeBareWebChatHostRequest(new Request('https://member1.elanous.app/v1/prompt/stream', {
        method: 'POST', headers: { cookie: chatCookie, origin: 'https://member1.elanous.app', 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'a1a1a1a1-1111-4111-8111-111111111111', userText: 'Hello, first message' }),
      }), { pinnedHandles: pins.handles, pinOwners: pins.pinOwners, webChatHandoff: handoffs,
        forwardApi: async request => (await routeRequest(request, { metaApi: { history: new DaemonSessionHistory({ diskDir: join(ctx.universeRoot, 'sessions') }), bearerToken: 'fake-daemon-owner', toolCwd: ctx.universeRoot } } as never, {} as never, null, createDevProxyRuntimeRef())) ?? new Response(null, { status: 404 }) });
      if (first?.status !== 200 || !(await first.text()).includes('Hello from the fake model.')) return fail('first chat message failed');
      ctx.recorder.event('signup-home-first-chat', { signup: 201, anonymousHome: 401, emptyHome: true, linkedDevice: true, brand: 'https://app.example.test/', handoff: 303, exchange: 303, firstMessage: 200 });
      return { ok: true };
    } catch (error) { return fail(String(error)); }
    finally { world.close(); keys.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; }); }
  },
}];
