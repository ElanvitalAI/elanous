// RX-ACTOR-READS (ELAN-V2 · OP 12-10 08:5x) — the actor named on an organ prescription reads it.
//
// S: the TC · UX · MK super Elans write one Rx row per front-red cell (elan/organs/<organ>/prescriptions.jsonl · actor = the organ's
//    supply member DSP · door `eln work next --seat <seat>`). 12-10 07:xx live: TC 399 cells waiting, 4 open rows, UX 5 open rows.
// C: no code read those rows — the actor never saw them (grep readRx: the writer's own hourly cap only). A prescription nobody reads
//    is a dead letter; the super Elans «prescribe» but nothing moves.
// Q: the smallest read that makes the actor act on the row?
// A: the actor's own pairing reads the open rows addressed to it on its board and ranks those cells first — the same place the
//    ASSIGN-ONE-DOOR vacancies take (stage-ledger withVacancyRank). The row's verify (the organ's KPI) closes it on the organ's
//    next tick; succession (due → TC → OP) stays the ledger sweep's.
//
// 세 얼굴: 관측 = the organ Rx ledgers (kit/elan-ledger readRx · latest row per id) / 판단 근거 = the row's actor · status · its
//   unit `<cell>@<board>` / 수복과 인계 = the named cell is paired first by DSP · a row past due moves along its succession (sweep).
import { loadElanLedgerPolicy, readRx, rxPath, type RxStatus } from '../elan-ledger/index.js';
import { loadOrgans } from './spec.js';

/** A row the actor still owes (done = the actor said so · waiting for verify; verified / failed / dropped = closed). */
const OWED: ReadonlySet<RxStatus> = new Set(['open', 'assigned', 'handoff']);

/** The cell and board an organ Rx id names: `<organ>:<cell>@<board>@<since>` (coordinator-observe rxRow id) · null = another shape. */
export function rxUnitOf(id: string): { organ: string; cell: string; board: string } | null {
  const m = /^([a-z0-9-]+):([^@\s]+)@([^@\s]+)@/u.exec(id);
  return m ? { organ: m[1]!, cell: m[2]!, board: m[3]! } : null;
}

/** Pure: the cells of `board` that owed rows in `rows` address to `actor`. */
export function owedCells(rows: ReadonlyArray<{ readonly id: string; readonly actor: string; readonly status: RxStatus }>, actor: string, board: string): Set<string> {
  const out = new Set<string>();
  for (const r of rows) {
    if (r.actor.toUpperCase() !== actor.toUpperCase() || !OWED.has(r.status)) continue;
    const u = rxUnitOf(r.id);
    if (u && u.board === board) out.add(u.cell);
  }
  return out;
}

/** Live: every declared organ's Rx ledger → the cells on `board` its owed rows address to `actor`. Unreadable ledger = skipped. */
export function liveOwedCells(stateRoot: string, actor: string, board: string, organIds?: readonly string[]): Set<string> {
  const ids = organIds ?? loadOrgans().flatMap(o => (o.spec ? [o.spec.id] : []));
  const p = loadElanLedgerPolicy();
  const out = new Set<string>();
  for (const organ of ids) {
    try { for (const c of owedCells(readRx(rxPath(stateRoot, 'organ', { organ }, p)), actor, board)) out.add(c); } catch { /* one organ's torn ledger never hides the others */ }
  }
  return out;
}
