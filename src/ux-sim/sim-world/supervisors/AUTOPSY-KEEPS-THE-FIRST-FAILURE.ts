import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { createSubagentFleetDriver } from '../../../worker/fleet-subagent.js';
import { subagentAutopsyPort } from '../../../worker/subagent-autopsy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const text = 'synthetic failure';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AUTOPSY-KEEPS-THE-FIRST-FAILURE',
  title: 'A persistent autopsy write failure preserves the original subagent result',
  async run(ctx) {
    const store = new WorkerRegistryStore(join(ctx.universeRoot, 'first-failure.sqlite'));
    const durable = subagentAutopsyPort(ctx.universeRoot);
    let seq = 0;
    let broken = false;
    let attempts = 0;
    const driver = createSubagentFleetDriver({
      spawn: () => ({ id: `first-failure-${++seq}`, autopsy: { failureClass: text }, done: Promise.resolve({ ok: false, text }) }),
      steer: () => 'delivered', abort: () => false,
    }, {
      read: durable.read,
      write(row) { attempts++; if (broken) throw new Error('synthetic persistent disk fault'); durable.write(row); },
    });
    const errors: string[] = [];
    try {
      const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [driver] });
      async function collect(breakWrites: boolean) {
        broken = breakWrites;
        const before = attempts;
        const spawned = await fleet.spawn({ target: 'subagent', owner: 'fleet-lead', goal: 'preserve original failure' });
        if (!spawned.ok) return { spawned, collected: null, writes: attempts - before, observed: null };
        await new Promise(resolve => setTimeout(resolve, 0));
        const collected = await fleet.collect(spawned.workerId);
        const observed = fleet.observe(spawned.workerId);
        return { spawned, collected, writes: attempts - before, observed };
      }
      const good = await collect(false);
      const row = durable.read().find(r => r.key === 'subagent-autopsy:first-failure-1');
      const goodResult = good.collected && !('refused' in good.collected) ? good.collected.result : null;
      if (goodResult?.ok !== false || goodResult.reply !== text || row?.body.failureClass !== text || good.writes !== 1) {
        errors.push(`E1: expected one successful write and result and row text ${JSON.stringify(text)}, observed ${JSON.stringify({ result: goodResult, failureClass: row?.body.failureClass, writes: good.writes })}`);
      }
      const bad = await collect(true);
      const badResult = bad.collected && !('refused' in bad.collected) ? bad.collected.result : null;
      if (badResult?.ok !== false || badResult.reply !== text || bad.writes !== 2) {
        errors.push(`C1: expected two failed writes and original result ${JSON.stringify(text)}, observed ${JSON.stringify({ result: badResult, writes: bad.writes })}`);
      }
      const observed = bad.observed;
      const needsHuman = observed && !('refused' in observed) && observed.events.some(e => e.event.kind === 'output' && e.event.text.includes('needs-human'));
      if (!bad.spawned.ok || !needsHuman || badResult?.ok !== false || badResult.reply !== text) {
        errors.push(`U1: expected fleet spawn/collect and needs-human with original result ${JSON.stringify(text)}, observed ${JSON.stringify({ spawned: bad.spawned, result: badResult, needsHuman })}`);
      }
      if (errors.length) return simWorldFailure(errors.join('\u2028'), '');
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: attempts });
      return { ok: true };
    } finally { store.close(); }
  },
}];
