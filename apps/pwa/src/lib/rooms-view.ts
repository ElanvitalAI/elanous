// ROOMS-PWA-VIEW — pure view shaping for the room timeline (Slack-style): consecutive lines of one author within a few
// minutes form one group (one avatar and name), server lines stand alone, thread roots carry their reply count.
import type { RoomMessageView } from './rooms-client';

/** Two lines of the same author further apart than this start a new group (Slack's grouping window). */
export const ROOM_GROUP_WINDOW_MS = 5 * 60_000; // 출처: 내부 문서 `ELANOUS-ROOMS` §4-5 (Campfire/Slack message grouping)

export interface RoomMessageGroup { readonly key: string; readonly messages: readonly RoomMessageView[] }

export function groupRoomMessages(messages: readonly RoomMessageView[]): RoomMessageGroup[] {
  const groups: { key: string; messages: RoomMessageView[] }[] = [];
  for (const m of messages) {
    const last = groups.at(-1);
    const prev = last?.messages.at(-1);
    const joins = !!prev && prev.fromKind !== 'server' && m.fromKind !== 'server' && prev.from === m.from && m.at - prev.at <= ROOM_GROUP_WINDOW_MS;
    if (joins) last!.messages.push(m);
    else groups.push({ key: m.id, messages: [m] });
  }
  return groups;
}

/** Replies per thread root (messages whose `thread` names the root). */
export function threadReplyCounts(messages: readonly RoomMessageView[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const m of messages) if (m.thread) counts.set(m.thread, (counts.get(m.thread) ?? 0) + 1);
  return counts;
}

/** Keep unread messages unread while this room is open in a background tab. */
export function trackVisibleRoomReads(
  visibility: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>,
  markRead: (seq: number) => void,
): { observe: (seq: number) => void; dispose: () => void } {
  let latest = 0;
  const flush = () => {
    if (visibility.visibilityState === 'visible' && latest > 0) markRead(latest);
  };
  visibility.addEventListener('visibilitychange', flush);
  return {
    observe(seq) { latest = Math.max(latest, seq); flush(); },
    dispose() { visibility.removeEventListener('visibilitychange', flush); },
  };
}

// ── ROOMS-SLACK-LIKE ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Local calendar day of a timestamp (day separators). */
export function dayKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** «Today» · «Yesterday» · «Wednesday, December 2» (English UI). */
export function dayLabel(at: number, now: number): string {
  if (dayKey(at) === dayKey(now)) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (dayKey(at) === dayKey(yesterday.getTime())) return 'Yesterday';
  return new Date(at).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

/** The first line the viewer had not read when the room opened (the «New» divider), or undefined. */
export function firstUnreadSeq(lastSeq: number, unread: number | undefined): number | undefined {
  return unread && unread > 0 ? lastSeq - unread + 1 : undefined;
}

/** Lay changed lines (reactions · edits · deletions) over the timeline by id; new lines are not added here. */
export function mergeChanged<T extends { readonly id: string }>(messages: readonly T[], changed: readonly T[] | undefined): T[] {
  if (!changed?.length) return [...messages];
  const byId = new Map(changed.map((m) => [m.id, m] as const));
  return messages.map((m) => byId.get(m.id) ?? m);
}

/** Reaction chips: emoji · count · whether I reacted · who (names for the tooltip), in the order they first appeared. */
export function reactionChips(reactions: Readonly<Record<string, readonly string[]>> | undefined, me: string | undefined, nameOf: (address: string) => string): { emoji: string; count: number; mine: boolean; who: string }[] {
  return Object.entries(reactions ?? {}).filter(([, who]) => who.length > 0).map(([emoji, who]) => ({
    emoji, count: who.length, mine: !!me && who.includes(me), who: who.map(nameOf).join(', '),
  }));
}

/** Quick switcher: rooms whose title contains the query (case-insensitive), unread first, then most recent. */
export function quickSwitch<T extends { readonly title: string; readonly unread?: number; readonly lastAt: number }>(rooms: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  return rooms.filter((r) => !q || r.title.toLowerCase().includes(q))
    .sort((a, b) => (Number((b.unread ?? 0) > 0) - Number((a.unread ?? 0) > 0)) || b.lastAt - a.lastAt);
}

/** Arrow-up in an empty composer: my last line that is still there (not deleted, not a card). */
export function lastOwnMessage<T extends { readonly from: string; readonly deleted?: true; readonly card?: unknown }>(messages: readonly T[], me: string | undefined): T | undefined {
  return me ? [...messages].reverse().find((m) => m.from === me && !m.deleted && !m.card) : undefined;
}

/** A single source row for a council-room projection. Input order is the ledger order. */
export interface CouncilUtterance {
  readonly speaker: string;
  readonly at: string;
  readonly evidence: string;
  readonly prescription: string;
  readonly owner: string;
  readonly stage: string;
}

/**
 * Project a ledger into matching dialogue and 2D scene cues. The caller must supply
 * its approved redactor: raw ledger text must never be displayed by default.
 * Unknown speakers invalidate the meeting rather than inventing an identity.
 */
export function councilRoomView(rows: readonly CouncilUtterance[], redact: (text: string) => string): {
  status: 'empty' | 'meeting';
  turns: { speaker: string; at: string; stage: string; bubble: string }[];
  minutes: string[];
} {
  if (!rows.length || rows.some(row => !row.speaker.trim())) return { status: 'empty', turns: [], minutes: [] };
  const turns = rows.map(row => {
    const speaker = redact(row.speaker);
    const at = redact(row.at);
    const stage = redact(row.stage);
    const bubble = `${speaker} (${at}): ${redact(row.evidence)} · ${redact(row.prescription)} → ${redact(row.owner)}`;
    return { speaker, at, stage, bubble };
  });
  return { status: 'meeting', turns, minutes: turns.map(turn => turn.bubble) };
}
