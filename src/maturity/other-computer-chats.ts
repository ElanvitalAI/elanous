// CHATS-HQ-CHATS-IN-MAC-LIST — what the app's page and its window say to each other about the chats of another computer of the person.
// The page asks with a plain address (`elanous://hq-chats/<status|open|place|back|rows|again>?id=<a chat of the list>&left=<px>&count=<chats>`), the window answers with one event.
// The page gets names, times and «working» only: no address, no key, no words of a chat. The chat itself is the other computer's own page.
export const OTHER_CHATS_URL = 'elanous://hq-chats/';
export const OTHER_CHATS_EVENT = 'elanous-hq-chats';

export interface OtherChat {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** An answer is being written there now. */
  readonly working: boolean;
}
/** Why its chats are not here: the page says it in one line, so that a computer is never left out in silence. */
export const OTHER_WHYS = ['connecting', 'signed-out', 'no-address', 'bad-address', 'tailnet-off', 'hq-off', 'not-ready', 'device', 'busy', 'member'] as const;
export type OtherWhy = (typeof OTHER_WHYS)[number];
export interface OtherComputer {
  /** `company` and `own` never stand in one group. */
  readonly kind: 'company' | 'own';
  /** `off`: it did not answer. Its chats stay in the list as they were last seen. */
  readonly state: 'on' | 'off';
  /** When it answered last (ms); null = not since this app started. */
  readonly seenAt: number | null;
  readonly chats: readonly OtherChat[];
  /** The chat of that computer that lies beside the menu now. */
  readonly open: string | null;
  /** Not given: nothing is in the way. */
  readonly why?: OtherWhy;
}

/** The most chats one list of a computer gives (`GET /v1/sessions/store`). */
export const MOST_OTHER_CHATS = 300; // not-policy: the ceiling of that request

const CHAT_ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,199}$/u;
export const isChatId = (id: unknown): id is string => typeof id === 'string' && CHAT_ID.test(id);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The rows of an answer of `GET /v1/sessions/store`; null = that was no list. The first words of a chat (`preview`) are left there. */
export function otherChats(body: unknown): OtherChat[] | null {
  const rows = (body as { sessions?: unknown } | null)?.sessions;
  if (!Array.isArray(rows)) return null;
  return (rows as unknown[]).flatMap((row) => {
    const card = (row ?? {}) as Record<string, unknown>;
    return isChatId(card.id) ? [{ id: card.id, title: text(card.title), createdAt: text(card.createdAt), updatedAt: text(card.updatedAt), working: card.turn === 'running' }] : [];
  });
}

/** null = nothing to show: no such computer, or an app that does not know this. */
export function parseOtherComputer(detail: unknown): OtherComputer | null {
  const said = (detail ?? null) as Partial<Record<keyof OtherComputer, unknown>> | null;
  if (!said || !Array.isArray(said.chats)) return null;
  const chats = (said.chats as unknown[]).flatMap((row) => {
    const chat = (row ?? {}) as Record<string, unknown>;
    return isChatId(chat.id) ? [{ id: chat.id, title: text(chat.title), createdAt: text(chat.createdAt), updatedAt: text(chat.updatedAt), working: chat.working === true }] : [];
  });
  return { kind: said.kind === 'company' ? 'company' : 'own', state: said.state === 'on' ? 'on' : 'off', seenAt: typeof said.seenAt === 'number' ? said.seenAt : null, chats, open: isChatId(said.open) ? said.open : null, ...(OTHER_WHYS.includes(said.why as OtherWhy) ? { why: said.why as OtherWhy } : {}) };
}

export type OtherChatsAsk =
  | { readonly verb: 'status' }
  | { readonly verb: 'back' }
  /** The person pressed «Try again». */
  | { readonly verb: 'again' }
  | { readonly verb: 'place'; readonly left: number }
  /** The person wants to see this many: older ones come along from now on. */
  | { readonly verb: 'rows'; readonly count: number }
  | { readonly verb: 'open'; readonly id: string; readonly left: number };
export function otherChatsUrl(ask: OtherChatsAsk): string {
  const query = new URLSearchParams();
  if (ask.verb === 'open') query.set('id', ask.id);
  if (ask.verb === 'open' || ask.verb === 'place') query.set('left', String(Math.max(0, Math.round(ask.left))));
  if (ask.verb === 'rows') query.set('count', String(Math.min(MOST_OTHER_CHATS, ask.count)));
  return `${OTHER_CHATS_URL}${ask.verb}${query.size ? `?${query}` : ''}`;
}
export function parseOtherChatsUrl(url: string): OtherChatsAsk | null {
  if (!url.startsWith(OTHER_CHATS_URL)) return null;
  const [verb, search] = url.slice(OTHER_CHATS_URL.length).split('?');
  if (verb === 'status') return { verb };
  if (verb === 'back' || verb === 'again') return { verb };
  const query = new URLSearchParams(search ?? ''), count = Number(query.get('count') ?? NaN);
  if (verb === 'rows') return Number.isInteger(count) && count > 0 && count <= MOST_OTHER_CHATS ? { verb, count } : null;
  const id = query.get('id'), left = Number(query.get('left') ?? NaN);
  if (!Number.isFinite(left) || left < 0) return null;
  return verb === 'place' ? { verb, left } : verb === 'open' && isChatId(id) ? { verb, id, left } : null;
}
