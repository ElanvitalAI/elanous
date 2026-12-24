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
export function factsReadOrder(cells: readonly CellIn[], asked: ReadonlySet<number>, missing: (cell: CellIn, prs: readonly number[]) => number, stamped: (cell: CellIn) => boolean = () => false): number[] {
  const rows = cells.filter(c => c.status === 'yellow').flatMap(c => {
    const refs = evidencePrRefs(c.evidence ?? '');
    const prs = refs.filter(pr => asked.has(pr));
    return prs.length ? [{ prs, stamped: stamped(c), missing: missing(c, refs), since: c.updatedAt ?? '' }] : [];
  });
  rows.sort((a, b) =>
    Number(b.stamped) - Number(a.stamped) ||
    a.missing - b.missing || a.since.localeCompare(b.since));
  return [...new Set([...rows.flatMap(r => r.prs), ...[...asked].sort((a, b) => b - a)])];
}

/** What this host can tell without reading a PR's facts. Unreadable counts as missing: it only moves the cell back in line. */
export function locallyMissing(stateRoot: string, d: Pick<CollectorDeps, 'landedHead' | 'mergedHead' | 'receipt'>, review = savedReviewAt) {
  const memo = new Map<number, number>();
  const ofPr = (pr: number): number => {
    const had = memo.get(pr);
    if (had !== undefined) return had;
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

/** The judge's `enqueueFacts` port: the PRs its tick found unread go first, in the order above, then the served rows whose refresh is due. */
export function orderedFactsRead(d: { readonly cells: readonly CellIn[]; readonly pending: Set<number>; readonly due: Set<number>; readonly stateRoot: string; readonly undoRoot?: () => string;
  readonly sources: Parameters<typeof locallyMissing>[1] & Pick<CollectorDeps, 'merged'>; readonly batch: () => LocalFactsDeps;
  /** Hands the ordered list to a reader outside the tick (facts-reader.ts) · absent = read here. */
  readonly handOff?: (jobs: readonly number[]) => unknown }) {
  return (prs: ReadonlySet<number>): unknown => {
    const missing = locallyMissing(d.stateRoot, d.sources);
    const redRows = new Map<string, Set<string>>();
    let records: readonly Measurement[];
    try {
      const root = d.undoRoot?.() ?? d.stateRoot;
      records = readUndoStore(root).records;
      records = sealedOnly(root, records).records;
    } catch {
      records = [];
    }
    for (const record of records) {
      if (record.without !== 'red') continue;
      if (!redRows.has(record.cell)) redRows.set(record.cell, new Set());
      redRows.get(record.cell)!.add(record.row);
    }
    const stamped = (cell: CellIn) => {
      if (!cell.contract) return false;
      const rows = [
        ...cell.contract.core,
        ...cell.contract.edges,
        ...(cell.contract.universe ?? []),
      ];
      return rows.length > 0 && rows.every(row => redRows.get(cell.id)?.has(row.id));
    };
    const unread = factsReadOrder(d.cells, new Set([...d.pending, ...prs]), (cell, refs) => missing(cell, refs.filter(pr => d.sources.merged.has(pr))), stamped);
    const batch = d.batch();
    const refresh = dueLandedText(batch, batch.open().sources);
    let jobs = [...refresh, ...unread, ...[...d.due].filter(pr => !d.pending.has(pr) && !prs.has(pr))];
    jobs = [...new Set(jobs)];
    d.pending.clear(); d.due.clear();
    if (d.handOff) return d.handOff(jobs); // also with nothing to read: it returns what the last reader reported
    if (jobs.length) collectLocalFacts(batch, jobs);
  };
}

/** The production reader takes undo records from the one instance store. */
export const liveOrderedFactsRead = (input: Parameters<typeof orderedFactsRead>[0]) => orderedFactsRead({ ...input, undoRoot: undoStoreRoot });
