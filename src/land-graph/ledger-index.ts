// The receipt cards lack ordered land events. Keep one active ledger's history and
// PR lookups in process. Rotation, truncation or a changed fingerprint rebuilds it.
import { statSync } from 'node:fs';
import { readJsonlTail, type JsonlTailState } from '../kit/incremental-tail/index.js';
import type { LedgerRow } from './land-graph.js';

function decode(line: string): LedgerRow | null {
  try { return JSON.parse(line) as LedgerRow; } catch { return null; }
}

function emptyIndex() {
  return {
    latest: new Map<number, LedgerRow>(), live: [] as LedgerRow[], synthetic: [] as LedgerRow[],
    landed: new Map<number, string>(), decisions: new Map<number, LedgerRow>(),
  };
}

type Index = ReturnType<typeof emptyIndex>;
let cached: { path: string; state: JsonlTailState<LedgerRow>; index: Index; ctimeNs?: bigint } | undefined;

function add(index: Index, row: LedgerRow) {
  if (row.synthetic) { index.synthetic.push(row); return; }
  index.live.push(row);
  index.latest.set(row.pr, row);
  if (row.event === 'landed') index.landed.set(row.pr, row.head);
  if (row.event === 'decision') index.decisions.set(row.pr, row);
}

const READS = 3, PAUSE_MS = 5; // not-policy: a neighbour that disturbs three whole reads in a row is not a landing

/** A landing can touch the file at the very moment the read is checked: its time has moved, its new size is not seen yet. Growth is accepted by the
 *  read itself; that moment was not, and it still ended judge rounds (24 from 12-26 to 12-29). The read starts again on the file as it is now. */
export function indexLandLedger(path: string) {
  for (let left = READS - 1; ; left--) {
    try { return readLandLedger(path); }
    catch (error) { if (!left || !String(error).includes('changed during read')) throw error; }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, PAUSE_MS); // the neighbour finishes its write
  }
}

function readLandLedger(path: string) {
  const st = statSync(path, { bigint: true, throwIfNoEntry: false });
  const prior = cached?.path === path ? cached : undefined;
  // A same-size in-place rewrite can leave both 64B head and tail fingerprints unchanged.
  const sameSizeEdit = !!prior && !!st && st.size === BigInt(prior.state.offset + prior.state.partial.length) && st.ctimeNs !== prior.ctimeNs;
  // Landings are written all the time. A row written during this read is read next time; refusing it ended 15 judge rounds on 12-26.
  const tail = readJsonlTail(path, sameSizeEdit ? null : prior?.state, { decode, acceptGrowth: true });
  const index = prior && !sameSizeEdit && tail.kind !== 'full' && tail.state ? prior.index : emptyIndex();
  for (let i = tail.rows.length - tail.added; i < tail.rows.length; i++) add(index, tail.rows[i]!);
  cached = tail.state ? { path, state: tail.state, index, ctimeNs: st?.ctimeNs } : undefined;

  // Match split('\n') even for valid JSON without a newline. Never commit
  // that fragment to the index until the next append completes the line.
  const last = tail.state?.partial.length ? decode(tail.state.partial.toString('utf8')) : null;
  return {
    kind: tail.kind, bytesRead: tail.bytesRead,
    rows(synthetic?: boolean): LedgerRow[] {
      const rows = synthetic === undefined ? tail.rows : synthetic ? index.synthetic : index.live;
      return last && (synthetic === undefined || !!last.synthetic === synthetic) ? [...rows, last] : rows.slice();
    },
    generation(pr: number) {
      return last && !last.synthetic && last.pr === pr ? last : index.latest.get(pr);
    },
    landedHead(pr: number) {
      return last?.event === 'landed' && !last.synthetic && last.pr === pr ? last.head : index.landed.get(pr) ?? null;
    },
    landedHeads() {
      const heads = new Map(index.landed);
      if (last?.event === 'landed' && !last.synthetic) heads.set(last.pr, last.head);
      return heads;
    },
    lastDecisions() {
      const decisions = new Map(index.decisions);
      if (last?.event === 'decision' && !last.synthetic) decisions.set(last.pr, last);
      return decisions;
    },
  };
}
