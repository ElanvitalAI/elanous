// LOOP-AGENT-SPACE — the pure screen of `eln loop view <agent|address>` (one loop agent's live tab · collection in
// src/loop-agent/v3/loop-view.ts · the terminal loop in src/tui/board-terminal.ts — the same split as the Release Board).
// Header (address · name · space · L0 · level) · liveness («살아 있음» / «멈춤» / «틱 없음» / «꺼짐») with the tick age against its
// own cadence · KPI · recent actions · unread to it · sent by it · lessons. Every line is at most `width` cells.
import { stageLabel } from '../../../org/stage-label.js';
import type { LoopViewSnapshot } from '../../../loop-agent/v3/loop-view.js';
import type { ThreadRow } from '../../../loop-agent/v3/loop-tab-talk.js';
import { foldHistory, historyWindow, topBlocker, type HistoryEntry, type HistoryScroll } from '../../../loop-agent/v3/loop-history.js';
import { gitLabel, type OrganMemberChip, type OrganViewSnapshot } from '../../../loop-agent/v3/organ-view.js';
import { QUICK_COMMANDS, type LocalAnswer } from '../../../loop-agent/v3/loop-quick.js';

/** LOOP-VIEW-HISTORY — the scrolling history under the fixed header (entries oldest first · the scroll state · the scale line). */
export interface LoopHistoryView {
  /** null = still reading (first load) or unreadable — `note` says which. */
  readonly entries: readonly HistoryEntry[] | null;
  readonly scroll: HistoryScroll;
  readonly scale: string | null;
  readonly note?: string | null;
  /** Whether letters scroll too (a tab without an input line) — only changes the footer hint. */
  readonly letters?: boolean;
  /** ELAN-VIEW-UX-1209: ctrl+o — detail lines (근거 · ref · ✕ · each folded fire) shown. */
  readonly expanded?: boolean;
  /** ELAN-VIEW-UX-1209: the talk panel's share of the width (ctrl+←/→) · absent = SPLIT_DEFAULT. */
  readonly split?: number;
}

