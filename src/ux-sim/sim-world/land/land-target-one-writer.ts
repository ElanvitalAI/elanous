// Replay the capacity controller against a fake phase ledger and devices, not a shadow implementation.
import { join } from 'node:path';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveActive, liveCaps, liveDeciderTargets, livePhasePolicy, standingTargets } from '../../../kit/op-phase/live.js';
import { loadKpiCapacityPolicy, nodeMeasure, nodeDecide, nodeAct, type KpiCapacityDeps } from '../../../res-graphs/kpi-capacity.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-TARGET-ONE-WRITER', title: 'One phase target writer across hourly capacity resumptions',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    const root = join(ctx.universeRoot, 'capacity');
    const policy = livePhasePolicy();
    let now = new Date('2026-12-18T06:28:00Z');
    const failures: string[] = [];
    const set = (by: string, land?: number, green?: number) => {
      const r = decideSet({ phase: 'ACCEL', budgets: {}, by, why: 'simulation', land, green, untilMs: now.getTime() + 120 * 60_000 }, policy, standingTargets(), liveCaps(policy), now, liveDeciderTargets(stateRoot));
      if (r.ok) appendRow(stateRoot, r.row);
      return r;
    };
    const current = () => liveActive(stateRoot, now.getTime()).active.targets.landsPerHour;
    if (!set('OP', 30).ok) failures.push('OP 30 rejected');
    const observed: number[] = [];
    let resumes = 0;
    const deps: KpiCapacityDeps = {
      root, stateRoot, now, policy: loadKpiCapacityPolicy(),
      targets: () => ({ lands: current(), greens: 10 }), measured: () => ({ lands: 5, greens: 5, from: 'fake' }),
      stageSnapshot: () => ({ stages: { test: { cap: 2, blocked: 'host-room', kpi: { waitPerSlot: 3 } } } }),
      stageOwners: () => ({ test: 'GUARDIAN' }), fast: () => null, landRows: () => [], spot: () => null, jev: null,
      openFast: () => { resumes++; const r = set('GUARDIAN'); return { ok: r.ok, detail: r.ok ? 'opened' : r.error }; },
      raise: () => 'raised', raiseCard: () => true,
    };
    for (const time of ['2026-12-18T07:10:00Z', '2026-12-18T08:15:00Z']) {
      now = new Date(time); deps.now = now;
      nodeMeasure(deps); await nodeDecide(deps);
      const act = nodeAct(deps);
      if (act.outcome !== 'ok') failures.push(`capacity act ${act.outcome}`);
      observed.push(current());
    }
    now = new Date('2026-12-18T08:32:00Z'); observed.push(current());
    const guardian = set('GUARDIAN', 50); const cos = set('COS', undefined, 20);
    if (guardian.ok || cos.ok) failures.push('automatic writer accepted explicit targets');
    observed.push(current());
    now = new Date('2026-12-18T10:05:00Z'); if (!set('OP', 50).ok) failures.push('OP 50 rejected');
    now = new Date('2026-12-18T11:15:00Z'); deps.now = now;
    nodeMeasure(deps); await nodeDecide(deps); nodeAct(deps); observed.push(current());
    ctx.recorder.event('land.target-authority', { observed, resumes, guardianAccepted: guardian.ok, cosAccepted: cos.ok });
    if (resumes !== 3) failures.push(`expected 3 capacity resumptions, got ${resumes}`);
    if (JSON.stringify(observed) !== JSON.stringify([30, 30, 30, 30, 50])) failures.push(`target oscillation: ${observed}`);
    return failures.length ? { ok: false, diff: failures.join(' · ') } : { ok: true };
  },
}];
