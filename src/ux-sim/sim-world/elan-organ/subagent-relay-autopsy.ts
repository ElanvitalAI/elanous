import assert from 'node:assert/strict';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { createSubagentFleetDriver, type SubagentRun } from '../../../worker/fleet-subagent.js';
import type { RelayPorts } from '../../../worker/subagent-relay.js';
import type { SubagentCheckpoint } from '../../../worker/subagent-checkpoint.js';
import { subagentAutopsyPort, type SubagentAutopsyFacts } from '../../../worker/subagent-autopsy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [false, true].map(handoff => ({
  id: handoff ? 'SUBAGENT-AUTOPSY-RELAY-HANDOFF' : 'SUBAGENT-AUTOPSY-RELAY-REJECTION',
  title: handoff ? 'L2: replacement failure retains the active runner facts' : 'L2: relay rejection retains original runner facts',
  async run(ctx) {
    const store = new WorkerRegistryStore(join(ctx.universeRoot, 'registry.sqlite'));
    const durable = subagentAutopsyPort(ctx.universeRoot);
    const initial: SubagentAutopsyFacts = { level: 'L0', body: 'subagent', refusedTools: [],
      promotionReason: null, brain: 'fixture-initial', failureClass: 'agent-failed' };
    const replacement: SubagentAutopsyFacts = { level: 'L1', body: 'subagent', refusedTools: ['fixture-write'],
      promotionReason: 'write-required', brain: 'fixture-replacement', failureClass: 'tool-refused' };
    let finish!: (value: Awaited<SubagentRun['done']>) => void;
    let reject!: (error: Error) => void;
    const pending = new Promise<Awaited<SubagentRun['done']>>((resolve, fail) => { finish = resolve; reject = fail; });
    let observe!: Parameters<RelayPorts['watch']>[1];
    let starts = 0;
    const baton: SubagentCheckpoint = {
      schema: 'subagent-checkpoint@1', cell: 'fixture-cell', goal: 'verify fixture', acceptance: ['verified'],
      definition: 'fixture-definition', base: 'fixture-base', workspace: ctx.universeRoot, branch: 'fixture-branch',
      savedAt: 1, plan: { done: [], remaining: ['verify'] }, decisions: [], files: [],
      snapshot: { patch: '' }, tests: [], questions: [], history: [],
    };
    const relay: RelayPorts = {
      root: ctx.universeRoot, now: () => 1,
      watch(_id, callback) { observe = callback; return () => {}; },
      freeze: async () => {}, capture: async () => baton,
      lastCheckpoint: () => join(ctx.universeRoot, 'absent-checkpoint.json'),
      park: async () => { finish({ ok: false, text: 'parked' }); }, restore: async () => {},
      start() {
        starts++;
        return { id: 'fixture-replacement', autopsy: replacement, done: Promise.resolve({ ok: false, text: 'refused' }) };
      },
      escalate() { throw Error('Unexpected escalation'); },
    };
    const driver = createSubagentFleetDriver({ relay,
      spawn: () => ({ id: 'fixture-initial', autopsy: initial, done: pending }),
      steer: () => 'delivered', abort: () => false,
    }, durable);
    try {
      const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [driver] });
      const spawned = await fleet.spawn({ target: 'subagent', owner: 'fixture-organ', cellId: baton.cell, goal: baton.goal });
      assert.ok(spawned.ok);
      if (handoff) await observe({ host: 'interrupt' });
      else reject(new Error('synthetic runner rejection'));
      await new Promise(resolve => setTimeout(resolve, 0));
      const collected = await fleet.collect(spawned.workerId);
      assert.ok(!('refused' in collected));
      assert.equal(collected.result?.ok, false);
      await fleet.collect(spawned.workerId);
      const rows = durable.read().filter(row => row.body.type === 'subagent-autopsy');
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.body.job, 'fixture-initial'); // One fleet job, even after replacing its runner.
      for (const [key, value] of Object.entries(handoff ? replacement : initial)) assert.deepEqual(rows[0]!.body[key], value);
      assert.equal(starts, handoff ? 1 : 0);
      ctx.recorder.event('subagent.autopsy.relay', { failures: rows.length, starts });
      return { ok: true };
    } finally { store.close(); }
  },
}));
