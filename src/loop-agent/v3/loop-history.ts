// LOOP-VIEW-HISTORY (CEO 12-01 18:0x «루프 에이전트는 현재 탭에 보이는 화면을 더 히스토리로 잘 표현해주세요. 스크롤되면서»): the loop agent
// tab (`eln loop view <agent>`) shows one time-ordered history under its fixed header — every tick's observe → judgement (its why ·
// refs) → action (rights result · rc) → result, mail in and out, the bus, incidents, the first line of an error, and the stall mark.
// Oldest at the top, newest at the bottom (a log reads down); new entries join the end and the window follows them unless the
// person scrolled up — then it stays where it is and says «새 항목 N».
//
// Pure. The facts are the `eln loop dump` collector's (loop-dump-cli.ts runLoopDump → AgentDump · no second collector) ⊕ the tab's
// own conversation thread (loop-tab-talk.ts threadRows). Scroll keys share src/els/list-scroll.ts (splitKeys · wheelStep).
import { splitKeys, wheelStep } from '../../els/list-scroll.js';
import type { AgentDump } from './loop-dump.js';
import type { ThreadRow } from './loop-tab-talk.js';

export type HistoryTone = 'ok' | 'warn' | 'error' | 'plain';
export interface HistoryEntry {
  /** Stable identity across refreshes (source ⊕ time ⊕ id) — «새 항목 N» counts keys not seen before. */
  readonly key: string;
  readonly at: string;
  readonly tone: HistoryTone;
  /** The first line carries the time; the rest are indented detail (why · refs · error). */
  readonly lines: readonly string[];
}

/** The parts of a dump the history reads (a dump from an older host may lack the scale line). */
export type HistoryDump = Pick<AgentDump, 'at' | 'timeline' | 'inbox' | 'incidents' | 'lastTick' | 'blocker' | 'stallSuspect'> & { readonly scale?: string | null };

const one = (text: string | null | undefined): string => (text ?? '').replace(/\s+/gu, ' ').trim();
const firstLine = (text: string | null | undefined): string => (text ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
const ms = (iso: string): number => { const t = Date.parse(iso); return Number.isFinite(t) ? t : 0; };

/** «12-01 08:40» in `timeZone` (default: the process zone). */
export function historyStamp(iso: string, timeZone?: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, ...(timeZone ? { timeZone } : {}) })
    .formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

const SOURCE_LABEL: Readonly<Record<AgentDump['timeline'][number]['source'], string>> = { journal: '행동', case: '판단', exec: '실행', fire: '발화' };
const BAD = new Set(['failed', 'denied', 'exception', 'timeout', 'refused']);
// memo-skipped is a finished neutral window and keeps the plain tone.
const WARN = new Set(['deferred', 'retry-wait', 'stale-skipped']);

/** The history, oldest first. `thread` = the tab's conversation (CROWN / seats ↔ the agent) · `address` = the agent's mail address. */
export function historyEntries(d: HistoryDump, address: string, thread: readonly ThreadRow[] | null, timeZone?: string): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  const at = (iso: string): string => historyStamp(iso, timeZone);
  for (const r of d.timeline) {
    const bad = BAD.has(r.status) || r.status.startsWith('rc=') || (r.rc !== null && r.rc !== 0);
    const lines = [`${at(r.at)} ${SOURCE_LABEL[r.source]} ${r.status} · ${one(r.what)}`,
      ...(one(r.why) ? [`      근거 ${one(r.why)}`] : []),
      ...(r.refs.length ? [`      ref ${r.refs.join(' · ')}`] : []),
      ...(r.error ? [`      ✕ ${firstLine(r.error)}`] : [])];
    out.push({ key: `${r.source}:${r.at}:${r.what}`, at: r.at, tone: bad ? 'error' : WARN.has(r.status) ? 'warn' : r.status === 'acted' || r.status === 'ok' || r.status === 'done' ? 'ok' : 'plain', lines });
  }
  const mail = new Map<number, HistoryEntry>();
  for (const m of d.inbox.unreadRows) mail.set(m.id, { key: `mail:${m.id}`, at: m.at, tone: 'warn', lines: [`${at(m.at)} ← ${m.peer}${m.kind ? ` [${m.kind}]` : ''} #${m.id} (미답): ${one(m.body)}`] });
  for (const m of d.inbox.sent) mail.set(m.id, { key: `mail:${m.id}`, at: m.at, tone: 'plain', lines: [`${at(m.at)} → ${m.peer}${m.kind ? ` [${m.kind}]` : ''} #${m.id}: ${one(m.body)}`] });
  const answered = new Set((thread ?? []).filter((r) => r.replyTo !== null).map((r) => r.replyTo!));
  for (const r of thread ?? []) {
    const mine = r.from.toUpperCase() === address.toUpperCase();
    mail.set(r.id, { key: `mail:${r.id}`, at: r.at, tone: mine || answered.has(r.id) ? 'plain' : 'warn',
      lines: [mine ? `${at(r.at)} → ${r.to} #${r.id}: ${one(r.body)}` : `${at(r.at)} ← ${r.from} #${r.id}${answered.has(r.id) ? '' : ' (답 기다림)'}: ${one(r.body)}`] });
  }
  out.push(...mail.values());
  for (const s of d.inbox.bus) {
    out.push({ key: `bus:${s.at}:${s.channel ?? ''}`, at: s.at, tone: s.refused ? 'error' : 'plain',
      lines: [s.refused ? `${at(s.at)} 말 ✕ 거부 ${one(s.refused)}` : `${at(s.at)} 말 ${s.channel ?? ''}: ${one(s.text ?? s.message)}`] });
  }
  for (const i of d.incidents ?? []) {
    out.push({ key: `incident:${i.key}:${i.state}`, at: i.since, tone: i.state === 'resolved' ? 'plain' : 'error', lines: [`${at(i.since)} 사건 ${i.severity} ${i.key} · ${i.state}${one(i.detail) ? ` · ${one(i.detail)}` : ''}`] });
  }
  if (d.lastTick?.at) {
    const t = d.lastTick;
    const tally = [`행동 ${t.acted.length}`, ...(t.refused.length ? [`거절 ${t.refused.length}`] : []), ...(t.failed.length ? [`실패 ${t.failed.length}`] : []), ...(t.deferred.length ? [`보류 ${t.deferred.length}`] : [])];
    out.push({ key: `tick:${t.at}`, at: t.at!, tone: t.failed.length ? 'error' : t.kpiOk === false ? 'warn' : 'ok',
      lines: [`${at(t.at!)} 틱 · ${tally.join(' · ')}${t.kpiLine ? ` · KPI ${t.kpiOk === false ? '✕' : t.kpiOk ? '✓' : '?'} ${one(t.kpiLine)}` : ''}`,
        ...t.failed.slice(0, 3).map((f) => `      ✕ ${firstLine(f)}`)] });
  }
  out.sort((a, b) => ms(a.at) - ms(b.at));
  // the stall mark sits at the end (it is about now) — keyed by its cause, so it is «new» once, not on every refresh
  if (d.blocker.code !== 'ok') out.push({ key: `state:${d.blocker.code}`, at: d.at, tone: d.blocker.code === 'stalled' || d.blocker.code === 'failed' || d.blocker.code === 'broken' ? 'error' : 'warn',
    lines: [`${at(d.at)} ${d.blocker.code === 'stalled' ? '⏸ 멈춤' : '⚠ 막힘'} · ${one(d.blocker.line)}`] });
  // keyed once (its text carries minutes that change every refresh — not a new entry each time)
  if (d.stallSuspect) out.push({ key: 'suspect', at: d.at, tone: 'warn', lines: [`${at(d.at)} ⚠ 멈춤 의심 · ${one(d.stallSuspect)}`] });
  return out;
}

