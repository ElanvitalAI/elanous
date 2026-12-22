import { AssertionError, deepEqual, equal, notEqual, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-SPOT-PREEMPT-REHIRE-PROOF',
  title: 'One interrupted spot is drained and replaced by exactly one distinct ready body',
  async run(ctx) {
    const w = spotWorld(ctx.universeRoot, {
      gateMinutes: 5,
      stageSlots: () => ({ stages: { pregate: { queueDepth: 1, localRoom: 0 } } }),
    });
    try {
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
      equal(w.fleet().preemptions.length, 1);
      deepEqual(w.meter.map(row => row.action), ['start', 'stop', 'start']);
      equal(w.incidents.length, 0);
      return { ok: true };
    } catch (error) {
      if (error instanceof AssertionError) return simWorldFailure(error.message);
      throw error;
    } finally { w.restoreEnv(); }
  },
}];
