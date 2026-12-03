/**
 * DESKTOP-WORKERS-VIEW (대표 12-03 «데스크톱 12~2월 계획» · 로드맵 87행 워커 1단) — the Agents screen, pure render.
 *   Agents 화면에 워커 전부: 몸(body) · 진척(last act · 24h msgs) · 승인 대기(asks pending).
 *   «이 일 맡겨» stays a printed path (BURST-BOARD-GENERAL: a board widget never assigns anything);
 *   capability grading hooks the WORKER-CAPABILITY-PARITY cell once it lands (parity field in the snapshot).
 * Pure: the snapshot comes from workers-live.ts; every function here is deterministic for the literal tests.
 */
export type WorkerKind = 'fed' | 'subagent';
export type WorkerState = 'busy' | 'waiting' | 'idle' | 'unknown';

export interface WorkerRow {
  readonly name: string;
  readonly kind: WorkerKind;
  /** What the worker physically runs: federation tab (runtime/wake) or a roster subagent. */
  readonly body: string;
  readonly host: string;
  readonly state: WorkerState;
  readonly lastActMin: number | null;
  readonly msgs24h: number;
  /** Unanswered outgoing asks (question/request/decision without a reply) — the «승인 대기» column. */
  readonly asksPending: number;
  /** Subagent capability description — the «이 일 맡겨» profile shown on the row. */
  readonly capability?: string;
}

export interface WorkersSnapshot {
  readonly now: Date;
  readonly rows: readonly WorkerRow[];
  readonly gaps: readonly string[];
  /** WORKER-CAPABILITY-PARITY: 'not-observed' until that cell lands — honest, never guessed. */
  readonly parity: 'observed' | 'not-observed';
}

export const STATE_GLYPH: Readonly<Record<WorkerState, string>> = { busy: '▪ busy', waiting: '▸ wait', idle: '· idle', unknown: '? unknown' };
const STATE_RANK: Readonly<Record<WorkerState, number>> = { waiting: 0, busy: 1, idle: 2, unknown: 3 };

export const lastActLabel = (min: number | null): string => {
  if (min == null) return '—';
  if (min < 60) return `${min}m`;
  if (min < 24 * 60) return `${Math.round(min / 60)}h`;
  return `${Math.round(min / (24 * 60))}d`;
};

const cut = (s: string, n: number): string => (Array.from(s).length <= n ? s : `${Array.from(s).slice(0, Math.max(0, n - 1)).join('')}…`);
const pad = (s: string, n: number): string => (s.length >= n ? s.slice(0, n) : `${s}${' '.repeat(n - s.length)}`);
const rpad = (s: string, n: number): string => (s.length >= n ? s.slice(0, n) : `${' '.repeat(n - s.length)}${s}`);

export const WORKERS_COLUMNS = ' name              kind     body     host    state    last  24h asks capability';
const CAPABILITY_AT = WORKERS_COLUMNS.length; // where the capability column starts

/** One read-only board. `maxRows` data rows; the rest fold into a «+N more» line. */
export function renderWorkersBoard(snap: WorkersSnapshot, width: number, maxRows = 30): string[] {
  const rows = [...snap.rows].sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || a.name.localeCompare(b.name));
  const lines: string[] = [` Agents/Workers Board · ${rows.length} workers · read-only`];
  if (snap.gaps.length) lines.push(` gaps: ${snap.gaps.join(' · ')}`);
  lines.push(cut(WORKERS_COLUMNS, width));
  for (const r of rows.slice(0, maxRows)) {
    const fixed = ` ${pad(cut(r.name, 16), 16)} ${pad(r.kind, 8)} ${pad(cut(r.body, 8), 8)} ${pad(cut(r.host, 8), 8)} ${pad(STATE_GLYPH[r.state], 8)} ${rpad(lastActLabel(r.lastActMin), 4)} ${rpad(String(r.msgs24h), 3)} ${rpad(String(r.asksPending), 3)} `;
    lines.push(cut(`${fixed}${r.capability ?? '—'}`, Math.max(width, CAPABILITY_AT)));
  }
  if (rows.length > maxRows) lines.push(` +${rows.length - maxRows} more workers`);
  lines.push(` «이 일 맡겨» prints the path — assign outside the board: eln seat assign <seat> <cell-id> · Agent prompt for subagents`);
  lines.push(` capability grading (WORKER-CAPABILITY-PARITY): ${snap.parity === 'observed' ? 'hooked' : 'not observed in this ledger'} · this board never assigns`);
  return lines;
}
