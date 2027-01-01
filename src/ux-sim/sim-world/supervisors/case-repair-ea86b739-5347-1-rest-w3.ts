import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { lightRepairs } from '../../../kit/fleet-conductor/light-repair.js';
import { world } from '../fleet/repair-goals-go-to-subagents.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-EA86B739-5347-1-REST-W3', title: 'A lane with a PR holds a light repair',
  async run(ctx) {
    const previous = getTestStateRoot();
    setTestStateRoot(join(ctx.universeRoot, 'test-state'));
    try {
      const w = await world(join(ctx.universeRoot, 'world'), { 42: { branch: 'seat/feature' } });
      const d = w.deps(), ports = d.ports, head = w.tip('seat/feature');
      ports.hqLaneText = () => '42|queued';
      ports.githubLogin = () => true;
      ports.headTimes = heads => new Map(heads.map(h => [h, Date.parse('2026-12-20T00:00:00Z')]));
      ports.branchWork = () => null;
      let seeds = 0, ships = 0;
      ports.seedRepair = () => { seeds++; return { ok: false, detail: 'unexpected seed' }; };
      ports.shipToHq = () => { ships++; return { ok: false, detail: 'unexpected ship' }; };
      const g = w.row(), notes: Record<string, unknown>[] = [];
      const target = { pr: 42, branch: 'seat/feature', head, proposal: 'fleet/proposal-42-test' };
      const gate = { target: () => target, rightOf: () => ({ right: 'proposal' as const, proposal: target.proposal }), named: () => ({ title: 'fleet: a part', labels: [] }) };
      const fit = lightRepairs(d, { goals: {}, batches: {}, pregates: {} } as any, [g], gate as any, 1, n => notes.push(n));
      const reason = g.notLight;
      const before = w.tip('seat/feature');
      const placed = w.placed();
      const again = w.placed();
      const row = w.row();
      const after = w.tip('seat/feature');
      const control = await world(join(ctx.universeRoot, 'control'), { 43: { branch: 'fleet/control' } });
      const controlPlaced = control.placed();
      const got = { fit: fit.size, reason, placed: placed.length, again: again.length, row, seeds, ships, unchanged: before === after, notes, control: controlPlaced.map(p => p.kind) };
      ctx.recorder.event('lane-pr-repair', got);
      if (fit.size !== 0 || reason !== 'PR already present on the landing lane' || row.wait?.code !== 'repair-refused' || row.wait?.why !== 'PR already present on the landing lane' || placed.length !== 0 || again.length !== 0 || seeds !== 0 || ships !== 0 || before !== after || controlPlaced.length !== 1 || controlPlaced[0]?.kind !== 'subagent')
        return simWorldFailure('lane PR must refuse without placement or push', JSON.stringify(got));
      return { ok: true };
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