/** LOOP-TAB-TALK — the conversation part of a live tab: the thread with the agent, the line being typed, the last result. */
export interface LoopTalkView {
  /** Oldest first · null = the ledger is unreadable. */
  readonly thread: readonly ThreadRow[] | null;
  readonly draft: string;
  /** The last send result / refusal (one line) · null = none yet. */
  readonly note: string | null;
  /** OP-ELAN-VIEW-FU: quick-command answers computed on the tab (never mailed) — drawn as answer blocks marked «로컬». */
  readonly local?: readonly LocalAnswer[];
  /** OP-ELAN-VIEW-FU: an organ tab's conversation peers — mail cards with any other peer fold into one «기관 활동» line. */
  readonly peers?: readonly string[];
}
const SPEAKER_LABEL: Readonly<Record<string, string>> = { CROWN: '👑' };
import { cells, clean, cut, fit, pad, wrap } from '../text.js';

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
  // Leave room for the conversation, other section headings and rows, and the input/footer.
  const tailRows = talk ? 1 + (talk.note ? 1 : 0) : 0;
  const kpiRoom = Math.max(0, height - 2 - (s.refused ? 1 : 0) - tailRows - 1 - (talk ? 3 : 0) - 8);
  const kpis = s.kpis.length ? s.kpis.map(k => line(`  KPI ${k.ok === false ? '✕' : k.ok ? '✓' : '?'} ${one(k.line)}`)) : [line('  KPI ? (from: 없음)')];
  const shownKpis = kpis.length > kpiRoom && kpiRoom > 0
    ? [...kpis.slice(0, kpiRoom - 1), line(`  KPI … ${kpis.length - kpiRoom + 1} more`)] : kpis.slice(0, kpiRoom);
  const out: string[] = [
    line(`${LIVENESS_GLYPH[s.liveness]} ${leadHead(s.address, s.name)}${s.address !== s.id.toUpperCase() ? ` (${s.id})` : ''} · 공간 ${s.space}${s.spaceDeclared ? '' : ' (L0 기본)'} · L0 ${stageLabel(s.l0)} · level ${s.level}`),
    line(`  ${LIVENESS_LABEL[s.liveness]} · 마지막 틱 ${age(s.ageMin)} · 주기 ${Math.round(s.cadenceMin)}분 · ${Math.round(s.staleAfterMin)}분 넘으면 멈춤 · 틱 ${s.ticks}${s.liveness === 'stalled' ? ` · → L0 ${stageLabel(s.l0)} 확인` : ''}`),
    ...(s.refused ? [line(`  ⚠ agent.yaml 거부: ${one(s.refused)}`)] : []),
    ...shownKpis,
  ];
  const sections: string[][] = [];
  if (talk) {
    const who = (seat: string): string => SPEAKER_LABEL[seat] ?? stageLabel(seat);
    // a request still unanswered says so (the agent answers on its next tick)
    const answered = new Set((talk.thread ?? []).filter(r => r.replyTo !== null).map(r => r.replyTo!));
    sections.push([head(`대화 · ${stageLabel(s.address)}`),
      ...(talk.thread === null ? [line('  (우편 원장을 읽지 못함)')] : talk.thread.length
        ? talk.thread.map(r => (r.from === s.address || r.replyTo !== null && r.to !== s.address
          ? line(`  ${stamp(r.at)} ${stageLabel(s.address)} → ${who(r.to)}: ${one(r.body)}`)
          : line(`  ${stamp(r.at)} ${who(r.from)} › ${one(r.body)}${answered.has(r.id) ? '' : ' · (답 기다림)'}`)))
        : [line('  (대화 없음 — 아래 줄에 쓰고 Enter)')])]);
  }
  sections.push([head(`최근 행동 ${s.recent.length}`), ...(s.recent.length ? s.recent.map(r => line(`  ${stamp(r.at)} ${r.kind.padEnd(6)} ${one(r.subject)} — ${one(r.why)}`)) : [line('  (기록 없음)')])]);
  sections.push([head(`내 앞 우편 · 미읽음 ${s.unread ? s.unread.count : '모름'}`),
    ...(s.unread === null ? [line('  (우편 원장을 읽지 못함)')] : s.unread.rows.length ? s.unread.rows.map(m => line(`  #${m.id} ${stamp(m.at)} ${stageLabel(m.peer)} → ${stageLabel(s.address)}${m.kind ? ` [${m.kind}]` : ''}: ${one(m.body)}`)) : [line('  (미읽음 없음)')])]);
  sections.push([head('보낸 우편'),
    ...(s.sent === null ? [line('  (우편 원장을 읽지 못함)')] : s.sent.length ? s.sent.map(m => line(`  #${m.id} ${stamp(m.at)} → ${stageLabel(m.peer)}${m.kind ? ` [${m.kind}]` : ''}: ${one(m.body)}`)) : [line('  (보낸 우편 없음)')])]);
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

/** ELAN-VIEW-UX-1209 — the talk panel's share of the width (ctrl+←/→ moves it within these bounds) · below `SPLIT_MIN_WIDTH` it stacks. */
export const SPLIT_DEFAULT = 0.38;
export const SPLIT_MIN = 0.35; // not-policy: a layout bound (the person's «대화 창 크게» · ≥ 35 %)
export const SPLIT_MAX = 0.6; // not-policy: a layout bound
export const SPLIT_MIN_WIDTH = 110; // not-policy: a layout bound (two readable columns)
const LIVENESS_BADGE: Readonly<Record<LoopViewSnapshot['liveness'], string>> = { alive: '[● 살아 있음]', stalled: '[✕ 멈춤]', never: '[○ 틱 없음]', off: '[○ 꺼짐]' };
/** «KPI ✕ land rate 2/h (from: land ledger)» → «✕ land rate 2/h» (the chip keeps the number and the target, drops the source). */
const chipText = (k: { line: string; ok: boolean | null }): string => `${k.ok === false ? '✕' : k.ok ? '✓' : '?'} ${one(k.line).replace(/\s*\(from: [^)]*\)/gu, '').replace(/\s+(?:위반|충족)$/u, '')}`;

