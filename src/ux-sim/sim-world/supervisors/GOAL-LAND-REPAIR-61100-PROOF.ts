import { simWorldScenarios as original } from './OPEN-FINDINGS-CLOSED-PROMISE-KEPT-SUBAGENT-FLEET-HARVEST-PATCH-TO-PR.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61100-PROOF',
  title: 'Both harvest parity contracts and failure paths are preserved',
  async run(ctx) {
    const seen = new Set<string>();
    const recorder = { ...ctx.recorder, event(name: string, data?: Readonly<Record<string, unknown>>) {
      if (name === 'promise.main-commit-parity' && data?.mainParityOk === true) seen.add(name);
      if (name === 'promise.full-row-parity' && data?.ok === true) seen.add(name);
      if (name === 'promise.no-commit' && data?.envelope === 'done') seen.add(name);
      if (name === 'promise.pr-refused' && data?.envelopeState === 'failed' && data?.hasPatch === true) seen.add(name);
      ctx.recorder.event(name, data);
    } };
    const result = await original[0]!.run({ ...ctx, recorder });
    if (!result.ok) return result;
    const missing = ['promise.main-commit-parity', 'promise.full-row-parity', 'promise.no-commit', 'promise.pr-refused'].filter(name => !seen.has(name));
    return missing.length ? simWorldFailure('Both harvest contracts must run', `Missing: ${missing.join(', ')}`) : { ok: true };
  },
}];
