// FAILURE-WITH-A-REPAIR-KEEPS-IT — a body failure that already has a cell or a goal is not also handed to its captain
import { strict as assert } from 'node:assert';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const PR = 7001;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FAILURE-WITH-A-REPAIR-KEEPS-IT',
  title: 'A body failure that already has a repair stays with it until the PR merges; one without a repair goes to its captain',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.parse('2026-12-23T00:00:00Z');
    const put = (file: string, value: unknown) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value)); };
    const ledger = join(loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root), 'ledger.json');
    const goalOf = (id: string, over: object) => ({ id, version: '0.0.1', priority: 'P0', title: id, done: 'fixed', kind: 'fix', world: 'ops',
      goal: 'fix it', route: 'goal', external: true, attempts: 0, triedHosts: [], at: new Date(now).toISOString(), ...over });

    // four failures of four body kinds: one carries a goal, two are already routed with only the cell an older sweep wrote (no goalId), one has no repair
    const routedWithCell = (line: string, ref: string) => {
      const id = recordFailure(line, { kind: 'loop', ref, by: 'RUN-DOCTOR' }, root, now);
      appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...failures(root).find(r => r.id === id)!, cell: 'FU-RECOVERY-' + id,
        owner: 'RECOVERY', verdict: 'STRUCTURAL', status: 'routed', routed: now }) + '\n');
      return id;
    };
    const withGoal = recordFailure('Body hand-tab: failed', { kind: 'loop', ref: 'worker:w-1', by: 'RUN-DOCTOR', goalId: 'FU-RECOVERY-A' }, root, now);
    const withCell = routedWithCell('Body capsule: refused', 'batch:b-1');
    const measured = routedWithCell('Body subagent: lost', 'worker:w-3');
    const bare = recordFailure('Body harness-child: stalled', { kind: 'loop', ref: 'worker:w-2', by: 'RUN-DOCTOR' }, root, now);
    const goals = {
      'FU-RECOVERY-A': goalOf('FU-RECOVERY-A', { status: 'placed', why: 'failure-inbox ' + withGoal }),
      ['FU-RECOVERY-' + withCell]: goalOf('FU-RECOVERY-' + withCell, { status: 'placed', why: 'failure-inbox ' + withCell, pr: PR }),
      ['FU-RECOVERY-' + measured]: goalOf('FU-RECOVERY-' + measured, { status: 'placed', why: 'failure-inbox ' + measured }),
    };
    put(ledger, { goals, batches: {}, pregates: {} });
    // the merge facts are readable and empty from the start: only the merge itself may wake a failure later
    put(join(root, 'land-graph', 'cell-link-state.json'), { done: {} });
    put(join(root, 'loop-agents', 'judge-butler', 'pr-facts.json'), {});

    const registered: string[] = [];
    const helpers = { brain: async () => 'P0 long STRUCTURAL', register: (_: string, c: { id: string }) => { registered.push(c.id); } };
    const row = (id: string) => failures(root).find(r => r.id === id)!;
    const asked = () => {
      const store = openMsgStore(join(root, 'msg', 'messages.db'));
      try { return store.list('RUN-DOCTOR').map(m => m.refs?.[0]); } finally { store.close(); }
    };
    await sweepFailures(root, now + 1, helpers);
    await sweepFailures(root, now + 2, helpers);

    ctx.recorder.event('after-sweep', { asked: asked(), registered, owners: [withGoal, withCell, measured, bare].map(id => [row(id).owner, row(id).status]) });
    assert.deepEqual(asked(), ['failure:' + bare + ':LOOP-OWNER:RUN-DOCTOR'], 'only the failure without a repair asks the captain');
    assert.equal(row(bare).owner, 'RUN-DOCTOR');
    assert.equal(row(bare).cell, undefined);
    for (const id of [withGoal, withCell, measured]) {
      assert.equal(row(id).owner, 'RECOVERY');
      assert.equal(row(id).closed, undefined, 'an open repair keeps its failure open');
    }
    for (const id of [withCell, measured]) assert.equal(row(id).goalId, undefined, 'nothing dispatched it again: its repair is found through its cell');
    assert.ok(!registered.includes('FU-RECOVERY-' + bare), 'the captain failure gets no fleet repair');

    // the PR of one repair merges: that failure closes with it, the others stay open
    put(join(root, 'land-graph', 'cell-link-state.json'), { done: { [PR]: true } });
    await sweepFailures(root, now + 3, helpers);
    ctx.recorder.event('after-merge', { proof: row(withCell).proof, other: row(withGoal).status });
    assert.equal(row(withCell).proof, 'PR merged #' + PR);
    assert.equal(row(withCell).status, 'closed');
    for (const id of [withGoal, measured]) assert.equal(row(id).closed, undefined);

    // the goal of the other cell gets its green receipt: that failure closes too, still without a second hand
    put(ledger, { goals: { ...goals, ['FU-RECOVERY-' + measured]: { ...goals['FU-RECOVERY-' + measured], greenReceipt: 'sim green ops/X' } }, batches: {}, pregates: {} });
    await sweepFailures(root, now + 4, helpers);
    assert.equal(row(measured).proof, 'sim green ops/X');
    assert.equal(row(withGoal).closed, undefined);
    assert.equal(asked().length, 1);
    return { ok: true };
  },
}];
