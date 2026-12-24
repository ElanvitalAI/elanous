import { AssertionError, deepEqual, equal, notEqual, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// C1 has its own universe, independent of the repeated-notice edge.
async function singlePreemptionRehire(universeRoot: string): Promise<void> {
  const w = spotWorld(join(universeRoot, 'single-preemption-rehire'), {
    gateMinutes: 5,
    stageSlots: () => ({ stages: { pregate: { queueDepth: 1, localRoom: 0 } } }),
  });
  try {
    w.setPressure(false);
    await w.walk('guardian-spot-workers');
    const original = w.fleet().workers[0]!;
    equal(original?.state, 'ready', `C1 expected one original ready spot, observed ${String(original?.state)}`);
    w.load[original.host] = 6;
    const source = original.provider === 'aws' ? 'aws-instance-action' : 'gcp-metadata';
    w.notices[original.host] = JSON.stringify({ schema: 1, host: original.host,
      provider: original.provider, reason: 'spot-preempt', source,
      noticeAt: w.now.toISOString(), goneBy: w.now.toISOString() });
    await w.walk('guardian-spot-watch');
    await w.walk('guardian-spot-workers');
    await w.walk('guardian-spot-workers');
    const replacements = w.fleet().workers.filter(row => row.state === 'ready' && row.host !== original.host && row.instanceId !== original.instanceId);
    equal(replacements.length, 1, `C1 expected 1 distinct ready replacement after one preemption, observed ${replacements.length}`);
    const purchases = w.calls.filter(call => call.startsWith('launch:')).length;
    equal(purchases, 2, `C1 expected 2 total purchases after one preemption, observed ${purchases}`);
  } finally { w.restoreEnv(); }
}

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
    const beforeRepeatedNotice = w.calls.filter(call => call.startsWith('launch:')).length;
    await w.walk('guardian-spot-watch'); // Retain and redeliver the same cloud notice.
    w.load[replacement.host] = 6;
    w.tick(65); // beyond the launch window; the replacement is busy, not an idle capacity mask
    w.setPressure(false); // refresh the unchanged external demand observation
    await w.walk('guardian-spot-workers');
    const extraPurchases = w.calls.filter(call => call.startsWith('launch:')).length - beforeRepeatedNotice;
    equal(extraPurchases, 0, `E1 expected 0 extra purchases after the same notice, observed ${extraPurchases}`);
    equal(w.calls.filter(call => call.startsWith('launch:')).length, 2,
      'E1 repeated notice buys exactly one replacement, not another machine');
  } finally { w.restoreEnv(); }
}

// Repeat the notice while the old host is draining, then overlap supply ticks while the
// replacement cloud purchase is in flight. The cloud is the only paused component.
async function repeatedNoticeDuringPurchase(universeRoot: string): Promise<void> {
  let hold = false;
  let blocked = false;
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const w = spotWorld(join(universeRoot, 'repeat-notice-in-flight'), {
    gateMinutes: 5,
    stageSlots: () => ({ stages: { pregate: { queueDepth: 1, localRoom: 0 } } }),
    launchBarrier: async () => { if (hold && !blocked) { blocked = true; entered(); await gate; } },
  });
  let first: Promise<string[]> | undefined;
  try {
    w.setPressure(false);
    await w.walk('guardian-spot-workers');
    const original = w.fleet().workers[0]!;
    w.load[original.host] = 6;
    const source = original.provider === 'aws' ? 'aws-instance-action' : 'gcp-metadata';
    w.notices[original.host] = JSON.stringify({ schema: 1, host: original.host,
      provider: original.provider, reason: 'spot-preempt', source,
      noticeAt: w.now.toISOString(), goneBy: new Date(+w.now + 120_000).toISOString() });
    await w.walk('guardian-spot-watch');
    await w.walk('guardian-spot-workers');
    await w.walk('guardian-spot-watch');
    const before = w.fleet().workers.find(row => row.host === original.host)?.state;
    equal(before, 'draining', `E1 expected original still draining at repeated notice, observed ${String(before)}`);
    w.tick(3);
    w.setPressure(false);
    await w.walk('guardian-spot-workers');
    w.tick(65);
    w.setPressure(false);
    hold = true;
    first = w.walk('guardian-spot-workers');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([started, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('E1 expected a replacement purchase to start, observed none')), 10000); })]);
    } finally { if (timer) clearTimeout(timer); }
    await w.walk('guardian-spot-watch');
    await w.walk('guardian-spot-workers');
    release();
    await first;
    const purchases = w.calls.filter(call => call.startsWith('launch:')).length;
    equal(purchases, 2, `E1 expected 2 total purchases after the repeated notice, observed ${purchases}`);
  } finally {
    release();
    if (first) await first;
    w.restoreEnv();
  }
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
      await singlePreemptionRehire(ctx.universeRoot);
      await repeatedNoticePurchase(ctx.universeRoot);
      await repeatedNoticeDuringPurchase(ctx.universeRoot);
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
      const retirePath = await w.walk('guardian-spot-workers');
      equal(retirePath.includes('retire'), true, `U1 expected the real supply graph to retire the old host, observed ${retirePath.join(' → ')}`);
      equal(w.fleet().workers[0]!.state, 'retired');
      const launchPath = await w.walk('guardian-spot-workers');
      equal(launchPath.includes('launch'), true, `U1 expected the real supply graph to launch the replacement, observed ${launchPath.join(' → ')}`);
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
      const originalStops = w.meter.filter(row => row.action === 'stop' && row.host === original.host && row.instanceId === original.instanceId).length;
      equal(originalStops, 1, `U1.2 expected 1 stop for old instance ${original.instanceId} on ${original.host}, observed ${originalStops}`);
      deepEqual(w.meter.map(row => row.action), ['start', 'stop', 'start']);
      const stop = w.meter.find(row => row.action === 'stop');
      equal(stop?.host, original.host, `U1 expected stopped host ${original.host}, observed ${String(stop?.host)}`);
      equal(stop?.instanceId, original.instanceId, `U1 expected stopped instance ${original.instanceId}, observed ${String(stop?.instanceId)}`);
      equal(w.incidents.length, 0);
      return { ok: true };
    } catch (error) {
      if (error instanceof AssertionError) return simWorldFailure(error.message);
      throw error;
    } finally { w.restoreEnv(); }
  },
}];
