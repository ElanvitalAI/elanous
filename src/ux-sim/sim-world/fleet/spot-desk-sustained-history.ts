// SPOT-DESK-SUSTAINED-HISTORY — the 12-16 19:x KST timeline over the REAL guardian spot-workers guard (deskAsk ⊕ withDeskAsk ⊕
// guardSpot) and the shipped policy (graphs/policies/guardian-spot-workers.yaml · phase floor 0 like the local HQ). Stand-ins: the
// clock and the capacity ledger rows (gate desk asks ⊕ guardian answers). Fake lanes/hosts only. Live by default — no shadow mode.
//
// Live: 0 spot · pregate 4 + test-run 12 queued · room 0. The desk re-asks every ~10 min, the lease pool refuses each ask 1–5 min
// later («빈 후보 호스트 없음»), and the spot tick (cron 7-59/10) kept landing on the NEWEST ask still waiting for its answer →
// «local pressure not observed sustained» on every tick. The earlier refusals in the same lane are the L1 step already tried.
import { deskAsk, guardSpot, emptyFleet, loadSpotPolicy, withDeskAsk, type SpotFacts } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const ok = (): SimWorldScenarioOutcome => ({ ok: true });
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(diff).slice(0, 2000) });

type Row = Record<string, unknown>;
const ask = (lane: string, at: string, slots: number): Row => {
  const t = Date.parse(at);
  return { v: 1, id: `request-${at}-${lane}-up`, type: 'request', at, by: 'GATE-DESK', why: '대기 목표 초과', kind: 'scale-up', lane, slots,
    reason: { queued: lane === 'pregate' ? 4 : 12, oldestAgeMin: 40, estMin: 4, targetMin: 10, running: 0, room: 0, needSlots: slots }, ttlMin: 10,
    expiresAt: new Date(t + 10 * 60_000).toISOString() };
};
const refuse = (req: Row, at: string): Row => ({ v: 1, id: `response-${at}-${String(req.lane)}`, type: 'response', at, by: 'GUARDIAN',
  why: '빈 후보 호스트 없음 · 목적별 유료 호스트 1 · 카탈로그·보류 검사 통과 0 · 활성 임대 0', requestId: req.id, requestKind: 'scale-up', lane: req.lane,
  decision: 'refused', grantedSlots: 0, hosts: [], leaseIds: [], costEstKrw: 0 });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-DESK-SUSTAINED-HISTORY',
  title: 'Spot tick lands on a fresh desk re-ask awaiting its answer — the earlier refusals in the lane keep the pressure sustained',
  async run(ctx) {
    const pol0 = loadSpotPolicy();
    const pol = { ...pol0, fleet: { ...pol0.fleet, minWorkers: 0 } };
    // seed shifts the minute grid of the desk/guardian cycle; every variant has «earlier ask refused · newest ask unanswered» at the tick
    const base = Date.parse('2026-12-16T11:00:00Z') + (ctx.seed % 5) * 60_000;
    const iso = (min: number) => new Date(base + min * 60_000).toISOString();
    const a1 = ask('pregate', iso(0), 2); const a2 = ask('test-run', iso(0), 2);
    const r1 = refuse(a1, iso(1.3)); const r2 = refuse(a2, iso(1.3));
    const a3 = ask('pregate', iso(10), 2); const a4 = ask('test-run', iso(10), 2);
    const rows = [a1, a2, r1, r2, a3, a4];
    const tick = new Date(base + 14.6 * 60_000); // before the guardian answers a3/a4 (≈ +15.1)
    const desk = deskAsk(rows as never[], tick, pol);
    const facts: SpotFacts = { at: tick.toISOString(), autoscale: { at: tick.toISOString(), pressureOn: false, sustained: false, why: 'gate load/cpu 104% ≥ 85%', onDemandStartAllowed: false },
      monthSpendUsd: 0, load: {}, leases: [], demand: withDeskAsk({ extra: 0, why: 'impl cap 2 · local room 0', stageLocal: true }, desk), runRateUsd: 0.568, hoursLeft: 340, spotMonthUsd: 0 } as unknown as SpotFacts;
    const out = guardSpot(emptyFleet(), facts, pol, tick).map(c => ({ action: c.action, allowed: c.allowed, deny: c.deny ?? null }));
    // control: the very first ask in a lane, no earlier answer → still the L1-first hold
    const first = deskAsk([a3, a4] as never[], tick, pol);
    // control: refused → approved → waiting re-ask in the lane — the pool filled the last settled ask, so no spot growth
    const a5 = ask('pregate', iso(4), 2); const a6 = ask('test-run', iso(4), 2);
    const approve = (req: Row, at: string): Row => ({ ...refuse(req, at), id: `response-${at}-${String(req.lane)}-ok`, why: '임대 승인', decision: 'approved', grantedSlots: req.slots });
    const healed = deskAsk([a1, a2, r1, r2, a5, a6, approve(a5, iso(5)), approve(a6, iso(5)), a3, a4] as never[], tick, pol);
    const guard = (d: typeof desk) => guardSpot(emptyFleet(), { ...facts, demand: withDeskAsk({ extra: 0, why: 'impl cap 2 · local room 0', stageLocal: true }, d) } as SpotFacts, pol, tick)
      .map(c => ({ action: c.action, allowed: c.allowed, deny: c.deny ?? null }));
    const healedOut = guard(healed);
    ctx.recorder.event('spot-desk.sustained', { desk, out, first: first ?? null, healed: healed ?? null, healedOut });
    const good = desk?.sustained === true && desk.workers >= 1 && out.length === 1 && out[0]!.action === 'launch' && out[0]!.allowed === true
      && first !== null && first.sustained === undefined && healed !== null && healed.sustained === undefined
      && healedOut.length === 1 && healedOut[0]!.allowed === false && healedOut[0]!.deny === 'local pressure not observed sustained';
    return good ? ok() : fail('a desk re-ask awaiting its answer hid the refusals before it — the guard denied «local pressure not observed sustained»', { desk, out, first });
  },
}];
