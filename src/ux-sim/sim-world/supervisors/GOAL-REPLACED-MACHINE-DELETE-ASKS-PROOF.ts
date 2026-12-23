// REPLACED-MACHINE-DELETE-ASKS · test universe: the real lifecycle graph, plan and state file; synthetic provider, guest and doors.
// S: 12-23 06:33 five fixed servers were short of disk while the lifecycle trigger was off. Its dry run showed what turning it on would do:
//    grow all five, buy five more machines beside them, then delete the old ones. One old machine held commits that were nowhere else.
// Q: with the shipped values, does it only grow, ask a person once, and still do the whole hand-over when each step is switched on?
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { machineLifecycle, machinePlan, type DiskGrowth, type MachineDoors } from '../../../res-graphs/machine-lifecycle.js';
import { fixedMachines } from '../../../res-graphs/machine-scale.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Row = { volume: number; free: number; outcome?: string; failed?: string[]; growth?: DiskGrowth['outcome']; spot?: boolean; health?: string };
async function world(root: string, on: string[] = [], state?: object) {
  mkdirSync(join(root, 'machine-lifecycle'), { recursive: true });
  for (const key of on) assert.equal((await setOpsValue({ key: 'machine-lifecycle.yaml#' + key, value: 1, by: 'DIRECTOR', why: 'CEO «Synthetic yes»' }, { stateRoot: root })).ok, true);
  if (state) writeFileSync(join(root, 'machine-lifecycle/old.json'), JSON.stringify(state));
  const did: string[] = []; let n = 0, volume = 0;
  const doors = (r: Row): MachineDoors => ({
    async provision() { did.push('buy'); return 'fresh'; }, async join() {}, async verify() { return true; }, live(h) { did.push('live ' + h); },
    withdraw() { did.push('drain'); }, busy: () => false, serving: () => true, retire() { did.push('retire'); }, async deleteDevice() {},
    async terminate() { did.push('delete'); }, async reuse() {}, escalate(step) { did.push('ask ' + step.split(':')[0]); },
    async growDisk(next) { const to = r.growth ? null : next(volume); if (to) { volume = to; did.push('grow ' + to); return { outcome: 'grown', volumeGb: r.volume, targetGb: to }; }
      return { outcome: r.growth ?? 'capped', volumeGb: r.growth === 'no-door' ? null : volume, ...(r.growth === 'error' ? { error: 'refused' } : {}) }; },
    async reclaim() { did.push('clean'); return 1; }, hold() { did.push('hold'); } });
  return { did, state: () => JSON.parse(readFileSync(join(root, 'machine-lifecycle/old.json'), 'utf8')),
    plan: (r: Row) => machinePlan(root, host(r), event(r, n + 1)),
    async tick(r: Row) { did.length = 0; volume = Math.max(volume, r.volume); await machineLifecycle(root, host(r), event(r, ++n), doors(r)); return [...did]; } };
}
const host = (r: Row) => ({ host: 'old', paid: true, preemptible: !!r.spot, paidApproved: true, hq: false, roles: ['gate'], health: 'healthy', priority: 1, ncpu: 8,
  note: null, source: 'ledger', registryHealth: r.health ?? 'ready', diskFreeMb: r.free * 1024 }) as unknown as HostFact;
