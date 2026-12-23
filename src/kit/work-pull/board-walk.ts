// kit/work-pull/board-walk — WORK-NEXT-CURRENT-BOARD-FIRST (0.3.40 · 대표 11-29 «완결률 우선: 현재 판 먼저, 현재 판이
// 비었거나 막혔을 때만 다음 판»). `eln work next` over the pull boards (kit/work-pull pullBoards): the working board first,
// a later board only when every earlier one has 0 claimable · WIP 1 across the walk · `peek` = the same walk with every
// write stubbed (the federation KPI's idle-with-work asks it — one judgment, no copy).
// 세 얼굴: 관측 = the result's version · versionReason («fallthrough: 0.3.40 claimable 0») · tried ⊕ one work-next.jsonl
//          row per board asked · 판단 근거 = workNext per board (rules, no LLM) · 수복과 인계 = an all-empty walk is exit 3
//          naming every board; a lost race on one board moves to the next candidate, then the next board.
import { NETWORK_DOORS, workNext, type BoardCell, type WorkNextDeps, type WorkNextResult } from '../../steward/space/work-next.js';

/** WORK-NEXT-CURRENT-BOARD-FIRST — the boards one pull walks: `versions[0]` = the working board, then the fallthrough
 *  boards in order (kit/work-pull pullBoards); `depsFor` = the board's deps (shared reads across boards are the caller's). */
export interface WorkNextBoards {
  readonly versions: readonly string[];
  readonly depsFor: (version: string) => WorkNextDeps;
}

/** A walk result: the board it answered on, why that board, and the boards it looked at (in order). */
export type BoardWorkNextResult = WorkNextResult & { readonly version: string; readonly versionReason?: string; readonly versionLine?: string; readonly tried: readonly string[] };

/** Why a later board: every earlier board had 0 claimable. */
export const fallthroughReason = (earlier: readonly string[]): string => `fallthrough: ${earlier.join(' · ')} claimable 0`;

/**
 * WORK-NEXT-ALL-ACTIVE-VERSIONS ① — the board a named cell lives on, for the doors that act on ONE cell (`eln work block` ·
 * `eln work release` · `eln work who`) when no `--version` is given: the first of `versions` (the working board first) whose
 * cells carry `cellId`. undefined = on none of them (the caller keeps the working board and its «no cell» answer).
 * 12-01: a hand that `work next` handed a 0.4.3 cell (fallthrough) could not block or release it without `--version 0.4.3`
 * («no cell … in 0.4.2» exit 5 · «claim writer=not-held»).
 */
export function boardOfCell(cellId: string, versions: readonly string[], cellsOf: (version: string) => readonly { readonly id: string }[]): string | undefined {
  for (const v of [...new Set(versions)]) {
    let cells: readonly { readonly id: string }[] = [];
    try { cells = cellsOf(v); } catch { cells = []; }
    if (cells.some((c) => c.id === cellId)) return v;
  }
  return undefined;
}

/** The boards a one-cell door looks a cell up on: the working board, every later scheduled board (version order), then the
 *  earlier scheduled boards (newest first). Pure. */
export function cellLookupBoards(working: string, scheduled: readonly string[], cmp: (a: string, b: string) => number, isBoard: (v: string) => boolean): string[] {
  const rows = [...new Set(scheduled.map((v) => v.trim()))].filter((v) => v !== working && isBoard(v));
  if (!isBoard(working)) return [working, ...rows.sort(cmp)];
  const later = rows.filter((v) => cmp(v, working) > 0).sort(cmp);
  const earlier = rows.filter((v) => cmp(v, working) < 0).sort((a, b) => cmp(b, a));
  return [working, ...later, ...earlier];
}

/** The same deps with every write stubbed (a claim «wins» without touching the ledger · no rows · no lend · no resume). */
/** WIP-GUARD-AUTOPARK — the yellow cells the atomic WIP fence (checklist.ts findActiveWipConflict) counts as `seat`'s: the raw
 *  writer row, else the owner (old names folded like workNext does). Excluded on the OTHER walked boards once the probes found
 *  no active own cell there (every one of them waits / is parked). */
