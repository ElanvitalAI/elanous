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
import { organId } from '../../loop-agent/organ-id.js';
import { existsSync, readFileSync } from 'node:fs';
import { loadElanLedgerPolicy, normalizeRx, readRx, rxPath, type RxRow, type RxStatus } from '../elan-ledger/index.js';
import { runnableRx } from '../council-acts/index.js';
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
    if (organId(r.actor) !== organId(actor) || !OWED.has(r.status)) continue;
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
    try { for (const c of owedCells(runnableRx(stateRoot, readRx(rxPath(stateRoot, 'organ', { organ }, p))), actor, board)) out.add(c); } catch { /* one organ's torn ledger never hides the others */ }
  }
  return out;
}

// ── TC-RX-SUB-READER (slice 1 of «처방 → 하위 행동 → verify» · 내부 문서 `TC-SUPER-ELAN` §4.9) ────────────────────────────
// S: TC writes stage-jam / subcoord rows to the sub-coordinators (JUDGE-BUTLER · TRAIN-MANAGER · REVIEW-LOOP · GATE-DESK · RUN-DOCTOR);
//    only DSP read an organ ledger (owedCells · `<cell>@<board>` ids). C: the rows ended as records. A: one actor-generic reader — every
//    owed row addressed to the actor, on every organ ledger. A torn ledger is NOT an empty list: it comes back as `unreadable` (the
//    caller writes one incident line and acts 0 on that organ), so a broken file never reads as «nothing owed».

/** One owed row with the organ whose ledger holds it. */
export type OwedRx = RxRow & { readonly organ: string };
export interface OwedRxRead { readonly rows: readonly OwedRx[]; readonly unreadable: ReadonlyArray<{ readonly organ: string; readonly why: string }> }

/** Strict read of one organ ledger: every non-empty line must parse (a torn / non-object line = unreadable) · latest row per id. */
export function readRxStrict(path: string): { rows: RxRow[]; why: string | null } {
  if (!existsSync(path)) return { rows: [], why: null };
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (e) { return { rows: [], why: `read failed: ${e instanceof Error ? e.message : String(e)}` }; }
  const latest = new Map<string, RxRow>(); let bad = 0; let first = 0; let n = 0;
  for (const line of text.split('\n')) {
    n += 1;
    if (!line.trim()) continue;
    let v: unknown;
    try { v = JSON.parse(line); } catch { bad += 1; first ||= n; continue; }
    if (!v || typeof v !== 'object' || Array.isArray(v)) { bad += 1; first ||= n; continue; }
    const r = normalizeRx(v);
    if (r) latest.set(r.id, r);
  }
  return bad ? { rows: [], why: `${bad} unparsable line(s) (first at line ${first})` } : { rows: [...latest.values()], why: null };
}

/** Live: the rows `actor` still owes (open · assigned · handoff) on every declared organ's Rx ledger.
 * The sub hook can also inspect spent rows for structural cards without reopening them for other readers,
 * and inspects council rows so doorless ones are carded even while council execution is disabled. */
export function owedRx(stateRoot: string, actor: string, organIds?: readonly string[], options: { includeEscalated?: boolean; includeCouncil?: boolean } = {}): OwedRxRead {
  // ELAN-BODYLESS-ORGAN-RUNTIME: the resident runtime's own ladder ledger (kit/elan-resident/ladder.ts LADDER_ORGAN) is read with the organs
  const ids = organIds ?? [...loadOrgans().flatMap(o => (o.spec ? [o.spec.id] : [])), 'elan-contract'];
  const p = loadElanLedgerPolicy();
  const rows: OwedRx[] = []; const unreadable: Array<{ organ: string; why: string }> = [];
  const who = organId(actor);
  for (const organ of ids) {
    const r = readRxStrict(rxPath(stateRoot, 'organ', { organ }, p));
    if (r.why) { unreadable.push({ organ, why: r.why }); continue; }
    for (const x of r.rows) if (x.actor.toUpperCase() === who && (OWED.has(x.status) || (options.includeEscalated && x.status === 'escalated'))) rows.push({ ...x, organ });
  }
  return { rows: options.includeCouncil ? rows : runnableRx(stateRoot, rows), unreadable };
}