/** KPI chips: violated first (each its own chip) · met folded into one «✓ n» · unknown «? n» — wrapped to at most two rows. */
export function kpiChips(kpis: LoopViewSnapshot['kpis'], width: number): string[] {
  if (!kpis.length) return ['KPI ? (from: 없음)'];
  const bad = kpis.filter(k => k.ok === false).map(k => `[${chipText(k)}]`);
  const met = kpis.filter(k => k.ok === true).length; const unk = kpis.filter(k => k.ok === null).length;
  const chips = [...bad, ...(met ? [`[✓ ${met}]`] : []), ...(unk ? [`[? ${unk}]`] : [])];
  const rows: string[] = []; let row = 'KPI';
  for (const [n, c] of chips.entries()) {
    if (cells(row) + 1 + cells(c) <= width || row === 'KPI' || row === '   ') { row += ` ${c}`; continue; }
    if (rows.length === 1) { row += ` +${chips.length - n}`; break; }
    rows.push(row); row = `    ${c}`;
  }
  rows.push(row);
  return rows.map(r => fit(r, width));
}

const nextTick = (s: LoopViewSnapshot): string => {
  if (s.liveness === 'off') return '꺼짐';
  if (s.liveness === 'never' || s.ageMin === null) return '틱 없음';
  if (s.liveness === 'stalled') return `멈춤 · 마지막 틱 ${age(s.ageMin)} (${Math.round(s.staleAfterMin)}분 넘으면 멈춤) · → L0 ${stageLabel(s.l0)} 확인`;
  const left = Math.round(s.cadenceMin - s.ageMin);
  return left > 0 ? `${left}분 뒤` : '곧';
};

/** The header card (2 rows) · the KPI chips · the one line «지금 가장 중요한 것». */
/** The view's first line: a stage lead shows «GATE LEAD · <역할>» (대표 12-21 «리드라는 사실·역할이 보이게») · others «<주소> · <역할>». */
function leadHead(address: string, role: string): string {
  const name = stageLabel(address, '');
  return name ? `${name} LEAD · ${one(role)}` : `${address} · ${one(role)}`;
}

function elanHeader(s: LoopViewSnapshot, w: number, blocker: string | null, scale: string | null): string[] {
  const line = (t: string): string => fit(t, w);
  return [
    line(`${LIVENESS_GLYPH[s.liveness]} ${leadHead(s.address, s.role || s.name)}${s.address !== s.id.toUpperCase() ? ` (${s.id})` : ''} ${LIVENESS_BADGE[s.liveness]}`),
    line(`  두뇌 ${s.brain ?? '기본'} · 다음 틱 ${nextTick(s)} · 우편 미답 ${s.unread ? s.unread.count : '모름'} · 공간 ${s.space}${s.spaceDeclared ? '' : ' (L0 기본)'} · L0 ${stageLabel(s.l0)} · level ${s.level}`),
    ...(s.refused ? [line(`  ⚠ agent.yaml 거부: ${one(s.refused)}`)] : []),
    ...kpiChips(s.kpis, w - 2).map(r => line(`  ${r}`)),
    line(blocker ? `  ${one(blocker)}` : '  ✓ 지금 막힘 없음'),
    ...(scale ? [line(`  ${one(scale)}`)] : []),
  ];
}

const hhmm = (iso: string): string => { const t = formatKstStamp(iso); return t.length >= 11 ? t.slice(6) : t; };

