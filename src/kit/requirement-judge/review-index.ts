// Only the ledger-derived facts are reusable. Saved reviews, focused pins, scene
// passes and carry identity are evaluated again at the signing boundary.
import { statSync } from 'node:fs';
import { readJsonlTail, type JsonlTailState } from '../incremental-tail/index.js';
import { stageLedgerPath, type StageRow } from '../stage-ledger/index.js';
import { fileReviewLedgerStore, mergeGapRows, parseReviewSubject, projectReviewLedger,
  REVIEW_STAGE, reviewGapLedgerPath, type ReviewLedgerProjection } from '../stage-ledger/review.js';

function decode(line: string): StageRow | null {
  if (!line.trim()) return null;
  const row = JSON.parse(line);
  if (row?.stage !== REVIEW_STAGE || typeof row.id !== 'string' || typeof row.subject !== 'string') throw Error('invalid review');
  return row;
}

function lane(path: string, cache: Map<number, ReviewLedgerProjection>) {
  let cursor: JsonlTailState<StageRow> | null = null;
  let changed: number | undefined;
  const byPr = new Map<number, StageRow[]>();
  return (pr: number) => {
    const st = statSync(path, { throwIfNoEntry: false });
    // A same-length edit can leave both tail fingerprints unchanged.
    const reset = st && st.size === cursor?.offset && changed !== st.ctimeMs;
    const tail = readJsonlTail(path, reset ? null : cursor, { decode });
    if (tail.state?.partial.length) throw Error('incomplete review line');
    if (cursor && (tail.kind === 'full' || !tail.state)) {
      byPr.clear();
      cache.clear();
    }
    for (let i = tail.rows.length - tail.added; i < tail.rows.length; i++) {
      const row = tail.rows[i]!;
      const key = parseReviewSubject(row.subject)?.pr;
      if (key === undefined) continue;
      const rows = byPr.get(key) ?? [];
      rows.push(row);
      byPr.set(key, rows);
      cache.delete(key);
    }
    changed = st?.ctimeMs;
    cursor = tail.state && { ...tail.state, rows: [] }; // keep only the byte cursor and per-PR buckets
    return byPr.get(pr) ?? [];
  };
}

function index(root: string) {
  // Each projection contains the PR@head entries for one generation of both lanes.
  const cache = new Map<number, ReviewLedgerProjection>();
  const main = lane(stageLedgerPath(root, REVIEW_STAGE), cache);
  const gaps = lane(reviewGapLedgerPath(root), cache);
  return { root, read(pr: number) {
    const rows = main(pr), gap = gaps(pr);
    let projection = cache.get(pr);
    if (!projection) {
      projection = projectReviewLedger(mergeGapRows(rows, gap));
      cache.set(pr, projection);
    }
    // JUDGE-CACHE-MISS-UNCHANGED-HEAD: the PR's own rows of both lanes — a persisted generation stamp is their content.
    return { projection, rows: [rows, gap] as const };
  } };
}

let active: ReturnType<typeof index> | undefined;
export function reviewFacts(root: string, pr: number): { projection: ReviewLedgerProjection; rows?: readonly [readonly StageRow[], readonly StageRow[]] } | { error: string } {
  if (active?.root !== root) active = index(root);
  try { return active.read(pr); }
  catch {
    // Preserve strict diagnostics and valid final lines without a newline.
    active = undefined;
    const read = fileReviewLedgerStore(root).read();
    return read.ok ? { projection: projectReviewLedger(read.rows) } : { error: read.error ?? 'review ledger unreadable' };
  }
}
