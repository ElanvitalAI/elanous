// GUARDIAN-DEMAND-AWARE ⊕ GUARDIAN-SLOT-STALE-GH-BUDGET — the guardian's slot caps follow the demand ledgers and re-read their bounds
// every tick (no mail anywhere). Real fold (stageSlotsTick · stageDemandOf · laneCapNow) on the shipped stage-slots.yaml ⊕ gh-governor.yaml.
//   S  12-18 13:54 KST: land cap 1 «[gh-budget] 12%» (lane 1056/1200 · global 2216/4000) · test cap 6 «[floor]» with 22 pregates waiting,
//      host room 22 and the gate desk writing «cap-bound · raise the stage-slots cap, not hosts» for an hour.
//   ① desk cap-bound (need 7) → test 6 → ceiling in ONE tick · a stale desk row (20 min) → no demand
//   ② land lane 1056/1200 · global 2216/4000 → share of the wall in force → the land cap steps up (not gh-budget)
//   ③ global full → gh-budget hold (blockedSince kept) · next tick drained → steps up · the age clears
// 세 얼굴: 관측 = stage-slots.json (blockedSince · blockedMin · «근거 나이») / 판단 근거 = the desk row ⊕ TC table ⊕ the measured global ledger /
//   수복과 인계 = the cap moves itself; a bound that never lifts shows as its age (GUARDIAN KPI). No shadow mode.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { ghGovernorPolicyPath, laneCapNow, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { stageDemandOf, stageSlotsTick, type LaneHost } from '../../../kit/stage-slots/index.js';
import { liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000;
const T0 = Date.parse('2026-12-18T04:54:00.000Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GUARDIAN-DEMAND-AWARE',
    title: 'GUARDIAN-DEMAND-AWARE — slot caps follow the demand ledgers · bounds re-read every tick (gh wall in force · basis age)',
    async run(ctx) {
      const P = liveStageSlotsPolicy();
      const G = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
      const hosts: LaneHost[] = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map(host => ({ host, ok: true, why: 'ok', capacity: null, active: 0, ncpu: 16, load1: 1 }));
      const rows = (stage: string, at: number, waiting: number, cap: number) => [10, 5, 0].map(m => ({ at: new Date(at - m * MIN).toISOString(), stage, waiting, cap, done: 1, refused: {} }));
      const prev = (stage: string, cap: number) => ({ at: new Date(T0 - 5 * MIN).toISOString(), line: '', stages: { [stage]: { cap, prev: cap, changedAt: new Date(T0 - 60 * MIN).toISOString(), lastGoodCap: cap, blocked: null } } });
      const share = (lane: number, global: number) => Math.max(0, 1 - lane / laneCapNow(G, G.lanes.find(l => l.name === 'land-graph')!, { global }).cap);
      const desk = (at: number) => ({ at: new Date(at).toISOString(), lanes: [{ lane: 'pregate', queued: 23, room: 2, needSlots: 7, over: true, capBound: true }] });

      const demand = stageDemandOf({ now: T0, policy: P, deskScale: desk(T0 - MIN), stageTable: null });
      const t = stageSlotsTick({ now: T0, policy: P, signalRows: rows('test', T0, 22, 6), prev: prev('test', 6), hosts, testHosts: hosts, ghShareLeft: null, demand });
      const stale = stageDemandOf({ now: T0, policy: P, deskScale: desk(T0 - 20 * MIN), stageTable: null }).test ?? null;
      const l = stageSlotsTick({ now: T0, policy: P, signalRows: rows('land', T0, 6, 1), prev: prev('land', 1), hosts, ghShareLeft: share(1056, 2216) });
      const full = stageSlotsTick({ now: T0, policy: P, signalRows: rows('land', T0, 6, 1), prev: prev('land', 1), hosts, ghShareLeft: share(1150, 3900) });
      const t1 = T0 + 20 * MIN;
      const held = stageSlotsTick({ now: t1, policy: P, signalRows: rows('land', t1, 6, 1), prev: full.snapshot, hosts, ghShareLeft: share(1150, 3900) });
      const t2 = t1 + 5 * MIN;
      const back = stageSlotsTick({ now: t2, policy: P, signalRows: rows('land', t2, 6, 1), prev: held.snapshot, hosts, ghShareLeft: share(900, 2000) });
      const landSt = (s: typeof back.snapshot) => s.stages.land as { cap: number; blocked: string | null; blockedMin?: number | null };
      const observed = {
        desk: { from: t.testPlan!.prev, to: t.testPlan!.cap, byDemand: t.testPlan!.why.includes('수요 GATE-DESK cap-bound') },
        staleDemand: stale,
        landShareRaised: l.plan!.cap > 1 && !l.plan!.blocked,
        full: [full.plan!.cap, full.plan!.blocked],
        heldAge: [landSt(held.snapshot).blocked, landSt(held.snapshot).blockedMin],
        back: [landSt(back.snapshot).cap > 1, landSt(back.snapshot).blocked, landSt(back.snapshot).blockedMin],
      };
      const expected = {
        desk: { from: 6, to: P.stages.test!.ceiling, byDemand: true },
        staleDemand: null,
        landShareRaised: true,
        full: [1, 'gh-budget'],
        heldAge: ['gh-budget', 20],
        back: [true, null, null],
      };
      ctx.recorder.event('guardian.demand-aware', observed);
      if (!isDeepStrictEqual(observed, expected)) return simWorldFailure(`expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}`, 'guardian slot caps vs demand ledgers');
      return { ok: true };
    },
  },
];
