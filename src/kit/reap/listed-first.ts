/**
 * LISTED-BEFORE-DELETED: a clean-up deletes only what an earlier pass named. On 12-23 the preview of one server showed four folders and the pass
 * then deleted six: the pass was given the server's disk line, the preview was not, and that line opens one more kind of folder. The two agree
 * now whatever they are asked, because the list is a file: a pass names a folder there first, and it goes in a pass that comes `minMin`
 * later at least. A name older than a day is written anew (12-31: a server deleted by a list of 23 December the moment it was asked again). A preview shows the folders and saves nothing: people look when they like, and no hour starts by it (PREVIEW-WRITES-NOTHING).
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface DeletionList {
  /** Name the folder. true = it stood on the list long enough, and it is still the same folder. */
  readonly named: (path: string, version?: string) => boolean;
  /** Named, and not deleted by this pass. */
  readonly waiting: readonly string[];
  readonly save: () => void;
}
interface Row { at: string; id: string }

export const deletionListPath = (instanceRoot: string): string => join(instanceRoot, 'loops', 'hand-wt-listed.json');

/** The folder itself, not its name: another one made later under the same name was never listed. */
const idOf = (path: string): string | null => { try { const s = lstatSync(path); return `${s.dev}:${s.ino}:${Math.round(s.birthtimeMs)}`; } catch { return null; } };

const FRESH_MS = 24 * 60 * 60_000; // not-policy: how long a name counts · the clean-ups come every hour or two

/** An unreadable list names nothing, so nothing is deleted until it is written again. */
export function openDeletionList(file: string, now: Date, minMin: number): DeletionList {
  let rows: Record<string, Row> = {};
  try { const r = JSON.parse(readFileSync(file, 'utf8')) as { rows?: Record<string, Row> }; if (r.rows && typeof r.rows === 'object') rows = { ...r.rows }; } catch { /* the first list */ }
  const waiting: string[] = [];
  return {
    waiting,
    named(path, version) {
      const base = idOf(path), id = base && (version === undefined ? base : `${base}:${version}`), row = rows[path], age = row ? Number(now) - Date.parse(row.at) : NaN;
      const fresh = row?.id === id && age <= FRESH_MS;
      if (id && fresh && age >= minMin * 60_000) return true;
      if (id && !fresh) rows[path] = { at: now.toISOString(), id };
      waiting.push(path);
      return false;
    },
    save() {
      mkdirSync(dirname(file), { recursive: true });
      const left = Object.fromEntries(Object.entries(rows).filter(([path]) => existsSync(path)));
      writeFileSync(`${file}.tmp`, `${JSON.stringify({ schema: 'deletion-list/1', at: now.toISOString(), rows: left })}\n`);
      renameSync(`${file}.tmp`, file);
    },
  };
}
