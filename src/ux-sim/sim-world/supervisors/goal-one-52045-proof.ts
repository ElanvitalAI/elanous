// Shipping status comes from the remote mission read; harvest, execution and placement are the production nodes.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostBatchRoom, nodeExecution, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-52045-PROOF',
  title: 'Shipping missions return their slots without blocking new missions',
  async run(ctx) {
    const now = new Date('2026-12-23T12:00:00.000Z');
    const host = 'worker-a', launched: string[] = [];
    const c = rig(join(ctx.universeRoot, 'conductor'), 'NEW-GOAL', () => false, {
      hosts: () => [host],
      missionAvailable: () => ({ door: 'native', why: 'sim' }),
      launchMission: (_host, id) => { launched.push(id); return { ok: true, id }; },
      readMission: () => ({ status: 'running', shipping: true }),
    });
    const d = c.d(now), path = join(c.dir, 'ledger.json');
    const l = JSON.parse(readFileSync(path, 'utf8'));
    const old = new Date(+now - (d.policy.yield.noReplyMin + 10) * 60_000).toISOString();
    for (let i = 0; i < d.policy.yield.maxSilentMissions; i++) {
      const id = `WAIT-${i}`, goal = `OLD-${i}`;
      l.goals[goal] = { ...l.goals['NEW-GOAL'], id: goal, status: 'placed', batch: id, host };
      l.batches[id] = { id, host, goals: [goal], at: old, state: 'placed', account: null, executionPath: 'mission', hostClass: 'local', missionId: id, goalKinds: {} };
    }
    writeFileSync(path, JSON.stringify(l));
    const before = hostBatchRoom(d, readLedger(d), host).placed;
    nodeHarvest(d);
    const after = hostBatchRoom(d, readLedger(d), host).placed;
    const plan = nodeExecution(d);
    nodePlace(d);
    const shipping = Object.values(readLedger(d).batches).filter(b => b.shipping).length;
    const first = { before, after, shipping, limited: !!(plan.limited as Record<string, true>)[host], launched: launched.length };
    // An unanswered status is not a shipping confirmation: it must not free a slot or clear the inspector.
    const c2 = rig(join(ctx.universeRoot, 'unknown'), 'NEW-UNKNOWN', () => false, {
      hosts: () => [host], readMission: () => ({ unreachable: 'unanswered' }),
    });
    const d2 = c2.d(now), p2 = join(c2.dir, 'ledger.json');
    const l2 = JSON.parse(readFileSync(p2, 'utf8'));
    l2.batches = l.batches;
    writeFileSync(p2, JSON.stringify(l2));
    nodeHarvest(d2);
    const unknown = { placed: hostBatchRoom(d2, readLedger(d2), host).placed, limited: !!(nodeExecution(d2).limited as Record<string, true>)[host] };
    const count = d.policy.yield.maxSilentMissions;
    const ok = count > 0 && first.before === count && first.after === 0 && first.shipping === count && !first.limited && first.launched === 1 && unknown.placed === count && unknown.limited;
    ctx.recorder.event('shipping-and-unknown', { first, unknown, count });
    return ok ? { ok: true } : { ok: false, reason: 'shipping missions must release capacity without masking unknown missions', diff: JSON.stringify({ first, unknown, count }) };
  },
}];
