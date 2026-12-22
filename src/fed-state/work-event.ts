// HAND-TAB-ONE-CONTRACT ⓒ — ONE hand work-event format (대표 11-29 · SIM-FLOW-DROPS §5 «손 쪽 완료 사건이 없다»).
//
// S: the pool inferred «idle» from greens and lands; a hand's own steps were scattered — `work next` wrote work/claimed,
//    `work block` wrote work/block, a handed-off PR wrote nothing, and «done» only existed as a cell green (doneBy).
// A: one row shape on the fed-state ledger — `{ type: 'work', seat, cell, state: claimed | blocked | pr-opened | done }` —
//    and one reader (`handWorkEvents`) that folds the older rows into it (work/block → blocked · cell/green doneBy → done),
//    so nobody has to know the history of the vocabulary.
//    Writers: claimed = `eln work next` · blocked = `eln work block` · pr-opened = `eln work next` when the caller's own cell
//    has an open non-draft PR and its tree is handed off (once per seat × cell × PR, deduped in a small marker file) ·
//    done = the checklist green fact (doneBy) — no second writer.
// 세 얼굴: 관측 = fed-state facts.jsonl (type work) ⊕ `handWorkEvents` · 판단 근거 = the ledger rows only · 수복과 인계 = the writer
//          is fail-open (recordFact) — a missing row never blocks work; the marker file keeps only cells still open on the board.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { recordFact, type Fact, type FactFilter } from './ledger.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import type { BoardCell, WorkNextDeps } from '../steward/space/work-next.js';

export const WORK_EVENTS = ['claimed', 'blocked', 'pr-opened', 'done'] as const;
export type WorkEventKind = typeof WORK_EVENTS[number];

export interface WorkEvent {
  readonly ts: string;
  readonly seat: string;
  readonly cell: string;
  readonly event: WorkEventKind;
  /** pr-opened: the PR number · blocked: the awaited seat. */
  readonly ref?: string;
  readonly source?: string;
  /** HAND-POOL-LEDGER-SCALE — usage fields (all optional · fail-open): the coordinator that lent the hand this cell (the
   *  cell's owner at claim time) · the agent body and model that ran it · the measured cost · how the cell ended. */
  readonly coordinator?: string;
  readonly runtime?: string;
  readonly model?: string;
  readonly costUsd?: number;
  readonly result?: string;
}

/** The usage fields a work event may carry (HAND-POOL-LEDGER-SCALE). */
export type WorkUsage = Pick<WorkEvent, 'coordinator' | 'runtime' | 'model' | 'costUsd' | 'result'>;

/** The one fact row for a hand work event. */
export function workEventFact(e: Omit<WorkEvent, 'ts'>): Omit<Fact, 'ts'> {
  return { type: 'work', seat: e.seat.trim().toUpperCase(), cell: e.cell, state: e.event, ...(e.ref ? { ref: e.ref } : {}), ...(e.source ? { source: e.source } : {}), ...usageOf(e) };
}

/** Append one hand work event (fail-open — returns false on any fault). */
export function recordWorkEvent(e: Omit<WorkEvent, 'ts'>, path?: string): boolean {
  return recordFact(workEventFact(e), path);
}

/** The only rows `handWorkEvents` turns into an event: a whole-history reader passes this to `readFacts({ only })`. */
export const HAND_WORK_FACTS: FactFilter = { types: ['work', 'cell'], states: ['claimed', 'blocked', 'block', 'pr-opened', 'done', 'green'] };

/** Every hand work event in `facts`, in ledger order, folded to the one format. Rows without a seat or cell are skipped. */
export function handWorkEvents(facts: readonly Fact[]): WorkEvent[] {
  const out: WorkEvent[] = [];
  for (const f of facts) {
    if (f.type === 'work' && f.seat && f.cell) {
      const event: WorkEventKind | null = f.state === 'claimed' ? 'claimed' : f.state === 'blocked' || f.state === 'block' ? 'blocked'
        : f.state === 'pr-opened' ? 'pr-opened' : f.state === 'done' ? 'done' : null;
      if (event) out.push({ ts: f.ts, seat: f.seat, cell: f.cell, event, ...(f.ref ?? f.to ? { ref: f.ref ?? f.to } : {}), ...(f.source ? { source: f.source } : {}) });
    } else if (f.type === 'cell' && f.state === 'green' && f.doneBy && f.cell) {
      out.push({ ts: f.ts, seat: f.doneBy.trim().toUpperCase(), cell: f.cell, event: 'done', ...(f.source ? { source: f.source } : {}) });
    }
  }
  return out;
}

/** HAND-RELEASE-SANITIZE — the one completion hook: a shared hand's ended cell (blocked · done · released) runs the return
 *  ritual (kit/hand-release · policy graphs/policies/hand-release.yaml decides which events and seats).
 *  WORK-STIMULUS-PULL — a `done` event also reinforces the hand's skill threshold for the cell's area. Fail-open. */
