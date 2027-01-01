import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';
import { simWorldScenarios as recoveryScenarios } from './goal-elan-gap-judge-butler-01a155674f8a7caa-proof.js';

const RECOVERY_ID = 'GOAL-ELAN-GAP-JUDGE-BUTLER-01A155674F8A7CAA-PROOF';
async function runRecoveryRegression(ctx: Parameters<SimWorldScenario['run']>[0]): Promise<SimWorldScenarioOutcome> {
    const events: Array<{ readonly kind: string; readonly data?: Readonly<Record<string, unknown>> }> = [];
    const recorder = {
      ...ctx.recorder,
      event(kind: string, data?: Readonly<Record<string, unknown>>) {
        events.push({ kind, data });
        ctx.recorder.event(kind, data);
      },
    };
    const recovery = recoveryScenarios.find(scene => scene.id === RECOVERY_ID);
    if (!recovery) return simWorldFailure(`missing recovery scene ${RECOVERY_ID}`);
    const result = await recovery.run({ ...ctx, seed: 2, recorder });
    if (!result.ok) return result;
    try {
      deepStrictEqual(events.filter(event => event.kind === 'review-recovery.missing').map(event => event.data), [
        { mode: 'pinned', waiting: 9, organ: 'review-loop-recovery' },
      ]);
      deepStrictEqual(events.filter(event => event.kind === 'review-recovery.refired').map(event => event.data), [
        { mode: 'incident', before: 9, after: 8, started: [51200] },
        { mode: 'synthetic', before: 11, after: 10, started: [51200] },
      ]);
      deepStrictEqual(events.filter(event => event.kind === 'review-recovery.unrelated-pr').map(event => event.data), [
        { mode: 'incident', pr: 99999, intact: true },
        { mode: 'synthetic', pr: 99999, intact: true },
      ]);
      strictEqual(result.ok, true);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'LAND-REPAIR-63527-REGRESSION', title: 'Recovery regression exercises the product path', run: runRecoveryRegression },
  { id: 'LAND-REPAIR-63527-C2', title: 'Recovery regression exercises the product path', run: runRecoveryRegression },
];
