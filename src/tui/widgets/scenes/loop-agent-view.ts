// LOOP-AGENT-SPACE — the pure screen of `eln loop view <agent|address>` (one loop agent's live tab · collection in
// src/loop-agent/v3/loop-view.ts · the terminal loop in src/tui/board-terminal.ts — the same split as the Release Board).
// Header (address · name · space · L0 · level) · liveness («살아 있음» / «멈춤» / «틱 없음» / «꺼짐») with the tick age against its
// own cadence · KPI · recent actions · unread to it · sent by it · lessons. Every line is at most `width` cells.
import type { LoopViewSnapshot } from '../../../loop-agent/v3/loop-view.js';
import type { ThreadRow } from '../../../loop-agent/v3/loop-tab-talk.js';
import { historyWindow, type HistoryEntry, type HistoryScroll } from '../../../loop-agent/v3/loop-history.js';

/** LOOP-VIEW-HISTORY — the scrolling history under the fixed header (entries oldest first · the scroll state · the scale line). */
export interface LoopHistoryView {
  /** null = still reading (first load) or unreadable — `note` says which. */
  readonly entries: readonly HistoryEntry[] | null;
  readonly scroll: HistoryScroll;
  readonly scale: string | null;
  readonly note?: string | null;
  /** Whether letters scroll too (a tab without an input line) — only changes the footer hint. */
  readonly letters?: boolean;
}

/** LOOP-TAB-TALK — the conversation part of a live tab: the thread with the agent, the line being typed, the last result. */
export interface LoopTalkView {
  /** Oldest first · null = the ledger is unreadable. */
  readonly thread: readonly ThreadRow[] | null;
  readonly draft: string;
  /** The last send result / refusal (one line) · null = none yet. */
  readonly note: string | null;
}
const SPEAKER_LABEL: Readonly<Record<string, string>> = { CROWN: '👑' };
import { cells, clean, fit } from '../text.js';

const LIVENESS_LABEL: Readonly<Record<LoopViewSnapshot['liveness'], string>> = { alive: '살아 있음', stalled: '멈춤', never: '틱 없음', off: '꺼짐' };
const LIVENESS_GLYPH: Readonly<Record<LoopViewSnapshot['liveness'], string>> = { alive: '●', stalled: '✕', never: '○', off: '○' };

const age = (min: number | null): string => (min === null ? '—' : min < 60 ? `${min}분 전` : min < 48 * 60 ? `${Math.round(min / 60)}시간 전` : `${Math.round(min / 1440)}일 전`);
/** LOOP-VIEW-KST: ISO (UTC ledger) → «MM-DD HH:MM» KST (Asia/Seoul · UTC+9, no DST). Unparseable values stay as-is. */
export function formatKstStamp(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms + 9 * 3_600_000).toISOString().slice(5, 16).replace('T', ' ') : iso;
}
const stamp = formatKstStamp;
/** The END of a typed line that is wider than the row (the cursor end stays visible). */
const tailCells = (text: string, max: number): string => {
  let out = text;
  while (out.length && cells(out) > max) out = out.slice(1);
  return out.length < text.length ? `…${out.slice(1)}` : out;
};
const one = (text: string): string => clean(text).replace(/\s+/gu, ' ').trim();

/** The history pane's rows: the entries' lines in order (each line fits `width`) and the entry key of every line. */
export function historyLines(entries: readonly HistoryEntry[], width: number): { lines: string[]; keys: string[] } {
  const lines: string[] = []; const keys: string[] = [];
  for (const e of entries) for (const l of e.lines) { lines.push(fit(clean(l), width)); keys.push(e.key); }
  return { lines, keys };
}

