import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from '../kit/homeostasis/ledger.js';
import type { RunState } from './release-graph-exec.js';

/** PUBLIC-COPY-CAN-WAIT: the desktop updates and our own servers do not read the public repository or npm, but the graph tied them to
 *  its `publish` step, so a public copy that must not go out yet (12-25: server code in it) held the customers' app back too.
 *  Observation: this file beside the cut. Judgment: its presence, asked for by name with a reason. Recovery: --clear, and only the held steps run again. */
export interface PublicHold { by: string; reason: string; at: string }
/** The steps that write to, or measure, the public repository (docs = its gh-pages branch) and npm. `cli-version` installs from the public
 *  release: not held, it met no release there, failed, and the graph kept both desktop feeds back (0.4.31). */
export const PUBLIC_COPY_STEPS: ReadonlySet<string> = new Set(['publish', 'npm', 'docs', 'verify', 'verify-notes', 'cli-version']);
const file = (home: string) => join(home, 'public-held.json');

export function holdPublicCopy(home: string, by: string, reason: string, now: Date): PublicHold {
  if (!by.trim() || !reason.trim()) throw new Error('--by and --reason are needed');
  const row: PublicHold = { by, reason, at: now.toISOString() };
  mkdirSync(home, { recursive: true });
  writeJsonAtomic(file(home), row);
  return row;
}
/** No longer held. The steps that sent nothing while it was held run again; what customers and servers already got does not. */
export function releasePublicCopy(home: string, run?: RunState | null): string[] {
  const again: string[] = [];
  if (run) for (const id of PUBLIC_COPY_STEPS) {
    const st = run.steps[id];
    if (!st?.held) continue; // it really went out, or has not started
    if (st.status === 'running') throw new Error(`${id} is ending right now; ask again in a minute`);
    run.steps[id] = { status: 'pending' };
    again.push(id);
  }
  if (run && again.length) run.done = false;
  rmSync(file(home), { force: true });
  return again;
}

/** null = not held. A file that cannot be read still holds: what went public cannot be taken back. */
export function publicHold(home: string): PublicHold | null {
  if (!existsSync(file(home))) return null;
  try { return JSON.parse(readFileSync(file(home), 'utf8')) as PublicHold; } catch { return { by: 'unknown', reason: 'the hold file cannot be read', at: '' }; }
}
