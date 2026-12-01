// kit/work-pull/pregate-report — HAND-DONE-AUTO-REPORT (대표 12-01 06:3x «손들도 작업 완성 후 자동 보고 메시지 시스템 · CC 손들이
// 지금 놀고 있다»).
//
// S: a hand pushes its PR, starts the remote pregate (`seat-state/RES/tools/pregate <PR> --host … --light`) in the background
//    and says «I will report to DSP when it ends» — then idles 10–20 min. The report reaches DSP only if the hand remembers to
//    write mail; DSP never knows the hand finished.
// C: the pregate tool already knows everything the report needs (PR · head · host · verdict · the kept receipt lane).
// A: the pregate tool calls ONE door when it ends, PASS or RED (`eln work pregate-done` · this module decides,
//    pregate-report-live.ts wires): one mail to the calling seat in the fixed one-line form (it wakes the hand) · PASS also
//    writes the «손 완료 사건» (fed fact hand/done · seat · cell · PR · head · receipt — DSP reads fed facts) and the structured
//    `pr:<N>` evidence line on the cell (칸 원장 · the WIP-autopark kit reads it: the cell then waits on the judge/land line and
//    DSP's door hands the hand its next cell — parking and next-cell assignment stay in that kit, not here).
//    A cell the caller cannot be tied to (a judge or runner pregating someone else's PR) → nothing but one log line.
// 세 얼굴: 관측 = the hand/done fact ({@link handDoneHandoffs} feeds the «손 전환 지연» KPI) ⊕ the report mail · 판단 근거 = this
//   module (pure: the cell rule · the fact · the lines) · 수복과 인계 = RED wakes the hand with the failed step; every port is
//   fail-open — the pregate verdict and exit code never depend on the report.

/** The pregate statuses that count as PASS (pregate.py lane_receipt_path · GREEN lane). */
export const PREGATE_PASS = ['GATES_PASS_REVIEW_REQUIRED', 'LIGHT_PASS_NOT_FULL_GATE'] as const;
export const isPregatePass = (status: string | undefined): boolean => (PREGATE_PASS as readonly string[]).includes((status ?? '').trim());

/** The sender of the report mail: the assign owner (addresses.yaml DSP). */
export const REPORT_SENDER = 'DSP';
export const REPORT_SOURCE = 'pregate';

export interface PregateEndInput {
  readonly seat: string;
  readonly pr: number;
  readonly head: string;
  readonly host: string;
  /** The gate status (GATES_PASS_REVIEW_REQUIRED · LIGHT_PASS_NOT_FULL_GATE · RED · RECEIPT_SYNC_RED …). */
  readonly status: string;
  /** The kept receipt (lane dir or receipt.json path). */
  readonly receipt?: string;
  /** The failed step / failure reason (RED). */
  readonly fail?: string;
}

export interface HandCellFacts {
  /** The board version the cell is on. */
  readonly version: string;
  /** Cells the caller's own open PRs name ({pr, cell} · kit/work-pull/seat-wip ownPrCells). */
  readonly ownPrCells: readonly { readonly pr: number; readonly cell: string }[];
  /** Yellow cells the caller holds on the board (owner or writer · waiting or not). */
  readonly held: readonly string[];
  /** Of `held`, the cells this PR names by title / branch / `칸:` line (when the PR is in the snapshot). */
  readonly namedByPr: readonly string[];
  /** The PR is in the open-PR snapshot (then it names the caller's cell or it is not the caller's work). */
  readonly prKnown?: boolean;
}

/** The caller's cell for this PR: the cell its own PR names → a held cell the PR names → the one cell it holds, only when the
 *  PR is not in the snapshot (a judge holding one cell that pregates someone else's known PR gets nothing) → none. */
export function handCellOf(pr: number, f: HandCellFacts): string | null {
  const own = f.ownPrCells.find((o) => o.pr === pr);
  if (own) return own.cell;
  if (f.namedByPr.length) return f.namedByPr[0]!;
  return !f.prKnown && f.held.length === 1 ? f.held[0]! : null;
}

const up = (s: string): string => s.trim().toUpperCase();
const one = (s: string | undefined, max = 160): string => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** «손 완료 사건» — the fed fact of a PASS (type hand · state done). */
export function handDoneFact(i: { seat: string; cell: string; pr: number; head: string; host: string; receipt: string; status: string }): Record<string, unknown> {
  return { type: 'hand', state: 'done', seat: up(i.seat), cell: i.cell, ref: `pr:${i.pr}`, to: i.head.slice(0, 12), from: i.host,
    kind: 'pregate', result: i.status, source: REPORT_SOURCE, receipt: i.receipt };
}

