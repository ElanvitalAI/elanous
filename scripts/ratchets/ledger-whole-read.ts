/**
 * LEDGER-WHOLE-READ ratchet — no NEW reader of the whole resource ledger.
 *
 * S: the ledger is one append-only file (126 MB on 12-23). `readResourceLedger()` parses all of it: 809 ms and 949 MB of memory each time.
 * C: short programs that start every few seconds each did that, and the HQ had no processor time left for its own ticks.
 * A: count, per file, the calls outside the reader itself. Today's counts are frozen; a file may only go down. Use instead:
 *      who and what is there now = readWorldView(path, now) (src/resource-ledger/room-view.ts · 16 ms)
 *      hosts                      = resourceFacts() (src/kit/resource-facts)
 *
 *   bun run scripts/ratchets/ledger-whole-read.ts            # check
 *   bun run scripts/ratchets/ledger-whole-read.ts --update   # re-snapshot (only ever lowers counts)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { growth, ROOT, scanRepo, shrink, total, type Baseline } from './gh-door-spawn.js';

export const BASELINE_PATH = join(import.meta.dir, 'ledger-whole-read.baseline.json');
/** The reader and the saved fold that reads only what was added since. */
export const DOOR_FILES: ReadonlySet<string> = new Set(['src/resource-ledger/resource-ledger.ts', 'src/resource-ledger/room-view.ts']);
export const GUIDANCE = 'this reads and parses the whole resource ledger; use readWorldView (src/resource-ledger/room-view.ts) or resourceFacts()';

const plain = (source: string): string => {
  try { return new Bun.Transpiler({ loader: 'ts' }).transformSync(source); } catch { return new Bun.Transpiler({ loader: 'tsx' }).transformSync(source); }
};
/** Pure: whole-ledger reads in one source. The transpiler prints it without comments and every call as `name(`, however it was written. */
export const countWholeReads = (source: string): number =>
  source.includes('readResourceLedger') ? plain(source).match(/\breadResourceLedger\(/g)?.length ?? 0 : 0;

/** The simulated worlds read their own small ledger. */
export const scan = (root = ROOT): Record<string, number> =>
  Object.fromEntries(Object.entries(scanRepo(root, countWholeReads, DOOR_FILES)).filter(([f]) => !f.startsWith('src/ux-sim/')));
export const baseline = (): Record<string, number> => (JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Baseline).counts;

if (import.meta.main) {
  const now = scan(), base = baseline();
  if (process.argv.includes('--update')) writeFileSync(BASELINE_PATH, `${JSON.stringify({ schema: 1, counts: shrink(now, base) }, null, 2)}\n`);
  const grown = growth(now, base);
  console.log(`ledger-whole-read: ${Object.keys(now).length} files · ${total(now)} reads (baseline ${total(base)})`);
  for (const g of grown) console.error(`RED ${g} — ${GUIDANCE}`);
  if (grown.length) process.exit(1);
}