/** The draft's shown rows (Shift+Enter = a new row · each wrapped to `inner` · the newest `rows` rows · cursor at the end). */
function draftRows(draft: string, inner: number, rows: number): string[] {
  const wrapped = draft.split('\n').flatMap(part => { const out: string[] = []; let rest = part; if (!rest) return ['']; while (rest) { const head = cut(rest, inner); out.push(head); rest = rest.slice(head.length); } return out; });
  return wrapped.slice(-rows);
}

/** The quick commands under the thread — computed on the tab at once (loop-quick.ts · OP-ELAN-VIEW-FU), never mailed. */
export const TALK_QUICK = QUICK_COMMANDS;
/** The «folded» marker shared with the eln chat turn capsule (✓ Details folded · ctrl+o). */
export const DETAILS_FOLDED = '✓ Details folded · ctrl+o';

/**
 * One reply in the answer shape: the conclusion (first line · drawn bold) · up to 3 «근거» lines · the «할 일» line · the rest folded
 * (ctrl+o shows it). A one-line reply is just its conclusion.
 */
export function answerRows(body: string, width: number, expanded: boolean): string[] {
  const parts = body.split('\n').map(l => one(l)).filter(Boolean);
  if (!parts.length) return [];
  const [head, ...rest] = parts;
  const why = rest.filter(l => /^근거(?:\s|:|$)/u.test(l)).slice(0, 3);
  const todo = rest.filter(l => /^할 일(?:\s|:|$)/u.test(l)).slice(0, 1);
  const other = rest.filter(l => !why.includes(l) && !todo.includes(l));
  const shown = expanded ? rest : [...why, ...todo];
  return [...wrap(head!, width - 6).map(l => `    ▍ ${l}`),
    ...shown.flatMap(l => wrap(l, width - 8).map(x => `    │ ${x}`)),
    ...(!expanded && other.length ? [`    │ ${DETAILS_FOLDED}`] : [])];
}

/**
 * The conversation panel (ELAN-VIEW-UX-1209): the newest 대표 crown directive pinned on top · the thread (my lines · its answers in the
 * answer shape · lines it starts itself «먼저» · one-line ✉ mail cards of what it sent and got) · quick commands · a multi-line input
 * box (Shift+Enter = a new row) · the last send result.
 */
