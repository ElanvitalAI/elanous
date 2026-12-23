// KNOWN-REDS-REACH-A-GOAL: a failure that a gate measured on main gets its repair goal, also while main's own status is old and many failures wait.
// Real: the manager's main tick, the reports, the failure inbox, the conductor's ledger. Synthetic: the check of main (it never measured this tip).
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { inbox, reportTests } from '../../../land-graph/train/known-tests.js';
import { verifyMainTick, type MainVerifier } from '../../../land-graph/train/main-red-kpi.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KNOWN-REDS-REACH-A-GOAL',
  title: 'Failures seen on main become repair goals, newest first, so many a tick, while the status of main is old',
  async run(ctx) {
    const root = ctx.universeRoot, start = Date.parse('2026-12-23T01:00:00Z'), max = opsNumber('main-red.yaml#known_goals_per_tick', root);
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const goals = () => Object.values(readLedger({ dir }).goals).map(g => g.goal ?? '');
    const verifier = { ready: () => true, clock: () => new Date(start), gate: { tip: () => 'b'.repeat(40), pin: async () => undefined }, check: async () => { throw Error('no room'); } } as unknown as MainVerifier;
    for (let i = 0; i < max + 3; i++) reportTests(root, 'pregate', new Date(start - (max + 3 - i) * 60_000), [`src/part-${i}.test.ts > red`]);
    const tick = async (min: number) => { try { await verifyMainTick(root, new Date(start + min * 60_000), verifier, false); } catch { /* the check of main did not run */ } return goals(); };
    const first = await tick(0), left = readdirSync(inbox(root)).length, second = await tick(5), third = await tick(10);
    const rows = JSON.parse(readFileSync(join(root, 'land-graph', 'known-tests.json'), 'utf8')).rows as { dispatched?: string }[];
    const seen = { first: first.length, newest: first.some(g => g.includes(`src/part-${max + 2}.test.ts`)), oldest: first.some(g => g.includes('src/part-0.test.ts')), left, second: second.length, third: third.length, rows: rows.length, open: rows.filter(r => !r.dispatched).length };
    ctx.recorder.event('main-red.known', seen);
    return JSON.stringify(seen) === JSON.stringify({ first: max, newest: true, oldest: false, left: 0, second: max + 3, third: max + 3, rows: max + 3, open: 0 }) ? { ok: true }
      : simWorldFailure('KNOWN-REDS-REACH-A-GOAL', JSON.stringify(seen));
  },
}];
