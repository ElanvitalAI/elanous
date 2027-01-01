import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { conductorDir } from '../../../kit/failure-inbox/close-evidence.js';
import { closeFailure, failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-49958-PROOF',
  title: 'Close and reconcile recovery goals without relocking or retiring active work',
  async run({ universeRoot, recorder }) {
    const root = join(universeRoot, 'failure-inbox-proof');
    mkdirSync(conductorDir(root), { recursive: true });
    const now = Date.parse('2026-12-22T05:00:00Z');
    const goal = (s: string) => `FU-RECOVERY-${s.repeat(20)}`;
    const fail = (s: string) => recordFailure(`test/a.test.ts > ${s}`, { kind: 'test', ref: `test/a.test.ts > ${s}`, goalId: goal(s), evidence: 'failure' }, root, now);
    const ledger = join(conductorDir(root), 'ledger.json');
    const read = () => JSON.parse(readFileSync(ledger, 'utf8'));
    const write = (data: unknown) => writeFileSync(ledger, JSON.stringify(data));
    const ids = ['A', 'B', 'C', 'D', 'E'].map(fail);
    write({ batches: {}, pregates: {}, goals: Object.fromEntries(ids.map((id, i) => [goal('ABCDE'[i]!), { id: goal('ABCDE'[i]!), status: 'verified', why: `failure-inbox ${id}` }])) });
    await closeFailure(ids[1]!, `merged-into ${ids[0]}`, root, now);
    let retryRejected = false; // the same proof again finishes a close that stopped half way; another proof is refused
    try { await closeFailure(ids[1]!, `merged-into ${ids[2]}`, root, now); } catch (error) { retryRejected = error instanceof Error && error.message.includes('already closed'); }
    const closed = failures(root).find(row => row.id === ids[1]);
    const closeOk = closed?.status === 'closed' && read().goals[goal('B')].status === 'done';
    for (const id of [ids[0]!, ids[2]!, ids[3]!, ids[4]!]) await closeFailure(id, 'PR merged #42', root, now);
    const data = read();
    Object.assign(data.goals[goal('A')], { status: 'verified' });
    Object.assign(data.goals[goal('C')], { status: 'placed' });
    Object.assign(data.goals[goal('D')], { status: 'verified', pr: 42 });
    Object.assign(data.goals[goal('E')], { status: 'verified', host: 'host-1' });
    write(data);
    await sweepFailures(root, now + 1000, { brain: async () => 'P0 long STRUCTURAL', register() {} });
    const goals = read().goals;
    const checks = { closeOk, retryRejected, idleRetired: goals[goal('A')].status === 'done', placedPreserved: goals[goal('C')].status === 'placed', prPreserved: goals[goal('D')].status === 'verified' && goals[goal('D')].pr === 42, hostPreserved: goals[goal('E')].status === 'verified' && goals[goal('E')].host === 'host-1' };
    recorder.event('post-land-core-49958', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify(checks) };
  },
}];
