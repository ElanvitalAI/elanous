// RESERVE-MEMBER-PRIORITY (0.4.18 P0 · OP 12-17 10:1x KST · #47195 r1 should①): the partition reserve had no order among its members
// and a pass starts the oldest last start first, so the 10-min spot door (guardian-spot-workers · run cap 1800 s) could take the last
// reserve slot ahead of a 1–5 min supervisor and hold it past lag_min. The order now comes from the policy (supervisor_reserve.yield_last).
// Scene (real policy file ⊕ derived members ⊕ real admitLaunch — only the holders and the clock are synthetic):
//   C1 10/11 held: the spot door waits («yield_last keeps 1 free») · a supervisor (land-graph · judge-butler) goes in
//   E1 an emptier reserve (5/11): the spot door goes in at once (the rank makes no starvation of its own)
//   C2 lag: a minute clock · 10 members held all along · spot window first in the pass (oldest last start) every 10 min · the supervisor
//      window every 2 min (1-min run). Old shape (no rank): the spot door takes the 11th slot for its 1800 s cap → the supervisor waits
//      30 min > lag_min. Shipped: the supervisor's worst wait ≤ lag_min (20).
//   C3 carve mode · 10/11 ⊕ ordinary full: the spot door still yields (no borrowing the reserve's last free slot) · E2 carve with spare
//      hq slots: it borrows one and leaves keep_free empty.
import { admitLaunch, loadRunTimeoutPolicy, type RunTimeoutPolicy, type SlotHolder } from '../../../loops/trigger-launch.js';
import type { SimWorldScenario } from '../types.js';

const SPOT = 'guardian-spot-workers';

const run: SimWorldScenario['run'] = async (ctx) => {
  const shipped = loadRunTimeoutPolicy();
  const r = shipped.reserve!;
  const last = new Set(r.yieldLast?.graphs ?? []);
  const sups = r.graphs.filter((g) => !last.has(g));
  const supervisor = ['land-graph', 'judge-butler'].find((g) => sups.includes(g)) ?? sups[0]!;
  const others = sups.filter((g) => g !== supervisor);
  const keep = Math.min(r.slots, shipped.hqMax - 1);
  const held = (n: number): SlotHolder[] => others.slice(0, n).map((graphId) => ({ graphId, live: true }));
  const old: RunTimeoutPolicy = { ...shipped, reserve: { ...r, yieldLast: undefined } };

  const c1 = { spot: admitLaunch(shipped, SPOT, held(keep - 1)), supervisor: admitLaunch(shipped, supervisor, held(keep - 1)) };
  const e1 = admitLaunch(shipped, SPOT, held(5));
  // C3 (r1 must): carve mode · reserve 10/11 · the ordinary share full (hq_max − keep) — total < hq_max must not let the spot door take the
  // reserve's last free slot; the supervisor still goes in. E2: carve with 2 free hq slots beyond the kept one → the spot door borrows.
  const carve: RunTimeoutPolicy = { ...shipped, reserve: { ...r, mode: 'carve' } };
  const ordinaryFull = Array.from({ length: shipped.hqMax - keep }, (_, i) => ({ graphId: `sim-ordinary-${i}`, live: true }));
  const c3 = { spot: admitLaunch(carve, SPOT, [...held(keep - 1), ...ordinaryFull]), supervisor: admitLaunch(carve, supervisor, [...held(keep - 1), ...ordinaryFull]) };
  const e2 = admitLaunch(carve, SPOT, [...held(keep - 1), ...ordinaryFull.slice(2)]);
  const capMin = Math.round((shipped.perGraph[SPOT] ?? shipped.defaultSec) / 60);
  const lag = (p: RunTimeoutPolicy): number => {
    const base = held(keep - 1);
    let spotUntil = -1; let supUntil = -1; let waitingSince: number | null = null; let worst = 0;
    for (let t = 0; t < 120; t++) {
      const holders = [...base, ...(t < spotUntil ? [{ graphId: SPOT, live: true }] : []), ...(t < supUntil ? [{ graphId: supervisor, live: true }] : [])];
      // the pass order: the spot door's last start is the oldest → it is offered first
      if (t % 10 === 0 && t >= spotUntil && admitLaunch(p, SPOT, holders).ok) { spotUntil = t + capMin; holders.push({ graphId: SPOT, live: true }); }
      if (t % 2 === 0 && waitingSince === null && t >= supUntil) waitingSince = t;
      if (waitingSince !== null && admitLaunch(p, supervisor, holders).ok) { worst = Math.max(worst, t - waitingSince); waitingSince = null; supUntil = t + 1; }
      else if (waitingSince !== null) worst = Math.max(worst, t - waitingSince);
    }
    return worst;
  };
  const c2 = { oldLagMin: lag(old), shippedLagMin: lag(shipped), lagMin: r.lagMin, spotCapMin: capMin };
  ctx.recorder.event('C1:ten-of-eleven', c1);
  ctx.recorder.event('E1:emptier-reserve', e1);
  ctx.recorder.event('C2:supervisor-lag', c2);
  ctx.recorder.event('C3:carve-ten-of-eleven-ordinary-full', c3);
  ctx.recorder.event('E2:carve-borrow-keeps-free', e2);
  const ok = last.has(SPOT) && !c1.spot.ok && /yield_last/u.test(c1.spot.ok ? '' : c1.spot.why) && c1.supervisor.ok && e1.ok
    && c2.oldLagMin > c2.lagMin && c2.shippedLagMin <= c2.lagMin
    && !c3.spot.ok && /yield_last/u.test(c3.spot.ok ? '' : c3.spot.why) && c3.supervisor.ok && e2.ok;
  return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ last: [...last], supervisor, c1, e1, c2, c3, e2 }) };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'RESERVE-MEMBER-PRIORITY', title: 'A last-ranked reserve member never takes the last slot ahead of a waiting supervisor', run }];
export { run };
