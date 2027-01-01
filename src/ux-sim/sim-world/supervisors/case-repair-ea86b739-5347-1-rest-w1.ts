import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { lightRepairs } from '../../../kit/fleet-conductor/light-repair.js';
import { world } from '../fleet/repair-goals-go-to-subagents.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as priorScenarios } from './case-repair-ea86b739-5347-1-rest-w3.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-EA86B739-5347-1-REST-W1', title: 'Unreadable HQ lane holds light repair',
  async run(ctx) {
    const previous = getTestStateRoot();
    setTestStateRoot(join(ctx.universeRoot, 'test-state'));
    try {
      const w = await world(join(ctx.universeRoot, 'unreadable'), { 42: { branch: 'seat/feature' } });
      const d = w.deps(), ports = d.ports, head = w.tip('seat/feature');
      ports.hqLaneText = () => null;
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
      const placed = w.placed(), again = w.placed(), row = w.row();
      const control = await world(join(ctx.universeRoot, 'control'), { 43: { branch: 'fleet/control' } });
      const controlPlaced = control.placed();
      const got = { fit: fit.size, reason: g.notLight, notes, placed: placed.length, again: again.length, wait: row.wait, seeds, ships, unchanged: w.tip('seat/feature') === head, control: controlPlaced.map(p => p.kind) };
      ctx.recorder.event('unreadable-lane-repair', got);
      if (fit.size !== 0 || g.notLight !== 'HQ lane cannot be read' || row.wait?.code !== 'repair-refused' || row.wait.why !== 'HQ lane cannot be read' || /github|login/i.test(row.wait.why) || placed.length !== 0 || again.length !== 0 || seeds !== 0 || ships !== 0 || w.tip('seat/feature') !== head || controlPlaced.length !== 1 || controlPlaced[0]?.kind !== 'subagent')
        return simWorldFailure('unreadable lane must hold repair without push or placement', JSON.stringify(got));
      ports.hqLaneText = () => { throw new Error('unreadable'); };
      const thrownPlacement = w.placed(), thrownWait = w.row().wait;
      if (thrownPlacement.length !== 0 || thrownWait?.code !== 'repair-refused' || thrownWait.why !== 'HQ lane cannot be read' || seeds !== 0 || ships !== 0)
        return simWorldFailure('failed lane read must hold repair without push or placement', JSON.stringify({ thrownPlacement, thrownWait, seeds, ships }));
      const prior = await priorScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'prior') });
      if (!prior.ok) return simWorldFailure('previous lane-PR hold must remain unchanged', JSON.stringify(prior));
      return { ok: true };
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
