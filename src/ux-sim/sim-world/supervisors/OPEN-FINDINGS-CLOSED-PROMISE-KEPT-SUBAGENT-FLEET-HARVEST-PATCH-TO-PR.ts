import {
  runPromiseKeptHarvestParity,
  verifyHarvestOutcomeRowParity,
} from '../enterprise/promise-kept-subagent-fleet-harvest-patch-to-pr.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-PROMISE-KEPT-SUBAGENT-FLEET-HARVEST-PATCH-TO-PR',
  title: 'Complete harvest outcome parity is checked on the original road',
  async run(ctx) {
    let verified = false;
    const recorder = { ...ctx.recorder, event(name: string, data?: Readonly<Record<string, unknown>>) {
      if (name === 'promise.full-row-parity') verified = (data as { ok?: boolean } | undefined)?.ok === true;
      ctx.recorder.event(name, data);
    } };
    const result = await runPromiseKeptHarvestParity({ ...ctx, recorder });
    if (!result.ok) return result;
    if (!verified) {
      return simWorldFailure('C1 complete harvest row parity was not verified', 'The original scene did not verify the complete outcome rows.');
    }

    // E1: Damaged or missing contract fields in an outcome row are refused with a reason and change nothing.
    const damagedGoal = verifyHarvestOutcomeRowParity(
      { ...result.l2aPr, outcome: { ...result.l2aPr.outcome!, goal: 'wrong-goal' } },
      result.l2bPr,
      result.childPr,
    );
    const damagedReason = verifyHarvestOutcomeRowParity(
      { ...result.l2aPr, outcome: { ...result.l2aPr.outcome!, reason: 'missing pr evidence' } },
      result.l2bPr,
      result.childPr,
    );
    const damagedFailure = verifyHarvestOutcomeRowParity(
      { ...result.l2aPr, outcome: { ...result.l2aPr.outcome!, failureClass: 'unexpected-failure' } },
      result.l2bPr,
      result.childPr,
    );
    if (damagedGoal.ok || damagedReason.ok || damagedFailure.ok) {
      return simWorldFailure(
        'E1 damaged harvest outcome row was not refused',
        JSON.stringify({ damagedGoal, damagedReason, damagedFailure }),
      );
    }

    return { ok: true };
  },
}];
