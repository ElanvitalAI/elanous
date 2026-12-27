import { statSync } from 'node:fs';
import { join } from 'node:path';
import { releaseLedgerRoot } from '../../instance/resolve.js';
import { listChecklist, type ChecklistItem } from '../../release-loop/checklist.js';
import { readLedger } from '../fleet-conductor/graph-nodes.js';

/** A round-local board reader. The WAL matters as much as the database: commits need not touch the latter.
 * The `-shm` file is left out: a plain read touches it, so with it nothing would ever be reused.
 * Capture the stamp before loading so a concurrent write causes the next call to reload. An unreadable
 * stamp is never a cache hit. The legacy file is included because listChecklist may import it. */
export function roundBoardReader(version: string, root = releaseLedgerRoot(), load = listChecklist): () => ChecklistItem[] {
  const db = join(root, 'release', 'features.sqlite');
  const paths = [db, `${db}-wal`, join(root, 'release', version, 'checklist.json')];
  let previous: string | undefined;
  let items: ChecklistItem[] | undefined;
  return () => {
    let stamp: string | undefined;
    try {
      stamp = paths.map((path, index) => {
        try {
          const s = statSync(path, { bigint: true });
          // listChecklist opens the SQLite file read-only but its compatibility chmod updates ctime on
          // macOS. Including ctime therefore made every reader invalidate its own cache. mtime/size/ino
          // still changes for a WAL append, replacement, or legacy checklist write.
          return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}`;
        } catch (error) {
          if (index > 0 && (error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
          throw error;
        }
      }).join('|');
    } catch { /* unknown revision: read as before */ }
    if (stamp !== undefined && stamp === previous && items) return items;
    previous = undefined;
    const fresh = load(version).items;
    items = fresh;
    previous = stamp;
    return fresh;
  };
}

export interface RoundBoardIndex {
  /** The indexed snapshot. It is loaded once for a revision, never once per cell. */
  all(): ChecklistItem[];
  /** Read the current row after a possible writer update. */
  row(id: string): ChecklistItem | null;
  /** Counts used by the judge scene and last-tick observation. */
  stats(): { wholeReads: number; rowReads: number; revisions: number };
}

/** A revision-aware board index for the judge's round.
 *
 * `roundBoardReader` remains the small function API used by older callers. Live signing needs a
 * row lookup, though: calling `board().find(...)` made a 9,000-row parse happen for every cell and
 * ctime from listChecklist's chmod defeated the old cache. This index performs one whole-board read
 * per WAL/database revision and O(1) row reads afterwards. An unreadable revision is never reused.
 */
export function roundBoardIndex(version: string, root = releaseLedgerRoot(), load = listChecklist): RoundBoardIndex {
  const read = roundBoardReader(version, root, load);
  let snapshot: ChecklistItem[] | undefined;
  let byId = new Map<string, ChecklistItem>();
  let wholeReads = 0;
  let rowReads = 0;
  let revisions = 0;
  let lastSnapshot: ChecklistItem[] | undefined;
  const ensure = (): ChecklistItem[] => {
    const next = read();
    if (next !== lastSnapshot) {
      snapshot = next;
      byId = new Map(next.map(item => [item.id, item]));
      lastSnapshot = next;
      wholeReads++;
      revisions++;
    }
    return snapshot ?? next;
  };
  return {
    all() { return ensure(); },
    // The revision is looked at before every row: a row that a writer changed must never be signed from the old index.
    row(id) { rowReads++; ensure(); return byId.get(id) ?? null; },
    stats() { return { wholeReads, rowReads, revisions }; },
  };
}

/** The moved-goal overlay can change independently of ledger.json and can also mature with
 * time. Do not reuse a ledger while that overlay exists, or while any goal has lazy text. */
export function roundConductorReader(dir: string, load = readLedger): () => ReturnType<typeof readLedger> {
  let previous: string | undefined;
  let value: ReturnType<typeof readLedger> | undefined;
  return () => {
    let stamp: string | undefined;
    try {
      const s = statSync(join(dir, 'ledger.json'), { bigint: true });
      try { statSync(join(dir, 'moved')); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        stamp = `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
      }
    } catch { /* unknown revision: read as before */ }
    if (stamp !== undefined && stamp === previous && value) return value;
    previous = undefined;
    const fresh = load({ dir });
    value = fresh;
    // openGoals installs accessors for separately stored goal text, which has its own lifetime.
    if (!Object.values(fresh.goals).some(row => !!Object.getOwnPropertyDescriptor(row, 'goal')?.get)) previous = stamp;
    return fresh;
  };
}
