// TRAIN-MERGED-READ-ONCE. S: the green intake looks at the receipts of the last three hours. C: a landed PR is not in the open list, so GitHub is asked about
// it, and what was read ends with the process: on 12-24 each new build of the train asked about the same 62 to 67 PRs again. Q: what of it can be kept?
// A: «merged» is the one state that never changes, so it goes into a file. A closed PR can be opened again and is always asked.
// 관측 = the file, and actor:land-train-serve in the ledger of GitHub calls · 판단 = GitHub said merged_at · 수복 = a missing or broken file is only one more question for each PR.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface MergedPr { readonly head: string; readonly state: 'MERGED'; readonly draft: boolean }
const KEEP = 2000; // not-policy: about three days of landings; an older receipt is outside every look back
export const mergedPrsFile = (stateRoot: string): string => join(stateRoot, 'land-graph', 'merged-prs.json');

/** Oldest first. Anything but a full head and «MERGED» is not a row. */
export function readMergedPrs(stateRoot: string): Map<number, MergedPr> {
  try {
    const rows = JSON.parse(readFileSync(mergedPrsFile(stateRoot), 'utf8')) as Array<[number, MergedPr]>;
    return new Map(rows.filter(([n, r]) => Number.isInteger(n) && r.state === 'MERGED' && /^[0-9a-f]{40}$/u.test(r.head)).map(([n, r]) => [n, { head: r.head, state: 'MERGED', draft: r.draft === true }]));
  } catch { return new Map(); }
}
/** Added to what the file has now: another process of the train may have written meanwhile. A row lost between the two is asked once more. */
export function keepMergedPrs(stateRoot: string, fresh: ReadonlyMap<number, MergedPr>): void {
  if (!fresh.size) return;
  const file = mergedPrsFile(stateRoot), tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, JSON.stringify([...readMergedPrs(stateRoot), ...fresh].slice(-KEEP)));
    renameSync(tmp, file);
  } catch { /* not kept: asked again next time */ }
}
