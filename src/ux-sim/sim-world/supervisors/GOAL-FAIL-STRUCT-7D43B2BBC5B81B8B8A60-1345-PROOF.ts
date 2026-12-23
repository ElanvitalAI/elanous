// GOAL-FAIL-STRUCT-7D43B2BBC5B81B8B8A60-1345-PROOF — thin entry running GOAL-ONE-50779-PROOF and asserting C1, E1, and U1.
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as goalOneScenarios } from './goal-one-50779-proof.js';

interface TransportFrozenPayload {
  checks?: Record<string, boolean>;
  healMail?: number;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-7D43B2BBC5B81B8B8A60-1345-PROOF',
  title: 'Frozen downSince never re-counts Host transport failure (C1/E1/U1)',
  async run(ctx) {
    let frozen: TransportFrozenPayload | undefined;
    const recorder: typeof ctx.recorder = {
      ...ctx.recorder,
      event(name, data) {
        if (name === 'transport-frozen' && data && typeof data === 'object') {
          frozen = data as TransportFrozenPayload;
        }
        ctx.recorder.event(name, data);
      },
    };
    const res = await goalOneScenarios[0]!.run({ ...ctx, recorder });
    if (!res.ok) return res;

    const checks = frozen?.checks;
    const c1Ok = Boolean(
      checks?.oneRow && checks.countOne && checks.unknownPinned &&
      checks.line && checks.ref && checks.fence && checks.routedOnce &&
      checks.mailedOnce && frozen?.healMail === 1,
    );
    const e1Ok = Boolean(checks?.e1Red && checks.uncheckedTimes);
    const u1Ok = Boolean(checks?.start && checks.end && checks.elapsed);
    if (!c1Ok || !e1Ok || !u1Ok) {
      return simWorldFailure(
        'goal-fail-struct-7d43b2bbc5b81b8b8a60-1345-proof',
        `Row assertion failed: c1=${c1Ok} e1=${e1Ok} u1=${u1Ok} checks=${JSON.stringify(checks)}`,
      );
    }
    return { ok: true };
  },
}];
