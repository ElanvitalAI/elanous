import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A conductor folder for a test, at the depth it has in a real universe: the conductor reads and writes the universe root two folders up
 *  (the canary ledger, the claim freeze). A bare mkdtemp puts that root at `/`, or outside the temporary folder. Removed when the test ends. */
export function conductorTestDir(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix)), dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  process.once('exit', () => rmSync(root, { recursive: true, force: true }));
  return dir;
}
