import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLockSync } from '../../storage/file-lock.js';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { reportTests } from './known-tests.js';

interface Sample { pass: number; fail: number }
interface Observation { testId: string; commits: Record<string, Sample> }
interface Ledger { observations: Observation[]; rows: { testId: string; failures: number; observations: number; failureRate: number }[] }

/** Missing or unreadable evidence never waives a failure. */
export function unsteadyTestNames(root: string): string[] {
  try {
    const ledger = JSON.parse(readFileSync(join(root, 'land-graph', 'unsteady-tests.json'), 'utf8')) as Ledger;
    if (!Array.isArray(ledger.rows) || !Array.isArray(ledger.observations)) return [];
    return ledger.rows.flatMap(row => {
      if (typeof row.testId !== 'string') return [];
      const evidence = ledger.observations.find(o => o.testId === row.testId);
      return evidence && Object.values(evidence.commits).some(s => s.pass > 0 && s.fail > 0) ? [row.testId] : [];
    });
  } catch { return []; }
}

/** Explicit test outcomes only. A successful suite is not proof that any particular test ran. */
export function observeTestOutcomes(root: string, commit: string, output: string, at: Date): void {
  if (!/^[a-f0-9]{40,64}$/i.test(commit)) return;
  const results = new Map<string, 'pass' | 'fail' | 'conflict'>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^RATCHET_TEST \((pass|fail)\)\s+(.+?)\s+\[\d+(?:\.\d+)?m?s\]$/.exec(line);
    if (!match) continue;
    const name = match[2]!.trim(), result = match[1] as 'pass' | 'fail';
    if (!name) continue;
    const prior = results.get(name);
    results.set(name, prior && prior !== result ? 'conflict' : result);
  }
  if (!results.size) return;
  const dir = join(root, 'land-graph'), path = join(dir, 'unsteady-tests.json');
  mkdirSync(dir, { recursive: true });
  const release = acquireLockSync(path + '.lock', { breakDeadHolder: true });
  try {
    const ledger: Ledger = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { observations: [], rows: [] };
    for (const [testId, result] of results) {
      if (result === 'conflict') continue;
      let row = ledger.observations.find(r => r.testId === testId);
      if (!row) ledger.observations.push(row = { testId, commits: {} });
      const sample = row.commits[commit] ??= { pass: 0, fail: 0 };
      sample[result]++;
    }
    ledger.rows = ledger.observations.flatMap(row => {
      const samples = Object.values(row.commits);
      if (!samples.some(s => s.pass > 0 && s.fail > 0)) return [];
      const failures = samples.reduce((n, s) => n + s.fail, 0);
      const observations = samples.reduce((n, s) => n + s.fail + s.pass, 0);
      return [{ testId: row.testId, failures, observations, failureRate: failures / observations }];
    });
    // Re-report open observations on every write: the existing known-test tick deduplicates goals.
    for (const row of ledger.rows) reportTests(root, 'unsteady', at, [row.testId]);
    writeJsonAtomic(path, ledger);
  } finally { release(); }
}
