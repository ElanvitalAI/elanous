// ROOMS-PWA-VIEW — pure view shaping for the room timeline (Slack-style): consecutive lines of one author within a few
// minutes form one group (one avatar and name), server lines stand alone, thread roots carry their reply count.
import { inMainTalk, isToolAsk, serverLine } from '../../../../src/rooms/room-talk';
import type { RoomLiveTurnView, RoomMessageView } from './rooms-client';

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

import type { RoomOptions, RoomView } from '../../../../src/council-room/view';

/** Project supplied rows without displaying any field before the caller's approved redactor. */
export function councilRoomView(
  rows: readonly CouncilUtterance[], redact: (text: string) => string,
  options: RoomOptions = { surface: 'pwa', dimension: '2d', mode: 'replay' },
): RoomView & { turns: (RoomView['turns'][number] & { stage: string })[] } {
  const base = { contract: 'view@1' as const, surface: options.surface, dimension: options.dimension, mode: options.mode };
  if (!rows.length || rows.some(row => !row.speaker.trim())) {
    return { ...base, status: 'empty', label: '회의 없음', seats: [], turns: [], minutes: [] };
  }
  const speakers = [...new Set(rows.map(row => row.speaker))];
  const seats = speakers.map((speaker, i) => {
    const angle = 2 * Math.PI * i / speakers.length;
    return { speaker: redact(speaker), position: options.dimension === '2d' ? [i, 0] : [Math.round(Math.cos(angle) * 1000) / 1000, 0, Math.round(Math.sin(angle) * 1000) / 1000] };
  });
  const turns = rows.map((row, i) => {
    const speaker = redact(row.speaker);
    const at = redact(row.at);
    const stage = redact(row.stage);
    const bubble = `${speaker} (${at}): ${redact(row.evidence)} · ${redact(row.prescription)} → ${redact(row.owner)}`;
    const point = options.redCells === undefined ? undefined : options.redCells.includes(row.stage) ? stage : null;
    return { order: i + 1, speaker, at, stage, bubble, point };
  });
  return { ...base, status: 'meeting', label: '', seats, turns, minutes: turns.map(turn => turn.bubble) };
}

// ── ROOMS-ONE-PERSON-AND-BOTS (내부 문서 `ELANOUS-ROOMS` §8) ───────────────────────────────────────────────────

/** What one bot did for a line that called several: its answer, or why there is none. */
export interface RoomWorkPart { readonly agent: string; readonly state: RoomLiveTurnView['state']; readonly answer?: RoomMessageView; readonly text?: string; readonly why?: string; readonly debate?: boolean }
/** One line that called several bots: they answer one after the other, and the room keeps one card for it. */
export interface RoomWork { readonly trigger: RoomMessageView; readonly parts: readonly RoomWorkPart[]; readonly active: boolean; readonly combined?: RoomMessageView }

/** The work of the lines that called two bots or more, by the calling line's id. Built from the lines and the live view, so a
 *  reopened room shows the same cards. */