const event = (r: Row, n: number) => ({ measuredAt: new Date(n * 1000).toISOString(), diskPercent: Math.round(100 - r.free / r.volume * 100), outcome: r.outcome ?? 'ready', failed: r.failed ?? [] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REPLACED-MACHINE-DELETE-ASKS-PROOF', title: 'A full disk is grown; buying a replacement, deleting the old machine and cleaning wait for a person',
  async run(ctx) {
    try {
      const at = (name: string) => join(ctx.universeRoot, name);
      const full: Row = { volume: 250, free: 25, outcome: 'not-ready', failed: ['disk'] };
      // C1 the five servers of that morning: the disk grows to the cap, nothing is bought, a person is asked about a second machine once
      const five = await world(at('five'));
      const grown = await five.tick(full);
      ctx.recorder.event('ask.grow', { grown, state: five.state() });
      assert.deepEqual([grown, five.state().preparing], [['grow 300', 'ask replace'], undefined]);
      // C2 still short at the cap: no cleaning, new work held and one question; quiet on the next passes
      const capped = [await five.tick({ ...full, volume: 300 }), await five.tick({ ...full, volume: 300, health: 'degraded' })]; // the hold closed it
      ctx.recorder.event('ask.cap', { capped });
      assert.deepEqual(capped, [['hold', 'ask disk'], []]);

      // C3 a replacement that was already launched now serves: the old machine is neither drained nor deleted, and a person is asked once.
      //    A spot that ran out of disk counts too, also after its disk has room again.
      for (const spot of [false, true]) {
        const r = await world(at('replaced-' + spot), [], { at: '', failures: 0, preparing: 'fresh' });
        const seen = [await r.tick({ volume: 300, free: spot ? 0 : 10, spot, outcome: 'not-ready', failed: ['disk'], growth: 'cooldown' }),
          await r.tick({ volume: 300, free: 120, spot }), await r.tick({ volume: 300, free: 120, spot })];
        ctx.recorder.event('ask.delete', { spot, seen });
        assert.deepEqual(seen, [['ask delete'], spot ? [] : ['live old'], []]); // a fixed one with room again also goes back to work
      }

      //    828a on 12-23: only the name of the successor is left on record, and the disk has room again. Same for a full one.
      for (const free of [120, 0]) {
        const r = await world(at('handover-' + free), [], { at: '', failures: 0, successor: 'fresh' });
        const row: Row = { volume: 300, free, spot: true, ...(free ? {} : { outcome: 'not-ready', failed: ['disk'] }) };
        const seen = [await r.tick(row), await r.tick(row)];
        ctx.recorder.event('ask.handover', { free, seen });
        assert.deepEqual(seen, [['ask delete'], []]);
      }
      //    A spot out of disk with nothing launched: one question however often it fails, no purchase
      const dry = await world(at('dry')); const out: Row = { volume: 120, free: 1, spot: true, outcome: 'not-ready', failed: ['disk'] };
      const fails = [await dry.tick(out), await dry.tick(out), await dry.tick(out), await dry.tick(out)];
      ctx.recorder.event('ask.dry', { fails });
      assert.deepEqual(fails, [['ask replace'], [], [], []]);

      // E1 «a replacement is wanted» left over from before, on a machine that is fine now: it recovers, nothing is bought on any later pass
      const left = await world(at('left'), [], { at: '', failures: 1, preparing: '', held: true });
      const after = [await left.tick({ volume: 300, free: 47 }), await left.tick({ volume: 300, free: 47 }), await left.tick({ volume: 300, free: 47 })];
      ctx.recorder.event('ask.leftover', { after });
      assert.deepEqual(after, [['live old'], [], []]);

      // E2 a disk that cannot grow is not silent: a refused resize and a machine without a resize door are each named once
      const refused = await world(at('refused')), nodoor = await world(at('nodoor'));
      const loud = [await refused.tick({ ...full, growth: 'error' }), await refused.tick({ ...full, growth: 'error' }), await nodoor.tick({ ...full, growth: 'no-door' }), await nodoor.tick({ ...full, growth: 'no-door', health: 'degraded' })];
      ctx.recorder.event('ask.loud', { loud });
      assert.deepEqual(loud, [['ask grow', 'ask replace'], [], ['hold', 'ask disk'], []]);

      // E3 a spot that keeps failing its check is disposable: its hand-over is unchanged
      const spot = await world(at('spot')); const bad: Row = { volume: 250, free: 120, spot: true, outcome: 'not-ready', failed: ['git'] };
      const passes = [await spot.tick(bad), await spot.tick(bad), await spot.tick(bad)];
      ctx.recorder.event('ask.spot', { passes });
      assert.deepEqual(passes, [[], [], ['buy', 'live fresh', 'drain', 'retire', 'delete']]);

      // C4 the switches are separate: buying alone launches one machine and stops there; with deleting on as well the old one goes
      const buys = await world(at('buys'), ['buy_fixed']);
      const bought = [await buys.tick(full), await buys.tick({ ...full, volume: 300, growth: 'cooldown' })];
      const both = await (await world(at('both'), ['buy_fixed', 'replace_deletes'])).tick(full);
      //    cleaning alone cleans and holds; it neither buys nor deletes, also with a replacement already serving
      const cleans = await world(at('cleans'), ['disk_clean']), served = await world(at('served'), ['disk_clean'], { at: '', failures: 0, preparing: 'fresh' });
      const cleaned = [await cleans.tick({ ...full, volume: 300 }), await cleans.tick({ ...full, volume: 300, health: 'degraded' }), await served.tick({ ...full, volume: 300 })];
      ctx.recorder.event('ask.switches', { bought, both, cleaned });
      assert.deepEqual(cleaned, [['clean', 'hold', 'ask disk'], ['clean'], ['ask delete']]);
      assert.deepEqual([bought, both], [[['grow 300', 'buy', 'live fresh'], ['ask delete']], ['grow 300', 'buy', 'live fresh', 'drain', 'retire', 'delete']]);

      // E4 a fixed machine the spot guard calls idle: asked about once, also with healthy checks in between, and never drained. A spot goes.
      const idle: Row = { volume: 300, free: 120, outcome: 'idle' }, fine: Row = { volume: 300, free: 120 };
      const rests = await world(at('idle')), plan = rests.plan(idle);
      const calm = [await rests.tick(idle), await rests.tick(fine), await rests.tick(idle)];
      const gone = [await (await world(at('idle-spot'))).tick({ ...idle, spot: true }), await (await world(at('idle-on'), ['replace_deletes'])).tick(idle)];
      ctx.recorder.event('ask.idle', { asks: plan?.asks, calm, gone });
      assert.deepEqual([plan?.asks, calm], [true, [['ask delete'], [], []]]);
      assert.deepEqual(gone, [['drain', 'retire', 'delete'], ['drain', 'retire', 'delete']]);

      // C5 the limit counts fixed workers as the registry of 12-23 had them: one billed as «owned» is found in the fleet ledger; an ended
      //    worker, a spot, a cloud HQ on standby and a service machine are not counted
      const row = (name: string, more: object) => ({ ...host({ volume: 250, free: 100 }), host: name, ...more }) as HostFact;
      const counted = fixedMachines([row('billed', {}), row('owned', { paid: false }), row('spot', { preemptible: true }), row('standby', { registryHealth: 'standby' }),
        row('service', { paid: false, tags: ['cloud:gcp'] }), row('gone', { state: 'retired' })],
        [{ host: 'owned', market: 'on-demand' }, { host: 'billed', market: 'on-demand' }, { host: 'launching', market: 'on-demand' }, { host: 'ended', market: 'on-demand', endedAt: 'x' }, { host: 'spot', market: 'spot' }]);
      ctx.recorder.event('ask.count', { counted });
      assert.deepEqual(counted, ['billed', 'owned', 'launching']);
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
  },
}];