export function renderLoopAgentView(s: LoopViewSnapshot, width: number, height: number, talk?: LoopTalkView): string[] {
  const w = Math.max(20, width);
  const line = (text: string): string => fit(text, w);
  const head = (title: string): string => line(`── ${title} ${'─'.repeat(Math.max(0, w - cells(title) - 4))}`);
  const out: string[] = [
    line(`${LIVENESS_GLYPH[s.liveness]} ${s.address} · ${one(s.name)}${s.address !== s.id.toUpperCase() ? ` (${s.id})` : ''} · 공간 ${s.space}${s.spaceDeclared ? '' : ' (L0 기본)'} · L0 ${s.l0} · level ${s.level}`),
    line(`  ${LIVENESS_LABEL[s.liveness]} · 마지막 틱 ${age(s.ageMin)} · 주기 ${Math.round(s.cadenceMin)}분 · ${Math.round(s.staleAfterMin)}분 넘으면 멈춤 · 틱 ${s.ticks}${s.liveness === 'stalled' ? ` · → L0 ${s.l0} 확인` : ''}`),
    ...(s.refused ? [line(`  ⚠ agent.yaml 거부: ${one(s.refused)}`)] : []),
    ...(s.kpis.length ? s.kpis.map(k => line(`  KPI ${k.ok === false ? '✕' : k.ok ? '✓' : '?'} ${one(k.line)}`)) : [line('  KPI ? (from: 없음)')]),
  ];
  const sections: string[][] = [];
  if (talk) {
    const who = (seat: string): string => SPEAKER_LABEL[seat] ?? seat;
    // a request still unanswered says so (the agent answers on its next tick)
    const answered = new Set((talk.thread ?? []).filter(r => r.replyTo !== null).map(r => r.replyTo!));
    sections.push([head(`대화 · ${s.address}`),
      ...(talk.thread === null ? [line('  (우편 원장을 읽지 못함)')] : talk.thread.length
        ? talk.thread.map(r => (r.from === s.address || r.replyTo !== null && r.to !== s.address
          ? line(`  ${stamp(r.at)} ${s.address} → ${who(r.to)}: ${one(r.body)}`)
          : line(`  ${stamp(r.at)} ${who(r.from)} › ${one(r.body)}${answered.has(r.id) ? '' : ' · (답 기다림)'}`)))
        : [line('  (대화 없음 — 아래 줄에 쓰고 Enter)')])]);
  }
  sections.push([head(`최근 행동 ${s.recent.length}`), ...(s.recent.length ? s.recent.map(r => line(`  ${stamp(r.at)} ${r.kind.padEnd(6)} ${one(r.subject)} — ${one(r.why)}`)) : [line('  (기록 없음)')])]);
  sections.push([head(`내 앞 우편 · 미읽음 ${s.unread ? s.unread.count : '모름'}`),
    ...(s.unread === null ? [line('  (우편 원장을 읽지 못함)')] : s.unread.rows.length ? s.unread.rows.map(m => line(`  #${m.id} ${stamp(m.at)} ${m.peer} → ${s.address}${m.kind ? ` [${m.kind}]` : ''}: ${one(m.body)}`)) : [line('  (미읽음 없음)')])]);
  sections.push([head('보낸 우편'),
    ...(s.sent === null ? [line('  (우편 원장을 읽지 못함)')] : s.sent.length ? s.sent.map(m => line(`  #${m.id} ${stamp(m.at)} → ${m.peer}${m.kind ? ` [${m.kind}]` : ''}: ${one(m.body)}`)) : [line('  (보낸 우편 없음)')])]);
  sections.push([head(`교훈 · active ${s.lessons.active} · candidate ${s.lessons.candidate} · 노하우 ${s.knowhow ?? '?'}`),
    ...(s.lessons.rows.length ? s.lessons.rows.map(l => line(`  ${l.id} [${l.status}] ${one(l.text)}`)) : [line('  (교훈 없음)')])]);
  const foot = line(talk ? 'Enter 보내기 · Esc 지우기(빈 줄이면 나가기) · Ctrl-R 새로 읽기 · 답은 위 «대화»에 붙는다'
    : 'q 나가기 · r 새로 읽기 · 파일 변화(틱·우편 초인종)마다 갱신');
  const tail = talk ? [...(talk.note ? [line(`  ${one(talk.note)}`)] : []), line(`› ${tailCells(talk.draft.replace(/[\r\n]+/gu, ' '), w - 4)}▏`)] : [];
  // Height goes to every section heading first, then one row each, then the rest in order — the footer always stays.
  let left = Math.max(0, height - out.length - 1 - tail.length);
  const take = sections.map(() => 0);
  for (const pass of [1, 2]) sections.forEach((sec, k) => { if (left > 0 && take[k]! < Math.min(pass, sec.length)) { take[k]! += 1; left -= 1; } });
  sections.forEach((sec, k) => { const extra = Math.min(sec.length - take[k]!, left); take[k]! += extra; left -= extra; });
  sections.forEach((sec, k) => {
    // the conversation keeps its NEWEST rows when it is cut (the heading stays)
    out.push(...(talk && k === 0 && take[k]! < sec.length ? [sec[0]!, ...sec.slice(sec.length - Math.max(0, take[k]! - 1))].slice(0, take[k]) : sec.slice(0, take[k])));
  });
  out.push(...tail, foot);
  return out.slice(0, Math.max(1, height));
}

