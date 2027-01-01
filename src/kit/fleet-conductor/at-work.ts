// Where a body works on a cell now, by HQ's own ledger. A mission by hand that HQ has taken in is a batch there too.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readConductorLedger } from './ledger-file.js';

/** Goal → its server, or the step its result is in. Null = the ledger could not be read, which is never «nobody works». */
export function bodiesAtWork(root: string): ReadonlyMap<string, string> | null {
  const path = join(root, 'loop-agents/fleet-conductor/ledger.json');
  if (!existsSync(path)) return null;
  try {
    const { goals, batches } = readConductorLedger(path);
    if (!goals || !batches) return null;
    return new Map([
      ...Object.values(goals).filter(g => ['placed', 'outer-check', 'ship'].includes(g.status)).map(g => [g.id, g.host ?? g.status] as const),
      ...Object.values(batches).filter(b => b.state === 'placed').flatMap(b => b.goals.map(id => [id, b.host] as const)),
    ]);
  } catch { return null; }
}