export function onHandWorkEnded(e: { seat: string; cell: string; event: 'blocked' | 'done' | 'released'; area?: string }): void {
  try { (require('../kit/hand-release/live.js') as typeof import('../kit/hand-release/live.js')).releaseHandLive(e); } catch { /* the ritual never blocks work */ }
  if (e.event === 'done') {
    try {
      const { fileLearningStore } = require('../kit/work-pull/stimulus-learning.js') as typeof import('../kit/work-pull/stimulus-learning.js');
      const { cellAreaOf } = require('../kit/work-pull/stimulus.js') as typeof import('../kit/work-pull/stimulus.js');
      const { liveSeatRoles } = require('../kit/seat-area/index.js') as typeof import('../kit/seat-area/index.js');
      const area = e.area ?? cellAreaOf({ id: e.cell, title: e.cell }, { seatRoles: liveSeatRoles().policy });
      fileLearningStore(elanousStateRoot()).recordCompletion({ seat: e.seat, area, cellId: e.cell });
    } catch { /* learning reinforcement never blocks work */ }
  }
  try {
    if (e.event === 'done') {
      const stateRoot = elanousStateRoot();
      const pf = require('../kit/predictive-prefetch/live.js') as typeof import('../kit/predictive-prefetch/live.js');
      if (!pf.hasLiveWorkBundle(stateRoot, e.seat)) {
        const cl = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
        const wv = require('../release-loop/working-version.js') as typeof import('../release-loop/working-version.js');
        const version = wv.liveWorkingVersion().version;
        const cells = cl.listChecklist(version).items as readonly BoardCell[];
        pf.preparePrefetchOnWorkEndedLive({
          stateRoot,
          handSeat: e.seat,
          endedCellId: e.cell,
          candidates: pf.boardCellsToPrefetchCandidates(cells, version),
        });
      }
    }
  } catch { /* predictive prefetch never blocks hand work completion */ }
}

// ── pr-opened dedupe (seat × cell × PR, once) ─────────────────────────────────────────────────────────

/** Record pr-opened once per seat × cell × PR. `marks` = `<state>/fed-state/work-events-seen.json`. `openCells` (the board's
 *  open cell ids) prunes marks of cells that closed — the file stays the size of the open board. Never throws. */
export function recordPrOpenedOnce(input: { seat: string; cell: string; pr: number; nowMs: number; marks: string; ledger?: string; source?: string; openCells?: ReadonlySet<string> }): boolean {
  try {
    const key = `${input.seat.trim().toUpperCase()}|${input.cell}|${input.pr}`;
    let seen: Record<string, number> = {};
    try { if (existsSync(input.marks)) seen = JSON.parse(readFileSync(input.marks, 'utf8')) as Record<string, number>; } catch { seen = {}; }
    if (typeof seen !== 'object' || seen === null || Array.isArray(seen)) seen = {};
    if (Object.prototype.hasOwnProperty.call(seen, key)) return false;
    const kept: Record<string, number> = Object.create(null) as Record<string, number>;
    for (const [k, t] of Object.entries(seen)) if (typeof t === 'number' && (!input.openCells || input.openCells.has(k.split('|')[1] ?? ''))) kept[k] = t;
    // The ledger row first: a failed write leaves no mark, so the next pull retries it (Terra r1 #40809).
    if (!recordWorkEvent({ seat: input.seat, cell: input.cell, event: 'pr-opened', ref: `#${input.pr}`, source: input.source ?? 'work-next' }, input.ledger)) return false;
    kept[key] = input.nowMs;
    mkdirSync(dirname(input.marks), { recursive: true });
    writeFileSync(`${input.marks}.tmp`, JSON.stringify(kept));
    renameSync(`${input.marks}.tmp`, input.marks);
    return true;
  } catch { return false; }
}

export function workEventMarksPath(stateRoot: string): string { return join(stateRoot, 'fed-state', 'work-events-seen.json'); }

// ── the pull row's events (every `work next` door shares liveWorkNextDeps.record) ─────────────────────

/** HAND-TAB-ONE-CONTRACT ⓒ — the work events one pull row implies (fail-open · never blocks the claim). */
export function pullRowEvents(seat: string, row: Record<string, unknown>, deps: Parameters<typeof recordHandedOffPrs>[1], paths: { ledger?: string; marks?: string; usage?: (seat: string) => WorkUsage | undefined } = {}): void {
  try {
    if (row.outcome === 'claimed' && typeof row.cell === 'string') recordWorkEvent({ seat, cell: row.cell, event: 'claimed', source: 'work-next', ...claimUsage(row, paths.usage?.(seat)) }, paths.ledger);
    if (Array.isArray(row.waiting) && row.waiting.length) recordHandedOffPrs(seat, deps, paths.marks, paths.ledger);
  } catch { /* events never block work next */ }
}

