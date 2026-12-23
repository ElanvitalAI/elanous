import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ghGovernorPolicyPath, parseGhGovernorPolicy, readLedgerWindow, governGhRun } from '../../../kit/gh-governor/index.js';
import { readOpenPrSnapshot } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { overlapAndLand } from './gh-quota-bulk-readers.js';

const start = Date.UTC(2026, 11, 19, 23, 58);
const caller = 'pr-triage';
export function attempt(stateRoot: string, step: number, mutation: boolean) {
  const yaml = readFileSync(ghGovernorPolicyPath(), 'utf8');
  const policy = parseGhGovernorPolicy(yaml.replace(/^    pr-triage: \d+$/m, mutation ? '' : '    pr-triage: 3'));
  const now = () => start + (step === 5 ? 3_600_000 : step * policy.snapshot.ttlSec * 1000);
  const deps = { stateRoot, policy, now, seat: 'SIM', actor: `graph:${caller}/run-${step}` };
  let calls = 0;
  const snap = readOpenPrSnapshot({ slug: 'sim/repo' }, {
    ...deps, sleep: () => { throw new Error('orphan snapshot lock'); },
    run(args) {
      const result = governGhRun(deps, args, () => {
        calls++;
        const pr = { number: step + 1, state: 'OPEN', headRefOid: 'a'.repeat(40), files: [] };
        return { status: 0, stdout: Buffer.from(JSON.stringify([pr])), stderr: Buffer.alloc(0) };
      });
      return { ...result, ok: result.status === 0, exitCode: result.status ?? 1 };
    },
  });
  return [calls, snap.source, snap.prs[0]?.number];
}

// Every attempt starts in a new process. Changing run IDs must not reset the caller's window.
export function burst(root: string, mutation = false) {
  mkdirSync(root, { recursive: true });
  const results = Array.from({ length: 6 }, (_, step) => {
    const child = spawnSync(process.execPath, ['-e',
      `import { attempt } from ${JSON.stringify(import.meta.path)}; console.log(JSON.stringify(attempt(${JSON.stringify(root)}, ${step}, ${mutation})))`],
      { encoding: 'utf8', env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
    if (child.status !== 0) throw new Error(child.stderr);
    return JSON.parse(child.stdout);
  });
  const rows = readLedgerWindow(root, start, start + 3_600_000 - 1);
  return { attempts: results.slice(0, 5), reset: results[5],
    refused: rows.filter(r => r.event === 'gh-budget-refused' && r.o === 'budget').map(r => r.caller) };
}

export const expected = {
  attempts: [[1, 'fresh', 1], [1, 'fresh', 2], [1, 'fresh', 3], [0, 'stale', 3], [0, 'stale', 3]],
  reset: [1, 'fresh', 6], refused: ['pr-triage', 'pr-triage'],
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GH-GRAPHQL-QUOTA-TRIAGE-BURST-PROOF',
  title: 'Three refreshes per caller, two snapshot fallbacks across restarts, rolling recovery',
  async run(ctx) {
    const result = burst(join(ctx.universeRoot, 'quota-' + ctx.seed));
    if (JSON.stringify(result.attempts.slice(3)) !== JSON.stringify([[0, 'stale', 3], [0, 'stale', 3]])
      || JSON.stringify(result.refused) !== JSON.stringify(['pr-triage', 'pr-triage'])) {
      return simWorldFailure(JSON.stringify(result), 'E1: over-budget caller was not refused with snapshot fallback');
    }
    if (JSON.stringify(result) !== JSON.stringify(expected))
      return simWorldFailure(JSON.stringify(result), 'caller budget or shared snapshot fallback failed');
    const readers = await overlapAndLand(join(ctx.universeRoot, 'bulk-' + ctx.seed));
    if (JSON.stringify(readers.overlap) !== '[731]' || JSON.stringify(readers.land) !== '[731]'
      || !readers.triage.acts?.some((a: { pr: number }) => a.pr === 731)
      || !readers.steward.some((r: { act: string; why: string }) => r.act === 'run' && r.why.startsWith('1 open PRs planned'))
      || readers.calls.filter(c => c.startsWith('pr list ')).length !== 1
      || readers.calls.filter(c => c.startsWith('api graphql')).length > 1
      || readers.calls.some(c => c.startsWith('api graphql') && !c.includes('mergeStateStatus'))) {
      return simWorldFailure(JSON.stringify(readers), 'overlap and land did not share the open PR snapshot');
    }
    return { ok: true };
  },
}];
