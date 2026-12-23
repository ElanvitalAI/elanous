import { AssertionError, deepEqual, equal, notEqual, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// E1 uses its own universe so earlier event assertions cannot stand in for the purchase outcome.
async function repeatedNoticePurchase(universeRoot: string): Promise<void> {
  const w = spotWorld(join(universeRoot, 'repeat-notice-purchase'), {
    gateMinutes: 5,
    stageSlots: () => ({ stages: { pregate: { queueDepth: 1, localRoom: 0 } } }),
  });
  try {
    w.setPressure(false);
    await w.walk('guardian-spot-workers');
    const original = w.fleet().workers[0]!;
    equal(original.state, 'ready', 'E1 starts with one ready spot');
    equal(w.calls.filter(call => call.startsWith('launch:')).length, 1, 'E1 starts with one purchase');
    w.load[original.host] = 6;
    const source = original.provider === 'aws' ? 'aws-instance-action' : 'gcp-metadata';
    w.notices[original.host] = JSON.stringify({ schema: 1, host: original.host,
      provider: original.provider, reason: 'spot-preempt', source,
      noticeAt: w.now.toISOString(), goneBy: w.now.toISOString() });
    await w.walk('guardian-spot-watch');
    // The same cloud notice remains present while the first machine is not yet retired.
    await w.walk('guardian-spot-watch');
    await w.walk('guardian-spot-workers');
    await w.walk('guardian-spot-workers');
    const replacement = w.fleet().workers.find(row => row.state === 'ready' && row.host !== original.host);
    ok(replacement, 'E1 replacement is ready');
    w.load[replacement.host] = 6;
    w.tick(65); // beyond the launch window; the replacement is busy, not an idle capacity mask
    w.setPressure(false); // refresh the unchanged external demand observation
    await w.walk('guardian-spot-workers');
    equal(w.calls.filter(call => call.startsWith('launch:')).length, 2,
      'E1 repeated notice buys exactly one replacement, not another machine');
  } finally { w.restoreEnv(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-SPOT-PREEMPT-REHIRE-PROOF',
  title: 'One interrupted spot is drained and replaced by exactly one distinct ready body',
  async run(ctx) {
    const w = spotWorld(ctx.universeRoot, {
      gateMinutes: 5,
      stageSlots: () => ({ stages: { pregate: { queueDepth: 1, localRoom: 0 } } }),
    });
    try {
      await repeatedNoticePurchase(ctx.universeRoot);
      w.setPressure(false);
      await w.walk('guardian-spot-workers');
      const original = w.fleet().workers[0]!;
      equal(original.state, 'ready');
      equal(w.fleet().workers.length, 1);
      w.load[original.host] = 6;
      const source = original.provider === 'aws' ? 'aws-instance-action' : 'gcp-metadata';
      w.notices[original.host] = JSON.stringify({ schema: 1, host: original.host,
        provider: original.provider, reason: 'spot-preempt', source,
        noticeAt: w.now.toISOString(), goneBy: w.now.toISOString() });
      await w.walk('guardian-spot-watch');
      equal(w.fleet().workers[0]!.state, 'draining');
      equal(w.ready(original.host), 'failed');
      deepEqual(w.burstHosts(), []);
      equal(original.host in w.registry, false);
      const fact = JSON.parse(readFileSync(join(w.root, 'going-away', original.host + '.json'), 'utf8'));
      deepEqual([fact.host, fact.reason, fact.source], [original.host, 'spot-preempt', source]);
      // A repeated notice before retirement cannot record a second preemption.
      await w.walk('guardian-spot-watch');
      equal(w.fleet().workers[0]!.state, 'draining');
      equal(w.fleet().preemptions.length, 1);
      equal(w.events().filter(e => e.kind === 'going-away').length, 1, 'repeated notice before retirement cannot re-emit going-away');

      // The same live supply graph returns the interrupted body, then fills the unchanged demand.
      await w.walk('guardian-spot-workers');
      equal(w.fleet().workers[0]!.state, 'retired');
      await w.walk('guardian-spot-workers');
      const ready = w.fleet().workers.filter(row => row.state === 'ready');
      equal(ready.length, 1, 'one replacement admitted');
      const replacement = ready[0]!;
      notEqual(replacement.host, original.host);
      notEqual(replacement.instanceId, original.instanceId);
      equal(replacement.market, 'spot');
      equal(w.ready(replacement.host), 'ready');
      deepEqual(w.burstHosts(), [replacement.host]);
      deepEqual(Object.keys(w.registry), [replacement.host]);
      ok(w.calls.includes('smoke:' + replacement.host), 'replacement passes the real onboarding door');
      // A repeated notice and supply tick cannot buy a second replacement.
      await w.walk('guardian-spot-watch');
      await w.walk('guardian-spot-workers');
      equal(w.calls.filter(call => call.startsWith('launch:')).length, 2);
      // Without idleSpot or launch-cooldown masking, demand at target still cannot launch a second replacement.
      w.load[replacement.host] = 6;
      w.tick(30);
      await w.walk('guardian-spot-workers');
      equal(w.calls.filter(call => call.startsWith('launch:')).length, 2);
      equal(w.fleet().preemptions.length, 1);
      equal(w.events().filter(e => e.kind === 'going-away').length, 1, 'repeated notice after retirement cannot re-emit going-away');
      deepEqual(w.meter.map(row => row.action), ['start', 'stop', 'start']);
      equal(w.incidents.length, 0);
      return { ok: true };
    } catch (error) {
      if (error instanceof AssertionError) return simWorldFailure(error.message);
      throw error;
    } finally { w.restoreEnv(); }
  },
}];
