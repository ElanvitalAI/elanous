import { strict as assert } from 'node:assert';
import { appendFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { closeFailure, failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { fleetGoals, orphanRecoveryGoals } from '../../../kit/failure-inbox/recovery-goals.js';
import { ledgerPath, readLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import type { SimWorldScenario } from '../types.js';

const dirOf = (root: string) => loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
function fixture(root: string, label: string, loop = false) {
  const at = Date.now() - 2000;
  const id = recordFailure(label, loop ? { kind: 'loop', ref: label } : { kind: 'other' }, root, at);
  const receipt = join(root, 'completed-loop.json');
  if (loop) writeJsonAtomic(receipt, { graphId: label, runId: 'simulated-run', status: 'done', dryRun: false,
    startedAt: new Date(at + 100).toISOString(), finishedAt: new Date(at + 200).toISOString() });
  const proof = `test green ${receipt}`;
  const goal: GoalRow = { id: 'FU-RECOVERY-' + id, version: 'fixture', kind: 'implement', world: 'ops',
    priority: 'P0', title: label, done: 'Repair failure', route: 'goal', why: 'failure-inbox ' + id,
    status: 'verified', attempts: 0, triedHosts: [], at: new Date().toISOString() };
  const ledger = readLedger({ dir: dirOf(root) });
  ledger.goals[goal.id] = goal;
  writeJsonAtomic(ledgerPath({ dir: dirOf(root) }), ledger);
  return { id, goal, proof };
}
// Legacy closure entries below intentionally predate the current receipt validation.
const reason = 'test green retired worker; work preserved';
export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FAIL-CLOSE-REAPS-FU-GOALS-PROOF', title: 'Closing an incident retires every linked recovery goal with its reason',
    async run({ universeRoot: root }) {
      const { id, goal, proof: reason } = fixture(root, 'Stopped worker', true);
      const ledger = readLedger({ dir: dirOf(root) });
      ledger.goals[goal.id + '-retry'] = { ...goal, id: goal.id + '-retry', status: 'failed' };
      writeJsonAtomic(ledgerPath({ dir: dirOf(root) }), ledger);
      await closeFailure(id, reason, root);
      assert.equal(failures(root)[0]?.status, 'closed');
      assert.deepEqual(fleetGoals(root).map(g => [g.status, g.summary]), [['done', reason], ['done', reason]]);
      await closeFailure(id, reason, root);
      assert.deepEqual(orphanRecoveryGoals(root, failures(root)), []);
      return { ok: true };
    },
  },
  {
    id: 'FAIL-CLOSE-REAPS-STALE-AND-OPEN', title: 'Sweep reaps three legacy orphans and preserves open, missing and unrelated sources',
    async run({ universeRoot: root }) {
      for (const label of ['stale A', 'stale B', 'stale C']) {
        const { id } = fixture(root, label);
        const row = failures(root).find(r => r.id === id)!;
        // Historical closure predates the fix: synthetic durable event, not the new closure code.
        appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...row, status: 'closed', closed: Date.now(), proof: reason }) + '\n');
      }
      const { goal } = fixture(root, 'Still open');
      const ledger = readLedger({ dir: dirOf(root) });
      ledger.goals['FU-RECOVERY-missing'] = { ...goal, id: 'FU-RECOVERY-missing', why: 'failure-inbox missing' };
      ledger.goals['unrelated'] = { ...goal, id: 'unrelated', why: 'failure-inbox ' + failures(root)[0]!.id };
      writeJsonAtomic(ledgerPath({ dir: dirOf(root) }), ledger);
      assert.equal(orphanRecoveryGoals(root, failures(root)).length, 3);
      assert.equal(fleetGoals(root).filter(g => g.status === 'verified').length, 6); // read door does not mutate
      // Prevent unrelated classification: the open incident is already handed off to SUPPLY.
      const open = failures(root).find(r => 'FU-RECOVERY-' + r.id === goal.id)!;
      appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...open, kind: 'loop', ref: 'supply-refill', routed: Date.now() }) + '\n');
      await sweepFailures(root);
      assert.deepEqual(fleetGoals(root).map(g => [g.id, g.status]).slice(-3),
        [[goal.id, 'verified'], ['FU-RECOVERY-missing', 'verified'], ['unrelated', 'verified']]);
      assert.equal(fleetGoals(root).filter(g => g.status === 'done' && g.summary === reason).length, 3);
      assert.deepEqual(orphanRecoveryGoals(root, failures(root)), []);
      assert.equal(failures(root).find(r => r.id === open.id)?.closed, undefined);
      await sweepFailures(root);
      assert.equal(fleetGoals(root).filter(g => g.status === 'done').length, 3);
      return { ok: true };
    },
  },
  {
    id: 'FAIL-CLOSE-REAPS-LEDGER-BUSY', title: 'Concurrent ledger owner queues closure; next run retires work and closes without a second command',
    async run({ universeRoot: root }) {
      const { id, proof: reason } = fixture(root, 'Ledger contention', true);
      const lock = join(dirOf(root), 'conductor.lock');
      writeJsonAtomic(lock, { run: 'synthetic-writer', at: new Date().toISOString() });
      const pending = await closeFailure(id, reason, root);
      assert.equal(pending.closed, undefined);
      assert.equal(pending.pendingProof, reason);
      assert.equal(failures(root)[0]?.error, 'conductor run synthetic-writer holds the ledger');
      assert.equal(fleetGoals(root)[0]?.status, 'verified');
      rmSync(lock);
      await sweepFailures(root);
      assert.equal(failures(root)[0]?.status, 'closed');
      assert.equal(failures(root)[0]?.proof, reason);
      assert.equal(fleetGoals(root)[0]?.status, 'done');
      assert.equal(fleetGoals(root)[0]?.summary, reason);
      return { ok: true };
    },
  },
];
