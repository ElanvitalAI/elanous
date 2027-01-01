// ROOMS-LEDGER-P0 — the Nexus daemon's Rooms: one ledger under <nexus>/rooms, the mention router with this host's runtimes,
// and the two identities the daemon already knows:
//   · the daemon owner (bearer / op-proxy — the CLI and the desktop shell) → `human:owner` · space `personal:owner`;
//     the owner is also the operator who may answer `as` an invited seat/hand/elan (the mail runtime's way back);
//   · a signed-in member (members server: the member session cookie) → `human:<memberId>` · `personal:<memberId>` ⊕ one
//     `org:<orgId>` per active enterprise membership (org ledger · left/suspended memberships are not spaces).
// Built lazily on the first `/v1/rooms` request — a daemon that never opens a room pays nothing.
import { keptShelf } from '../boot/attachment-keep.js';
import { sessionRoot } from '../session/index.js';
import type { Later } from '../members/later.js';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { triggerEventLedgerPath } from '../loops/trigger-events.js';
import { subscribeRoomTriggerEvents } from '../nexus/api/trigger-event-bridge.js';
import { createRoomPush } from './room-push.js';
import { roomNotices } from '../notices/room-notices.js';
import { debug } from '../debug/log.js';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { openMsgStore } from '../msg/msg-store.js';
import { nexusRootDir } from '../nexus/paths.js';
import { createRoomLedger, type RoomSpace } from './room-ledger.js';
import { cliRoomResponder, createRoomRouter, mailRoomResponder } from './room-mention-route.js';
import { liveRoomSynthesis } from './room-one-answer.js';
import { livePersonaRoomResponder } from './room-persona-responder.js';
import { withToolAsks } from './room-asks.js';
import { roomsDecisions } from './room-decisions.js';
import { readRoomTelegramBindings, startRoomTelegramBridge } from './room-telegram-runtime.js';
import { readRoomsPolicy } from './room-policy.js';
import { roomAutomations, roomOfConversation } from './room-schedule.js';
import { createRoomsApi, type RoomsApi, type RoomsCaller } from './rooms-api.js';

const MEMBER_COOKIE = '__Host-elanous_member_session';

export interface NexusRoomsDeps {
  /** The daemon's own credential check (owner bearer · temp token · op-proxy). */
  readonly isOwner: (request: Request) => boolean;
  /** Members server only: the member behind a session cookie (absent off the members server). */
  readonly memberForSession?: (token: string) => Later<{ readonly id: string; readonly name: string } | null>;
  readonly memberActive?: (memberId: string) => Later<boolean>;
  readonly orgsForMember?: (memberId: string) => Later<readonly { readonly id: string; readonly displayName: string; readonly status: string }[]>;
  /** Pointer mail for the mail runtime (seat · hand · elan). */
  readonly postMail?: (envelope: { readonly from: string; readonly to: string; readonly body: string; readonly kind: string; readonly refs: readonly string[] }) => void;
  readonly dir?: string;
  readonly triggerEventLedger?: string;
  /** DESKTOP-HITL-CARD — the decisions ledger a card's decisionRef points into (default: this host's ledger). */
  readonly decisions?: Pick<DecisionLedger, 'list' | 'decide'>;
}

function sessionCookie(request: Request): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0 && part.slice(0, idx).trim() === MEMBER_COOKIE) return part.slice(idx + 1).trim() || null;
  }
  return null;
}

export interface NexusRoomsApi extends RoomsApi {
  /** The clock's door: is the room of this conversation still there with its bot, and run one due Automation in it. */
  readonly hasConversation: (conversation: string) => boolean;
  readonly runScheduled: (input: { readonly sessionId: string; readonly text: string; readonly signal?: AbortSignal }) => Promise<{ readonly sessionId: string; readonly stopReason: string }>;
  readonly startTelegram: (token: string) => Later<() => void>;
}

