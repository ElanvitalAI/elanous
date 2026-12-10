// RAIL-PARK-RESUME-1 — registered-service park/resume through the real reconciler.
// A failure receipt keeps the work. An input outside the parked position is left as main leaves it.

import { isDeepStrictEqual } from 'node:util';
import {
  reconcileRailParkReceipt,
  type RailParkReceipt,
  type RailParkWork,
} from '../../../kit/stage-ledger/rail-service-adapters.js';
import type { SimWorldScenario } from '../types.js';

const PARKED: RailParkWork = {
  schema: 'rail-park@1',
  service: 'mission-worker',
  workId: 'mission-12',
  startedVersion: 'build-before-install',
  epoch: 4,
  checkpointRef: 'checkpoints/mission-12/4',
  state: 'parked',
  receipt: null,
};

const FAILURE: RailParkReceipt = {
  schema: 'rail-park@1',
  service: 'mission-worker',
  workId: 'mission-12',
  startedVersion: 'build-before-install',
  epoch: 4,
  checkpointRef: 'checkpoints/mission-12/4',
  kind: 'requeue',
};

/** Same service, different work. The reconciler must not adopt it. */
const OUTSIDE: RailParkReceipt = { ...FAILURE, workId: 'mission-other' };

export function observeParkResume(): {
  kept: boolean;
  receipted: boolean;
  outsideHeld: boolean;
} {
  const failed = reconcileRailParkReceipt(PARKED, FAILURE);
  const outside = reconcileRailParkReceipt(PARKED, OUTSIDE);
  const kept = failed.effect === 'applied'
    && failed.work.workId === PARKED.workId
    && failed.work.state === 'requeued'
    && failed.work.receipt?.kind === 'requeue';
  const again = reconcileRailParkReceipt(failed.work, FAILURE);
  const receipted = again.effect === 'duplicate' && isDeepStrictEqual(again.work, failed.work);
  const outsideHeld = outside.effect === 'mismatch' && isDeepStrictEqual(outside.work, PARKED);
  return { kept, receipted, outsideHeld };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-PARK-RESUME',
  title: 'Registered-service work survives a failure receipt and an outside input stays put',
  async run(ctx) {
    const observed = observeParkResume();
    ctx.recorder.event('rail-park-resume', observed);
    if (observed.kept && observed.receipted && observed.outsideHeld) return { ok: true };
    return { ok: false, reason: 'work-lost', diff: JSON.stringify(observed) };
  },
}];
