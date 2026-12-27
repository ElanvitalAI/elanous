import { simWorldScenarios as recovery } from '../supervisors/GOAL-FU-MAIN-17DC43DCE32363F2BDC7-PROOF.js';
import { simWorldScenarios as relay } from '../supervisors/GOAL-RELAY-QUOTA-REPLY-FALLBACK-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-58641-PROOF',
  title: 'Recovery proof and synthetic relay scene run through their real paths',
  async run(ctx) {
    const events: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> = [];
    const recorder = {
      ...ctx.recorder,
      event(kind: string, data?: Readonly<Record<string, unknown>>) {
        events.push({ kind, data });
        ctx.recorder.event(kind, data);
      },
    };
    const instrumented = { ...ctx, recorder };
    const checked = await recovery[0]!.run(instrumented);
    if (!checked.ok) return checked;
    const typecheck = events.find(event => event.kind === 'recovery.typecheck')?.data;
    const mutation = events.find(event => event.kind === 'recovery.mutation')?.data;
    if (typecheck?.status !== 0 || !Array.isArray(typecheck.targetErrors) || typecheck.targetErrors.length !== 0) {
      return simWorldFailure(`C1 recovery typecheck did not succeed: ${JSON.stringify(typecheck)}`);
    }
    if (mutation?.missingNodeEnv !== 2) {
      return simWorldFailure(`U1 expected two synthetic NODE_ENV failures: ${JSON.stringify(mutation)}`);
    }
    const exercised = await relay[0]!.run(instrumented);
    if (!exercised.ok) return exercised;
    const observed = events.find(event => event.kind === 'relay-quota-reply-fallback')?.data;
    if (JSON.stringify(observed?.auditCodes) !== JSON.stringify(['agy:error:quota', 'spare:ok:undefined', 'agy:error:quota']) ||
        observed?.abortClass !== 'brain-call-failed') {
      return simWorldFailure(`E1 unexpected relay outcomes: ${JSON.stringify(observed)}`);
    }
    return { ok: true };
  },
}];