export function talkPanel(s: LoopViewSnapshot, talk: LoopTalkView, width: number, height: number, expanded = false): string[] {
  const w = Math.max(20, width);
  const inner = w - 4;
  const who = (seat: string): string => (seat === 'CROWN' ? '나' : SPEAKER_LABEL[seat] ?? stageLabel(seat));
  const rows = talk.thread ?? [];
  const answered = new Set(rows.filter(r => r.replyTo !== null).map(r => r.replyTo!));
  const crown = [...rows].reverse().find(r => r.crown);
  // the mail it got and sent (the snapshot's newest rows) as one-line cards in the same flow · a thread row is never repeated
  const inThread = new Set(rows.map(r => r.id));
  const allCards = [...(s.unread?.rows ?? []).map(m => ({ id: m.id, at: m.at, peer: m.peer, text: `✉ ${stageLabel(m.peer)} → ${stageLabel(s.address)} #${m.id}${m.kind ? ` [${m.kind}]` : ''} · ${one(m.body)} · 미답` })),
    ...(s.sent ?? []).map(m => ({ id: m.id, at: m.at, peer: m.peer, text: `✉ ${stageLabel(s.address)} → ${stageLabel(m.peer)} #${m.id}${m.kind ? ` [${m.kind}]` : ''} · ${one(m.body)}` }))]
    .filter(c => !inThread.has(c.id));
  // OP-ELAN-VIEW-FU: on an organ tab only the mail with its peers (OP · CLAUDE-OP · CROWN) is conversation; the rest is organ activity
  const peerSet = talk.peers ? new Set(talk.peers) : null;
  const cards = peerSet ? allCards.filter(c => peerSet.has(c.peer)) : allCards;
  const others = peerSet ? allCards.filter(c => !peerSet.has(c.peer)) : [];
  type Item = { id: number; at: number; draw: () => string[] };
  const atOf = (iso: string): number => { const t = Date.parse(iso); return Number.isFinite(t) ? t : 0; };
  const items: Item[] = [
    ...rows.filter(r => r !== crown).map(r => ({ id: r.id, at: atOf(r.at), draw: (): string[] => {
      const mine = !(r.from === s.address || r.replyTo !== null && r.to !== s.address);
      if (mine) return [`  ${who(r.from)} · ${hhmm(r.at)} · #${r.id}${answered.has(r.id) ? '' : ' · 답 기다림'}`, ...wrap(one(r.body), w - 6).map(l => `    ${l}`)];
      const first = r.replyTo === null;
      return [`  ${stageLabel(s.address)}${first ? ' 가 먼저' : ''} → ${who(r.to)} · ${hhmm(r.at)} · #${r.id}`, ...answerRows(r.body, w, expanded)];
    } })),
    ...cards.map(c => ({ id: c.id, at: atOf(c.at), draw: (): string[] => [`  ${c.text}`] })),
    ...(others.length ? [{ id: Math.max(...others.map(c => c.id)), at: Math.max(...others.map(c => atOf(c.at))), draw: (): string[] => [
      `  ⋯ 기관 활동 ${others.length}통 · ${[...new Set(others.map(c => c.peer))].slice(0, 4).join('·')}${expanded ? '' : ` · ${DETAILS_FOLDED}`}`,
      ...(expanded ? others.map(c => `    ${c.text}`) : [])] }] : []),
    ...(talk.local ?? []).map((a, k) => ({ id: Number.MAX_SAFE_INTEGER - (talk.local!.length - k), at: atOf(a.at), draw: (): string[] => [
      `  나 · ${hhmm(a.at)} · ${a.cmd} · 로컬 계산 (우편 아님)`, ...answerRows(a.body, w, expanded)] })),
  ].sort((x, y) => x.at - y.at || x.id - y.id);
  const thread: string[] = talk.thread === null ? ['  (우편 원장을 읽지 못함)'] : items.length ? items.flatMap(i => i.draw()) : ['  (대화 없음 — 아래 칸에 쓰고 Enter)'];
  const draftLines = talk.draft ? draftRows(talk.draft, inner - 2, 3) : [];
  const box = [
    `╭─ 엘란에게 말하기 ${'─'.repeat(Math.max(0, w - cells('╭─ 엘란에게 말하기 ') - 1))}╮`,
    ...[0, 1, 2].map(k => {
      const text = talk.draft ? (k < draftLines.length ? `${k === 0 ? '›' : ' '} ${draftLines[k]}${k === draftLines.length - 1 ? '▏' : ''}` : '')
        : k === 0 ? '› ▏Enter 보내기 · Shift+Enter 줄바꿈 · Esc 지우기' : '';
      return `│ ${pad(text, inner)} │`;
    }),
    `╰${'─'.repeat(Math.max(0, w - 2))}╯`,
  ];
  const quick: string[] = []; let q = ' ';
  for (const c of TALK_QUICK) { if (cells(q) + 2 + cells(c) > w && q.trim()) { quick.push(q); q = ' '; } q += ` ${c} `; }
  quick.push(q);
  const tail = [...quick, ...box, ...(talk.note ? [`  ${one(talk.note)}`] : [])];
  const top = [`● ${stageLabel(s.address)} 와 대화 · 말 · 답 · 오간 우편`, ...(crown ? [`▲ 고정 · crown ${crown.crown} · ${one(crown.body)} · ${hhmm(crown.at)}`] : [])];
  const room = Math.max(0, height - top.length - tail.length);
  const lines = [...top, ...thread.slice(Math.max(0, thread.length - room)), ...Array<string>(Math.max(0, room - thread.length)).fill(''), ...tail];
  return lines.slice(0, Math.max(1, height)).map(l => pad(l, w));
}

