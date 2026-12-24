import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tryAdvisoryFileLock } from '../../../storage/advisory-file-lock.js';
import { join } from 'node:path';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { machineLifecycle, policy, type DiskGrowth, type MachineDoors } from '../../../res-graphs/machine-lifecycle.js';
import { machineTrigger } from '../../../res-graphs/machine-trigger.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { machineSwitchesOn } from '../ops/machine-switches.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48989', title: 'A stalled disk growth must not block replacement',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'disk-stall');
    const now = new Date();
    const w = spotWorld(root, { now, placedBatches: () => ({}), stageSlots: () => ({ stages: {} }) });
    const oldTimeout = policy.drain_seconds;
    policy.drain_seconds = 1;
    let finish!: (growth: DiskGrowth) => void;
    const growth = new Promise<DiskGrowth>(resolve => { finish = resolve; });
    let orders = 0, grows = 0, target: number | null = null;
    const host = { host: 'synthetic-fixed', paid: true, paidApproved: true, preemptible: false, hq: false, roles: ['test'],
      health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger', diskFreeMb: 10 * 1024 } as unknown as HostFact;
    const doors: MachineDoors = {
      growDisk: async next => { grows++; target = next(250); return growth; },
      async provision() { orders++; return 'synthetic-fresh'; },
      async join() {}, async verify() { return true; }, live() {}, withdraw() {}, busy: () => false,
      retire() {}, async deleteDevice() {}, async terminate() {}, async reuse() {}, escalate() {},
    };
    let running: Promise<unknown> | undefined;
    try {
      mkdirSync(join(root, 'host-readiness'), { recursive: true });
      writeFileSync(join(root, 'host-readiness/last.json'), JSON.stringify({ results: [{ host: host.host, measuredAt: now.toISOString(), outcome: 'not-ready', failed: ['disk'], diskPercent: 96 }] }));
      await machineSwitchesOn(root, now);
      running = machineTrigger({ input: { stage: 'live', vars: { stateRoot: root } } }, false, w.deps(), () => [host],
        (r, h, event) => machineLifecycle(r, h, event, doors));
      await new Promise(resolve => setTimeout(resolve, 100)); // wait: the first tick has to reach the growth that never ends
      const second = machineTrigger({ input: { stage: 'live', vars: { stateRoot: root } } }, false, w.deps(), () => [host],
        (r, h, event) => machineLifecycle(r, h, event, doors));
      await new Promise(resolve => setTimeout(resolve, 1400)); // wait: the growth limit of this scene is one second; the tick has to pass it
      const failures: string[] = [];
      if (orders !== 1) for (const part of ['C1', 'U1']) failures.push(`${part}: expected 1 replacement order after the growth limit, observed ${orders}`);
      if (grows !== 1 || target !== 300) failures.push(`C1: expected one growth to 300 GB, observed ${grows} growths and target ${target}`);
      const release = tryAdvisoryFileLock(join(root, 'machine-lifecycle', host.host + '.json.pending.lock'));
      if (!release) failures.push('C1: expected lifecycle claim lock free while growth is stalled, observed locked');
      release?.();
      finish({ outcome: 'grown', volumeGb: 250, targetGb: 300 });
      const result = await running as { outcome: string; plan: { host: string; reason: string }[] };
      await second;
      const rows = readFileSync(join(root, 'machine-lifecycle/ledger.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const timeouts = rows.filter(row => row.step === 'grow' && row.outcome === 'timeout' && row.error);
      if (timeouts.length !== 1) failures.push(`C1: expected one ledger line explaining the growth timeout, observed ${timeouts.length}`);
      if (result.outcome !== 'ok' || !result.plan.some(row => row.host === host.host && row.reason === 'disk'))
        failures.push(`U1: expected the shipped trigger to plan disk replacement, observed ${JSON.stringify(result)}`);
      await otherCases(ctx.universeRoot, failures);
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    } finally { finish({ outcome: 'grown', volumeGb: 250, targetGb: 300 }); if (running) await running.catch(() => {}); policy.drain_seconds = oldTimeout; w.restoreEnv(); }
  },
}];

