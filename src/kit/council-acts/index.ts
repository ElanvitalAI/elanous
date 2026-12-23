// COUNCIL-DECIDES-BUT-DOES-NOT-ACT: whether the councils may carry out what they decide (graphs/policies/council-acts.yaml).
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { resolveInstance } from '../../instance/resolve.js';
import { rowLive } from '../ops-values/index.js';
import { policiesDir, resolveOpsValues } from '../ops-values/reader.js';

export const COUNCIL_ACTS_KEY = 'council-acts.yaml#execute';

/** A live ledger row decides. Without one the operating house follows the YAML and a test universe acts, so scenes still drive the doors.
 *  Anything unreadable in the operating house means no act. */
export function councilExecutes(stateRoot: string, now = Date.now(), prodRoot?: string): boolean {
  if (resolveInstance({ stampedStateDir: stateRoot, prodRoot }).kind !== 'prod') {
    const row = resolveOpsValues(stateRoot).rows.find(r => r.key === COUNCIL_ACTS_KEY);
    return row && rowLive(row, now) ? row.value === true : true;
  }
  try {
    const row = resolveOpsValues(stateRoot).rows.find(r => r.key === COUNCIL_ACTS_KEY);
    if (row && rowLive(row, now)) return row.value === true;
    return (parse(readFileSync(join(policiesDir(), 'council-acts.yaml'), 'utf8')) as { execute?: unknown }).execute === true;
  } catch { return false; }
}

/** A prescription a council wrote. An organ does not run it while the councils may not act. */
export const isCouncilRx = (id: string): boolean => id.startsWith('tc:stage-capacity:');
export const runnableRx = <T extends { readonly id: string }>(stateRoot: string, rows: readonly T[]): T[] =>
  rows.some(r => isCouncilRx(r.id)) && !councilExecutes(stateRoot) ? rows.filter(r => !isCouncilRx(r.id)) : [...rows];

export interface Proposal {
  readonly council: 'flow' | 'pipeline' | 'capacity'; readonly at: string; readonly stage: string;
  readonly seen: { readonly value?: number | null; readonly target?: number | null; readonly queue?: number | null };
  readonly cause: string; readonly action: string; readonly expected: string; readonly checkAt: string;
  /** Why this decision is not scored either way: the meeting had too little to judge on. */
  readonly cannotTell?: string;
}
export const proposalsPath = (stateRoot: string): string => join(stateRoot, 'cos', 'council', 'proposals.jsonl');
/** What a council would have done, kept to be scored against the numbers at `checkAt`. */
export function propose(stateRoot: string, rows: readonly Proposal[]): void {
  if (!rows.length) return;
  mkdirSync(join(stateRoot, 'cos', 'council'), { recursive: true });
  appendFileSync(proposalsPath(stateRoot), rows.map(r => `${JSON.stringify({ ...r, executed: false })}\n`).join(''));
}