/** «스케일: …» — the scale-out dispatcher's line when the dump carries one (JUDGE-SCALE-OUT-WIRE) · null = none. */
export const historyScaleLine = (d: Pick<HistoryDump, 'scale'> | null): string | null => (d?.scale ? `스케일: ${one(d.scale)}` : null);

// ── scroll: follow the end until the person scrolls up ─────────────────────────────────────────────────────────────

export interface HistoryScroll {
  /** First shown line (ignored while following). */
  readonly top: number;
  /** true = the window stays on the newest lines. */
  readonly follow: boolean;
  /** Entry keys known when the person left the end — anything else is «새 항목». */
  readonly seen: ReadonlySet<string>;
}
export const initialHistoryScroll: HistoryScroll = { top: 0, follow: true, seen: new Set() };

/** The shown window of `total` lines in `rows` rows · `fresh` = entries the person has not seen (0 while following). */
export function historyWindow(s: HistoryScroll, total: number, rows: number, keys: readonly string[]): { top: number; fresh: number } {
  const bottom = Math.max(0, total - Math.max(1, rows));
  if (s.follow) return { top: bottom, fresh: 0 };
  return { top: Math.max(0, Math.min(s.top, bottom)), fresh: keys.filter((k) => !s.seen.has(k)).length };
}

/**
 * One key chunk → the next scroll state, or null when no key in it scrolls (the caller then treats it as typing).
 * `letters` = j k g G Space also scroll (a tab without an input line); a talking tab scrolls only with ↑↓ PgUp PgDn Home End and the wheel.
 */
export function historyKey(s: HistoryScroll, chunk: string, total: number, rows: number, keys: readonly string[], letters: boolean): HistoryScroll | null {
  const page = Math.max(1, rows);
  const bottom = Math.max(0, total - page);
  let top = historyWindow(s, total, rows, keys).top;
  let follow = s.follow;
  let used = false;
  for (const key of splitKeys(chunk)) {
    const wheel = wheelStep(key);
    let next: number | 'end' | null = null;
    if (wheel) next = top + wheel;
    else if (key === '\u001b[A' || (letters && key === 'k')) next = top - 1;
    else if (key === '\u001b[B' || (letters && key === 'j')) next = top + 1;
    else if (key === '\u001b[5~') next = top - page;
    else if (key === '\u001b[6~' || (letters && key === ' ')) next = top + page;
    else if (key === '\u001b[H' || key === '\u001b[1~' || key === '\u001bOH' || (letters && key === 'g')) next = 0;
    else if (key === '\u001b[F' || key === '\u001b[4~' || key === '\u001bOF' || (letters && key === 'G')) next = 'end';
    if (next === null) continue;
    used = true;
    if (next === 'end') { top = bottom; follow = true; continue; }
    top = Math.max(0, Math.min(next, bottom));
    follow = top >= bottom;
  }
  if (!used) return null;
  // leaving the end remembers what was there · coming back to the end forgets it
  return { top, follow, seen: follow ? new Set() : s.follow ? new Set(keys) : s.seen };
}