/** The structured evidence line a PASS adds to the cell (the WIP-autopark kit's `pr:<N>` form). */
export const prEvidenceLine = (pr: number): string => `pr:${pr}`;

/** The end mail — the fixed one-line form people and OP read (대표 12-01). */
export function endLine(i: { seat: string; cell: string; pr: number; host: string; status: string; receipt: string; fail?: string }): string {
  if (isPregatePass(i.status)) return `[손 완료] ${up(i.seat)} · ${i.cell} · PR #${i.pr} · pregate PASS(${i.host}) · 영수 ${i.receipt || '-'} · 다음: 착지 대기`;
  return `[손 pregate RED] ${up(i.seat)} · ${i.cell} · PR #${i.pr} · pregate RED(${i.host}) · 실패 ${one(i.fail || i.status, 120) || '?'} · 영수 ${i.receipt || '-'} · 다음: 고쳐서 push → pregate --light`;
}

/** What one pregate end needs from the world (live = pregate-report-live.ts · sim = the supervisors world). */
export interface PregateReportPorts {
  /** The caller's cell facts on the working board (null = unreadable → no cell). */
  cellFacts(seat: string, pr: number): HandCellFacts | null;
  /** Post one mail · returns its id. */
  post(input: { from: string; to: string; kind: string; body: string; refs: string[] }): number | undefined;
  /** Wake the recipient of mail `id`. */
  wake(seat: string, mailId: number, from: string): Promise<string> | string;
  /** Append one fed fact (fail-open). */
  fact(row: Record<string, unknown>): void;
  /** Append one evidence line to the cell (fail-open). */
  evidence(version: string, cell: string, line: string, by: string): boolean;
}

export interface PregateEventResult {
  readonly acted: boolean;
  readonly line: string;
  readonly cell?: string;
  readonly mailId?: number;
  readonly pass?: boolean;
}

const tryOr = <T>(f: () => T, d: T): T => { try { return f(); } catch { return d; } };

/** The pregate end — one report mail to the caller (wakes it) · PASS: hand/done fact ⊕ `pr:<N>` evidence on the cell. */
export async function pregateEnd(i: PregateEndInput, ports: PregateReportPorts): Promise<PregateEventResult> {
  const seat = up(i.seat);
  if (!seat || !(i.pr > 0)) return { acted: false, line: `pregate-done: no ${seat ? 'PR' : 'seat'} — nothing to report` };
  const facts = tryOr(() => ports.cellFacts(seat, i.pr), null);
  const cell = facts ? handCellOf(i.pr, facts) : null;
  if (!facts || !cell) return { acted: false, line: `pregate-done: ${seat} holds no cell for PR #${i.pr} — no report (not a hand's own PR)` };
  const status = one(i.status, 60) || 'RED';
  const pass = isPregatePass(status);
  const receipt = one(i.receipt, 300);
  if (pass) {
    tryOr(() => ports.fact(handDoneFact({ seat, cell, pr: i.pr, head: i.head, host: i.host, receipt, status })), undefined);
    tryOr(() => ports.evidence(facts.version, cell, prEvidenceLine(i.pr), REPORT_SENDER), false);
  }
  const body = endLine({ seat, cell, pr: i.pr, host: i.host, status, receipt, ...(i.fail ? { fail: i.fail } : {}) });
  const mailId = tryOr(() => ports.post({ from: REPORT_SENDER, to: seat, kind: 'report', body, refs: [`cell:${cell}`, `pr:${i.pr}`, 'pregate:end'] }), undefined);
  if (mailId !== undefined) await Promise.resolve(tryOr(() => ports.wake(seat, mailId, REPORT_SENDER), '')).catch(() => '');
  return { acted: true, line: body, cell, pass, ...(mailId !== undefined ? { mailId } : {}) };
}

/** «손 전환 지연» KPI link: the hand/done facts as hand-offs (seat · when · `#<PR>` · the cell) — the KPI's handoff rows. */
export function handDoneHandoffs(facts: readonly Record<string, unknown>[]): Array<{ seat: string; atMs: number; why: 'ready'; ref: string; cells: string[] }> {
  const out: Array<{ seat: string; atMs: number; why: 'ready'; ref: string; cells: string[] }> = [];
  for (const f of facts) {
    if (f.type !== 'hand' || f.state !== 'done' || f.source !== REPORT_SOURCE || typeof f.seat !== 'string' || typeof f.cell !== 'string') continue;
    const atMs = typeof f.ts === 'string' ? Date.parse(f.ts) : NaN;
    if (!Number.isFinite(atMs)) continue;
    out.push({ seat: up(f.seat), atMs, why: 'ready', ref: `#${String(f.ref ?? '').replace(/^pr:/, '')}`, cells: [f.cell] });
  }
  return out;
}
