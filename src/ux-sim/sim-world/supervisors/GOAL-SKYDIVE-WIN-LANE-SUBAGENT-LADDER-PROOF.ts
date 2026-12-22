import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createSkydiveRun, type ActReceipt, type DeviceWorker } from '../../../rtcu/skydive-lane.js';
import { attachComputerUseSupervisor, consumeDelivery } from '../../../graph-runner/capability-providers/computer-use-supervisor.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export const proofId = 'GOAL-SKYDIVE-WIN-LANE-SUBAGENT-LADDER-PROOF';
export async function exercise(ctx: Pick<SimWorldScenarioContext, 'universeRoot' | 'recorder'>,
  mode: 'happy' | 'offline' | 'failed' | 'stop' | 'unknown' | 'denied' | 'verify-failed', create = createSkydiveRun) {
  let plans = 0, verifies = 0, inputs = 0;
  const supervisor = attachComputerUseSupervisor({ graphId: proofId, nodeId: mode, runId: mode,
    targetApp: 'FixtureApp', goal: 'Fill the form', irreversible: ['submit'] }, { stateRoot: join(ctx.universeRoot, mode) });
  const run = await create({ id: mode, task: 'Fill the form with hello.', os: 'windows',
    origin: { kind: 'feature-verify', pr: 1, head: 'fixture-head' } }, {
    async plan(request) {
      assert.deepEqual(request, { task: 'Fill the form with hello.', isolation: 'L0', deviceBudget: 0 });
      plans++;
      return mode === 'denied' ? ['click submit'] : ['click 12 34', 'type hello', 'press enter'];
    },
    async verify(request) {
      assert.equal(request.isolation, 'L1');
      assert.equal(request.deviceBudget, 0);
      assert.equal(request.receipt.screenshot, `screen-${verifies + 1}`);
      assert.equal(request.step.kind, 'verify');
      assert.equal(request.action.kind, 'act');
      assert.equal(request.task, 'Fill the form with hello.');
      verifies++;
      return mode !== 'verify-failed';
    },
  });
  const worker: DeviceWorker = { id: 'synthetic-device', tags: ['os:windows'], online: true, isolation: 'L3', supervisor,
    async execute(command, signal): Promise<ActReceipt> {
      // Same one-use admission consumed by the native host. Removing supervisor.command makes this RED.
      assert.ok(consumeDelivery(command, 'FixtureApp', 'drive', signal));
      assert.equal(consumeDelivery(command, 'FixtureApp', 'drive', signal), undefined);
      inputs++;
      if (mode === 'unknown') throw Error('lost completion');
      if (mode === 'stop') run.stop();
      return { status: mode === 'failed' ? 'not-applied' : 'applied', screenshot: `screen-${inputs}`, detail: 'Synthetic input receipt' };
    },
  };
  try {
    const before = run.snapshot();
    await run.pull({ ...worker, tags: ['os:macos'] });
    assert.equal(inputs, 0);
    if (mode === 'offline') {
      worker.online = false;
      await run.pull(worker);
      await run.pull(worker);
      assert.deepEqual(run.snapshot(), before);
      assert.equal(inputs, 0);
      worker.online = true;
    }
    // Concurrent polls exercise the lease guard at the production pull door.
    await Promise.all([run.pull(worker), run.pull(worker)]);
    assert.equal(inputs, mode === 'denied' ? 0 : 1);
    const pinned = run.snapshot();
    await run.pull({ ...worker, id: 'other-device' });
    assert.deepEqual(run.snapshot(), pinned);
    for (let n = 0; n < 5; n++) await run.pull(worker);
    const receipt = run.snapshot();
    assert.equal(plans, 1);
    if (mode === 'happy' || mode === 'offline') {
      assert.equal(receipt.status, 'done');
      assert.equal(inputs, 3);
      assert.equal(verifies, 3);
      assert.deepEqual(receipt.plan.map(s => s.isolation), ['L0', 'L3', 'L1', 'L3', 'L1', 'L3', 'L1']);
      assert.deepEqual(receipt.steps.map(s => s.id), ['plan', 'act-0', 'verify-0', 'act-1', 'verify-1', 'act-2', 'verify-2']);
    } else {
      assert.equal(receipt.status, 'needs-human');
      assert.equal(inputs, mode === 'failed' ? 2 : mode === 'denied' ? 0 : 1);
      assert.equal(verifies, mode === 'verify-failed' ? 1 : 0);
      assert.equal(receipt.card?.id, `${mode}:needs-human`);
      assert.deepEqual(await run.pull(worker), receipt);
    }
    ctx.recorder.event('skydive.run.receipt', { mode, receipt, inputs, plans, verifies });
    return { ok: true as const };
  } finally { supervisor.close(run.snapshot().status); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: proofId, title: 'C1 U1: sentence to L0 plan, three Windows L3 inputs and L1 checks, one receipt', run: ctx => exercise(ctx, 'happy') },
  { id: `${proofId}-OFFLINE`, title: 'L2 edge: offline worker preserves plan and resumes without replanning', run: ctx => exercise(ctx, 'offline') },
  { id: `${proofId}-FAILED`, title: 'L2 edge: two confirmed act failures produce one needs-human card', run: ctx => exercise(ctx, 'failed') },
];