export function fenceHeldIds(seatRaw: string, cells: readonly BoardCell[]): string[] {
  const canon = (raw: string | undefined): string => {
    const u = (raw ?? '').split('/')[0]!.trim().toUpperCase();
    if (!u) return u;
    try { return (require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js')).canonicalSeatId(u); } catch { return u; }
  };
  const seat = canon(seatRaw);
  return cells.filter((c) => c.status === 'yellow' && canon(c.writer?.seat ?? c.owner) === seat).map((c) => c.id);
}

// PEEK-NO-LEASE (12-03 11:1xZ): a peek also drops `noteLease` — it ACQUIRED a real nexus writer lease for the asked seat on
// the first claimable cell of every walked board. liveSeatHasWork asks every seat (pane-less HAND-02/04/05/07/12/16 too) and
// every real pull probes each board with these deps first, so 88 live leases sat on 22 seats (50 on six seats with no pane ·
// worktree = the HQ home · head unknown) and 148 of 269 pulls lost «lease-held» to them.
export function peekDeps(deps: WorkNextDeps): WorkNextDeps {
  const { record: _r, lend: _l, resume: _s, noteLease: _n, closeObsoleteRepair: _c, claimRecheck: _q, ...rest } = deps; // claimRecheck asks GitHub, and a look claims nothing
  return {
    ...rest, swap: () => ({ outcome: 'swapped' as const }), ...(deps.setWriter ? { setWriter: () => ({ outcome: 'swapped' as const }) } : {}),
    // closeObsoleteRepair writes the board too: a «no write» look settled 64 live cells (12-23). It succeeds on paper where the
    // pull's own write would, so a look lets go of a hand's obsolete cell exactly like the pull it stands for.
    ...(deps.lookOnly ? { closeObsoleteRepair: deps.closeObsoleteRepair } : deps.closeObsoleteRepair ? { closeObsoleteRepair: (_cell: BoardCell, pr: number, state: 'merged' | 'closed') => state === 'merged' || deps.closedConfirmed?.(pr) === true } : {}),
  };
}

/** WORK-NEXT-PEEK-WRITES — a walk that only looks (`peek` · the resident gate): no write, and no door that can ask GitHub is left on
 *  the deps, so no wrapper put around them can open one again. A PR whose state only GitHub can tell goes to `unknown`; an obsolete
 *  repair cell the pull would close goes to `obsolete`. */
export function lookOnlyDeps(deps: WorkNextDeps, on: { readonly unknown?: (pr: number) => void; readonly obsolete?: (cell: BoardCell) => void } = {}): WorkNextDeps {
  const offline: { -readonly [K in keyof WorkNextDeps]: WorkNextDeps[K] } = peekDeps(deps);
  for (const door of NETWORK_DOORS) delete offline[door];
  return {
    ...offline, lookOnly: true,
    ...deps.localReads?.((pr) => on.unknown?.(pr)),
    ...(deps.closeObsoleteRepair ? { closeObsoleteRepair: (cell: BoardCell) => { on.obsolete?.(cell); return true; } } : {}),
  };
}

/**
 * `eln work next` over the pull boards: an active own cell on any walked board first (WIP 1 across the walk), then the
 * first board — in order — with a claim; a board is skipped only when it answers 0 claimable. All boards empty = exit 3
 * naming every board. Each board uses the hand-pull contract of {@link workNext}.
 * `peek` = the same walk without a single write.
 */
export function workNextAcrossBoards(seatRaw: string, boards: WorkNextBoards, opts: { scope?: string; peek?: boolean; wipOnly?: boolean } = {}): BoardWorkNextResult {
  const versions = [...new Set(boards.versions)];
  if (!versions.length) throw new Error('work next: no board to pull from');
  const made = new Map<string, WorkNextDeps>();
  const depsAt = (i: number): WorkNextDeps => {
    const v = versions[i]!;
    let d = made.get(v);
    if (!d) {
      const base = boards.depsFor(v);
      // WIP-GUARD-AUTOPARK — the probes below continue an active own cell on any walked board first, so by the time a board
      // claims, the caller's cells on the other boards all wait: the atomic fence must not count them (12-01 exit-4 loop).
      const walkedExcludes = (): string[] => versions.flatMap((_v, j) => (j === i ? [] : fenceHeldIds(seatRaw, depsAt(j).cells())));
      d = { ...(i === 0 ? base : { ...base, versionReason: fallthroughReason(versions.slice(0, i)) }), boardIndex: i, walkedVersions: versions, ...(versions.length > 1 ? { walkedExcludes } : {}) };
      if (opts.peek) d = lookOnlyDeps(d);
      made.set(v, d);
    }
    return d;
  };
  // DSP-OBSERVE-HOT-PATH: `wipOnly` rides a peek only — the walk answers 4 (own active cell on a walked board) or 3, no pool walk.
  const pullOptions = { ...(opts.scope ? { scope: opts.scope } : {}), handPull: true, ...(opts.peek && opts.wipOnly ? { wipOnly: true } : {}) };
  const tag = (r: WorkNextResult, i: number): BoardWorkNextResult => {
    const d = depsAt(i);
    return { ...r, version: versions[i]!, ...(d.versionReason ? { versionReason: d.versionReason } : {}), ...(i === 0 && d.versionLine ? { versionLine: d.versionLine } : {}), tried: versions.slice(0, i + 1) };
  };
  const probes: WorkNextResult[] = [];
  if (versions.length > 1) {
    // WIP 1 across the walk — the own active cell on the earliest walked board is continued before anything new.
    for (let i = 0; i < versions.length; i++) {
      const probe = workNext(seatRaw, opts.peek ? depsAt(i) : peekDeps(depsAt(i)), pullOptions);
      if (probe.code === 4) return tag(opts.peek ? probe : workNext(seatRaw, depsAt(i), pullOptions), i);
      probes.push(probe);
    }
  }
  let first: WorkNextResult | undefined;
  const emptyBoards: string[] = [];
  for (let i = 0; i < versions.length; i++) {
    const r = opts.peek && probes[i] ? probes[i]! : workNext(seatRaw, depsAt(i), pullOptions);
    if (r.code !== 3 || r.blocked === 'host-disk') return tag(r, i);
    first ??= r;
    if (r.breakdown) emptyBoards.push(`${versions[i]}: ${r.breakdown}`);
  }
  if (versions.length === 1) return tag(first!, 0);
  const empty = first as Extract<WorkNextResult, { code: 3 }>;
  const d0 = depsAt(0);
  return { code: 3, line: empty.line.replace(/\(([^()]*)\)$/u, `(${versions.join(' → ')})`),
    ...(emptyBoards.length ? { breakdown: `${emptyBoards.join(' · ')} · next boards ${versions.slice(1).join(' · ')} claimable 0` } : {}),
    version: versions[0]!, ...(d0.versionReason ? { versionReason: d0.versionReason } : {}), ...(d0.versionLine ? { versionLine: d0.versionLine } : {}), tried: versions };
}
