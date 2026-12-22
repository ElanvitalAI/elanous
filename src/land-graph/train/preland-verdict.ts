import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ratchetNames, type RatchetRun } from './ratchet-baseline.js';

export interface PrelandEvidence {
  cars: readonly { pr: number; head: string }[];
  commit: string;
  gate: 'ratchet' | 'fast-ratchets';
}

/** Gate evidence only: GREEN here never bypasses the other land admission checks.
 * Append synchronously before returning GREEN; a failed write leaves the caller RED.
 * Each row retains bundle composition: a multi-car result is not a solo receipt.
 */
export function recordPrelandVerdict(root: string, evidence: PrelandEvidence, main: string,
  measured: RatchetRun, result: RatchetRun, baseline: readonly string[], reason: string, at: Date) {
  const dir = join(root, 'land-graph');
  mkdirSync(dir, { recursive: true });
  const failures = ratchetNames(measured.out);
  const rows = evidence.cars.map(car => ({
    schema: 1, event: 'preland.gate-verdict', at: at.toISOString(),
    key: `${car.pr}:${car.head}`, pr: car.pr, head: car.head, main,
    commit: evidence.commit, gate: evidence.gate, cars: evidence.cars,
    verdict: result.rc === 0 ? 'GREEN' : result.rc === 1 ? 'RED' : 'UNMEASURED',
    failures, baseline, newFailures: failures.filter(name => !baseline.includes(name)), reason,
  }));
  if (rows.length) appendFileSync(join(dir, 'preland-verdicts.jsonl'), rows.map(row => JSON.stringify(row) + '\n').join(''));
}