/**
 * LOOP-VIEW-HISTORY ⊕ ELAN-VIEW-UX-1209 — header card (identity · role · liveness badge · brain · next tick · unread) · KPI chips
 * (violated first) · «지금 가장 중요한 것» · the history as 30-minute windows (one line per fact · repeated fires folded · detail
 * under ctrl+o) · a talk panel beside it (≥ 35 % of the width · ctrl+←/→) or under it on a narrow screen · the status bar.
 */
export function historyFrame(s: LoopViewSnapshot, width: number, height: number, h: LoopHistoryView, talk?: LoopTalkView,
  /** OP-ELAN-VIEW: an organ tab draws its own header card (organHeader) and status bar in the same layout. */
  over?: { readonly head?: (width: number) => string[]; readonly bar?: string }): { lines: string[]; rows: number; total: number; keys: string[] } {
  const w = Math.max(20, width);
  const split = talk && w >= SPLIT_MIN_WIDTH;
  const ratio = Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, h.split ?? SPLIT_DEFAULT));
  const rightW = split ? Math.round(w * ratio) : 0;
  const leftW = split ? w - rightW - 1 : w;
  const line = (text: string): string => fit(text, leftW);
  const folded = h.entries ? foldHistory(h.entries, h.expanded === true) : null;
  const head = over?.head ? over.head(leftW) : elanHeader(s, leftW, h.entries ? topBlocker(h.entries, s.kpis) : null, h.scale);
  const stacked = talk && !split ? talkPanel(s, talk, w, Math.max(10, Math.round(height * SPLIT_DEFAULT)), h.expanded === true) : [];
  const rows = Math.max(1, height - head.length - 2 - stacked.length);
  const body = folded ? historyLines(folded, leftW - 2) : { lines: [], keys: [] };
  // a window heading is not «new» by itself (its facts are) — the fresh count reads fact keys only
  const factKeys = [...new Set(body.keys)].filter(k => !k.startsWith('win:'));
  const win = historyWindow(h.scroll, body.lines.length, rows, factKeys);
  const shown = body.lines.slice(win.top, win.top + rows).map(l => line(`  ${l}`));
  const position = body.lines.length ? `${win.top + 1}–${win.top + shown.length} / ${body.lines.length}` : '0 / 0';
  const title = `최근 활동 · ${position}${h.scroll.follow ? ' · 따라가는 중' : ''}${win.fresh ? ` · 새 항목 ${win.fresh} ↓` : ''} · ${h.expanded ? '자세히 펼침' : '자세히 접힘 · ctrl+o'}`;
  const empty = h.entries === null ? [line(`  (${one(h.note ?? '읽는 중')})`)] : body.lines.length ? [] : [line('  (기록 없음)')];
  const left = [...head, line(`── ${title} ${'─'.repeat(Math.max(0, leftW - cells(title) - 4))}`), ...(empty.length ? empty : shown)];
  const keys = h.letters ? '↑↓/jk g/G' : '↑↓ PgUp/PgDn';
  const bar = `${over?.bar ?? `주기 ${Math.round(s.cadenceMin)}분 · 마지막 틱 ${age(s.ageMin)} · 틱 ${s.ticks} · 교훈 ${s.lessons.active}`} │ ${talk
    ? `${keys} 스크롤 · ctrl+o 펼치기${split ? ' · ctrl+←→ 분할' : ''} · Enter 보내기 · Esc 지우기(빈 줄이면 나가기) · Ctrl-R 새로 읽기`
    : `${keys} · ctrl+o 펼치기 · q 나가기 · r 새로 읽기`}`;
  let lines: string[];
  if (split) {
    const bodyH = Math.max(1, height - 1);
    const right = talkPanel(s, talk!, rightW, bodyH, h.expanded === true);
    lines = Array.from({ length: bodyH }, (_, k) => `${pad(left[k] ?? '', leftW)}│${right[k] ?? ''}`.trimEnd());
    lines.push(fit(bar, w));
  } else {
    lines = [...left, ...Array(Math.max(0, height - 1 - stacked.length - left.length)).fill(''), ...stacked, fit(bar, w)].slice(-Math.max(1, height));
    if (left.length + stacked.length + 1 > height) lines = [...left, ...stacked, fit(bar, w)].slice(0, Math.max(1, height));
  }
  return { lines: lines.slice(0, Math.max(1, height)), rows, total: body.lines.length, keys: factKeys };
}

