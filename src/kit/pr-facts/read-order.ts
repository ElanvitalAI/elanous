/**
 * JUDGE-FACTS-READY-FIRST — which unread PRs the judge reads first.
 *
 * S: 12-22 18:29 KST — 527 cells waited for PR facts and one tick reads 150–340 PRs, newest PR number first. Cells that
 *    already had everything the judge can see without the facts (registered scene · passing receipt · clear review) had old PRs, so each tick started again at the newest numbers and stopped before it reached them.
 * A: read cell by cell — first the cells with the least still missing, then the ones that waited longest — and keep a cell's PRs
 *    together, because a cell is judged only when all of its PRs are read. PRs no waiting cell names come last, newest first.
 * 세 얼굴: 관측 = desk event `facts-local` / 판단 근거 = the cell's contract ⊕ receipt ⊕ saved review / 수복과 인계 = an unread PR is asked
 *          again next tick. The order decides nothing about a signature.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readUndoStore, undoStoreRoot } from '../undo-records/store.js';
import type { Measurement } from '../undo-records/assessment.js';
import { sealedOnly } from '../undo-records/seal.js';
import { evidencePrRefs } from '../../release-loop/green-triage.js';
import type { CollectorDeps } from '../../judge-butler/collector.js';
import type { CellIn } from '../../judge-butler/done-when.js';
import { contractUnregisteredScenes } from '../requirement-judge/contract-evidence.js';
import { generalReviewCoreClear, savedReviewAt } from '../requirement-judge/contract-review.js';
import { collectLocalFacts, dueLandedText, type LocalFactsDeps } from './local-batch.js';

/** Every asked PR exactly once, best first · pure. `missing` = how much of a cell is known to be absent (0 = only the facts). */
export function factsReadOrder(
  cells: readonly CellIn[],
  asked: ReadonlySet<number>,
  missing: (cell: CellIn, prs: readonly number[]) => number,
  stamped: (cell: CellIn) => boolean = () => false,
  triedAt: (cell: CellIn, prs: readonly number[]) => number = () => 0,
): number[] {
  const rows = cells.filter(c => c.status === 'yellow').flatMap(c => {
    const refs = evidencePrRefs(c.evidence ?? '');
    const prs = refs.filter(pr => asked.has(pr));
    return prs.length ? [{ prs, stamped: stamped(c), missing: missing(c, refs), tried: triedAt(c, prs), since: c.updatedAt ?? '' }] : [];
  });
  rows.sort((a, b) =>
    a.missing - b.missing ||
    Number(b.stamped) - Number(a.stamped) ||
    a.tried - b.tried ||
    a.since.localeCompare(b.since));
  return [...new Set([...rows.flatMap(r => r.prs), ...[...asked].sort((a, b) => b - a)])];
}

/** Share successful receipt reads within a collect and ordering pass. */
export function memoReceipt(d: Pick<CollectorDeps, 'receipt' | 'receiptMark'>): CollectorDeps['receipt'] {
  const answers = new Map<number, Map<string, { mark?: string; value: ReturnType<CollectorDeps['receipt']> }>>();
  return (pr, head) => {
    const byHead = answers.get(pr);
    const mark = d.receiptMark ? (() => { try { return d.receiptMark!(pr); } catch { return undefined; } })() : undefined;
    const prior = byHead?.get(head);
    // A folder mark is the mutable receipt revision. Reuse both green and null answers only while
    // that mark is unchanged. With no mark preserve the established in-process memo semantics;
    // live sources provide a mark, so mutable receipts still invalidate at the folder boundary.
    if (prior && prior.mark === mark) return prior.value;
    const answer = d.receipt(pr, head);
    if (answer !== undefined || mark !== undefined) {
      const entries = byHead ?? new Map();
      entries.set(head, { mark, value: answer });
      answers.set(pr, entries);
    }
    return answer;
  };
}

/** What this host can tell without reading a PR's facts. Unreadable counts as missing: it only moves the cell back in line. */
export function locallyMissing(stateRoot: string, d: Pick<CollectorDeps, 'landedHead' | 'mergedHead' | 'receipt'>, review = savedReviewAt,
  /** Past its time nothing more is asked: the PR counts as missing, which only moves its cell back in line. */
  late: () => boolean = () => false) {
  const memo = new Map<number, number>();
  const ofPr = (pr: number): number => {
    const had = memo.get(pr);
    if (had !== undefined) return had;
    if (late()) return 2; // not-policy: receipt ⊕ review, both unasked
    let n = 2; // not-policy: receipt ⊕ review
    try {
      const head = d.landedHead(pr) ?? d.mergedHead?.(pr);
      if (head) {
        const receipt = d.receipt(pr, head), r = review(stateRoot, pr, head);
        if (receipt?.focusedExit === 0) n--;
        if (r && generalReviewCoreClear(r)) n--;
      }
    } catch { /* unreadable = missing */ }
    memo.set(pr, n);
    return n;
  };
  return (cell: CellIn, prs: readonly number[]): number =>
    (cell.contract ? contractUnregisteredScenes(cell.contract).length : 0) + Math.max(0, ...prs.map(ofPr)); // every PR must have its receipt and review: the worst one counts
}

