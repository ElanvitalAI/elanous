// ROOMS-LEDGER-P0 (내부 문서 `ELANOUS-ROOMS` §4-1·§4-2 · 대표 12-03 23:02) — Elanous Rooms: one append-only event file
// (<dir>/rooms.events.jsonl) and the projection rebuilt from it (rooms · members · invited agents · messages · read cursors).
// No new database: the same jsonl + torn-tail repair + memory window as the els channel log, and the same refusal rules —
// rate · dup · ping-pong are judged by the els channel judge (`judgePost`), so an agent pair can never loop a room.
//
// Who sees what (pure judges below, the API and the CLI call nothing else):
//   · a room belongs to ONE space — `org:<orgId>` (an enterprise space) or `personal:<memberId>` (a single-user space);
//   · a person sees a room only when the room's space is one of the spaces the server resolved for them (same org only);
//   · an agent sees a room only while it is invited to that room — never by space.
// The sender of every line is the authenticated principal the server passes in — never a request field.
import type { DrawingChange } from '../design/drawing-change.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, truncateSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { keepAttachments, releaseAttachments } from '../boot/attachment-keep.js';
import { cleanSharedList, saidWith, type SharedThing } from '../share/shared-thing.js';
import { DEFAULT_POLICY, judgePost, PING_PONG_WINDOW, type ChannelMessage, type ChannelMeta } from '../els/channel-log.js';
import type { ScheduleProposal } from '../domains/chat-schedule-types.js';
import type { RoomsPolicy } from './room-policy.js';
import { serverLine } from './room-talk.js';

export const ROOMS_EVENT_FILE = 'rooms.events.jsonl';

export type RoomSpace = `org:${string}` | `personal:${string}`;
export type RoomMemberAddress = `human:${string}`;
/** agent:<name> (a subscription CLI) · elan:<name> · seat:<ID> · hand:<ID>. */
export type RoomAgentAddress = string;

export type RoomPrincipal =
  | { readonly kind: 'human'; readonly address: RoomMemberAddress; readonly name?: string; readonly spaces: readonly RoomSpace[] }
  | { readonly kind: 'agent'; readonly address: RoomAgentAddress };

export type RoomMessageKind = 'say' | 'answer' | 'system';

export interface RoomMessage {
  readonly id: string;
  readonly seq: number;
  readonly at: number;
  readonly room: string;
  readonly kind: RoomMessageKind;
  readonly from: string;
  readonly fromKind: 'human' | 'agent' | 'server';
  readonly fromName?: string;
  readonly body: string;
  /** Structured addressees (the composer's @-autocomplete fills it; the CLI resolves `@name` against invited agents). */
  readonly to?: readonly string[];
  readonly replyTo?: string;
  /** IDs of the bot answers combined in this server-authored answer. */
  readonly joins?: readonly string[];
  /** Root message id of the thread (Slack-like). Absent = the room's main line. */
  readonly thread?: string;
  /** ROOMS-SENTENCE-BECOMES-AUTOMATION: the Automation a bot prepared. Set, changed and stopped on its card, never by this line. */
  readonly schedule?: ScheduleProposal;
  readonly scheduleRefused?: string;
  /** ROOMS-CARD-APPROVAL: a decision card — a closed choice an agent asks the room's people to make. */
  readonly card?: RoomCard;
  /** ROOMS-SLACK-LIKE: @here / @channel — every person in the room is addressed. */
  readonly broadcast?: 'here' | 'channel';
  /** ROOMS-BOT-TOOLS: drawings this answer changed. Written by the router alone; it says where to look, the drawing itself stays in Design. */
  readonly drawings?: readonly DrawingChange[];
  /** SHARE-INTO-CHAT-AND-ROOM: what the person shared. It stands beside `body`, so an @name inside it calls nobody. */
  readonly shared?: readonly SharedThing[];
}

/** A message as people see it now: edits, deletion and reactions laid over the posted line. */
export interface RoomMessageViewModel extends RoomMessage {
  readonly editedAt?: number;
  readonly deleted?: true;
  /** emoji → addresses that reacted (in order). */
  readonly reactions?: Readonly<Record<string, readonly string[]>>;
}

export interface RoomCard {
  readonly kind: 'approval';
  readonly options: readonly { readonly key: string; readonly label: string }[];
  /** The decision this card stands for in the decisions ledger (pointer only). */
  readonly decisionRef?: string;
}
/** DESKTOP-HITL-CARD — runs after the answer is valid and before it is written (the decisions ledger decides first):
 *  a refusal stops the answer (nothing is written); null lets it through. */
export type RoomCardGate = (card: RoomCard, option: { readonly key: string; readonly label: string }, by: { readonly address: RoomMemberAddress; readonly name?: string }) =>
  { readonly status: 400 | 403 | 409; readonly error: string; readonly message: string } | null;
export interface RoomCardAnswer { readonly choice: string; readonly by: RoomMemberAddress; readonly byName?: string; readonly at: number }

export interface RoomTelegramOrigin {
  readonly chatId: number;
  readonly topicId: number;
  readonly messageId: number;
}

export type RoomEvent =
  | { readonly type: 'room.created'; readonly room: string; readonly space: RoomSpace; readonly title: string; readonly by: string; readonly at: number; readonly dm?: readonly string[] }
  | { readonly type: 'member.joined'; readonly room: string; readonly member: RoomMemberAddress; readonly name?: string; readonly by: string; readonly at: number }
  | { readonly type: 'member.left'; readonly room: string; readonly member: RoomMemberAddress; readonly by: string; readonly at: number }
  | { readonly type: 'agent.invited'; readonly room: string; readonly agent: RoomAgentAddress; readonly by: string; readonly at: number }
  | { readonly type: 'agent.removed'; readonly room: string; readonly agent: RoomAgentAddress; readonly by: string; readonly at: number }
  | { readonly type: 'room.paused'; readonly room: string; readonly reason: string; readonly at: number }
  | { readonly type: 'room.resumed'; readonly room: string; readonly by: string; readonly at: number }
  | { readonly type: 'read.marked'; readonly room: string; readonly member: RoomMemberAddress; readonly seq: number; readonly at: number }
  | { readonly type: 'message.posted'; readonly room: string; readonly message: RoomMessage; readonly at: number; readonly telegram?: RoomTelegramOrigin }
  | { readonly type: 'card.answered'; readonly room: string; readonly card: string; readonly choice: string; readonly by: RoomMemberAddress; readonly byName?: string; readonly at: number }
  | { readonly type: 'reaction.added' | 'reaction.removed'; readonly room: string; readonly message: string; readonly emoji: string; readonly by: string; readonly at: number }
  | { readonly type: 'message.edited'; readonly room: string; readonly message: string; readonly body: string; readonly by: string; readonly at: number }
  | { readonly type: 'message.deleted'; readonly room: string; readonly message: string; readonly by: string; readonly at: number }
  | { readonly type: 'room.topic'; readonly room: string; readonly topic: string; readonly by: string; readonly at: number }
  | { readonly type: 'message.pinned' | 'message.unpinned'; readonly room: string; readonly message: string; readonly by: string; readonly at: number };

