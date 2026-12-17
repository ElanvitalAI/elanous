import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { deepStrictEqual } from 'node:assert';
import { decideCapacity } from '../../../kit/gate-desk/capacity.js';
import { dispatchOnce, submit, type RoomHost } from '../../../kit/gate-desk/index.js';
import { capacityLedgerPath, liveDeskStore, liveScaleTick, loadCapacityPolicy, loadJobKinds, readCapRows } from '../../../kit/gate-desk/live.js';
import { budgetUsd, loadSpotPolicy, nodeFacts, nodeGuard } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'USERNS-HOST-SUPPLY',
  title: 'A missing userns pool brings one tagged spot worker to the desk',
  async run(ctx) {
    const now = new Date('2026-12-16T11:00:00Z');
    const nowMs = now.getTime();
    const kinds = loadJobKinds();
    const root = ctx.universeRoot;
    const ledger = capacityLedgerPath(root);
    const deskRows = () => readCapRows(ledger);
    const plain = { host: ctx.scenarioId.toLowerCase(), free: 8, tags: [] };
    const enqueue = (dir: string, start: number) => {
      for (let pr = start; pr < start + 3; pr++) submit(liveDeskStore(dir), kinds, {
        kind: 'sim-scene', by: 'SIM', params: { world: 'guardian', scene: 'fixture', pr: String(pr), head: 'a'.repeat(40) },
      }, nowMs);
    };
    const dispatch = (dir: string, hosts: RoomHost[]) => dispatchOnce(liveDeskStore(dir), kinds, {
      nowMs, runnerHost: plain.host, alive: () => true, kill: () => {}, launch: () => process.pid, room: () => hosts,
    });
    const scale = (dir: string, hosts: RoomHost[]) => liveScaleTick(dir, { nowMs }, {
      room: lane => lane === 'test-run' ? hosts : [], laneCap: () => null,
    });
    // The stage already has room and CPU pressure is off. Only the refused desk request can trigger growth.
    const options = { now, deskRows, stageSlots: () => ({ stages: { test: { cap: 1, localRoom: 1, signalAgeMin: 0, kpi: { waitPerSlot: 1 } } } }) };
    const world = spotWorld(root, options);
    try {
      enqueue(root, 1);
      const before = dispatch(root, [plain]);
      deepStrictEqual([before.queued['sim-scene']?.count, before.capabilityWaiting?.length, before.launched.length], [3, 3, 0]);
      scale(root, [plain]);
      scale(root, [plain]);
      const asks = deskRows().flatMap(r => r.type === 'request' ? [[r.kind, r.jobKind, r.requiredHostTag, r.reason.queued, r.reason.room]] : []);
      ctx.recorder.event('desk.requests', { asks });
      deepStrictEqual(asks, [['scale-up', 'sim-scene', 'capability:userns', 3, 0]]);
      const decision = decideCapacity({ rows: deskRows(), policy: loadCapacityPolicy(), nowMs, candidates: [], failures: [],
        leases: [], planCapSlots: 4, spend: { estKrw: 0, capKrw: 100000, usdKrw: 1400 } },
      { requestLease: () => { throw new Error('No lease candidates'); }, releaseLease: () => {}, card: () => 'raised' });
      deepStrictEqual(decision.responses.map(r => [r.decision, r.grantedSlots]), [['refused', 0]]);
      for (const row of decision.rows) appendFileSync(ledger, JSON.stringify(row) + '\n');
      world.setPressure(false);
      const path = await world.walk('guardian-spot-workers');
      const registered = Object.entries(world.registry);
      ctx.recorder.event('spot.register', { path, registered });
      deepStrictEqual([world.calls.filter(c => c.startsWith('launch:')).length, registered.length], [1, 1]);
      const [host, row] = registered[0]!;
      const tags = Array.isArray(row.tags) ? row.tags : [];
      deepStrictEqual([world.ready(host), tags.includes('capability:userns')], ['ready', true]);
      const hosts = [plain, { host, tags, free: 3 }];
      const after = dispatch(root, hosts);
      ctx.recorder.event('desk.dispatch', { launched: after.launched, queued: after.queued });
      deepStrictEqual([after.launched.length, after.launched.every(j => j.host === host), Object.keys(after.queued).length], [3, true, 0]);

      // A separate ledger rules out suppression by the first request's cooldown.
      const busy = join(root, 'busy');
      enqueue(busy, 4);
      deepStrictEqual(dispatch(busy, hosts).launched.length, 3);
      enqueue(busy, 7);
      deepStrictEqual(dispatch(busy, hosts).queued['sim-scene']?.count, 3);
      scale(busy, hosts);
      deepStrictEqual(readCapRows(capacityLedgerPath(busy)).filter(r => r.type === 'request'), []);

      const capped = spotWorld(join(root, 'capped'), { ...options, monthSpendUsd: budgetUsd(loadSpotPolicy()) });
      try {
        capped.setPressure(false);
        const cards: string[] = [];
        const deps = { ...capped.deps(), raiseCard: (card: { category: string }) => { cards.push(card.category); return true; } };
        await nodeFacts(deps);
        nodeGuard(deps);
        const denied = capped.events().filter(e => e.kind === 'guard-deny' && e.action === 'launch');
        ctx.recorder.event('spot.budget', { denied, cards });
        deepStrictEqual([denied.length, /^budget: /.test(String(denied[0]?.deny)), cards], [1, true, ['budget']]);
      } finally { capped.restoreEnv(); }
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error).replace(/\s+/g, ' ') };
    } finally { world.restoreEnv(); }
  },
}];
