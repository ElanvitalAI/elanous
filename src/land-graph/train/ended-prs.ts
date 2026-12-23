// TRAIN-ENDED-PRS-LEAVE — a pull request that was merged or closed elsewhere leaves the train: its queue line goes and the ledger says so.
//
// S: 12-23 11:14 KST the ledger's last word on 716 pull requests was «parked»; 598 of them had ended. 12 of 198 queue lines were ended ones too.
//    The council and the bottleneck doctor counted them as waiting.
// C: only a car that this serve process parked is asked again. After a restart nobody asks for the older ones, and the hand line lands them.
// A: compare the ledger's waiting ones with the shared list of open pull requests. That list is complete or it is not written.
// Observe = one `train.unpark-drop` row per ended one · Judge = absent from two lists in a row with the same queue line and the same waiting row
// (one that was opened again gets a new one of either) and older than the newest one listed (a new one is not in the first list yet) ·
// Recover = nothing by hand: the rows left before this are written by the first sweep, and whom it could not write down is judged again by the next list.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import type { QueueStore } from './queue.js';

export interface OpenList { readonly fetchedAt: number; readonly prs: readonly { readonly number: number }[]; readonly skipped?: readonly { readonly number: number }[] }
/** The row says that the pull request is over, not that somebody acted on it: the landing audit must not close a prescription with it. */
export const ENDED_ELSEWHERE = 'state ended: merged or closed outside this train';
const WAITS = new Set(['train.parked', 'train.park-renew']);
const LEAVES = new Set(['train.unpark', 'train.unpark-drop', 'train.queue-drop', 'train.stale-evict', 'train.take']);

/** A line of the queue that the repair lane holds: its own result brings it back or ends it. */
const REPAIR_HOLDS = 'parked: repair-lane';

/** The ledger's waiting ones and the time of each one's last waiting row, kept up to date by the bytes that were added since the last look. */
export function ledgerWaits(file: string): () => ReadonlyMap<number, string> {
  const waits = new Map<number, string>(); let at = 0, rest = Buffer.alloc(0), id = '';
  const fold = (line: string): void => {
    if (!line.includes('"train.')) return;
    let row: { event?: string; at?: unknown; pr?: unknown; prs?: unknown };
    try { row = JSON.parse(line); } catch { return; }
    const prs = [row.pr, ...(Array.isArray(row.prs) ? row.prs : [])].filter((n): n is number => typeof n === 'number');
    if (WAITS.has(row.event!)) for (const pr of prs) waits.set(pr, String(row.at));
    else if (LEAVES.has(row.event!)) for (const pr of prs) waits.delete(pr);
  };
  return () => {
    let fd: number;
    try { fd = openSync(file, 'r'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return waits; throw e; }
    try {
      const { size, dev, ino } = fstatSync(fd), now = `${dev}:${ino}`;
      // another file took its place, longer or shorter: read it from its start; who waited still waits until a row says otherwise
      if (now !== id || size < at) { id = now; at = 0; rest = Buffer.alloc(0); }
      const part = Buffer.alloc(1 << 22);
      while (at < size) {
        const n = readSync(fd, part, 0, Math.min(part.length, size - at), at);
        if (!n) break;
        at += n;
        const all = Buffer.concat([rest, part.subarray(0, n)]), end = all.lastIndexOf(10);
        for (const line of all.subarray(0, end + 1).toString('utf8').split('\n')) fold(line);
        rest = Buffer.from(all.subarray(end + 1));   // half a line waits for its other half
      }
    } finally { closeSync(fd); }
    return waits;
  };
}

/** Asked every round; it judges once per new list. Answers the ones that left. `busy` = in a train or under repair: their own run ends them.
 *  It keeps no debt: whom it could not take or write down is judged again by the next list, with what is busy, open and waiting then. */
export function endedPrs(o: { list: () => OpenList | null; waits: () => ReadonlyMap<number, string>; queue: Pick<QueueStore, 'rawLines' | 'takeSame'>; /** throws when the row is not on disk */ ledger: (row: Record<string, unknown>) => void; failed?: (pr: number, why: string) => void }): (busy: ReadonlySet<number>) => number[] {
  let seen = 0, before: ReadonlyMap<number, string> = new Map();
  return busy => {
    const list = o.list();
    if (!list?.prs.length || list.fetchedAt <= seen) return [];
    const open = new Set([...list.prs, ...list.skipped ?? []].map(p => p.number)), newest = Math.max(...open), lines = o.queue.rawLines!(), waits = o.waits();
    const absent = new Map([...new Set([...waits.keys(), ...lines.keys()])]
      .filter(pr => pr <= newest && !open.has(pr) && !busy.has(pr) && !lines.get(pr)?.includes(REPAIR_HOLDS)).map(pr => [pr, `${waits.get(pr) ?? ''}|${lines.get(pr) ?? ''}`]));
    const ended = [...absent].filter(([pr, now]) => before.get(pr) === now).map(([pr]) => pr), left: number[] = [];
    seen = list.fetchedAt; before = absent;
    for (const pr of ended) {
      try {
        const line = lines.get(pr);
        if (line !== undefined) {
          const took = o.queue.takeSame!(pr, line);
          if (took === null) throw new Error('the queue is locked');
          if (!took) continue;   // somebody put another line there since: that is another wait
          // Its row may still fail to be written. The ledger's wait then stays, and the next list judges that one alone.
          if (waits.has(pr)) absent.set(pr, `${waits.get(pr)}|`);
        }
        left.push(pr);
        o.ledger({ event: 'train.unpark-drop', pr, why: ENDED_ELSEWHERE, ...(line !== undefined ? { queueLine: true } : {}) });
      } catch (e) { o.failed?.(pr, String(e).slice(0, 200)); }   // one that fails takes nothing from the others
    }
    return left;
  };
}