export interface RoomMemberState { readonly address: RoomMemberAddress; readonly name?: string; readonly joinedAt: number }
export interface RoomAgentState { readonly address: RoomAgentAddress; readonly invitedBy: string; readonly invitedAt: number }

export interface RoomState {
  readonly id: string;
  readonly space: RoomSpace;
  title: string;
  readonly createdBy: string;
  readonly createdAt: number;
  /** ROOMS-DM: a direct message — exactly these participants (people ⊕ at most one agent), nobody else sees it. */
  readonly dm?: readonly string[];
  readonly members: Map<RoomMemberAddress, RoomMemberState>;
  readonly agents: Map<RoomAgentAddress, RoomAgentState>;
  readonly reads: Map<RoomMemberAddress, number>;
  /** Card message id → the one answer that closed it. */
  readonly answers: Map<string, RoomCardAnswer>;
  /** ROOMS-SLACK-LIKE overlays (event-sourced like everything else). */
  readonly reactions: Map<string, Map<string, string[]>>;
  readonly edits: Map<string, { readonly body: string; readonly at: number }>;
  readonly deleted: Set<string>;
  readonly pins: string[];
  topic: string;
  /** Bumped by every event of this room — a long-poll wakes on it (a reaction is not a new line). */
  rev: number;
  /** Message id → the rev its overlay last changed at. */
  readonly touched: Map<string, number>;
  lastSeq: number;
  lastAt: number;
  paused?: { readonly reason: string; readonly at: number };
  readonly recent: RoomMessage[];
}

export interface RoomSummary {
  readonly id: string;
  readonly space: RoomSpace;
  readonly title: string;
  readonly createdBy: string;
  readonly createdAt: number;
  readonly lastSeq: number;
  readonly lastAt: number;
  readonly members: readonly { readonly address: string; readonly name?: string }[];
  readonly agents: readonly string[];
  readonly unread?: number;
  readonly paused?: string;
  readonly topic?: string;
  readonly pins?: readonly string[];
  readonly rev: number;
  readonly dm?: readonly string[];
}

// ── pure judges ──────────────────────────────────────────────────────────────────────────────────────────────────────

const ROOM_ID_RE = /^rm-[0-9a-f]{12}$/;
const SPACE_RE = /^(org|personal):[A-Za-z0-9_.-]{1,96}$/;
const AGENT_RE = /^(agent:[a-z0-9-]{1,32}|bot:[A-Za-z0-9_.-]{1,64}|elan:[A-Za-z0-9_.-]{1,64}|seat:[A-Za-z0-9_-]{1,64}|hand:[A-Za-z0-9_-]{1,64})$/;
const HUMAN_RE = /^human:[A-Za-z0-9_.@-]{1,128}$/;

export const isRoomId = (v: unknown): v is string => typeof v === 'string' && ROOM_ID_RE.test(v);
export const isRoomSpace = (v: unknown): v is RoomSpace => typeof v === 'string' && SPACE_RE.test(v);
export const isAgentAddress = (v: unknown): v is RoomAgentAddress => typeof v === 'string' && AGENT_RE.test(v);
export const isHumanAddress = (v: unknown): v is RoomMemberAddress => typeof v === 'string' && HUMAN_RE.test(v);

/** Whether an agent address is authorized by the room policy (listed agent or allowed prefix family). */
export function isPolicyAllowedAgent(agent: RoomAgentAddress, policy: RoomsPolicy): boolean {
  return policy.agents.some((a) => a.address === agent) || policy.families.some((f) => agent.startsWith(f.prefix));
}

/** `@codex` · `codex` · `agent:codex` → `agent:codex`; `@elan:mover` → `elan:mover`; anything else undefined. */
export function normalizeAgentAddress(raw: string): RoomAgentAddress | undefined {
  const v = raw.trim().replace(/^@/, '');
  if (isAgentAddress(v)) return v;
  if (/^[a-z0-9-]{1,32}$/.test(v)) return `agent:${v}`;
  return undefined;
}

/** May this principal see (read) the room? Person: same space. Agent: invited to THIS room. */
export function canSeeRoom(principal: RoomPrincipal, room: Pick<RoomState, 'space' | 'agents'> & { readonly dm?: readonly string[] }): boolean {
  if (principal.kind === 'agent') return room.agents.has(principal.address);
  if (room.dm) return principal.spaces.includes(room.space) && room.dm.includes(principal.address);
  return principal.spaces.includes(room.space);
}

