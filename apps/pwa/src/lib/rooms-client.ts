// ROOMS-PWA-VIEW (내부 문서 `ELANOUS-ROOMS` §4-5) — the Rooms screen's data: the daemon's `/v1/rooms…` calls and the
// pure helpers the composer uses (@-mention autocomplete turns a picked name into a structured address — the server never
// guesses from free text). Product text is English.

import { whereAsked } from './finger-needed';
import type { AskWords } from '../../../../src/acp/ask-in-words';
import type { ScheduleProposal } from '../../../../src/domains/chat-schedule-types';
import type { DrawingChange } from '../../../../src/design/drawing-change';
import type { SharedThing } from '../../../../src/share/shared-thing';

export interface RoomSpaceView { readonly id: string; readonly name: string }
export interface RoomSummaryView {
  readonly id: string;
  readonly space: string;
  readonly title: string;
  readonly lastSeq: number;
  readonly lastAt: number;
  readonly members: readonly { readonly address: string; readonly name?: string }[];
  readonly agents: readonly string[];
  readonly unread?: number;
  readonly paused?: string;
  readonly topic?: string;
  readonly pins?: readonly string[];
  readonly rev?: number;
  /** ROOMS-DM: the participants of a direct message. */
  readonly dm?: readonly string[];
}
export interface RoomMessageView {
  readonly id: string;
  readonly seq: number;
  readonly at: number;
  readonly kind: 'say' | 'answer' | 'system';
  readonly from: string;
  readonly fromKind: 'human' | 'agent' | 'server';
  readonly fromName?: string;
  readonly body: string;
  readonly to?: readonly string[];
  readonly replyTo?: string;
  /** Answer IDs combined by a room synthesis, when present. */
  readonly joins?: readonly string[];
  readonly thread?: string;
  /** ROOMS-CARD-APPROVAL: a decision card an agent asks the room. */
  /** ROOMS-SENTENCE-BECOMES-AUTOMATION: work that repeats, prepared by a bot; the chat's own card sets, changes and stops it. */
  readonly schedule?: ScheduleProposal;
  readonly scheduleRefused?: string;
  readonly card?: { readonly kind: 'approval'; readonly options: readonly { readonly key: string; readonly label: string }[]; readonly decisionRef?: string };
  /** ROOMS-SLACK-LIKE overlays, as the daemon sees the line now. */
  readonly reactions?: Readonly<Record<string, readonly string[]>>;
  readonly editedAt?: number;
  readonly deleted?: true;
  readonly broadcast?: 'here' | 'channel';
  /** SHARE-INTO-CHAT-AND-ROOM: things shared into the room, drawn as cards. */
  readonly shared?: readonly SharedThing[];
  /** ROOMS-BOT-TOOLS: drawings this answer changed, each with its way back. */
  readonly drawings?: readonly DrawingChange[];
}
export interface RoomCardAnswerView { readonly choice: string; readonly by: string; readonly byName?: string; readonly at: number }
export interface RoomsHome {
  readonly me: { readonly address: string; readonly name?: string };
  readonly spaces: readonly RoomSpaceView[];
  readonly rooms: readonly RoomSummaryView[];
  /** A bot may read the page beside the talk when asked about it. Missing = an older service: it may not. */
  readonly readsPageBeside?: boolean;
  /** ROOMS-DM: people you can message, per org space. */
  readonly people?: Readonly<Record<string, readonly { readonly address: string; readonly name?: string }[]>>;
}
export interface RoomAgentView {
  readonly address: string;
  readonly label: string;
  readonly runtime: string;
  /** What the bot is for, in one line (the bot's own description). */
  readonly about?: string;
  /** One of the person's own bots. */
  readonly bot?: true;
  /** The person turned it off: it stays named in old lines and cannot be called. */
  readonly off?: true;
}
/** The one list of bots (GET /v1/personas), as the chat and the bots page read it. */
interface BotRow { readonly personaId: string; readonly displayName: string; readonly description?: string; readonly bot?: { readonly callableBy?: string; readonly enabled?: boolean } }
/** One agent's part of the work a line started (the server's live view; the finished answer is a line of its own). */
export interface RoomLiveTurnView { readonly debate?: boolean; readonly trigger: string; readonly agent: string; readonly state: 'waiting' | 'working' | 'done' | 'failed' | 'stopped'; readonly text?: string;
  /** The name of the tool it uses now. */
  readonly doing?: string;
  /** The question that waits for the owner: its card, and what would be done. Only while it waits. */
  readonly asks?: { readonly card: string; readonly detail: string; readonly plain?: AskWords } }