async function otherCases(universe: string, failures: string[]) {
  for (const id of ['quick', 'threshold', 'expanded', 'cap', 'spot', 'zero', 'recover', 'proactive', 'error', 'no-door', 'late']) {
    const root = join(universe, 'case-' + id), now = new Date();
    const w = spotWorld(root, { now, placedBatches: () => ({}), stageSlots: () => ({ stages: {} }) });
    const calls: string[] = [];
    let target: number | null = null;
    let finish!: (v: DiskGrowth) => void;
    const pending = new Promise<DiskGrowth>(resolve => { finish = resolve; });
    const host = { host: 'fixed-' + id, paid: true, paidApproved: true, preemptible: id === 'spot', hq: false, roles: ['test'],
      health: 'healthy', registryHealth: id === 'recover' ? 'degraded' : 'ready', priority: 1, ncpu: null, note: null, source: 'ledger',
      diskFreeMb: id === 'zero' ? 0 : id === 'recover' ? 62 * 1024 : 10 * 1024 } as unknown as HostFact;
    const event = { host: host.host, measuredAt: now.toISOString(), outcome: ['quick', 'threshold', 'expanded', 'cap', 'error', 'no-door', 'late'].includes(id) ? 'not-ready' : 'ready',
      failed: ['quick', 'threshold', 'expanded', 'cap', 'error', 'no-door', 'late'].includes(id) ? ['disk'] : [],
      diskPercent: ['zero', 'recover'].includes(id) ? 50 : ['spot', 'proactive'].includes(id) ? 80 : 96 };
    const doors: MachineDoors = {
      async growDisk(next) {
        calls.push('grow'); target = next(id === 'cap' || id === 'late' ? 300 : id === 'quick' ? 150 : 250);
        if (id === 'late') return pending;
        if (id === 'error') throw Error('synthetic growth failed');
        if (id === 'cap') return { outcome: 'capped', volumeGb: 300 };
        if (id === 'expanded') return { outcome: 'expanded', volumeGb: 250 };
        return { outcome: 'grown', volumeGb: id === 'quick' ? 150 : 250, targetGb: target ?? undefined };
      },
      async provision() { calls.push('order'); return 'fresh'; },
      async join() {}, async verify() { return true; }, live(name) { calls.push('live:' + name); },
      withdraw() {}, busy: () => false, retire() {}, async deleteDevice() {}, async terminate() {}, async reuse() {},
      async repair() { return 'ready'; }, async reclaim() { return 0; }, hold() { calls.push('hold'); }, escalate() {},
    };
    if (id === 'no-door') delete doors.growDisk;
    const report = (row: object) => { mkdirSync(join(root, 'host-readiness'), { recursive: true }); writeFileSync(join(root, 'host-readiness/last.json'), JSON.stringify({ results: [row] })); };
    try {
      report(event);
      await machineSwitchesOn(root, now);
      const tick = machineTrigger({ input: { stage: 'live', vars: { stateRoot: root } } }, false, w.deps(), () => [host],
        (r, h, e) => machineLifecycle(r, h, e, doors));
      if (id === 'late') {
        await new Promise(resolve => setTimeout(resolve, 1500)); // wait: the growth limit of this scene is one second; the tick has to pass it
        report({ ...event, measuredAt: new Date(now.getTime() + 1000).toISOString(), outcome: 'ready', failed: [], diskPercent: 50 });
        finish({ outcome: 'capped', volumeGb: 300 });
        await new Promise(resolve => setTimeout(resolve, 30)); // wait: the late answer has to be read before the tick is awaited
      }
      const result = await tick;
      const part = ['cap', 'spot', 'zero'].includes(id) ? 'E1' : 'C1';
      const count = (name: string) => calls.filter(c => c === name).length;
      const expectedOrders = ['threshold', 'cap', 'proactive', 'error', 'no-door', 'late'].includes(id) ? 1 : 0;
      const expectedGrows = ['spot', 'zero', 'recover', 'no-door'].includes(id) ? 0 : 1;
      if (count('order') !== expectedOrders) failures.push(`${part}: ${id} expected ${expectedOrders} orders, observed ${count('order')}`);
      if (count('grow') !== expectedGrows) failures.push(`${part}: ${id} expected ${expectedGrows} growths, observed ${count('grow')}`);
      if (id === 'cap' && target !== null) failures.push(`E1: capped 300 GB expected no growth target, observed ${target}`);
      if (id === 'proactive' && target !== 300) failures.push(`C1: proactive 250 GB expected target 300 GB, observed ${target}`);
      if (id === 'quick' && target !== 250) failures.push(`C1: quick 150 GB growth expected target 250 GB, observed ${target}`);
      if (id === 'recover' && (result.plan[0]?.reason !== 'recover' || count('live:' + host.host) !== 1)) failures.push(`C1: recovered host expected real recovery and one live call, observed ${JSON.stringify({ plan: result.plan, calls })}`);
      if (id === 'late' && count('hold') !== 0) failures.push(`C1: late capped result after healthy readiness expected 0 holds, observed ${count('hold')}`);
      if (id === 'error') {
        const ledger = readFileSync(join(root, 'machine-lifecycle/ledger.jsonl'), 'utf8');
        if (!ledger.includes('synthetic growth failed')) failures.push(`C1: expected growth error in ledger, observed ${ledger}`);
      }
    } catch (e) { failures.push(`C1: ${id} expected completed synthetic tick, observed ${String(e)}`); }
    finally { finish({ outcome: 'capped', volumeGb: 300 }); w.restoreEnv(); }
  }

  // HOLD-RELEASED-BY-ITS-CAUSE: a missing disk measurement cannot release a hold;
  // a later measured recovery can. Keep this rule from main alongside the timeout repair.
  const root = join(universe, 'held-unmeasured');
  const dir = join(root, 'machine-lifecycle'); mkdirSync(dir, { recursive: true });
  const file = join(dir, 'fixed-held.json');
  writeFileSync(file, JSON.stringify({ at: '2026-12-21T00:00:00Z', failures: 0, held: true }));
  const host = { host: 'fixed-held', paid: true, preemptible: false, hq: false, roles: [], registryHealth: 'degraded' } as unknown as HostFact;
  let opened = 0;
  const doors: MachineDoors = {
    async provision() { throw Error('unexpected replacement'); }, async join() {}, async verify() { return true; },
    live() { opened++; }, withdraw() {}, busy: () => false, retire() {}, async deleteDevice() {}, async terminate() {}, async reuse() {}, escalate() {},
  };
  try {
    await machineLifecycle(root, host, { measuredAt: '2026-12-21T00:01:00Z', outcome: 'ready' }, doors);
    if (!JSON.parse(readFileSync(file, 'utf8')).held || opened !== 0) failures.push('E1: unmeasured disk must remain held and closed');
    await machineLifecycle(root, { ...host, diskFreeMb: 120 * 1024 }, { measuredAt: '2026-12-21T00:02:00Z', outcome: 'ready' }, doors);
    if (JSON.parse(readFileSync(file, 'utf8')).held || opened !== 1) failures.push('E1: measured disk recovery must release the hold and reopen once');
  } catch (e) { failures.push(`E1: held disk recovery expected completed ticks, observed ${String(e)}`); }
}
