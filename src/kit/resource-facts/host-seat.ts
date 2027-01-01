import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import { writeJsonAtomic } from '../homeostasis/ledger.js';

/** MAIN-CHECK-SEAT: while the main check or the mandatory canary runs on a host, that host takes no new work. What already runs there is left
 *  alone. A seat ends by itself at its deadline, so a killed checker never keeps a host closed. */
export type SeatKind = 'main-check' | 'canary';
interface Seat { kind: SeatKind; host: string; until: number }
const dir = (root: string) => join(root, 'land-rail', 'host-seats');
/** One file per run: two canaries at once each keep their own host. */
function seats(root: string): (Seat & { path: string })[] {
  let files: string[];
  try { files = readdirSync(dir(root)).filter(f => f.endsWith('.json')); } catch { return []; }
  return files.flatMap(f => { const path = join(dir(root), f); try { return [{ ...JSON.parse(readFileSync(path, 'utf8')) as Seat, path }]; } catch { return []; } });
}

/** The seat only clears the way for the check. If it cannot be written the check still runs, as it did before: a full disk or a bad
 *  file here must not be what stops main verification, and with it every install. */
export function takeHostSeat(root: string, kind: SeatKind, host: string, until: number): () => void {
  const path = join(dir(root), `${kind}-${randomUUID()}.json`), now = Date.now();
  for (const s of seats(root)) if (s.until <= now) rmSync(s.path, { force: true }); // left by a killed run
  try { writeJsonAtomic(path, { kind, host: host.toLowerCase(), until }); }
  catch (error) {
    console.error(`Host seat for ${kind} on ${host} not written`, error);
    debug.log('resource-facts', 'host-seat-unwritten', { kind, host, error: String(error) }, { level: 'warn' }); // eln logs --category resource-facts
  }
  return () => { try { rmSync(path, { force: true }); } catch { /* it was never written: the deadline ends it */ } };
}

/** Read on every ask, never through the facts cache: a seat must hold from its first second and open in its last. */
export const hostSeat = (root: string, host: string, now = Date.now()): string | null =>
  seats(root).find(s => s.host === host && now < s.until)?.kind ?? null;