export interface RoomInviteCatalog {
  readonly agents: readonly RoomAgentView[];
  readonly families: readonly string[];
  readonly reactions?: { readonly quick: readonly string[]; readonly picker: readonly string[] };
}
export interface RoomsPage {
  readonly lastSeq: number;
  readonly rev?: number;
  readonly messages: readonly RoomMessageView[];
  readonly working: readonly string[];
  readonly cards?: Readonly<Record<string, RoomCardAnswerView>>;
  readonly live?: readonly RoomLiveTurnView[];
  /** Lines whose reactions/edit/deletion changed after the asked rev. */
  readonly changed?: readonly RoomMessageView[];
}

export interface RoomsFetcher { fetchJson<T = unknown>(path: string, init?: RequestInit): Promise<T> }

const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const room = (id: string): string => `/v1/rooms/${encodeURIComponent(id)}`;

export const roomsApi = {
  home: (c: RoomsFetcher) => c.fetchJson<RoomsHome>('/v1/rooms'),
  catalog: (c: RoomsFetcher) => c.fetchJson<RoomInviteCatalog>('/v1/rooms/agents'),
  bots: async (c: RoomsFetcher): Promise<RoomAgentView[]> => {
    const { personas } = await c.fetchJson<{ personas?: readonly BotRow[] }>('/v1/personas');
    return (personas ?? []).filter((p) => p.bot).map((p) => {
      // «다나 · 코치» is a name and what it does: people call the name.
      const [name, ...role] = p.displayName.split(' · ');
      const about = [role.join(' · '), p.description?.trim().split('\n')[0]].filter(Boolean).join(' · ');
      return { address: `bot:${p.personaId}`, label: name!.trim() || p.displayName, runtime: 'persona', bot: true as const, ...(about ? { about } : {}), ...(p.bot?.enabled === false ? { off: true as const } : {}) };
    });
  },
  stop: (c: RoomsFetcher, id: string, message?: string) => c.fetchJson<{ stopped: number }>(`${room(id)}/stop`, post(message ? { message } : {})),
  /** The Automations that are on in this room, from the one ledger of Automations. */
  automations: async (c: RoomsFetcher, id: string) => (await c.fetchJson<{ automations: readonly { id: string; title: string }[] }>(`${room(id)}/automations`)).automations,
  openDm: (c: RoomsFetcher, withAddress: string) => c.fetchJson<{ room: RoomSummaryView }>('/v1/rooms/dms', post({ with: withAddress })),
  create: (c: RoomsFetcher, space: string, title: string) => c.fetchJson<{ room: RoomSummaryView }>('/v1/rooms', post({ space, title })),
  get: (c: RoomsFetcher, id: string) => c.fetchJson<{ room: RoomSummaryView; working: string[] }>(room(id)),
  messages: (c: RoomsFetcher, id: string, after?: number, waitMs?: number, limit?: number, rev?: number) => {
    const q = new URLSearchParams();
    if (rev !== undefined) q.set('rev', String(rev));
    if (after !== undefined) q.set('after', String(after));
    if (limit !== undefined) q.set('limit', String(limit));
    if (waitMs !== undefined) q.set('waitMs', String(waitMs));
    const qs = q.toString();
    return c.fetchJson<RoomsPage>(`${room(id)}/messages${qs ? `?${qs}` : ''}`);
  },
  post: (c: RoomsFetcher, id: string, body: string, to: readonly string[], replyTo?: string, only?: { readonly shared?: readonly SharedThing[] }, beside = false) =>
    c.fetchJson<{ message: RoomMessageView; routed: string[]; notInvited: string[] }>(`${room(id)}/messages`, post({ body, to, ...(replyTo ? { replyTo } : {}), ...(only ? { only: true, ...(only.shared ? { shared: only.shared } : {}) } : {}), ...(beside ? { beside } : {}) })),
  share: (c: RoomsFetcher, id: string, body: string, to: readonly string[], shared: readonly SharedThing[]) =>
    c.fetchJson<{ message: RoomMessageView; routed: string[]; notInvited: string[] }>(`${room(id)}/messages`, post({ body, to, shared })),
  invite: (c: RoomsFetcher, id: string, agent: string) => c.fetchJson<{ room: RoomSummaryView }>(`${room(id)}/agents`, post({ agent })),
  remove: (c: RoomsFetcher, id: string, agent: string) => c.fetchJson<{ room: RoomSummaryView }>(`${room(id)}/agents/${encodeURIComponent(agent)}`, { method: 'DELETE' }),
  join: (c: RoomsFetcher, id: string) => c.fetchJson<{ room: RoomSummaryView }>(`${room(id)}/join`, post({})),
  react: (c: RoomsFetcher, id: string, message: string, emoji: string) =>
    c.fetchJson<{ message: RoomMessageView; added: boolean }>(`${room(id)}/messages/${encodeURIComponent(message)}/reactions`, post({ emoji })),
  edit: (c: RoomsFetcher, id: string, message: string, body: string) =>
    c.fetchJson<{ message: RoomMessageView }>(`${room(id)}/messages/${encodeURIComponent(message)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body }) }),
  removeMessage: (c: RoomsFetcher, id: string, message: string) =>
    c.fetchJson<{ message: RoomMessageView }>(`${room(id)}/messages/${encodeURIComponent(message)}`, { method: 'DELETE' }),
  setTopic: (c: RoomsFetcher, id: string, topic: string) => c.fetchJson<{ room: RoomSummaryView }>(`${room(id)}/topic`, post({ topic })),
  pin: (c: RoomsFetcher, id: string, message: string, pinned: boolean) => c.fetchJson<{ room: RoomSummaryView }>(`${room(id)}/pins`, post({ message, pinned })),
  answerCard: (c: RoomsFetcher, id: string, card: string, choice: string) =>
    c.fetchJson<{ card: string; answer: RoomCardAnswerView }>(`${room(id)}/cards/${encodeURIComponent(card)}`, post({ choice, ...whereAsked() })),
  markRead: (c: RoomsFetcher, id: string, seq: number) => c.fetchJson<{ seq: number }>(`${room(id)}/read`, post({ seq })),
};

/** The short name people type after @: `agent:codex` → `codex`, `elan:mover` → `elan:mover`, `human:alice` → their name. */
export function mentionName(address: string, name?: string): string {
  if (address.startsWith('agent:')) return address.slice('agent:'.length);
  if (address.startsWith('@')) return address.slice(1);
  if (address.startsWith('bot:') && name && name !== address) return name.replace(/\s+/g, '');
  if (address.startsWith('human:')) return (name ?? address.slice('human:'.length)).replace(/\s+/g, '');
  return address;
}

/** The @-token being typed at the caret, or undefined. `hi @co|` → { start: 3, query: 'co' }. */
export function mentionQuery(text: string, caret: number): { readonly start: number; readonly query: string } | undefined {
  const before = text.slice(0, caret);
  const match = /(^|\s)@([\p{L}\p{N}_.:-]*)$/u.exec(before);
  if (!match) return undefined;
  return { start: before.length - match[2]!.length - 1, query: match[2]! };
}

export interface MentionCandidate { readonly address: string; readonly label: string; readonly about?: string; readonly kind: 'agent' | 'person' | 'broadcast'; readonly invited: boolean }

/** Candidates for a query: invited agents and members first, then agents that can still be invited. */
/** `alone`: nobody else is in the room, so there is nobody to tell with @here. */
export function mentionCandidates(query: string, roomView: Pick<RoomSummaryView, 'agents' | 'members'>, catalog: RoomInviteCatalog | null, me?: string, alone = false): MentionCandidate[] {
  const q = query.toLowerCase();
  const out: MentionCandidate[] = [];
  for (const a of roomView.agents) {
    const known = catalog?.agents.find((c) => c.address === a);
    if (!known?.off) out.push({ address: a, label: known?.label ?? a, kind: 'agent', invited: true, ...(known?.about ? { about: known.about } : {}) });
  }
  for (const m of roomView.members) if (m.address !== me) out.push({ address: m.address, label: m.name ?? m.address, kind: 'person', invited: true });
  if (!alone) for (const b of ['here', 'channel'] as const) out.push({ address: `@${b}`, label: b, kind: 'broadcast', invited: true });
  for (const a of catalog?.agents ?? []) if (!roomView.agents.includes(a.address) && !a.off) out.push({ address: a.address, label: a.label, kind: 'agent', invited: false, ...(a.about ? { about: a.about } : {}) });
  return out.filter((c) => !q || mentionName(c.address, c.label).toLowerCase().startsWith(q) || c.label.toLowerCase().startsWith(q));
}

/** Replace the @-token at the caret with `@name ` and add the address to the structured addressees. */
export function applyMention(text: string, caret: number, candidate: MentionCandidate, to: readonly string[]): { readonly text: string; readonly caret: number; readonly to: readonly string[] } {
  const q = mentionQuery(text, caret);
  if (!q) return { text, caret, to };
  const token = `@${mentionName(candidate.address, candidate.label)} `;
  const next = text.slice(0, q.start) + token + text.slice(caret);
  // @here / @channel live in the text (the server reads them); only people and agents become structured addressees.
  const keep = candidate.kind === 'broadcast' || to.includes(candidate.address);
  return { text: next, caret: q.start + token.length, to: keep ? to : [...to, candidate.address] };
}

/** Addressees still named in the text (a deleted @name drops its address). */
export function keepNamed(text: string, to: readonly string[], names: ReadonlyMap<string, string>): string[] {
  return to.filter((address) => text.includes(`@${mentionName(address, names.get(address))}`));
}

/** The bots a line names, in the order they stand in it. A name may be typed by hand and may carry a Korean ending («@다나야»);
 *  of two names that both fit, the longer one is meant. */
export function botsNamed(text: string, bots: readonly { readonly address: string; readonly label: string }[]): string[] {
  const tokens = bots.flatMap((b) => [mentionName(b.address, b.label), b.address, b.address.slice('bot:'.length)].map((token) => ({ token: token.toLowerCase(), address: b.address })))
    .filter((t) => t.token).sort((a, b) => b.token.length - a.token.length);
  const lower = text.toLowerCase();
  const out: string[] = [];
  for (const at of lower.matchAll(/(^|[\s(,])@/g)) {
    const rest = lower.slice(at.index + at[0].length);
    const hit = tokens.find(({ token }) => rest.startsWith(token) && !(/[a-z0-9]$/.test(token) && /^[a-z0-9_-]/.test(rest.slice(token.length))));
    if (hit && !out.includes(hit.address)) out.push(hit.address);
  }
  return out;
}

export function senderLabel(m: Pick<RoomMessageView, 'from' | 'fromKind' | 'fromName'>, catalog: RoomInviteCatalog | null): string {
  if (m.fromKind === 'server') return 'Elanous';
  if (m.fromKind === 'agent') return catalog?.agents.find((a) => a.address === m.from)?.label ?? m.from;
  return m.fromName ?? m.from.replace(/^human:/, '');
}

/** Error text from the daemon's JSON error (fetchJson throws with the body in the message). */
export function roomsErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const m = /"message":"([^"]+)"/.exec(raw);
  return m ? m[1]! : raw;
}

/** Card ids a page's new lines point at (an answer line replies to its card) whose answer this view does not know yet. */
export function cardsToRefresh(page: readonly RoomMessageView[], known: readonly RoomMessageView[], answers: Readonly<Record<string, unknown>>): RoomMessageView[] {
  const cards = new Map(known.filter((m) => m.card).map((m) => [m.id, m] as const));
  const out = new Map<string, RoomMessageView>();
  for (const m of page) { const c = m.replyTo ? cards.get(m.replyTo) : undefined; if (c && !answers[c.id]) out.set(c.id, c); }
  return [...out.values()];
}

/** ROOMS-DM: the other side of a direct message (for its sidebar line). */
export function dmPeer(room: Pick<RoomSummaryView, 'dm'>, me: string | undefined): string | undefined {
  return room.dm?.find((a) => a !== me);
}

/** This device remembers that the viewer belongs to an enterprise space (the desktop rail shows Rooms for them). */
export const ROOMS_ENTERPRISE_KEY = 'elanous.rooms.enterprise';
export const hasEnterpriseSpace = (spaces: readonly { readonly id: string }[]): boolean => spaces.some((s) => s.id.startsWith('org:'));
