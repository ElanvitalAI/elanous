import { strict as assert } from 'node:assert';
import { closeFailure, failures, recordHealResult, routeFlowFailure, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { ledgerPath, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import type { SimWorldScenario } from '../types.js';

const brain = async () => 'P0 medium STRUCTURAL';
async function open(root: string, line: string) {
  const { id } = await submitFailure(line, { kind: 'loop' }, root);
  await sweepFailures(root, Date.now(), { brain });
  return { id, dir: loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root), cell: 'FU-RECOVERY-' + id };
}
function setPr(dir: string, cell: string, pr: number) {
  const ledger = readLedger({ dir });
  ledger.goals[cell]!.pr = pr;
  writeJsonAtomic(ledgerPath({ dir }), ledger);
}
const link = (root: string, id: string) => failures(root).find(r => r.id === id)?.repairPrs;

const core: SimWorldScenario = {
  id: 'GOAL-IMMUNE-FAILURE-RECEIPT-PR-LINK-PROOF', title: 'A failure row links the repair PR its goal opens',
  async run({ universeRoot: root }) {
    const { id, dir, cell } = await open(root, 'Synthetic worker stall');
    assert.equal(link(root, id), undefined);
    setPr(dir, cell, 42);
    await sweepFailures(root, Date.now(), { brain });
    await sweepFailures(root, Date.now(), { brain });
    assert.deepEqual(link(root, id), [42]);
    return { ok: true };
  },
};
const reissued: SimWorldScenario = {
  id: 'immune-link-reissued-pr', title: 'A re-issued repair PR appends one link and keeps the earlier one',
  async run({ universeRoot: root }) {
    const { id, dir, cell } = await open(root, 'Synthetic reissued repair');
    for (const pr of [42, 42, 43]) {
      setPr(dir, cell, pr);
      await sweepFailures(root, Date.now(), { brain });
    }
    assert.deepEqual(link(root, id), [42, 43]);
    return { ok: true };
  },
};
const explicit: SimWorldScenario = {
  id: 'immune-link-explicit-close-isolated', title: 'Closing on a PR receipt links only that failure',
  async run({ universeRoot: root }) {
    const a = await open(root, 'Synthetic failure alpha');
    const b = await open(root, 'Synthetic failure beta');
    await closeFailure(a.id, 'PR merged #77', root);
    assert.deepEqual(link(root, a.id), [77]);
    assert.equal(link(root, b.id), undefined);
    return { ok: true };
  },
};
// The rows that never reach the repair graph: a flow-council repair, a HEAL kind, a capability handoff whose goal merged, a loop's owner.
const early: SimWorldScenario = {
  id: 'immune-link-every-closing-path', title: 'A row that closes before the repair graph links its PR too',
  async run({ universeRoot: root }) {
    const flow = { id: 'SIM-FLOW-CELL' };
    routeFlowFailure(root, Date.now(), { id: 'SIM-FLOW-CELL', title: 'Synthetic flow repair', body: 'sim', owner: 'TC' });
    const heal = await submitFailure('Synthetic host timed out', { kind: 'host', ref: 'synthetic-host' }, root);
    const owned = await submitFailure('Body capsule: lost', { kind: 'loop', ref: 'batch:sim-1', by: 'FLEET' }, root);
    await closeFailure(flow.id, 'PR merged #81', root);
    await closeFailure(heal.id, 'PR merged #82', root);
    await closeFailure(owned.id, 'PR merged #83', root);
    // HEAL's own result closes a row as well, past closeFailure
    const healed = await submitFailure('Synthetic second host timed out', { kind: 'host', ref: 'synthetic-host-2' }, root);
    assert.equal(recordHealResult(root, healed.id, Date.now(), 'PR merged #84', '', failures(root).find(r => r.id === healed.id)!.count), true);
    assert.deepEqual(link(root, healed.id), [84]);
    assert.deepEqual([flow, heal, owned].map(r => [failures(root).find(x => x.id === r.id)!.status, link(root, r.id)]),
      [['closed', [81]], ['closed', [82]], ['closed', [83]]]);
    return { ok: true };
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [core, reissued, explicit, early];