/**
 * LOOP-VIEW-HISTORY — fixed header (identity · liveness · KPI · scale) over ONE scrolling history (oldest top · newest bottom) ·
 * the input line (a talking tab) · the footer with the position «31–60 / 130» and «새 항목 N ↓» when the person scrolled up.
 */
export function historyFrame(s: LoopViewSnapshot, width: number, height: number, h: LoopHistoryView, talk?: LoopTalkView): { lines: string[]; rows: number; total: number; keys: string[] } {
  const w = Math.max(20, width);
  const line = (text: string): string => fit(text, w);
  const head: string[] = [
    line(`${LIVENESS_GLYPH[s.liveness]} ${s.address} · ${one(s.name)}${s.address !== s.id.toUpperCase() ? ` (${s.id})` : ''} · 공간 ${s.space}${s.spaceDeclared ? '' : ' (L0 기본)'} · L0 ${s.l0} · level ${s.level}`),
    line(`  ${LIVENESS_LABEL[s.liveness]} · 마지막 틱 ${age(s.ageMin)} · 주기 ${Math.round(s.cadenceMin)}분 · ${Math.round(s.staleAfterMin)}분 넘으면 멈춤 · 틱 ${s.ticks} · 미읽음 ${s.unread ? s.unread.count : '모름'} · 교훈 ${s.lessons.active}${s.liveness === 'stalled' ? ` · → L0 ${s.l0} 확인` : ''}`),
    ...(s.refused ? [line(`  ⚠ agent.yaml 거부: ${one(s.refused)}`)] : []),
    ...(s.kpis.length ? s.kpis.map(k => line(`  KPI ${k.ok === false ? '✕' : k.ok ? '✓' : '?'} ${one(k.line)}`)) : [line('  KPI ? (from: 없음)')]),
    ...(h.scale ? [line(`  ${one(h.scale)}`)] : []),
  ];
  const tail = talk ? [...(talk.note ? [line(`  ${one(talk.note)}`)] : []), line(`› ${tailCells(talk.draft.replace(/[\r\n]+/gu, ' '), w - 4)}▏`)] : [];
  const rows = Math.max(1, height - head.length - 2 - tail.length);
  const body = h.entries ? historyLines(h.entries, w - 2) : { lines: [], keys: [] };
  const win = historyWindow(h.scroll, body.lines.length, rows, [...new Set(body.keys)]);
  const shown = body.lines.slice(win.top, win.top + rows).map(l => line(`  ${l}`));
  const position = body.lines.length ? `${win.top + 1}–${win.top + shown.length} / ${body.lines.length}` : '0 / 0';
  const title = `히스토리 · ${position}${h.scroll.follow ? ' · 따라가는 중' : ''}${win.fresh ? ` · 새 항목 ${win.fresh} ↓` : ''}`;
  const empty = h.entries === null ? [line(`  (${one(h.note ?? '읽는 중')})`)] : body.lines.length ? [] : [line('  (기록 없음)')];
  const keys = h.letters ? '↑↓/jk PgUp/PgDn g/G 휠' : '↑↓ PgUp/PgDn Home/End 휠';
  const foot = line(talk ? `${keys} 스크롤 · End 끝으로 · Enter 보내기 · Esc 지우기(빈 줄이면 나가기) · Ctrl-R 새로 읽기`
    : `${keys} 스크롤 · G 끝으로(따라가기) · q 나가기 · r 새로 읽기`);
  const lines = [...head, line(`── ${title} ${'─'.repeat(Math.max(0, w - cells(title) - 4))}`), ...(empty.length ? empty : shown), ...tail, foot].slice(0, Math.max(1, height));
  return { lines, rows, total: body.lines.length, keys: [...new Set(body.keys)] };
}

/** The no-data screen (unknown agent · unreadable pack). */
export function renderLoopAgentViewNoData(target: string, reason: string, width: number, height: number): string[] {
  const w = Math.max(20, width);
  return [fit(`○ ${clean(target)} · 보기 없음`, w), fit(clean(reason), w), '─'.repeat(w), fit('q 나가기 · eln loop agent list 로 루프 에이전트 확인', w)].slice(0, Math.max(1, height));
}
