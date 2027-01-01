import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { raiseCard } from '../../../kit/op-phase/live.js';
import { loadPullPolicy } from '../../../kit/work-pull/index.js';
import { syncSupplyHoleIncidents, syncSupplyHoleIncidentsWithResolveGuard } from '../../../kit/work-pull/stimulus-incident.js';

// U1: exercise the real landing graph against the fake GitHub and receipt devices.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-55207-PROOF', title: 'Flood cases stay open under the reobservation policy',
  async run(ctx) {
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 55207, files: ['src/pty/spawn.ts'], receiptHead: 'a'.repeat(40), terra: { verdict: 'warn', securityFindings: [] } });
      await world.tick();
      const stale = world.lastClass(55207);
      if (stale !== 'stale-head' || world.merges.size !== 0) return simWorldFailure('stale repaired-head receipt must not land', JSON.stringify(world.ledger()));
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(55207);
      ctx.recorder.event('land.repair.55207', { stale, head: pr.head, review: pr.terra?.verdict, merges, violations: world.violations });
      if (merges !== 1 || world.violations.length !== 0) return simWorldFailure('same-head non-failing review must land exactly once', JSON.stringify(world.ledger()));
    } finally { world.dispose(); }
    const now = new Date('2026-11-30T14:00:00.000Z');
    const policy = loadIncidentPolicy().policy;
    assert.ok(policy, 'incident policy must be readable');
    const cosRoot = join(ctx.universeRoot, 'cos');
    const cosIo = { stateRoot: cosRoot, policy };
    for (let i = 0; i < 12; i++) {
      const key = `op-phase-calibration:c${i}`;
      raiseCard(cosRoot, key, 'OP', 'COS', 'calibration', now, () => 1);
      raiseCard(cosRoot, key, 'OP', 'COS', 'calibration', now, () => 1);
    }
    assert.equal(readIncidents(cosIo).filter(i => i.key === 'flood:COS' && i.state !== 'resolved').length, 0, 'first twelve do not flood');
    raiseCard(cosRoot, 'op-phase-calibration:c12', 'OP', 'COS', 'calibration', now, () => 1);
    assert.equal(readIncidents(cosIo).filter(i => i.key === 'flood:COS' && i.state !== 'resolved').length, 1, 'one COS flood');
    const stim = loadPullPolicy().stimulus;
    assert.ok(stim, 'stimulus policy must be readable');
    const io = { stateRoot: join(ctx.universeRoot, 'supply'), policy };
    const hole = (i: number) => ({ key: `supply-hole:CELL-${i}`, cellId: `CELL-${i}`, area: 'GENERAL', owner: 'DSP', stimulus: 9, ageMin: 90, detail: `hole ${i}` });
    const holes = Array.from({ length: 12 }, (_, i) => hole(i));
    syncSupplyHoleIncidents(io, holes, now, stim);
    syncSupplyHoleIncidentsWithResolveGuard(io, holes, now, stim, false);
    for (let i = 0; i < 2000; i++) syncSupplyHoleIncidentsWithResolveGuard(io, [hole(12)], new Date(now.getTime() + (i + 1) * 1000), stim, false);
    const flood = readIncidents(io).filter(i => i.key === 'flood:WORK-STIMULUS-PULL' && i.state !== 'resolved');
    assert.equal(flood.length, 1, 'one supply flood');
    assert.equal(flood[0]!.meta.count, 2000, 'all repeats counted');
    assert.ok(flood[0]!.history.length <= 8, 'ledger stays bounded');
    ctx.recorder.step('reobserved-flood-cases');
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-58626-PROOF',
  title: 'A repaired head lands once with a same-head receipt',
  async run(ctx) {
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 58626, files: ['src/ux-sim/sim-world/supervisors/goal-land-repair-55207-proof.ts'], receiptHead: 'a'.repeat(40), terra: { verdict: 'warn', securityFindings: [] } });
      await world.tick();
      const stale = world.lastClass(58626);
      if (stale !== 'stale-head' || world.merges.size !== 0) return simWorldFailure('stale receipt must not land', JSON.stringify(world.ledger()));
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(58626);
      ctx.recorder.event('land.repair.58626', { stale, head: pr.head, merges, violations: world.violations });
      if (merges !== 1 || world.violations.length !== 0) return simWorldFailure('same-head receipt must land exactly once', JSON.stringify(world.ledger()));
      return { ok: true };
    } finally { world.dispose(); }
  },
}, {
  id: 'GOAL-LAND-REPAIR-58626-FLOOD-PROOF',
  title: 'Repeated cards keep one open flood case',
  async run(ctx) {
    const now = new Date('2026-11-30T14:00:00.000Z');
    const policy = loadIncidentPolicy().policy;
    assert.ok(policy, 'incident policy must be readable');
    const root = join(ctx.universeRoot, 'flood');
    const io = { stateRoot: root, policy };
    for (let i = 0; i < 12; i++) {
      const key = `op-phase-calibration:c${i}`;
      raiseCard(root, key, 'OP', 'COS', 'calibration', now, () => 1);
      raiseCard(root, key, 'OP', 'COS', 'calibration', now, () => 1);
    }
    assert.equal(readIncidents(io).filter(i => i.key === 'flood:COS' && i.state !== 'resolved').length, 0, 'first twelve do not flood');
    raiseCard(root, 'op-phase-calibration:c12', 'OP', 'COS', 'calibration', now, () => 1);
    const first = readIncidents(io).filter(i => i.key === 'flood:COS' && i.state !== 'resolved');
    assert.equal(first.length, 1, 'thirteenth card opens one COS flood');
    raiseCard(root, 'op-phase-calibration:c13', 'OP', 'COS', 'calibration', now, () => 1);
    const repeated = readIncidents(io).filter(i => i.key === 'flood:COS' && i.state !== 'resolved');
    assert.equal(repeated.length, 1, 'repeated flood stays one open case');
    assert.equal(repeated[0]!.meta.count, 2, 'repeated flood increments its one case');
    ctx.recorder.step('flood-case-remains-open');
    return { ok: true };
  },
}];