/** The `@name` tokens of a body that name an INVITED agent (closed set — never a free-text guess). */
export function mentionedAgents(body: string, invited: Iterable<RoomAgentAddress>): RoomAgentAddress[] {
  const roster = [...invited];
  const out = new Set<RoomAgentAddress>();
  for (const match of body.matchAll(/(^|[\s(,])@([A-Za-z0-9_.:-]{1,70})/g)) {
    const token = match[2]!.replace(/[.:,-]+$/, '');
    const address = normalizeAgentAddress(token);
    if (address && roster.includes(address)) out.add(address);
  }
  return [...out];
}

/** The els channel judge sees a room line as a channel message (sender key = `seat:<address>`). */
const asChannel = (m: Pick<RoomMessage, 'from' | 'fromKind' | 'kind' | 'body' | 'at' | 'shared'>, room: string, seq: number): ChannelMessage => ({
  id: `cm-${seq}-000000`, seq, at: m.at, channel: room, type: m.kind === 'answer' ? 'answer' : m.kind === 'system' ? 'system' : 'say',
  from: m.fromKind === 'server' ? { role: 'server' } : { role: m.fromKind === 'human' ? 'operator' : 'hand', seat: m.from },
  body: saidWith(m.body, m.shared), ...(m.fromKind === 'human' ? { human: true as const } : {}),
});

// ── the ledger ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type RoomResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly status: 400 | 403 | 404 | 409 | 429; readonly error: string; readonly message: string };
const refuse = (status: 400 | 403 | 404 | 409 | 429, error: string, message: string): RoomResult<never> => ({ ok: false, status, error, message });
const accept = <T>(value: T): RoomResult<T> => ({ ok: true, value });

export interface RoomPostInput {
  readonly body: string;
  /** A person asks exactly the ones in `to` (one bot again): a name in the text calls nobody else. */
  readonly only?: boolean;
  /** Checked and bounded here (cleanSharedList); with it `body` may be empty. */
  readonly shared?: unknown;
  readonly to?: readonly string[];
  readonly replyTo?: string;
  readonly thread?: string;
  readonly kind?: 'say' | 'answer';
  /** Set by the router alone; the HTTP door does not pass it. */
  readonly drawings?: readonly DrawingChange[];
  /** Agents only: ask the room's people a closed choice. */
  /** Set by the router alone, for a bot in the owner's own room; the HTTP door does not pass it. */
  readonly schedule?: ScheduleProposal;
  readonly scheduleRefused?: string;
  readonly card?: { readonly options: readonly { readonly key: string; readonly label: string }[]; readonly decisionRef?: string };
}

export interface RoomPostOutcome {
  readonly message: RoomMessage;
  /** Invited agents this line addresses (structured `to` ⊕ `@name` of an invited agent) — what the router wakes. */
  readonly route: readonly RoomAgentAddress[];
  /** Addressed but not invited — told back to the poster, never woken. */
  readonly notInvited: readonly string[];
}

export interface RoomLedger {
  readonly createRoom: (principal: RoomPrincipal, input: { readonly space: string; readonly title: string }) => RoomResult<RoomSummary>;
  /** ROOMS-DM: open (or reuse) a direct message with an agent (in my personal space) or a person of the same org space. */
  readonly openDm: (principal: RoomPrincipal, input: { readonly with: string; readonly space?: string }) => RoomResult<RoomSummary>;
  /** People of a space this ledger has seen in its rooms (they could only join because they belong to it) — not me. */
  readonly people: (principal: RoomPrincipal, space: string) => { readonly address: string; readonly name?: string }[];
  readonly listRooms: (principal: RoomPrincipal, options?: { readonly space?: string }) => RoomSummary[];
  readonly getRoom: (principal: RoomPrincipal, roomId: string) => RoomResult<RoomSummary>;
  readonly join: (principal: RoomPrincipal, roomId: string) => RoomResult<RoomSummary>;
  readonly leave: (principal: RoomPrincipal, roomId: string) => RoomResult<RoomSummary>;
  readonly invite: (principal: RoomPrincipal, roomId: string, agent: string) => RoomResult<RoomSummary>;
  readonly removeAgent: (principal: RoomPrincipal, roomId: string, agent: string) => RoomResult<RoomSummary>;
  readonly post: (principal: RoomPrincipal, roomId: string, input: RoomPostInput, telegram?: RoomTelegramOrigin) => RoomResult<RoomPostOutcome>;
  /** Server lines (router notices) — no principal, never routed. */
  readonly system: (roomId: string, body: string, replyTo?: string) => RoomMessage | undefined;
  /** Internal synthesis only; never routes mentions. */
  readonly combinedAnswer: (roomId: string, body: string, replyTo: string, joins: readonly string[]) => RoomMessage | undefined;
  readonly read: (principal: RoomPrincipal, roomId: string, options?: { readonly after?: number; readonly limit?: number; readonly thread?: string }) => RoomResult<{ readonly lastSeq: number; readonly rev: number; readonly messages: RoomMessageViewModel[]; readonly cards: Readonly<Record<string, RoomCardAnswer>> }>;
  /** ROOMS-CARD-APPROVAL: a person in the room's space answers a card; the first answer closes it. */
  readonly answerCard: (principal: RoomPrincipal, roomId: string, cardId: string, choice: string, gate?: RoomCardGate) => RoomResult<{ readonly card: string; readonly answer: RoomCardAnswer; readonly line: RoomMessage }>;
  readonly markRead: (principal: RoomPrincipal, roomId: string, seq: number) => RoomResult<{ readonly seq: number }>;
  /** Long-poll: resolves with the first message after `after` (or undefined at the deadline). Access is checked first. */
  /** Long-poll: the first message after `after`, or 'changed' once the room's rev passes `rev` (a reaction, an edit…). */
  readonly wait: (principal: RoomPrincipal, roomId: string, after: number, timeoutMs: number, rev?: number) => Promise<RoomResult<RoomMessage | 'changed' | undefined>>;
  readonly onChange: (listener: (event: RoomEvent) => void) => { readonly dispose: () => void };
  /** ROOMS-ONE-PERSON-AND-BOTS — wake the room's long-polls without a line (a bot's answer is growing). Nothing is written. */
  readonly nudge: (roomId: string) => void;
  /** ROOMS-SLACK-LIKE — reactions (toggle), edit/delete own line, topic, pins. */
  readonly react: (principal: RoomPrincipal, roomId: string, messageId: string, emoji: string) => RoomResult<{ readonly message: RoomMessageViewModel; readonly added: boolean }>;
  readonly edit: (principal: RoomPrincipal, roomId: string, messageId: string, body: string) => RoomResult<RoomMessageViewModel>;
  readonly remove: (principal: RoomPrincipal, roomId: string, messageId: string) => RoomResult<RoomMessageViewModel>;
  readonly setTopic: (principal: RoomPrincipal, roomId: string, topic: string) => RoomResult<RoomSummary>;
  readonly pin: (principal: RoomPrincipal, roomId: string, messageId: string, pinned: boolean) => RoomResult<RoomSummary>;
  /** Messages whose overlay changed after `rev` (in the memory window), as people see them now. */
  readonly changedSince: (principal: RoomPrincipal, roomId: string, rev: number) => RoomResult<{ readonly rev: number; readonly messages: RoomMessageViewModel[] }>;
  readonly onMessage: (listener: (message: RoomMessage, room: RoomState, telegram?: RoomTelegramOrigin) => void) => { readonly dispose: () => void };
  /** Router internals: the projection of one room (no access check — callers are server code). */
  readonly roomState: (roomId: string) => RoomState | undefined;
  readonly dispose: () => void;
}

export interface RoomLedgerOptions {
  readonly dir: string;
  readonly policy: RoomsPolicy;
  readonly now?: () => number;
  /** SHARED-FILES-OUTLIVE-A-RESTART — where the files of shared things are kept while their line stands. */
  readonly shelf?: string;
}

export function createRoomLedger(options: RoomLedgerOptions): RoomLedger {
  const now = options.now ?? Date.now;
  const lim = options.policy.ledger;
  const path = join(options.dir, ROOMS_EVENT_FILE);
  const rooms = new Map<string, RoomState>();
  const listeners = new Set<(m: RoomMessage, room: RoomState, telegram?: RoomTelegramOrigin) => void>();
  const changeListeners = new Set<(event: RoomEvent) => void>();
  const waiters = new Set<{ room: string; after: number; rev?: number; resolve: (m: RoomMessage | 'changed' | undefined) => void; timer: ReturnType<typeof setTimeout> }>();
  const channelMeta: ChannelMeta = { policy: { ...DEFAULT_POLICY, maxPerSenderPerMinute: lim.agentPostsPerMinute } };

  const repairTail = (): void => {
    if (!existsSync(path)) return;
    const raw = readFileSync(path);
    if (raw.length === 0 || raw[raw.length - 1] === 0x0a) return;
    truncateSync(path, raw.lastIndexOf(0x0a) + 1);
  };
  const readAll = (): RoomEvent[] => {
    if (!existsSync(path)) return [];
    const out: RoomEvent[] = [];
    for (const line of readFileSync(path, 'utf8').split('\n')) { if (!line.trim()) continue; try { out.push(JSON.parse(line) as RoomEvent); } catch { /* torn line */ } }
    return out;
  };

  const lastTelegramMessage = new Map<string, number>();
  const telegramKey = (room: string, thread: string | undefined, telegram: RoomTelegramOrigin) =>
    `${room}:${thread ?? ''}:${telegram.chatId}:${telegram.topicId}`;

  const project = (event: RoomEvent): void => {
    if (event.type === 'room.created') {
      rooms.set(event.room, { id: event.room, space: event.space, title: event.title, createdBy: event.by, createdAt: event.at, ...(event.dm ? { dm: [...event.dm] } : {}), members: new Map(), agents: new Map(), reads: new Map(), answers: new Map(), reactions: new Map(), edits: new Map(), deleted: new Set(), pins: [], topic: '', rev: 0, touched: new Map(), lastSeq: 0, lastAt: event.at, recent: [] });
      return;
    }
    const room = rooms.get(event.room);
    if (!room) return;
    if (event.type !== 'read.marked') room.rev += 1;
    const touch = (id: string): void => { room.touched.set(id, room.rev); };
    switch (event.type) {
      case 'reaction.added': {
        const byEmoji = room.reactions.get(event.message) ?? new Map<string, string[]>();
        const who = byEmoji.get(event.emoji) ?? [];
        if (!who.includes(event.by)) byEmoji.set(event.emoji, [...who, event.by]);
        room.reactions.set(event.message, byEmoji);
        touch(event.message);
        break;
      }
      case 'reaction.removed': {
        const byEmoji = room.reactions.get(event.message);
        const who = byEmoji?.get(event.emoji)?.filter((a) => a !== event.by) ?? [];
        if (byEmoji) { if (who.length) byEmoji.set(event.emoji, who); else byEmoji.delete(event.emoji); }
        touch(event.message);
        break;
      }
      case 'message.edited': room.edits.set(event.message, { body: event.body, at: event.at }); touch(event.message); break;
      case 'message.deleted': room.deleted.add(event.message); touch(event.message); break;
      case 'room.topic': room.topic = event.topic; break;
      case 'message.pinned': if (!room.pins.includes(event.message)) room.pins.push(event.message); touch(event.message); break;
      case 'message.unpinned': { const i = room.pins.indexOf(event.message); if (i >= 0) room.pins.splice(i, 1); touch(event.message); break; }
      case 'member.joined': room.members.set(event.member, { address: event.member, ...(event.name ? { name: event.name } : {}), joinedAt: event.at }); break;
      case 'member.left': room.members.delete(event.member); break;
      case 'agent.invited': room.agents.set(event.agent, { address: event.agent, invitedBy: event.by, invitedAt: event.at }); break;
      case 'agent.removed': room.agents.delete(event.agent); break;
      case 'room.paused': room.paused = { reason: event.reason, at: event.at }; break;
      case 'room.resumed': delete room.paused; break;
      case 'card.answered':
        if (!room.answers.has(event.card)) room.answers.set(event.card, { choice: event.choice, by: event.by, ...(event.byName ? { byName: event.byName } : {}), at: event.at });
        break;
      case 'read.marked': if (event.seq > (room.reads.get(event.member) ?? 0)) room.reads.set(event.member, event.seq); break;
      case 'message.posted':
        if (event.telegram) lastTelegramMessage.set(telegramKey(event.room, event.message.thread, event.telegram), event.telegram.messageId);
        room.lastSeq = event.message.seq;
        room.lastAt = event.message.at;
        room.recent.push(event.message);
        if (room.recent.length > lim.memoryWindow) room.recent.splice(0, room.recent.length - lim.memoryWindow);
        break;
    }
  };

  repairTail();
  for (const event of readAll()) project(event);

  const append = (event: RoomEvent): void => {
    mkdirSync(options.dir, { recursive: true, mode: 0o700 });
    try { appendFileSync(path, `${JSON.stringify(event)}\n`, { mode: 0o600 }); } catch (error) { try { repairTail(); } catch { /* reported below */ } throw error; }
    project(event);
    if (event.type !== 'message.posted' && event.type !== 'read.marked') {
      const room = rooms.get(event.room);
      for (const w of [...waiters]) if (room && w.room === event.room && w.rev !== undefined && room.rev > w.rev) { waiters.delete(w); clearTimeout(w.timer); w.resolve('changed'); }
      for (const l of changeListeners) { try { l(event); } catch { /* never breaks a write */ } }
    }
    if (event.type === 'message.posted') {
      const room = rooms.get(event.room)!;
      for (const w of [...waiters]) if (w.room === event.room && event.message.seq > w.after) { waiters.delete(w); clearTimeout(w.timer); w.resolve(event.message); }
      for (const l of listeners) { try { l(event.message, room, event.telegram); } catch { /* a listener never breaks a post */ } }
    }
  };

  const summary = (room: RoomState, principal?: RoomPrincipal): RoomSummary => ({
    id: room.id, space: room.space, title: room.title, createdBy: room.createdBy, createdAt: room.createdAt, lastSeq: room.lastSeq, lastAt: room.lastAt,
    members: [...room.members.values()].map((m) => ({ address: m.address, ...(m.name ? { name: m.name } : {}) })),
    agents: [...room.agents.keys()],
    ...(principal?.kind === 'human' ? { unread: Math.max(0, room.lastSeq - (room.reads.get(principal.address) ?? 0)) } : {}),
    ...(room.paused ? { paused: room.paused.reason } : {}),
    ...(room.topic ? { topic: room.topic } : {}),
    ...(room.pins.length ? { pins: [...room.pins] } : {}),
    rev: room.rev,
    ...(room.dm ? { dm: [...room.dm] } : {}),
  });
  /** The message as people see it now (edit · deletion · reactions). A deleted line keeps its place, not its words. */
  const viewOf = (room: RoomState, m: RoomMessage): RoomMessageViewModel => {
    const reactions = room.reactions.get(m.id);
    const edit = room.edits.get(m.id);
    const deleted = room.deleted.has(m.id);
    const { card: _card, ...rest } = m;
    return {
      ...(deleted ? rest : m),
      ...(deleted ? { body: '', shared: undefined, deleted: true as const } : edit ? { body: edit.body, editedAt: edit.at } : {}),
      ...(reactions && reactions.size ? { reactions: Object.fromEntries(reactions) } : {}),
    };
  };

  /** Look up a room the principal may see. Not-visible and not-found answer the same 404 (no existence leak across orgs). */
  const visible = (principal: RoomPrincipal, roomId: string): RoomResult<RoomState> => {
    const room = isRoomId(roomId) ? rooms.get(roomId) : undefined;
    if (!room || !canSeeRoom(principal, room)) return refuse(404, 'room-not-found', `no room ${roomId} you can see`);
    return accept(room);
  };
  const ensureJoined = (principal: RoomPrincipal, room: RoomState): RoomResult<true> => {
    if (principal.kind !== 'human' || room.members.has(principal.address)) return accept(true);
    if (room.members.size >= lim.membersMax) return refuse(409, 'room-full', `room holds ${room.members.size} members (max ${lim.membersMax})`);
    append({ type: 'member.joined', room: room.id, member: principal.address, ...(principal.name ? { name: principal.name } : {}), by: principal.address, at: now() });
    return accept(true);
  };
  const appendMessage = (room: RoomState, partial: Omit<RoomMessage, 'id' | 'seq' | 'at' | 'room'>, telegram?: RoomTelegramOrigin): RoomMessage => {
    const seq = room.lastSeq + 1;
    const message: RoomMessage = { id: `rmsg-${seq}-${randomBytes(3).toString('hex')}`, seq, at: now(), room: room.id, ...partial };
    append({ type: 'message.posted', room: room.id, message, at: message.at, ...(telegram ? { telegram } : {}) });
    return message;
  };
  const findMessage = (room: RoomState, id: string): RoomMessage | undefined =>
    room.recent.find((m) => m.id === id) ?? readAll().flatMap((e) => (e.type === 'message.posted' && e.room === room.id && e.message.id === id ? [e.message] : []))[0];

  return {
    createRoom(principal, input) {
      if (principal.kind !== 'human') return refuse(403, 'humans-create-rooms', 'only a person creates a room');
      if (!isRoomSpace(input.space)) return refuse(400, 'bad-space', 'space must be org:<id> or personal:<id>');
      if (!principal.spaces.includes(input.space)) return refuse(403, 'space-forbidden', `you are not a member of ${input.space}`);
      const title = typeof input.title === 'string' ? input.title.trim() : '';
      if (!title) return refuse(400, 'title-required', 'a room needs a title');
      if (title.length > lim.titleMaxChars) return refuse(400, 'title-too-long', `title is ${title.length} chars (max ${lim.titleMaxChars})`);
      const id = `rm-${randomBytes(6).toString('hex')}`;
      append({ type: 'room.created', room: id, space: input.space, title, by: principal.address, at: now() });
      const room = rooms.get(id)!;
      ensureJoined(principal, room);
      return accept(summary(room, principal));
    },
    openDm(principal, input) {
      if (principal.kind !== 'human') return refuse(403, 'humans-open-dms', 'only a person opens a direct message');
      const raw = typeof input.with === 'string' ? input.with.trim() : '';
      const human = isHumanAddress(raw) ? raw : undefined;
      const agent = human ? undefined : normalizeAgentAddress(raw);
      if (!human && !agent) return refuse(400, 'bad-target', `not a person or agent address: ${raw}`);
      if (agent && !isPolicyAllowedAgent(agent, options.policy)) return refuse(403, 'agent-not-allowed', `agent ${agent} is outside the room policy`);
      if (human === principal.address) return refuse(400, 'bad-target', 'a direct message needs someone else');
      let space: RoomSpace | undefined;
      if (agent) space = principal.spaces.find((s) => s.startsWith('personal:'));
      else {
        const wanted = typeof input.space === 'string' ? input.space : undefined;
        const candidates = principal.spaces.filter((s) => s.startsWith('org:') && (!wanted || s === wanted));
        space = candidates.find((s) => this.people(principal, s).some((p) => p.address === human));
      }
      if (!space) return refuse(404, 'person-not-found', human ? `${human} is not someone you share a space with` : 'no personal space');
      const participants = [principal.address, (human ?? agent)!].sort();
      const existing = [...rooms.values()].find((r) => r.space === space && r.dm && r.dm.length === participants.length && r.dm.every((a, i) => a === participants[i]));
      if (existing) return accept(summary(existing, principal));
      const otherName = human ? this.people(principal, space).find((p) => p.address === human)?.name : undefined;
      const id = `rm-${randomBytes(6).toString('hex')}`;
      append({ type: 'room.created', room: id, space, title: (otherName ?? human ?? options.policy.agents.find((a) => a.address === agent)?.label ?? agent)!.slice(0, lim.titleMaxChars), by: principal.address, at: now(), dm: participants });
      const room = rooms.get(id)!;
      ensureJoined(principal, room);
      if (human) append({ type: 'member.joined', room: id, member: human, ...(otherName ? { name: otherName } : {}), by: principal.address, at: now() });
      if (agent) append({ type: 'agent.invited', room: id, agent, by: principal.address, at: now() });
      return accept(summary(room, principal));
    },
    people(principal, space) {
      if (principal.kind !== 'human' || !isRoomSpace(space) || !principal.spaces.includes(space)) return [];
      const seen = new Map<string, { address: string; name?: string }>();
      for (const r of rooms.values()) {
        if (r.space !== space || r.dm) continue;
        for (const m of r.members.values()) if (m.address !== principal.address) seen.set(m.address, { address: m.address, ...(m.name ? { name: m.name } : {}) });
      }
      return [...seen.values()].sort((a, b) => (a.name ?? a.address).localeCompare(b.name ?? b.address));
    },
    listRooms(principal, opts) {
      return [...rooms.values()]
        .filter((r) => canSeeRoom(principal, r) && (!opts?.space || r.space === opts.space))
        .sort((a, b) => b.lastAt - a.lastAt)
        .map((r) => summary(r, principal));
    },
    getRoom(principal, roomId) {
      const found = visible(principal, roomId);
      return found.ok ? accept(summary(found.value, principal)) : found;
    },
    join(principal, roomId) {
      if (principal.kind !== 'human') return refuse(403, 'agents-are-invited', 'an agent joins a room only by invitation');
      const found = visible(principal, roomId);
      if (!found.ok) return found;
      const joined = ensureJoined(principal, found.value);
      return joined.ok ? accept(summary(found.value, principal)) : joined;
    },
    leave(principal, roomId) {
      if (principal.kind !== 'human') return refuse(403, 'agents-are-removed', 'a member removes an agent');
      const found = visible(principal, roomId);
      if (!found.ok) return found;
      if (found.value.members.has(principal.address)) append({ type: 'member.left', room: roomId, member: principal.address, by: principal.address, at: now() });
      return accept(summary(found.value, principal));
    },
    invite(principal, roomId, agentRaw) {
      if (principal.kind !== 'human') return refuse(403, 'members-invite', 'only a room member invites an agent');
      const found = visible(principal, roomId);
      if (!found.ok) return found;
      const agent = normalizeAgentAddress(agentRaw);
      if (!agent) return refuse(400, 'bad-agent', `not an agent address: ${agentRaw} (agent:<name> · elan:<name> · seat:<ID> · hand:<ID>)`);
      if (!isPolicyAllowedAgent(agent, options.policy)) return refuse(403, 'agent-not-allowed', `agent ${agent} is outside the room policy`);
      const room = found.value;
      if (room.dm) return refuse(403, 'dm-fixed-participants', 'direct messages have fixed participants — agents cannot be invited');
      if (!room.agents.has(agent)) {
        if (room.agents.size >= lim.agentsMax) return refuse(409, 'too-many-agents', `room has ${room.agents.size} agents (max ${lim.agentsMax})`);
        const joined = ensureJoined(principal, room);
        if (!joined.ok) return joined;
        append({ type: 'agent.invited', room: roomId, agent, by: principal.address, at: now() });
        appendMessage(room, { kind: 'system', from: 'server', fromKind: 'server', body: `${principal.name ?? principal.address} invited ${agent}` });
      }
      return accept(summary(room, principal));
    },
    removeAgent(principal, roomId, agentRaw) {
      if (principal.kind !== 'human') return refuse(403, 'members-remove', 'only a room member removes an agent');
      const found = visible(principal, roomId);
      if (!found.ok) return found;
      const agent = normalizeAgentAddress(agentRaw);
      const room = found.value;
      if (room.dm) return refuse(403, 'dm-fixed-participants', 'direct messages have fixed participants — agents cannot be removed');
      if (agent && room.agents.has(agent)) {
        append({ type: 'agent.removed', room: roomId, agent, by: principal.address, at: now() });
        appendMessage(room, { kind: 'system', from: 'server', fromKind: 'server', body: `${principal.name ?? principal.address} removed ${agent}` });
      }
      return accept(summary(room, principal));
    },
    post(principal, roomId, input, telegram) {
      const found = visible(principal, roomId);
      if (!found.ok) return found;
      const room = found.value;
      const body = typeof input.body === 'string' ? input.body : '';
      const shared = input.shared === undefined ? undefined : cleanSharedList(input.shared);
      if (input.shared !== undefined && (!shared || principal.kind !== 'human')) return refuse(400, 'bad-shared', 'this cannot be shared into a room');
      if (!body.trim() && !shared) return refuse(400, 'body-empty', 'message is empty');
      // An agent's answer may carry a whole page or a small app, so it has the answer's own bound.
      const longest = principal.kind === 'agent' && input.kind === 'answer' ? Math.max(lim.bodyMaxChars, options.policy.router.replyMaxChars) : lim.bodyMaxChars;
      if (body.length > longest) return refuse(400, 'body-too-long', `message is ${body.length} chars (max ${longest})`);
      const toRaw = Array.isArray(input.to) ? input.to : [];
      if (toRaw.length > lim.agentsMax || toRaw.some((t) => typeof t !== 'string')) return refuse(400, 'bad-to', `to must be at most ${lim.agentsMax} addresses`);
      let replyTo: RoomMessage | undefined;
      if (input.replyTo !== undefined) {
        replyTo = typeof input.replyTo === 'string' ? findMessage(room, input.replyTo) : undefined;
        if (!replyTo) return refuse(400, 'bad-reply-to', `no message ${String(input.replyTo)} in this room`);
      }
      let thread = replyTo ? (replyTo.thread ?? replyTo.id) : undefined;
      if (input.thread !== undefined) {
        const root = typeof input.thread === 'string' ? findMessage(room, input.thread) : undefined;
        if (!root) return refuse(400, 'bad-thread', `no message ${String(input.thread)} in this room`);
        thread = root.thread ?? root.id;
      }
      if (telegram && telegram.messageId <= (lastTelegramMessage.get(telegramKey(roomId, thread, telegram)) ?? 0)) {
        return refuse(409, 'telegram-duplicate', 'Telegram message already imported');
      }
      const human = principal.kind === 'human';
      let card: RoomCard | undefined;
      if (input.card !== undefined) {
        if (human) return refuse(403, 'agents-post-cards', 'a decision card is an agent asking the room — people answer it');
        const options = Array.isArray(input.card?.options) ? input.card.options : [];
        if (options.length < 2 || options.length > lim.cardOptionsMax) return refuse(400, 'bad-card', `a card needs 2 to ${lim.cardOptionsMax} options`);
        const keys = new Set<string>();
        for (const o of options) {
          if (!o || typeof o.key !== 'string' || !/^[a-z0-9-]{1,24}$/.test(o.key) || keys.has(o.key)) return refuse(400, 'bad-card', 'option keys are short, lower-case and unique');
          if (typeof o.label !== 'string' || !o.label.trim() || o.label.length > lim.cardLabelMaxChars) return refuse(400, 'bad-card', `option labels are 1 to ${lim.cardLabelMaxChars} chars`);
          keys.add(o.key);
        }
        const ref = input.card.decisionRef;
        if (ref !== undefined && (typeof ref !== 'string' || !/^[A-Za-z0-9._:#-]{1,96}$/.test(ref))) return refuse(400, 'bad-card', 'decisionRef must be a short id');
        card = { kind: 'approval', options: options.map((o) => ({ key: o.key, label: o.label.trim() })), ...(ref ? { decisionRef: ref } : {}) };
      }
      // ping-pong · rate · dup — the els channel judge, unchanged (a person's line always passes the rate and pause rules).
      if (room.paused && !human) return refuse(409, 'room-paused', `room paused (${room.paused.reason}) — a member's next message resumes it`);
      const recent = room.recent.map((m) => asChannel(m, room.id, m.seq));
      const draftAt = now();
      const verdict = judgePost(recent, room.lastSeq, channelMeta, {
        type: input.kind === 'answer' ? 'answer' : 'say', body: saidWith(body, shared),
        from: human ? { role: 'operator', seat: principal.address } : { role: 'hand', seat: principal.address },
        ...(human ? { human: true } : {}),
      }, draftAt, { kind: 'ws', ws: room.id });
      // ROOMS-ONE-PERSON-AND-BOTS — in a one-person room a person may say «go on» twice, and a bot may answer «done» twice: bots
      // there speak only when the person called them and wake nobody, so the same-text and per-minute rules have no loop to stop.
      // The same holds for a bot that answers its own Automation, which a person set and can stop.
      const byClock = !human && replyTo?.fromKind === 'server' && serverLine(replyTo.body)?.kind === 'automation';
      const answersThePerson = !human && principal.address.startsWith('bot:') && input.kind === 'answer' && (replyTo?.fromKind === 'human' || byClock);
      const calm = room.space.startsWith('personal:') && (human || answersThePerson);
      if (!verdict.ok && !(calm && (verdict.code === 'dup' || verdict.code === 'rate'))) {
        if (verdict.pause && !room.paused) {
          append({ type: 'room.paused', room: room.id, reason: verdict.pause, at: draftAt });
          appendMessage(room, { kind: 'system', from: 'server', fromKind: 'server', body: `paused: ${verdict.pause} — two agents answered each other with no person in between. Send a message to resume.` });
        }
        return refuse(verdict.code === 'rate' ? 429 : 409, `refused-${verdict.code}`, verdict.message);
      }
      // judgePost's isPingPong only catches strictly alternating 2-agent loops; stop 3+ agent rings or non-strict multi-agent turns too.
      // A bot in the owner's own room speaks only for a person's line, also when it asks first: nothing can go round.
      if (!human && !byClock && !(answersThePerson && room.space.startsWith('personal:'))) {
        const tail = room.recent.filter((m) => m.kind !== 'system').slice(-(PING_PONG_WINDOW - 1));
        if (tail.length === PING_PONG_WINDOW - 1 && tail.every((m) => m.fromKind === 'agent')) {
          const senders = new Set(tail.map((m) => m.from));
          senders.add(principal.address);
          if (senders.size >= 2) {
            append({ type: 'room.paused', room: room.id, reason: 'ping-pong', at: draftAt });
            appendMessage(room, { kind: 'system', from: 'server', fromKind: 'server', body: 'paused: ping-pong — agents answered each other with no person in between. Send a message to resume.' });
            return refuse(409, 'refused-ping-pong', `${PING_PONG_WINDOW} consecutive agent messages with no person in between — paused until a person speaks`);
          }
        }
      }
      if (human) {
        const joined = ensureJoined(principal, room);
        if (!joined.ok) return joined;
        if (room.paused) append({ type: 'room.resumed', room: room.id, by: principal.address, at: draftAt });
      }
      const addressed = new Set<string>();
      const notInvited = new Set<string>();
      for (const t of toRaw) {
        const a = normalizeAgentAddress(t);
        if (a && room.agents.has(a)) addressed.add(a);
        else if (isHumanAddress(t) && room.members.has(t)) addressed.add(t);
        else notInvited.add(t);
      }
      if (!input.only) for (const a of mentionedAgents(body, room.agents.keys())) addressed.add(a);
      // ROOMS-DM: legacy agents receive each person line; bots still require an explicit name.
      if (room.dm && human) for (const a of room.agents.keys()) if (!a.startsWith('bot:') && room.dm.includes(a)) addressed.add(a);
      // @here / @channel: every person in the room (agents are woken only by name — ask-only).
      const broadcast = /(^|\s)@channel\b/.test(body) ? 'channel' as const : /(^|\s)@here\b/.test(body) ? 'here' as const : undefined;
      if (broadcast) for (const member of room.members.keys()) addressed.add(member);
      addressed.delete(principal.address);
      const to = [...addressed];
      const message = appendMessage(room, {
        kind: input.kind === 'answer' && !human ? 'answer' : 'say', from: principal.address, fromKind: human ? 'human' : 'agent',
        ...(human && principal.name ? { fromName: principal.name } : {}), body,
        ...(to.length ? { to } : {}), ...(replyTo ? { replyTo: replyTo.id } : {}), ...(thread ? { thread } : {}), ...(card ? { card } : {}), ...(!human && input.schedule ? { schedule: input.schedule } : {}), ...(!human && input.drawings?.length ? { drawings: input.drawings } : {}), ...(!human && input.scheduleRefused ? { scheduleRefused: input.scheduleRefused } : {}), ...(broadcast ? { broadcast } : {}), ...(shared ? { shared } : {}),
      }, telegram);
      if (shared && options.shelf) keepAttachments(options.shelf, `room:${room.id}:${message.id}`, shared.map((thing) => thing.file?.id ?? '').join(' '));
      if (human) append({ type: 'read.marked', room: room.id, member: principal.address, seq: message.seq, at: message.at });
      return accept({ message, route: to.filter((a) => room.agents.has(a) && (human || (!principal.address.startsWith('bot:') && !a.startsWith('bot:')))), notInvited: [...notInvited] });
    },
    combinedAnswer(roomId, body, replyTo, joins) {
      const room = rooms.get(roomId);
      const parent = room?.recent.find((m) => m.id === replyTo && m.fromKind === 'human');
      if (!room || !parent || parent.thread || joins.length < 2 || !body.trim()) return undefined;
      if (new Set(joins).size !== joins.length || joins.some((id) => !room.recent.some((m) => m.id === id && m.replyTo === parent.id && m.kind === 'answer' && m.from.startsWith('bot:') && !room.deleted.has(id)))) return undefined;
      return appendMessage(room, { kind: 'answer', from: 'server', fromKind: 'server', body: body.slice(0, lim.bodyMaxChars), replyTo: parent.id, thread: parent.id, joins: [...joins] });
    },
    system(roomId, body, replyTo) {
      const room = rooms.get(roomId);
      if (!room) return undefined;
      const parent = replyTo ? room.recent.find((m) => m.id === replyTo) : undefined;
      return appendMessage(room, { kind: 'system', from: 'server', fromKind: 'server', body: body.slice(0, lim.bodyMaxChars),
        ...(parent ? { replyTo: parent.id, thread: parent.thread ?? parent.id } : {}) });
    },
    read(principal, roomId, opts) {
      const found = visible(principal, roomId);
      if (!found.ok) return found;
      const room = found.value;
      const limit = Number.isInteger(opts?.limit) && opts!.limit! > 0 ? Math.min(opts!.limit!, lim.pageMax) : lim.pageDefault;
      const after = Number.isInteger(opts?.after) && opts!.after! >= 0 ? opts!.after! : Math.max(0, room.lastSeq - limit);
      const first = room.recent[0];
      const source = first && after + 1 < first.seq
        ? readAll().flatMap((e) => (e.type === 'message.posted' && e.room === room.id ? [e.message] : []))
        : room.recent;
      const messages = source.filter((m) => m.seq > after && (!opts?.thread || m.id === opts.thread || m.thread === opts.thread)).slice(0, limit);
      const cards: Record<string, RoomCardAnswer> = {};
      for (const m of messages) { const a = m.card ? room.answers.get(m.id) : undefined; if (a) cards[m.id] = a; }
      return accept({ lastSeq: room.lastSeq, rev: room.rev, messages: messages.map((m) => viewOf(room, m)), cards });
    },
    answerCard(principal, roomId, cardId, choice, gate) {
      if (principal.kind !== 'human') return refuse(403, 'people-answer-cards', 'only a person answers a decision card');
      const found = visible(principal, roomId);
      if (!found.ok) return found;
      const room = found.value;
      const cardMsg = typeof cardId === 'string' ? findMessage(room, cardId) : undefined;
      if (!cardMsg?.card) return refuse(404, 'card-not-found', `no decision card ${String(cardId)} in this room`);
      const done = room.answers.get(cardMsg.id);
      if (done) return refuse(409, 'card-closed', `already answered «${cardMsg.card.options.find((o) => o.key === done.choice)?.label ?? done.choice}» by ${done.byName ?? done.by}`);
      const option = cardMsg.card.options.find((o) => o.key === choice);
      if (!option) return refuse(400, 'bad-choice', `choice must be one of ${cardMsg.card.options.map((o) => o.key).join(', ')}`);
      const joined = ensureJoined(principal, room);
      if (!joined.ok) return joined;
      const refused = gate?.(cardMsg.card, option, { address: principal.address, ...(principal.name ? { name: principal.name } : {}) });
      if (refused) return refuse(refused.status, refused.error, refused.message);
      const at = now();
      append({ type: 'card.answered', room: room.id, card: cardMsg.id, choice: option.key, by: principal.address, ...(principal.name ? { byName: principal.name } : {}), at });
      const line = appendMessage(room, { kind: 'system', from: 'server', fromKind: 'server',
        body: `${principal.name ?? principal.address} chose «${option.label}»${cardMsg.card.decisionRef ? ` (${cardMsg.card.decisionRef})` : ''}`,
        replyTo: cardMsg.id, thread: cardMsg.thread ?? cardMsg.id });
      return accept({ card: cardMsg.id, answer: room.answers.get(cardMsg.id)!, line });
    },
    markRead(principal, roomId, seq) {
      if (principal.kind !== 'human') return refuse(403, 'humans-read', 'read cursors are for people');
      const found = visible(principal, roomId);
      if (!found.ok) return found;
      const room = found.value;
      const capped = Math.min(Math.max(0, Math.trunc(seq)), room.lastSeq);
      if (capped > (room.reads.get(principal.address) ?? 0)) append({ type: 'read.marked', room: roomId, member: principal.address, seq: capped, at: now() });
      return accept({ seq: Math.max(capped, room.reads.get(principal.address) ?? 0) });
    },
    async wait(principal, roomId, after, timeoutMs, rev) {
      const found = visible(principal, roomId);
      if (!found.ok) return found;
      const ready = found.value.recent.find((m) => m.seq > after);
      if (ready) return accept(ready);
      if (rev !== undefined && found.value.rev > rev) return accept('changed' as const);
      const message = await new Promise<RoomMessage | 'changed' | undefined>((resolve) => {
        const waiter = { room: roomId, after, ...(rev !== undefined ? { rev } : {}), resolve, timer: setTimeout(() => { waiters.delete(waiter); resolve(undefined); }, Math.max(0, timeoutMs)) };
        waiters.add(waiter);
      });
      // Access is re-checked at delivery: an agent removed while waiting gets nothing.
      if (message && !canSeeRoom(principal, rooms.get(roomId)!)) return refuse(404, 'room-not-found', `no room ${roomId} you can see`);
      return accept(message);
    },
    onMessage(listener) { listeners.add(listener); return { dispose: () => { listeners.delete(listener); } }; },
    onChange(listener) { changeListeners.add(listener); return { dispose: () => { changeListeners.delete(listener); } }; },
    react(principal, roomId, messageId, emoji) {
      const found = visible(principal, roomId);
      if (!found.ok) return found;
      const room = found.value;
      const m = typeof messageId === 'string' ? findMessage(room, messageId) : undefined;
      if (!m || m.fromKind === 'server' || room.deleted.has(m.id)) return refuse(404, 'message-not-found', `no message ${String(messageId)} to react to`);
      if (typeof emoji !== 'string' || !options.policy.reactions.picker.includes(emoji)) return refuse(400, 'bad-emoji', `emoji must be one of ${options.policy.reactions.picker.join(' ')}`);
      const byEmoji = room.reactions.get(m.id);
      const mine = byEmoji?.get(emoji)?.includes(principal.address) ?? false;
      if (!mine && !byEmoji?.has(emoji) && (byEmoji?.size ?? 0) >= options.policy.reactions.perMessageMax)
        return refuse(409, 'too-many-reactions', `a message holds at most ${options.policy.reactions.perMessageMax} different reactions`);
      if (principal.kind === 'human') { const joined = ensureJoined(principal, room); if (!joined.ok) return joined; }
      append({ type: mine ? 'reaction.removed' : 'reaction.added', room: room.id, message: m.id, emoji, by: principal.address, at: now() });
      return accept({ message: viewOf(room, m), added: !mine });
    },
    edit(principal, roomId, messageId, body) {
      const found = visible(principal, roomId);
      if (!found.ok) return found;
      const room = found.value;
      const m = typeof messageId === 'string' ? findMessage(room, messageId) : undefined;
      if (!m || room.deleted.has(m.id)) return refuse(404, 'message-not-found', `no message ${String(messageId)}`);
      if (m.from !== principal.address) return refuse(403, 'own-messages-only', 'you can edit only your own messages');
      const text = typeof body === 'string' ? body : '';
      if (!text.trim()) return refuse(400, 'body-empty', 'message is empty — delete it instead');
      if (text.length > lim.bodyMaxChars) return refuse(400, 'body-too-long', `message is ${text.length} chars (max ${lim.bodyMaxChars})`);
      append({ type: 'message.edited', room: room.id, message: m.id, body: text, by: principal.address, at: now() });
      return accept(viewOf(room, m));
    },
    remove(principal, roomId, messageId) {
      const found = visible(principal, roomId);
      if (!found.ok) return found;
      const room = found.value;
      const m = typeof messageId === 'string' ? findMessage(room, messageId) : undefined;
      if (!m || room.deleted.has(m.id)) return refuse(404, 'message-not-found', `no message ${String(messageId)}`);
      if (m.from !== principal.address) return refuse(403, 'own-messages-only', 'you can delete only your own messages');
      append({ type: 'message.deleted', room: room.id, message: m.id, by: principal.address, at: now() });
      if (m.shared && options.shelf) releaseAttachments(options.shelf, [`room:${room.id}:${m.id}`]);
      return accept(viewOf(room, m));
    },
    setTopic(principal, roomId, topic) {
      if (principal.kind !== 'human') return refuse(403, 'members-set-topic', 'a member sets the topic');
      const found = visible(principal, roomId);
      if (!found.ok) return found;
      const text = typeof topic === 'string' ? topic.trim() : '';
      if (text.length > options.policy.topicMaxChars) return refuse(400, 'topic-too-long', `topic is ${text.length} chars (max ${options.policy.topicMaxChars})`);
      const joined = ensureJoined(principal, found.value);
      if (!joined.ok) return joined;
      append({ type: 'room.topic', room: roomId, topic: text, by: principal.address, at: now() });
      appendMessage(found.value, { kind: 'system', from: 'server', fromKind: 'server', body: text ? `${principal.name ?? principal.address} set the topic: ${text}` : `${principal.name ?? principal.address} cleared the topic` });
      return accept(summary(found.value, principal));
    },
    pin(principal, roomId, messageId, pinned) {
      if (principal.kind !== 'human') return refuse(403, 'members-pin', 'a member pins a message');
      const found = visible(principal, roomId);
      if (!found.ok) return found;
      const room = found.value;
      const m = typeof messageId === 'string' ? findMessage(room, messageId) : undefined;
      if (!m || room.deleted.has(m.id) || m.fromKind === 'server') return refuse(404, 'message-not-found', `no message ${String(messageId)} to pin`);
      const has = room.pins.includes(m.id);
      if (pinned && !has && room.pins.length >= options.policy.pinsMax) return refuse(409, 'too-many-pins', `a room holds at most ${options.policy.pinsMax} pins`);
      if (pinned !== has) append({ type: pinned ? 'message.pinned' : 'message.unpinned', room: room.id, message: m.id, by: principal.address, at: now() });
      return accept(summary(room, principal));
    },
    changedSince(principal, roomId, rev) {
      const found = visible(principal, roomId);
      if (!found.ok) return found;
      const room = found.value;
      return accept({ rev: room.rev, messages: room.recent.filter((m) => (room.touched.get(m.id) ?? 0) > rev).map((m) => viewOf(room, m)) });
    },
    nudge(roomId) {
      const room = rooms.get(roomId);
      if (!room) return;
      room.rev += 1;
      for (const w of [...waiters]) if (w.room === roomId && w.rev !== undefined) { waiters.delete(w); clearTimeout(w.timer); w.resolve('changed'); }
    },
    roomState: (roomId) => rooms.get(roomId),
    dispose() { for (const w of waiters) { clearTimeout(w.timer); w.resolve(undefined); } waiters.clear(); listeners.clear(); },
  };
}