// ── OP-ELAN-VIEW: an organ's header card (crown 12-09 12:1x «OP 엘란이 스페이스에서 안 보인다») ──────────────────────────────

const ORGAN_BADGE: Readonly<Record<OrganViewSnapshot['state'], string>> = { alive: '[● 살아 있음]', stalled: '[✕ 멈춤]', never: '[○ 틱 없음]' };
const ORGAN_GLYPH: Readonly<Record<OrganViewSnapshot['state'], string>> = { alive: '●', stalled: '✕', never: '○' };
const MEMBER_GLYPH: Readonly<Record<OrganMemberChip['state'], string>> = { alive: '●', stalled: '✕', never: '○', unlanded: '·' };
/** One member chip: «● COS 3분» · «✕ Doctor 2시간» · «○ Org 틱 없음» · «[아직 착지 전 · CEO틱]» (grey). */
export function memberChip(m: OrganMemberChip): string {
  if (m.state === 'unlanded') return `[아직 착지 전 · ${m.label}${m.cell ? ` ${m.cell}` : ''}]`;
  return `${MEMBER_GLYPH[m.state]} ${m.label} ${m.state === 'never' ? '틱 없음' : age(m.ageMin).replace(/ 전$/u, '')}`;
}

/** The organ header card (2 rows) · KPI chips · «지금 가장 중요한 것» · the member strip (wrapped to two rows). */
export function organHeader(o: OrganViewSnapshot, width: number): string[] {
  const w = Math.max(20, width);
  const line = (t: string): string => fit(t, w);
  const alive = o.members.filter(m => m.state === 'alive').length;
  const landed = o.members.filter(m => m.state !== 'unlanded').length;
  const strip: string[] = []; let row = '멤버';
  for (const c of o.members.map(memberChip)) {
    if (cells(row) + 3 + cells(c) <= w - 2 || row === '멤버' || row === '    ') { row += `${row === '멤버' || row === '    ' ? ' ' : ' · '}${c}`; continue; }
    if (strip.length === 1) { row += ' …'; break; }
    strip.push(row); row = `     ${c}`;
  }
  strip.push(row);
  return [
    line(`${ORGAN_GLYPH[o.state]} ${gitLabel(o.title, o.git)} · ${o.seatRole} · 멤버 ${alive}/${landed} 살아 있음${landed < o.members.length ? ` (+${o.members.length - landed} 착지 전)` : ''} ${ORGAN_BADGE[o.state]}`),
    line(`  캡틴 ${o.captain.label} · 공간 ${o.space} · 대화 = ${o.captain.label} 접수 (crown 우편은 Director) · 정의 ${o.definedBy}`),
    ...kpiChips(o.kpis, w - 2).map(r => line(`  ${r}`)),
    line(o.blocker ? `  ${one(o.blocker)}` : '  ✓ 지금 막힘 없음 (열린 처방 0)'),
    ...strip.map(r => line(`  ${r}`)),
  ];
}

/** The no-data screen (unknown agent · unreadable pack). */
export function renderLoopAgentViewNoData(target: string, reason: string, width: number, height: number): string[] {
  const w = Math.max(20, width);
  return [fit(`○ ${clean(target)} · 보기 없음`, w), fit(clean(reason), w), '─'.repeat(w), fit('q 나가기 · eln loop agent list 로 루프 에이전트 확인', w)].slice(0, Math.max(1, height));
}
