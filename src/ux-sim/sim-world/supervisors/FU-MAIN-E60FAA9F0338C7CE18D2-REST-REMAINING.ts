import { admitLaunch, type SlotHolder } from '../../../loops/trigger-launch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'FU-MAIN-E60FAA9F0338C7CE18D2-REST-REMAINING';
const supervisorIds = Array.from({ length: 12 }, (_, index) => `supervisor-${index + 1}`);
const ordinaryIds = Array.from({ length: 9 }, (_, index) => `ordinary-${index + 1}`);

const holdersFor = (ids: readonly string[]): SlotHolder[] => ids.map(graphId => ({ graphId, live: true }));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Partitioned reserve keeps the eleventh supervisor and eight ordinary slots independent',
  async run(ctx) {
    const policy = {
      hqMax: 19,
      reserve: {
        slots: 11,
        graphs: supervisorIds,
        lagMin: 20,
        shedMax: 2,
        cardTo: 'SIM',
        mode: 'partition' as const,
      },
    };
    const baseline = [...holdersFor(supervisorIds.slice(0, 11)), ...holdersFor(ordinaryIds.slice(0, 8))];
    const reserveOverflow = admitLaunch(policy, supervisorIds[11]!, holdersFor(supervisorIds.slice(0, 11)));
    const ordinaryOverflow = admitLaunch(policy, ordinaryIds[8]!, holdersFor(ordinaryIds.slice(0, 8)));
    const ordinaryWithReserveFull = admitLaunch(policy, ordinaryIds[8]!, holdersFor(supervisorIds.slice(0, 11)));
    const supervisorWithOrdinaryFull = admitLaunch(policy, supervisorIds[0]!, holdersFor(ordinaryIds.slice(0, 8)));
    const observed = {
      hqMax: policy.hqMax,
      reserveSlots: policy.reserve.slots,
      admittedSupervisorCount: baseline.filter(holder => policy.reserve.graphs.includes(holder.graphId)).length,
      admittedOrdinaryCount: baseline.filter(holder => !policy.reserve.graphs.includes(holder.graphId)).length,
      baselineCount: baseline.length,
      reserveOverflow: !reserveOverflow.ok,
      ordinaryOverflow: !ordinaryOverflow.ok,
      ordinaryWithReserveFull: ordinaryWithReserveFull.ok,
      supervisorWithOrdinaryFull: supervisorWithOrdinaryFull.ok,
      reserveOverflowWhy: reserveOverflow.ok ? null : reserveOverflow.why,
      ordinaryOverflowWhy: ordinaryOverflow.ok ? null : ordinaryOverflow.why,
    };
    ctx.recorder.event('reserve-slots-11', observed);
    const expected = {
      hqMax: 19,
      reserveSlots: 11,
      admittedSupervisorCount: 11,
      admittedOrdinaryCount: 8,
      baselineCount: 19,
      reserveOverflow: true,
      ordinaryOverflow: true,
      ordinaryWithReserveFull: true,
      supervisorWithOrdinaryFull: true,
      reserveOverflowWhy: 'run_concurrency.supervisor_reserve 11/11 full (partition · live=11, pending=0)',
      ordinaryOverflowWhy: 'run_concurrency.hq_max=19 − supervisor reserve 11 reached for ordinary runs (partition · live=8, pending=0)',
    };
    if (JSON.stringify(observed) !== JSON.stringify(expected)) {
      return simWorldFailure(`Expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}`);
    }
    return { ok: true, reason: 'Eleven supervisors and eight ordinary runs fill hq_max=19; the twelfth supervisor and ninth ordinary wait without cross-share borrowing.' };
  },
}];
