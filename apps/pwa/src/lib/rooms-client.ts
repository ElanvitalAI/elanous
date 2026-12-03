// ROOMS-PWA-VIEW (내부 문서 `ELANOUS-ROOMS` §4-5) — the Rooms screen's data: the daemon's `/v1/rooms…` calls and the
// pure helpers the composer uses (@-mention autocomplete turns a picked name into a structured address — the server never
// guesses from free text). Product text is English.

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
  readonly thread?: string;
  /** ROOMS-CARD-APPROVAL: a decision card an agent asks the room. */
  readonly card?: { readonly kind: 'approval'; readonly options: readonly { readonly key: string; readonly label: string }[]; readonly decisionRef?: string };
  /** ROOMS-SLACK-LIKE overlays, as the daemon sees the line now. */
  readonly reactions?: Readonly<Record<string, readonly string[]>>;
  readonly editedAt?: number;
  readonly deleted?: true;
  readonly broadcast?: 'here' | 'channel';
}
export interface RoomCardAnswerView { readonly choice: string; readonly by: string; readonly byName?: string; readonly at: number }
export interface RoomsHome {
  readonly me: { readonly address: string; readonly name?: string };
  readonly spaces: readonly RoomSpaceView[];
  readonly rooms: readonly RoomSummaryView[];
  /** ROOMS-DM: people you can message, per org space. */
  readonly people?: Readonly<Record<string, readonly { readonly address: string; readonly name?: string }[]>>;
}
export interface RoomInviteCatalog {
  readonly agents: readonly { readonly address: string; readonly label: string; readonly runtime: string }[];
  readonly families: readonly string[];
  readonly reactions?: { readonly quick: readonly string[]; readonly picker: readonly string[] };
}
export interface RoomsPage {
  readonly lastSeq: number;
  readonly rev?: number;
  readonly messages: readonly RoomMessageView[];
  readonly working: readonly string[];
  readonly cards?: Readonly<Record<string, RoomCardAnswerView>>;
  /** Lines whose reactions/edit/deletion changed after the asked rev. */
  readonly changed?: readonly RoomMessageView[];
}

export interface RoomsFetcher { fetchJson<T = unknown>(path: string, init?: RequestInit): Promise<T> }

const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const room = (id: string): string => `/v1/rooms/${encodeURIComponent(id)}`;

export const roomsApi = {
  home: (c: RoomsFetcher) => c.fetchJson<RoomsHome>('/v1/rooms'),
  catalog: (c: RoomsFetcher) => c.fetchJson<RoomInviteCatalog>('/v1/rooms/agents'),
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
  post: (c: RoomsFetcher, id: string, body: string, to: readonly string[], replyTo?: string) =>
    c.fetchJson<{ message: RoomMessageView; routed: string[]; notInvited: string[] }>(`${room(id)}/messages`, post({ body, to, ...(replyTo ? { replyTo } : {}) })),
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
    c.fetchJson<{ card: string; answer: RoomCardAnswerView }>(`${room(id)}/cards/${encodeURIComponent(card)}`, post({ choice })),
  markRead: (c: RoomsFetcher, id: string, seq: number) => c.fetchJson<{ seq: number }>(`${room(id)}/read`, post({ seq })),
};

/** The short name people type after @: `agent:codex` → `codex`, `elan:mover` → `elan:mover`, `human:alice` → their name. */
export function mentionName(address: string, name?: string): string {
  if (address.startsWith('agent:')) return address.slice('agent:'.length);
  if (address.startsWith('@')) return address.slice(1);
  if (address.startsWith('human:')) return (name ?? address.slice('human:'.length)).replace(/\s+/g, '');
  return address;
}

/** The @-token being typed at the caret, or undefined. `hi @co|` → { start: 3, query: 'co' }. */
export function mentionQuery(text: string, caret: number): { readonly start: number; readonly query: string } | undefined {
  const before = text.slice(0, caret);
  const match = /(^|\s)@([A-Za-z0-9_.:-]*)$/.exec(before);
  if (!match) return undefined;
  return { start: before.length - match[2]!.length - 1, query: match[2]! };
}

export interface MentionCandidate { readonly address: string; readonly label: string; readonly kind: 'agent' | 'person' | 'broadcast'; readonly invited: boolean }

/** Candidates for a query: invited agents and members first, then agents that can still be invited. */
export function mentionCandidates(query: string, roomView: Pick<RoomSummaryView, 'agents' | 'members'>, catalog: RoomInviteCatalog | null, me?: string): MentionCandidate[] {
  const q = query.toLowerCase();
  const out: MentionCandidate[] = [];
  for (const a of roomView.agents) out.push({ address: a, label: catalog?.agents.find((c) => c.address === a)?.label ?? a, kind: 'agent', invited: true });
  for (const m of roomView.members) if (m.address !== me) out.push({ address: m.address, label: m.name ?? m.address, kind: 'person', invited: true });
  for (const b of ['here', 'channel'] as const) out.push({ address: `@${b}`, label: b, kind: 'broadcast', invited: true });
  for (const a of catalog?.agents ?? []) if (!roomView.agents.includes(a.address)) out.push({ address: a.address, label: a.label, kind: 'agent', invited: false });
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
