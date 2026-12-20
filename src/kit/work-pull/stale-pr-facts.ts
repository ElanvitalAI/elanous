// WORK-NEXT-STALE-PR-SNAPSHOT-CLAIMABLE-ZERO (P0 · 12-19 15:56 KST): every hand got «일감 0» from `eln work next` — board 1288
// cells, claimable 0. The shared open-PR snapshot (kit/gh-governor/open-pr-snapshot.ts) was older than ttl_sec (60) while GitHub
// GraphQL was rate-limited, the bounded work-pull read (8 s) threw on `source: 'stale'`, wait facts became null and EVERY cell
// read «awaiting-verdict». One stale file froze the whole hand pool.
//
// The rule now (numbers = graphs/policies/gh-governor.yaml open_pr_snapshot):
//   (a) a stale snapshot the governor still serves (≤ stale_max_sec) is used as is — mode «stale-served»;
//   (b) older than that (or the read failed outright), the last snapshot FILE is used up to work_pull_unverified_max_sec —
//       mode «unverified»: a cell whose declared paths a listed PR touches stays «awaiting-verdict» (PR facts unconfirmed),
//       a cell no listed PR touches stays claimable (fail-open only where no path conflict is known);
//   (c) beyond that, no file, or an incomplete file (skipped PRs) → unreadable: the pre-fix fail-closed rule.
// The state (mode · age · reason) rides along so an empty answer names its cause.

import { cellAreaPaths } from '../seat-area/index.js';

export type PrFactsMode = 'fresh' | 'stale-served' | 'unverified';
export interface PrFactsState { readonly mode: PrFactsMode; readonly ageSec: number; readonly reason?: string }

export interface SnapshotReadLike {
  readonly prs: readonly unknown[]; readonly fetchedAt: number; readonly source: 'cache' | 'fresh' | 'stale'; readonly skipped?: readonly unknown[];
}
export interface SnapshotFileLike { readonly fetchedAt: number; readonly prs: readonly unknown[]; readonly skipped?: readonly unknown[] }

export interface WorkPullPrDeps {
  /** The bounded governor read (fresh file · one refresh · or a stale file ≤ stale_max_sec). May throw. */
  readonly read: () => SnapshotReadLike;
  /** The last snapshot file as it lies (no GitHub) · null = absent / unreadable. */
  readonly readFile: () => SnapshotFileLike | null;
  /** The clock, read after the governor read (a refresher may write the file while the read runs). */
  readonly now: () => number;
  /** open_pr_snapshot.work_pull_unverified_max_sec · 0 = no unverified fallback. */
  readonly unverifiedMaxSec: number;
  /** false = the pre-fix rule (any stale read is unreadable) — kept for the RED control scene. */
  readonly repair?: boolean;
}

const ageOf = (fetchedAt: number, nowMs: number): number => Math.max(0, Math.round((nowMs - fetchedAt) / 1000));
const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 200);

/** Open PRs for a work pull with their freshness state · throws when the facts are unreadable (callers fail closed). */
export function readWorkPullPrs(d: WorkPullPrDeps): { readonly prs: readonly unknown[]; readonly state: PrFactsState } {
  const repair = d.repair !== false;
  let failure: string;
  let readFailedClosed: string | null = null;
  try {
    const r = d.read();
    // An incomplete read (PRs whose head moved or whose files were unreadable) fails closed — never an older file in its place:
    // the skipped PRs may be new ones no older file lists (r1 must).
    if (r.skipped?.length) { readFailedClosed = `open PR snapshot incomplete (${r.skipped.length} skipped)`; throw new Error(readFailedClosed); }
    if (r.source !== 'stale') return { prs: r.prs, state: { mode: 'fresh', ageSec: ageOf(r.fetchedAt, d.now()) } };
    if (repair) return { prs: r.prs, state: { mode: 'stale-served', ageSec: ageOf(r.fetchedAt, d.now()), reason: 'stale-snapshot' } };
    failure = 'open PR snapshot is stale or incomplete';
  } catch (e) {
    if (readFailedClosed) throw e;
    failure = msg(e);
  }
  if (!repair || !(d.unverifiedMaxSec > 0)) throw new Error(failure);
  const f = d.readFile();
  if (!f) throw new Error(`${failure} · no snapshot file`);
  if (f.skipped?.length) throw new Error(`${failure} · snapshot file incomplete (${f.skipped.length} skipped)`);
  const nowMs = d.now();
  if (f.fetchedAt > nowMs + 5_000) throw new Error(`${failure} · snapshot clock skew`);
  const ageSec = ageOf(f.fetchedAt, nowMs);
  if (ageSec > d.unverifiedMaxSec) throw new Error(`${failure} · snapshot ${ageSec}s old > ${d.unverifiedMaxSec}s`);
  return { prs: f.prs, state: { mode: 'unverified', ageSec, reason: `stale-snapshot: ${failure}` } };
}

/** The paths a cell declares: `path:` refs ⊕ the seat-area reading of its text («대상 경로:» ⊕ repo-looking paths · kit/seat-area). */
export function cellDeclaredPaths(cell: { readonly id?: string; readonly title?: string; readonly body?: string; readonly doneCriterion?: string; readonly refs?: readonly string[] }): string[] {
  const refs = (cell.refs ?? []).filter((r) => r.startsWith('path:') && r.length > 5).map((r) => r.slice(5));
  return cellAreaPaths({ id: cell.id ?? '', ...(cell.title !== undefined ? { title: cell.title } : {}), ...(cell.body !== undefined ? { body: cell.body } : {}),
    ...(cell.doneCriterion !== undefined ? { doneCriterion: cell.doneCriterion } : {}), paths: refs });
}

const overlaps = (a: string, b: string): boolean => {
  const x = a.replace(/\/+$/, ''); const y = b.replace(/\/+$/, '');
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
};

/** Under «unverified» PR facts: the first listed open PR touching one of the cell's declared paths, or null. */
export function unverifiedPathConflict(
  cell: Parameters<typeof cellDeclaredPaths>[0],
  prs: readonly { readonly number: number; readonly files?: readonly string[] }[],
): { readonly pr: number; readonly path: string } | null {
  const paths = cellDeclaredPaths(cell);
  if (!paths.length) return null;
  for (const pr of prs) for (const f of pr.files ?? []) for (const p of paths) if (overlaps(f, p)) return { pr: pr.number, path: f };
  return null;
}

/** One line for an empty answer / ledger row. */
export function prFactsLine(s: PrFactsState): string {
  return `open-PR facts ${s.mode} · snapshot age ${s.ageSec}s${s.reason ? ` · ${s.reason}` : ''}`;
}