export function roomWorks(messages: readonly RoomMessageView[], live: readonly RoomLiveTurnView[]): Map<string, RoomWork> {
  const out = new Map<string, RoomWork>();
  for (const trigger of messages) {
    if (trigger.fromKind !== 'human' || trigger.thread) continue;
    const bots = (trigger.to ?? []).filter((a) => a.startsWith('bot:'));
    if (bots.length < 2) continue;
    const replies = messages.filter((m) => m.replyTo === trigger.id && m.fromKind !== 'human');
    const debate = live.filter((t) => t.trigger === trigger.id && t.debate);
    if (debate.length) {
      const decision = replies.find((m) => m.kind === 'answer' && !m.deleted);
      const parts: RoomWorkPart[] = debate.map((t, i) => ({ agent: t.agent, state: t.state, debate: true, ...(t.text ? { text: t.text } : {}), ...(i === debate.length - 1 && decision ? { answer: decision } : {}) }));
      out.set(trigger.id, { trigger, parts, active: parts.some((p) => p.state === 'waiting' || p.state === 'working') });
      continue;
    }
    const parts = bots.map((agent): RoomWorkPart => {
      const answer = replies.find((m) => m.from === agent && m.kind === 'answer' && !m.card && !m.deleted);
      const now = live.find((t) => t.trigger === trigger.id && t.agent === agent);
      const lines = replies.filter((m) => m.fromKind === 'server').map((m) => serverLine(m.body));
      const failed = lines.find((l) => l?.kind === 'failed' && l.agent === agent);
      // The words so far can arrive a moment before the line that says it was stopped: the live state already knows.
      const stopped = now?.state === 'stopped' || lines.some((l) => l?.kind === 'stopped' && l.agents.includes(agent));
      const state = answer ? (stopped ? 'stopped' : 'done') : now?.state ?? (stopped ? 'stopped' : 'failed');
      return { agent, state, ...(answer ? { answer } : {}), ...(now?.text ? { text: now.text } : {}), ...(failed?.kind === 'failed' ? { why: failed.why } : {}) };
    });
    const combined = [...replies].reverse().find(m => m.kind === 'answer' && m.fromKind === 'server' && !m.deleted && (m.joins?.length ?? 0) >= 2);
    if (/토론|debate/i.test(trigger.body)) {
      const answers = replies.filter((m) => bots.includes(m.from) && m.kind === 'answer' && !m.card && !m.deleted)
        .map((answer): RoomWorkPart => ({ agent: answer.from, state: 'done', answer }));
      const pending = live.filter((t) => t.trigger === trigger.id && bots.includes(t.agent) && (t.state === 'working' || t.state === 'waiting'))
        .map((turn): RoomWorkPart => ({ agent: turn.agent, state: turn.state, ...(turn.text ? { text: turn.text } : {}) }));
      const terminal = parts.filter((part) => part.why || part.state === 'stopped')
        .map((part): RoomWorkPart => ({ agent: part.agent, state: part.state, ...(part.why ? { why: part.why } : {}) }));
      const debateParts = [...answers, ...pending, ...terminal];
      out.set(trigger.id, { trigger, parts: debateParts.length ? debateParts : parts, active: pending.length > 0, ...(combined ? { combined } : {}) });
    } else {
      out.set(trigger.id, { trigger, parts, active: parts.some((p) => p.state === 'waiting' || p.state === 'working'), ...(combined ? { combined } : {}) });
    }
  }
  return out;
}

/** The answer that stands open in the talk: the last one there is. The others are folded into the card. */
export function openAnswer(work: RoomWork): RoomMessageView | undefined {
  return work.active ? undefined : work.combined ?? [...work.parts].reverse().find((p) => p.answer)?.answer;
}

/** The card of a bot's question says itself what was answered; the server's line about it would say it twice. */
export function withoutAskAnswers(messages: readonly RoomMessageView[]): readonly RoomMessageView[] {
  const asks = new Set(messages.filter(isToolAsk).map((m) => m.id));
  return asks.size ? messages.filter((m) => !(m.fromKind === 'server' && m.replyTo && asks.has(m.replyTo))) : messages;
}

/** The main talk of a room of several people: threads stay closed, but the open answer of a line that called several bots stands under its card, as in a one-person room. */
export function sharedLines(messages: readonly RoomMessageView[], works: ReadonlyMap<string, RoomWork>): RoomMessageView[] {
  return messages.filter((m) => { const work = m.replyTo ? works.get(m.replyTo) : undefined; return !m.thread || (!!work && !work.combined && openAnswer(work)?.id === m.id); });
}

/** What a work card already holds is no reply to open a thread for. */
export function withoutCardWork(messages: readonly RoomMessageView[], works: ReadonlyMap<string, RoomWork>): RoomMessageView[] {
  return messages.filter((m) => m.fromKind === 'human' || !!m.card || !m.replyTo || !works.has(m.replyTo));
}

/** The talk of a one-person room: every line but thread talk, without what a work card already holds. */
export function talkLines(messages: readonly RoomMessageView[], works: ReadonlyMap<string, RoomWork>): RoomMessageView[] {
  return messages.filter((m) => {
    if (!inMainTalk(m)) return false;
    const work = m.replyTo ? works.get(m.replyTo) : undefined;
    return !work || m.fromKind === 'human' || !!m.card || (!work.combined && openAnswer(work)?.id === m.id);
  });
}

/** Whom a line without an @ goes to: the bot that spoke last, else the first one here. */
export function nextBot(messages: readonly RoomMessageView[], bots: readonly string[]): string | undefined {
  return [...messages].reverse().find((m) => m.fromKind === 'agent' && inMainTalk(m) && bots.includes(m.from))?.from ?? bots[0];
}

/** The first words of an answer, for one line of a card (no marks of the writing, no drawn block). */
export function firstWords(body: string): string {
  const line = body.replace(/```[\s\S]*?(```|$)/g, ' ').split('\n').filter((l) => !/^\s*\|/.test(l)).map((l) => l.replace(/^\s*(?:[>#*-]+\s+|\d+\.\s+)*/, '').replace(/[*_`]/g, '').trim()).find((l) => l.length > 1) ?? '';
  return line.slice(0, 140);
}