/** HAND-TAB-ONE-CONTRACT ⓒ — `pr-opened` for each of the caller's own waiting cells whose PR is up and handed off (worktree
 *  clean · pushed — prDone null), once per seat × cell × PR. Fail-open. */
export function recordHandedOffPrs(seat: string, deps: Pick<WorkNextDeps, 'cells' | 'waitOf' | 'prDone' | 'now'> & { readonly prsNaming: (cell: BoardCell) => readonly number[] }, marks = workEventMarksPath(elanousStateRoot()), ledger?: string): number {
  let n = 0;
  try {
    const board = deps.cells();
    const openCells = new Set(board.filter((c) => c.status === 'yellow' || c.status === 'red').map((c) => c.id));
    const mine = board.filter((c) => c.status === 'yellow' && ((c.writer?.seat ?? c.owner ?? '').split('/')[0]!.trim().toUpperCase() === seat));
    for (const cell of mine) {
      let waiting = false; let todo: string | null = 'unknown';
      try { waiting = !!deps.waitOf?.(cell); } catch { waiting = false; }
      if (!waiting) continue;
      try { todo = deps.prDone ? deps.prDone(cell) : null; } catch { todo = 'unknown'; }
      if (todo !== null) continue;
      for (const pr of deps.prsNaming(cell)) if (recordPrOpenedOnce({ seat, cell: cell.id, pr, nowMs: deps.now(), marks, openCells, ...(ledger ? { ledger } : {}) })) n++;
    }
  } catch { /* events never block work next */ }
  return n;
}

// ── usage fields (HAND-POOL-LEDGER-SCALE · 대표 11-29 «누가 손 탭을 어떻게 쓰는지») ──────────────────────────────────────────

const tag = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

function usageOf(e: WorkUsage): WorkUsage {
  const coordinator = tag(e.coordinator)?.toUpperCase();
  return {
    ...(coordinator ? { coordinator } : {}), ...(tag(e.runtime) ? { runtime: tag(e.runtime)! } : {}), ...(tag(e.model) ? { model: tag(e.model)! } : {}),
    ...(typeof e.costUsd === 'number' && Number.isFinite(e.costUsd) && e.costUsd >= 0 ? { costUsd: e.costUsd } : {}), ...(tag(e.result) ? { result: tag(e.result)! } : {}),
  };
}

/** The usage a claim row implies: the coordinator = the cell's owner it was taken from (`from`), else the space it was lent
 *  to · the seat's runtime / model from the caller's registry reader (unknown = left out, never guessed). */
export function claimUsage(row: Record<string, unknown>, seatUsage?: WorkUsage): WorkUsage {
  const lend = row.lend as { to?: unknown } | undefined;
  return usageOf({ ...(seatUsage ?? {}), coordinator: tag(row.from) ?? tag(lend?.to) });
}

/** A work event with its usage fields (the same fold as `handWorkEvents`, plus coordinator · runtime · model · cost · result).
 *  done (cell green · doneBy) → result green · blocked → result blocked · pr-opened → result pr — unless the row names one. */
export function handUsageEvents(facts: readonly Fact[]): WorkEvent[] {
  const events = handWorkEvents(facts);
  let i = 0;
  const out: WorkEvent[] = [];
  for (const f of facts) {
    const isWork = f.type === 'work' && f.seat && f.cell && (['claimed', 'blocked', 'block', 'pr-opened', 'done'] as const).includes(f.state as 'claimed');
    const isGreen = f.type === 'cell' && f.state === 'green' && f.doneBy && f.cell;
    if (!isWork && !isGreen) continue;
    const e = events[i++];
    if (!e) break;
    const fallback = e.event === 'done' ? 'green' : e.event === 'blocked' ? 'blocked' : e.event === 'pr-opened' ? 'pr' : undefined;
    out.push({ ...e, ...usageOf({ coordinator: f.coordinator, runtime: f.runtime, model: f.model, costUsd: f.costUsd, result: f.result ?? fallback }) });
  }
  return out;
}

/** The live usage tags of a seat: its registry row's runtime (seat-registry.json via kit/seat-area). Model and cost are not in
 *  the registry — left out (the usage table says «?»), never guessed. Fail-open: undefined. */
export function liveSeatUsage(seat: string): WorkUsage | undefined {
  try {
    const contract = require('../kit/seat-area/contract.js') as typeof import('../kit/seat-area/contract.js');
    const id = seat.trim().toUpperCase();
    const row = contract.liveContractInputs().bindings.find((b) => b.address.trim().toUpperCase() === id);
    return row?.runtime ? { runtime: row.runtime } : undefined;
  } catch { return undefined; }
}