export function createNexusRoomsApi(deps: NexusRoomsDeps): NexusRoomsApi {
  const policy = readRoomsPolicy();
  const dir = deps.dir ?? join(nexusRootDir(), 'rooms');
  const ledger = createRoomLedger({ dir, policy, shelf: keptShelf(sessionRoot()) });
  subscribeRoomTriggerEvents(ledger, deps.triggerEventLedger ?? triggerEventLedgerPath(deps.dir ?? effectiveInstanceRoot()));
  const mail = deps.postMail ?? ((e: Parameters<NonNullable<NexusRoomsDeps['postMail']>>[0]) => {
    const store = openMsgStore();
    try { store.post({ from: e.from, to: e.to, body: e.body, kind: e.kind, refs: [...e.refs] }); } finally { store.close(); }
  });
  const router = createRoomRouter({
    ledger, policy,
    cliResponder: (spec) => cliRoomResponder(spec),
    personaResponder: livePersonaRoomResponder,
    synthesize: liveRoomSynthesis,
    mailResponder: mailRoomResponder((e) => mail({ from: 'ROOMS', to: e.to, body: e.body, kind: 'coord', refs: e.refs })),
  });
  const authenticate = async (request: Request): Promise<RoomsCaller | null> => {
    const token = sessionCookie(request);
    if (token && deps.memberForSession) {
      const member = await deps.memberForSession(token);
      if (member) {
        const orgs = (await deps.orgsForMember?.(member.id) ?? []).filter((o) => o.status !== 'suspended');
        const spaces: RoomSpace[] = [`personal:${member.id}`, ...orgs.map((o) => `org:${o.id}` as RoomSpace)];
        const spaceNames: Record<string, string> = { [`personal:${member.id}`]: 'Personal' };
        for (const o of orgs) spaceNames[`org:${o.id}`] = o.displayName;
        return { principal: { kind: 'human', address: `human:${member.id}`, name: member.name, spaces }, operator: false, spaceNames };
      }
    }
    if (deps.isOwner(request)) {
      return { principal: { kind: 'human', address: 'human:owner', name: 'Owner', spaces: ['personal:owner'] }, operator: true, spaceNames: { 'personal:owner': 'Personal' } };
    }
    debug.log('rooms.auth', 'denied', { path: new URL(request.url).pathname });
    return null;
  };
  const principalFor = async (address: string): Promise<RoomsCaller['principal'] | null> => {
    if (address === 'human:owner') return { kind: 'human', address, spaces: ['personal:owner'] };
    if (!address.startsWith('human:')) return null;
    const id = address.slice('human:'.length);
    if (!await deps.memberActive?.(id)) return null;
    const spaces: RoomSpace[] = [`personal:${id}`, ...(await deps.orgsForMember?.(id) ?? []).filter((o) => o.status !== 'suspended').map((o) => `org:${o.id}` as RoomSpace)];
    return { kind: 'human', address: `human:${id}`, spaces };
  };
  const push = createRoomPush({ dir, ledger, principalForOwner: principalFor, mine: 'human:owner' });
  roomNotices(ledger, 'human:owner');
  const decisionLedger = deps.decisions ?? new DecisionLedger();
  const decisions = withToolAsks(roomsDecisions(decisionLedger), true);
  const api = createRoomsApi({ ledger, router, policy, authenticate, push, decisions, automations: roomAutomations });
  const placeOf = (conversation: string) => {
    const at = roomOfConversation(conversation);
    return at && ledger.roomState(at.room)?.agents.has(at.agent) ? at : undefined;
  };
  return {
    ...api,
    hasConversation: (conversation) => !!placeOf(conversation),
    runScheduled: async ({ sessionId, text, signal }) => {
      const at = placeOf(sessionId);
      if (!at) throw new Error('the bot is not in this room');
      return { sessionId, stopReason: await router.scheduled(at.room, at.agent, text, signal) };
    },
    startTelegram: async (token) =>
      await startRoomTelegramBridge(token, { bindings: readRoomTelegramBindings(join(dir, 'telegram.yaml')), ledger, principalFor, decisions: withToolAsks(roomsDecisions(decisionLedger, 'telegram'), false) }),
  };
}
