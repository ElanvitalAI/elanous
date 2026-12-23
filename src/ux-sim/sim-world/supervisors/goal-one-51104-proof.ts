// GOAL-ONE-51104-PROOF: a retry stays pinned while a poll and competing placement ticks overlap.
import assert from 'node:assert/strict';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { splitFixture } from '../ops/fleet-decompose-launch-via-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-ONE-51104-PROOF';
const envelope = (state: string, summary: string) => JSON.stringify({
  plan: { slots: { slots: 1 } }, envelopes: [{ id, state, summary }],
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Retry remains pinned during a competing placement',
  async run(ctx) {
    try {
      const sub = { id, title: 'Retry placement', doneWhen: 'The retry remains pinned.', files: ['src/example.ts'], dependsOn: [], sim: `eln sim new supervisors/${id}` };
      const parent = { id: 'PROOF', goal: sub.title }, plan = { subcells: [sub] };
      let overlap = false;
      const { worker, d, trace } = await splitFixture(ctx.universeRoot, async () => {
        const first = readLedger(d).goals[id]!;
        nodeHarvest({ ...d, ports: { ...d.ports, readBatch: () => envelope('failed', 'mission startup failed before receipt') } });
        nodeAutopsy(d);
        nodePlace(d);
        const retry = readLedger(d).goals[id]!;
        assert.equal(retry.status, 'placed');
        assert.ok(retry.batch);
        assert.notEqual(retry.batch, first.batch);
        assert.ok(retry.host);
        const launches = trace.filter(t => t.startsWith('sim-host:')).length;
        assert.equal(launches, 2);
        let nested = false;
        // The poll remains in flight while one placement is interrupted by a second tick.
        nodeHarvest({ ...d, ports: { ...d.ports, readBatch: () => {
          const hosts = d.ports.hosts;
          const racing = { ...d, ports: { ...d.ports, hosts: (...args: Parameters<typeof hosts>) => {
            if (!nested) { nested = true; nodePlace(d); overlap = true; }
            return hosts(...args);
          } } };
          nodePlace(racing);
          const during = readLedger(d).goals[id]!;
          assert.equal(during.status, 'placed');
          assert.equal(during.batch, retry.batch);
          assert.equal(during.host, retry.host);
          return null;
        } } });
        const after = readLedger(d);
        assert.equal(overlap, true);
        assert.equal(after.goals[id]?.status, 'placed');
        assert.equal(after.goals[id]?.batch, retry.batch);
        assert.equal(after.goals[id]?.host, retry.host);
        assert.equal(Object.keys(after.batches).length, 2);
        assert.equal(trace.filter(t => t.startsWith('sim-host:')).length, 2);
        return envelope('done', `CHILD_RESULT ${id} pr=50101 head=aaaaaaaaaaaa`);
      });
      await worker.register(sub, parent, plan);
      const result = await worker.runSubCell(sub, 1, parent, plan);
      assert.equal(result.pr, 50101);
      assert.equal(readLedger(d).goals[id]?.status, 'done');
      ctx.recorder.event('retry-contention', { overlap, launches: trace.filter(t => t.startsWith('sim-host:')).length, batches: Object.keys(readLedger(d).batches).length });
      return { ok: true };
    } catch (err) {
      return simWorldFailure('retry contention failed', err instanceof Error ? err.stack ?? err.message : String(err));
    }
  },
}];
