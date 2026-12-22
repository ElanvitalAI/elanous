import assert from 'node:assert/strict';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { createSubagentFleetDriver } from '../../../worker/fleet-subagent.js';
import { subagentAutopsyPort, type SubagentAutopsyFacts } from '../../../worker/subagent-autopsy.js';
import type { SimWorldScenario } from '../types.js';

const facts: SubagentAutopsyFacts = { level: 'L1', body: 'subagent', refusedTools: ['fixture-write'],
  promotionReason: 'write-required', brain: 'fixture-brain', failureClass: 'tool-refused' };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['GOAL-SUBAGENT-FLEET-AUTOPSY-ROW-PROOF', 'A failed fleet subagent leaves one structured autopsy', 'failure'],
  ['SUBAGENT-AUTOPSY-WRITE-RETRY', 'L2: an autopsy write fault retries once', 'retry'],
  ['SUBAGENT-AUTOPSY-REPEATED-SIGNATURE', 'L2: two distinct failures teach one immune B lesson', 'repeat'],
  ['SUBAGENT-AUTOPSY-WRITE-EXHAUSTED', 'L2: persistent write failure hands off without hiding the job result', 'exhausted'],
].map(([id, title, mode]) => ({
  id: id!, title: title!,
  async run(ctx) {
    const store = new WorkerRegistryStore(join(ctx.universeRoot, 'registry.sqlite'));
    const durable = subagentAutopsyPort(ctx.universeRoot);
    let writes = 0;
    let jobs = 0;
    const driver = createSubagentFleetDriver({
      spawn: () => ({ id: `fixture-${++jobs}`, autopsy: facts,
        done: jobs === 3 ? Promise.resolve({ ok: true, text: 'verified' })
          : jobs === 2 ? Promise.reject(new Error('synthetic rejection'))
          : Promise.resolve({ ok: false, text: 'synthetic failure' }) }),
      steer: () => 'delivered', abort: () => false,
    }, { read: durable.read, write(row) {
      writes++;
      if ((mode === 'retry' && writes === 1) || mode === 'exhausted') throw new Error('synthetic disk fault');
      durable.write(row);
    } });
    try {
      const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [driver] });
      const count = mode === 'repeat' ? 3 : 1;
      for (let i = 0; i < count; i++) {
        const spawned = await fleet.spawn({ target: 'subagent', owner: 'fixture-organ', goal: 'verify fixture' });
        assert.ok(spawned.ok);
        await new Promise(resolve => setTimeout(resolve, 0));
        const collected = await fleet.collect(spawned.workerId);
        assert.ok(!('refused' in collected));
        assert.equal(collected.result?.ok, i === 2);
        // Repeated collection must not teach the same failure twice.
        await fleet.collect(spawned.workerId);
        if (mode === 'exhausted') {
          const observed = fleet.observe(spawned.workerId);
          assert.ok(!('refused' in observed));
          assert.ok(observed.events.some(row => row.event.kind === 'output' && row.event.text.includes('needs-human')));
        }
      }
      const rows = durable.read();
      const failures = rows.filter(row => row.body.type === 'subagent-autopsy');
      assert.equal(failures.length, mode === 'exhausted' ? 0 : mode === 'repeat' ? 2 : 1);
      for (const row of failures) {
        for (const [key, value] of Object.entries(facts)) assert.deepEqual(row.body[key], value);
        assert.equal(row.kind, 'b-memory');
      }
      const lessons = rows.filter(row => row.body.type === 'subagent-lesson');
      assert.equal(lessons.length, mode === 'repeat' ? 1 : 0);
      if (mode === 'repeat') assert.deepEqual(lessons[0]!.body.evidence, failures.map(row => row.key));
      assert.equal(writes, mode === 'repeat' ? 3 : mode === 'retry' || mode === 'exhausted' ? 2 : 1);
      ctx.recorder.event('subagent.autopsy', { failures: failures.length, lessons: lessons.length, writes });
      return { ok: true };
    } finally { store.close(); }
  },
}));