export function stampedCells(root: string): (cell: Pick<CellIn, 'id' | 'contract'>) => boolean {
  const redRows = new Map<string, Set<string>>();
  let records: readonly Measurement[];
  try { records = sealedOnly(root, readUndoStore(root).records).records; } catch { records = []; }
  for (const record of records) {
    if (record.without !== 'red') continue;
    if (!redRows.has(record.cell)) redRows.set(record.cell, new Set());
    redRows.get(record.cell)!.add(record.row);
  }
  return cell => {
    if (!cell.contract) return false;
    const rows = [...cell.contract.core, ...cell.contract.edges, ...(cell.contract.universe ?? [])];
    return rows.length > 0 && rows.every(row => redRows.get(cell.id)?.has(row.id));
  };
}

/** The judge's `enqueueFacts` port: the PRs its tick found unread go first, in the order above, then the served rows whose refresh is due. */
export function orderedFactsRead(d: { readonly cells: readonly CellIn[]; readonly pending: Set<number>; readonly due: Set<number>; readonly stateRoot: string; readonly undoRoot?: () => string;
  readonly sources: Parameters<typeof locallyMissing>[1] & Pick<CollectorDeps, 'merged'>; readonly batch: () => LocalFactsDeps;
  /** Hands the ordered list to a reader outside the tick (facts-reader.ts) · absent = read here. */
  readonly handOff?: (jobs: readonly number[]) => unknown;
  /** FACTS-ORDER-HAS-A-CLOCK (12-27): asking every waiting PR for its place took 487 s of one judge round, which then signed nothing.
   *  The order is worth `orderMs` in all; absent = no limit. */
  readonly orderMs?: number; readonly now?: () => number;
  /** Names the seconds of each part in the caller's report. */
  readonly timed?: <T>(part: string, fn: () => T) => T }) {
  const timed = d.timed ?? (<T>(_part: string, fn: () => T): T => fn());
  const now = d.now ?? Date.now;
  return (prs: ReadonlySet<number>): unknown => {
    const until = d.orderMs === undefined ? Infinity : now() + d.orderMs;
    const late = () => now() >= until;
    const batch = d.batch();
    const initial = timed('factsOrder.open', () => batch.open());
    const cache = initial.cache;
    const sharedReceipt = memoReceipt(d.sources);
    const source = { ...initial.sources, receipt: sharedReceipt };
    const receipt: CollectorDeps['receipt'] = (pr, head) => {
      if (cache && source.landedHead(pr) === head) {
        const tier = cache.tier(pr, source);
        const row = cache.cached(pr, source, tier === 'reuse');
        if (tier !== 'active' && row) return row.receipt;
      }
      return sharedReceipt(pr, head);
    };
    const missing = locallyMissing(d.stateRoot, { ...d.sources, receipt }, undefined, late);
    let stamped: (cell: CellIn) => boolean = () => false;
    try { stamped = stampedCells(d.undoRoot?.() ?? d.stateRoot); } catch { /* unreadable undo store preserves the ordinary order */ }
    const stampedPrs = new Set(
      d.cells.filter(c => c.status === 'yellow' && stamped(c)).flatMap(c => evidencePrRefs(c.evidence ?? '')),
    );
    let tried: Record<string, number> = {};
    if (typeof batch.metaFile === 'string') {
      try { tried = JSON.parse(readFileSync(join(dirname(batch.metaFile), 'facts-tried.json'), 'utf8')) as Record<string, number>; } catch { /* unreadable or absent treated as untried */ }
    }
    const triedAt = (_cell: CellIn, refs: readonly number[]) => Math.max(0, ...refs.map(pr => tried[pr] ?? 0));
    const cellMissing = (cell: CellIn, refs: readonly number[]) => missing(cell, refs.filter(pr => d.sources.merged.has(pr)));
    const unread = timed('factsOrder.missing', () => factsReadOrder(d.cells, new Set([...d.pending, ...prs]), cellMissing, stamped, triedAt));
    const readySet = new Set(
      d.cells.filter(c => c.status === 'yellow').flatMap(c => {
        const refs = evidencePrRefs(c.evidence ?? '');
        return refs.length && cellMissing(c, refs) === 0 ? refs : [];
      }),
    );
    const refresh = timed('factsOrder.refresh', () => dueLandedText(batch, initial.sources, undefined, late));
    const dueOnly = [...d.due].filter(pr => !d.pending.has(pr) && !prs.has(pr));
    const firstNonReady = unread.findIndex(pr => !readySet.has(pr));
    const readySplit = firstNonReady === -1 ? unread.length : firstNonReady;
    const jobs = [...new Set([
      ...unread.slice(0, readySplit),
      ...refresh.filter(pr => readySet.has(pr)),
      ...unread.slice(readySplit).filter(pr => stampedPrs.has(pr)),
      ...refresh.filter(pr => !readySet.has(pr) && stampedPrs.has(pr)),
      ...dueOnly.filter(pr => stampedPrs.has(pr)),
      ...refresh.filter(pr => !readySet.has(pr) && !stampedPrs.has(pr)),
      ...unread.slice(readySplit).filter(pr => !stampedPrs.has(pr)),
      ...dueOnly.filter(pr => !stampedPrs.has(pr)),
    ])];
    cache?.flushSlice();
    d.pending.clear(); d.due.clear();
    if (d.handOff) return timed('factsOrder.handOff', () => d.handOff!(jobs)); // also with nothing to read: it returns what the last reader reported
    if (jobs.length) collectLocalFacts(batch, jobs);
  };
}

/** The production reader takes undo records from the one instance store. */
export const liveOrderedFactsRead = (input: Parameters<typeof orderedFactsRead>[0]) => orderedFactsRead({ ...input, undoRoot: undoStoreRoot });
