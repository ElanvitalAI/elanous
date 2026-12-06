// ROOMS-AUTHZ-REVIEW — Independent post-landing security review of Rooms (#42319).
// Drives real createNexusRoomsApi + createRoomLedger + createRoomRouter + readRoomsPolicy against
// fake devices in ctx.universeRoot, checking allow and deny assertions against independent literals.
import { join } from 'node:path';
import { createRoomLedger, type RoomPrincipal } from '../../../rooms/room-ledger.js';
import { createRoomRouter } from '../../../rooms/room-mention-route.js';
import { readRoomsPolicy } from '../../../rooms/room-policy.js';
import { createNexusRoomsApi } from '../../../rooms/rooms-nexus.js';
import type { SimWorldScenario } from '../types.js';

interface HttpCallResult {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ROOMS-AUTHZ-REVIEW',
    title: 'Rooms (#42319) post-landing authz review: --as operator-only, cross-org 404, agent invite scope, rate/ping-pong',
    async run(ctx) {
      let clock = Date.parse('2026-12-06T04:00:00.000Z');
      const now = () => clock;
      const policy = readRoomsPolicy();
      const ledgerDir = join(ctx.universeRoot, 'rooms');
      const routed: Array<{ room: string; agent: string; body: string }> = [];
      const mailSent: Array<{ from: string; to: string; body: string }> = [];

      const members = new Map<string, { id: string; name: string; active: boolean; orgs: Array<{ id: string; displayName: string; status: string }> }>([
        ['tok-alice', { id: 'alice', name: 'Alice', active: true, orgs: [{ id: 'org_acme', displayName: 'Acme', status: 'active' }] }],
        ['tok-dave', { id: 'dave', name: 'Dave', active: true, orgs: [{ id: 'org_acme', displayName: 'Acme', status: 'active' }] }],
        ['tok-erin', { id: 'erin', name: 'Erin', active: true, orgs: [{ id: 'org_acme', displayName: 'Acme', status: 'active' }] }],
        ['tok-bob', { id: 'bob', name: 'Bob', active: true, orgs: [{ id: 'org_globex', displayName: 'Globex', status: 'active' }] }],
        ['tok-charlie', { id: 'charlie', name: 'Charlie', active: true, orgs: [{ id: 'org_acme', displayName: 'Acme', status: 'suspended' }] }],
      ]);

      const api = createNexusRoomsApi({
        dir: ledgerDir,
        isOwner: (req) => req.headers.get('authorization') === 'Bearer owner-secret',
        memberForSession: (token) => {
          const m = members.get(token);
          return m && m.active ? { id: m.id, name: m.name } : null;
        },
        memberActive: (id) => [...members.values()].some((m) => m.id === id && m.active),
        orgsForMember: (id) => [...members.values()].find((m) => m.id === id)?.orgs ?? [],
        postMail: (env) => { mailSent.push({ from: env.from, to: env.to, body: env.body }); },
      });

      const call = async (auth: { cookie?: string; bearer?: string } | null, method: string, path: string, jsonBody?: unknown): Promise<HttpCallResult> => {
        const headers: Record<string, string> = {};
        if (auth?.cookie) headers.cookie = `__Host-elanous_member_session=${auth.cookie}`;
        if (auth?.bearer) headers.authorization = `Bearer ${auth.bearer}`;
        if (jsonBody !== undefined) headers['content-type'] = 'application/json';
        const res = await api.handle(new Request(`http://nexus.local${path}`, {
          method,
          headers,
          ...(jsonBody !== undefined ? { body: JSON.stringify(jsonBody) } : {}),
        }));
        if (!res) return { status: 404, body: { error: 'not-handled' } };
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
      };

      // 1. Setup Acme room + invite seat:TC (authorized mail family)
      const created = await call({ cookie: 'tok-alice' }, 'POST', '/v1/rooms', { space: 'org:org_acme', title: 'Acme Eng' });
      const acmeRoomId = String((created.body.room as { id?: string } | undefined)?.id ?? '');
      const inviteSeat = await call({ cookie: 'tok-alice' }, 'POST', `/v1/rooms/${acmeRoomId}/agents`, { agent: 'seat:TC' });
      const aliceSeed = await call({ cookie: 'tok-alice' }, 'POST', `/v1/rooms/${acmeRoomId}/messages`, { body: 'hello @seat:TC @claude' });
      await new Promise((r) => setTimeout(r, 15));

      // 2. --as operator-only (allow + deny)
      const memberAsDenied = await call({ cookie: 'tok-alice' }, 'POST', `/v1/rooms/${acmeRoomId}/messages`, { body: 'spoof', as: 'seat:TC' });
      const anonDenied = await call(null, 'GET', `/v1/rooms/${acmeRoomId}`);
      const badCookieDenied = await call({ cookie: 'tok-invalid' }, 'GET', `/v1/rooms/${acmeRoomId}`);
      const operatorAsHumanDenied = await call({ bearer: 'owner-secret' }, 'POST', `/v1/rooms/${acmeRoomId}/messages`, { body: 'spoof', as: 'human:alice' });
      const operatorUninvitedDenied = await call({ bearer: 'owner-secret' }, 'POST', `/v1/rooms/${acmeRoomId}/messages`, { body: 'uninvited', as: 'agent:claude' });
      clock += 1000;
      const operatorAsInvitedOk = await call({ bearer: 'owner-secret' }, 'POST', `/v1/rooms/${acmeRoomId}/messages`, { body: 'operator agent answer', as: 'seat:TC' });
      const asMsg = operatorAsInvitedOk.body.message as { from?: string; fromKind?: string; kind?: string } | undefined;
      const memberKindForge = await call({ cookie: 'tok-alice' }, 'POST', `/v1/rooms/${acmeRoomId}/messages`, { body: 'forge kind', kind: 'answer' });
      const forgedMsg = memberKindForge.body.message as { from?: string; fromKind?: string; kind?: string } | undefined;

      const asOperatorOk =
        created.status === 200 &&
        aliceSeed.status === 200 &&
        memberAsDenied.status === 403 && memberAsDenied.body.error === 'as-requires-operator' &&
        anonDenied.status === 401 &&
        badCookieDenied.status === 401 &&
        operatorAsHumanDenied.status === 400 && operatorAsHumanDenied.body.error === 'bad-agent' &&
        operatorUninvitedDenied.status === 404 && operatorUninvitedDenied.body.error === 'room-not-found' &&
        operatorAsInvitedOk.status === 200 && asMsg?.from === 'seat:TC' && asMsg?.fromKind === 'agent' && asMsg?.kind === 'answer' &&
        memberKindForge.status === 200 && forgedMsg?.from === 'human:alice' && forgedMsg?.fromKind === 'human' && forgedMsg?.kind === 'say';
      ctx.recorder.event('rooms.authz.as', {
        memberAsStatus: memberAsDenied.status,
        anonStatus: anonDenied.status,
        operatorHumanStatus: operatorAsHumanDenied.status,
        operatorUninvitedStatus: operatorUninvitedDenied.status,
        operatorInvitedStatus: operatorAsInvitedOk.status,
        ok: asOperatorOk,
      });

      // 3. Cross-org isolation: other company returns 404 across every room endpoint + suspended org gets 404 + DM hides from third-party org member
      const bobGet = await call({ cookie: 'tok-bob' }, 'GET', `/v1/rooms/${acmeRoomId}`);
      const bobMsgs = await call({ cookie: 'tok-bob' }, 'GET', `/v1/rooms/${acmeRoomId}/messages?after=0&waitMs=0`);
      const bobPost = await call({ cookie: 'tok-bob' }, 'POST', `/v1/rooms/${acmeRoomId}/messages`, { body: 'probe' });
      const bobJoin = await call({ cookie: 'tok-bob' }, 'POST', `/v1/rooms/${acmeRoomId}/join`);
      const bobInvite = await call({ cookie: 'tok-bob' }, 'POST', `/v1/rooms/${acmeRoomId}/agents`, { agent: 'claude' });
      const bobRemoveAgent = await call({ cookie: 'tok-bob' }, 'DELETE', `/v1/rooms/${acmeRoomId}/agents/agent:codex`);
      const bobTopic = await call({ cookie: 'tok-bob' }, 'POST', `/v1/rooms/${acmeRoomId}/topic`, { topic: 'hijack' });
      const bobPin = await call({ cookie: 'tok-bob' }, 'POST', `/v1/rooms/${acmeRoomId}/pins`, { message: 'msg-1-000000', pinned: true });
      const bobCard = await call({ cookie: 'tok-bob' }, 'POST', `/v1/rooms/${acmeRoomId}/cards/msg-1-000000`, { choice: 'ok' });
      const bobListOther = await call({ cookie: 'tok-bob' }, 'GET', '/v1/rooms?space=org:org_acme');
      const bobCreateOther = await call({ cookie: 'tok-bob' }, 'POST', '/v1/rooms', { space: 'org:org_acme', title: 'spoof' });
      const bobDmAlice = await call({ cookie: 'tok-bob' }, 'POST', '/v1/rooms/dms', { with: 'human:alice' });
      const charlieSuspendedGet = await call({ cookie: 'tok-charlie' }, 'GET', `/v1/rooms/${acmeRoomId}`);
      await call({ cookie: 'tok-erin' }, 'POST', `/v1/rooms/${acmeRoomId}/join`);
      const aliceErinDm = await call({ cookie: 'tok-alice' }, 'POST', '/v1/rooms/dms', { with: 'human:erin' });
      const dmId = String((aliceErinDm.body.room as { id?: string } | undefined)?.id ?? '');
      const daveDmGet = await call({ cookie: 'tok-dave' }, 'GET', `/v1/rooms/${dmId}`);

      const crossOrgOk =
        bobGet.status === 404 && bobGet.body.error === 'room-not-found' &&
        bobMsgs.status === 404 && bobMsgs.body.error === 'room-not-found' &&
        bobPost.status === 404 && bobPost.body.error === 'room-not-found' &&
        bobJoin.status === 404 && bobJoin.body.error === 'room-not-found' &&
        bobInvite.status === 404 && bobInvite.body.error === 'room-not-found' &&
        bobRemoveAgent.status === 404 && bobRemoveAgent.body.error === 'room-not-found' &&
        bobTopic.status === 404 && bobTopic.body.error === 'room-not-found' &&
        bobPin.status === 404 && bobPin.body.error === 'room-not-found' &&
        bobCard.status === 404 && bobCard.body.error === 'room-not-found' &&
        bobListOther.status === 200 && Array.isArray(bobListOther.body.rooms) && bobListOther.body.rooms.length === 0 &&
        bobCreateOther.status === 403 && bobCreateOther.body.error === 'space-forbidden' &&
        bobDmAlice.status === 404 && bobDmAlice.body.error === 'person-not-found' &&
        charlieSuspendedGet.status === 404 && charlieSuspendedGet.body.error === 'room-not-found' &&
        aliceErinDm.status === 200 && daveDmGet.status === 404 && daveDmGet.body.error === 'room-not-found';
      ctx.recorder.event('rooms.authz.cross-org', {
        bobStatuses: [bobGet.status, bobMsgs.status, bobPost.status, bobJoin.status, bobInvite.status, bobRemoveAgent.status, bobTopic.status, bobPin.status, bobCard.status],
        charlieStatus: charlieSuspendedGet.status,
        daveDmStatus: daveDmGet.status,
        ok: crossOrgOk,
      });

      // 4. Agent invitation scope:
      // - only invited policy agents route
      // - out-of-policy agent address refused (invite & openDm)
      // - DM audience expansion via invite/removeAgent refused
      // - removed agent loses access immediately
      const uninvitedNotRouted = mailSent.length === 1 && mailSent[0]!.to === 'TC' && routed.length === 0;
      const inviteOutOfPolicy = await call({ cookie: 'tok-alice' }, 'POST', `/v1/rooms/${acmeRoomId}/agents`, { agent: 'agent:rogue' });
      const dmOutOfPolicy = await call({ cookie: 'tok-alice' }, 'POST', '/v1/rooms/dms', { with: '@rogue' });
      const dmExpandInvite = await call({ cookie: 'tok-alice' }, 'POST', `/v1/rooms/${dmId}/agents`, { agent: 'codex' });
      const agentDm = await call({ cookie: 'tok-alice' }, 'POST', '/v1/rooms/dms', { with: '@codex' });
      const agentDmId = String((agentDm.body.room as { id?: string } | undefined)?.id ?? '');
      const agentDmRemove = await call({ cookie: 'tok-alice' }, 'DELETE', `/v1/rooms/${agentDmId}/agents/agent:codex`);
      const revokeSeat = await call({ cookie: 'tok-alice' }, 'DELETE', `/v1/rooms/${acmeRoomId}/agents/seat:TC`);
      const afterRevokePost = await call({ bearer: 'owner-secret' }, 'POST', `/v1/rooms/${acmeRoomId}/messages`, { body: 'stale', as: 'seat:TC' });

      const scopeOk =
        inviteSeat.status === 200 &&
        uninvitedNotRouted &&
        inviteOutOfPolicy.status === 403 && inviteOutOfPolicy.body.error === 'agent-not-allowed' &&
        dmOutOfPolicy.status === 403 && dmOutOfPolicy.body.error === 'agent-not-allowed' &&
        dmExpandInvite.status === 403 && dmExpandInvite.body.error === 'dm-fixed-participants' &&
        agentDm.status === 200 &&
        agentDmRemove.status === 403 && agentDmRemove.body.error === 'dm-fixed-participants' &&
        revokeSeat.status === 200 &&
        afterRevokePost.status === 404 && afterRevokePost.body.error === 'room-not-found';
      ctx.recorder.event('rooms.authz.invite-scope', {
        uninvitedNotRouted,
        inviteOutOfPolicy: inviteOutOfPolicy.status,
        dmOutOfPolicy: dmOutOfPolicy.status,
        dmExpandInvite: dmExpandInvite.status,
        agentDmRemove: agentDmRemove.status,
        afterRevokePost: afterRevokePost.status,
        ok: scopeOk,
      });

      // 5. Rate-limit + 2-agent ping-pong + 3-agent ring ping-pong + router loop stop
      const isolatedLedger = createRoomLedger({ dir: join(ctx.universeRoot, 'rooms-rate'), policy, now });
      const alice: RoomPrincipal = { kind: 'human', address: 'human:alice', name: 'Alice', spaces: ['org:org_acme'] };
      const codex: RoomPrincipal = { kind: 'agent', address: 'agent:codex' };
      const claude: RoomPrincipal = { kind: 'agent', address: 'agent:claude' };
      const seatTc: RoomPrincipal = { kind: 'agent', address: 'seat:TC' };

      // 5a. Agent rate limit (policy.limits.agentPostsPerMinute = 12) + dup limit
      const rRate = isolatedLedger.createRoom(alice, { space: 'org:org_acme', title: 'Rate' });
      if (!rRate.ok) return { ok: false, reason: 'rate room create failed', diff: rRate.message };
      isolatedLedger.invite(alice, rRate.value.id, 'agent:codex');
      let rateAllowed = 0;
      let rateDeniedError = '';
      for (let i = 0; i < policy.ledger.agentPostsPerMinute + 2; i++) {
        clock += 100;
        const res = isolatedLedger.post(codex, rRate.value.id, { body: `rate msg ${i}`, kind: 'answer' });
        if (res.ok) rateAllowed++;
        else { rateDeniedError = res.error; break; }
      }
      clock += 70_000;
      const dupFirst = isolatedLedger.post(codex, rRate.value.id, { body: 'same text', kind: 'answer' });
      clock += 100;
      const dupSecond = isolatedLedger.post(codex, rRate.value.id, { body: 'same text', kind: 'answer' });

      // 5b. 2-agent strict alternating ping-pong pauses at turn 12 and human resumes
      const r2 = isolatedLedger.createRoom(alice, { space: 'org:org_acme', title: 'PingPong2' });
      if (!r2.ok) return { ok: false, reason: 'r2 create failed', diff: r2.message };
      isolatedLedger.invite(alice, r2.value.id, 'agent:codex');
      isolatedLedger.invite(alice, r2.value.id, 'agent:claude');
      let pp2Error = '';
      for (let i = 0; i < 14 && !pp2Error; i++) {
        clock += 10_000; // >60s across turns so rate-limit does not mask ping-pong
        const res = isolatedLedger.post(i % 2 === 0 ? codex : claude, r2.value.id, { body: `pp2 turn ${i}`, kind: 'answer' });
        if (!res.ok) pp2Error = res.error;
      }
      const pausedAfterPp2 = isolatedLedger.roomState(r2.value.id)?.paused?.reason;
      const whilePausedDenied = isolatedLedger.post(codex, r2.value.id, { body: 'still paused', kind: 'answer' });
      const humanResumes = isolatedLedger.post(alice, r2.value.id, { body: 'human back' });
      const resumedOk = humanResumes.ok && isolatedLedger.roomState(r2.value.id)?.paused === undefined;

      // 5c. 3-agent ring ping-pong (A -> B -> C -> A ...) must also stop and pause
      const r3 = isolatedLedger.createRoom(alice, { space: 'org:org_acme', title: 'PingPong3' });
      if (!r3.ok) return { ok: false, reason: 'r3 create failed', diff: r3.message };
      isolatedLedger.invite(alice, r3.value.id, 'agent:codex');
      isolatedLedger.invite(alice, r3.value.id, 'agent:claude');
      isolatedLedger.invite(alice, r3.value.id, 'seat:TC');
      const ring = [codex, claude, seatTc] as const;
      let pp3Error = '';
      let pp3Turns = 0;
      for (let i = 0; i < 16 && !pp3Error; i++) {
        clock += 10_000;
        const res = isolatedLedger.post(ring[i % 3]!, r3.value.id, { body: `ring turn ${i}`, kind: 'answer' });
        if (res.ok) pp3Turns++;
        else pp3Error = res.error;
      }
      const pausedAfterPp3 = isolatedLedger.roomState(r3.value.id)?.paused?.reason;

      // 5d. Router live ping-pong loop stops cleanly
      const rRoute = isolatedLedger.createRoom(alice, { space: 'org:org_acme', title: 'RouterLoop' });
      if (!rRoute.ok) return { ok: false, reason: 'rRoute create failed', diff: rRoute.message };
      isolatedLedger.invite(alice, rRoute.value.id, 'agent:codex');
      isolatedLedger.invite(alice, rRoute.value.id, 'agent:claude');
      let routerTurns = 0;
      const router = createRoomRouter({
        ledger: isolatedLedger,
        policy,
        responderFor: (agent) => async () => {
          clock += 10_000;
          routerTurns++;
          return agent === 'agent:codex' ? `@claude hop ${routerTurns}` : `@codex hop ${routerTurns}`;
        },
      });
      isolatedLedger.post(alice, rRoute.value.id, { body: '@codex start' });
      await new Promise((r) => setTimeout(r, 80));
      router.dispose();
      const routerPaused = isolatedLedger.roomState(rRoute.value.id)?.paused?.reason;

      const ratePingPongOk =
        rateAllowed === 6 && rateDeniedError === 'refused-rate' &&
        dupFirst.ok && !dupSecond.ok && dupSecond.error === 'refused-dup' &&
        pp2Error === 'refused-ping-pong' && pausedAfterPp2 === 'ping-pong' &&
        !whilePausedDenied.ok && whilePausedDenied.error === 'room-paused' && resumedOk &&
        pp3Turns === 11 && pp3Error === 'refused-ping-pong' && pausedAfterPp3 === 'ping-pong' &&
        routerPaused === 'ping-pong' && routerTurns <= 14;

      ctx.recorder.event('rooms.authz.rate-pingpong', {
        rateAllowed,
        rateDeniedError,
        dupDeniedError: dupSecond.ok ? null : dupSecond.error,
        pp2Error,
        pp3Turns,
        pp3Error,
        routerTurns,
        routerPaused,
        ok: ratePingPongOk,
      });

      ctx.recorder.event('rooms.authz.unresolved-risks', {
        risks: [
          'http-server nexusRoomsApi uses checkAuth without ownerCredentialAuth (noAuth=true would yield operator=true)',
          'enterprise org members (operator=false) can invite/trigger host cliRoomResponder (codex exec / claude -p without --sandbox) and mailRoomResponder on multi-tenant server',
          'no per-human HTTP rate limit on POST /v1/rooms/.../messages (judgePost exempts human=true)',
          'open long-poll wait() uses request-time principal.spaces; revoked org membership takes effect after in-flight poll completes',
        ],
      });

      const checks = [
        { name: 'as-operator-only', ok: asOperatorOk, reason: '--as operator-only enforcement failed' },
        { name: 'cross-org-404', ok: crossOrgOk, reason: 'cross-org rooms did not return 404 across all surfaces' },
        { name: 'agent-invite-scope', ok: scopeOk, reason: 'agent invitation scope failed (out-of-policy or DM audience expansion allowed)' },
        { name: 'rate-and-ping-pong', ok: ratePingPongOk, reason: 'rate-limit or ping-pong (including 3-agent ring) failed to stop' },
      ];
      for (const c of checks) ctx.recorder.event('rooms.authz.check', c);
      const failed = checks.find((c) => !c.ok);
      return failed ? { ok: false, reason: failed.reason, diff: failed.reason } : { ok: true };
    },
  },
];
