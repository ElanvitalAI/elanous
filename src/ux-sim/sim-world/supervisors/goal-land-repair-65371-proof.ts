import { realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65371-PROOF',
  title: 'Git failures retain their code and diagnostics',
  async run(ctx) {
    // The empty PATH makes the external Git executable unavailable, without faking the host wrapper.
    let missing: NodeJS.ErrnoException | undefined;
    try { realChildHarnessHost.git(ctx.universeRoot, ['status'], undefined, { PATH: ctx.universeRoot }); }
    catch (error) { missing = error as NodeJS.ErrnoException; }
    let invalid: (Error & { status?: number; stderr?: string }) | undefined;
    try { realChildHarnessHost.git(ctx.universeRoot, ['--not-a-real-option']); }
    catch (error) { invalid = error as typeof invalid; }
    if (missing?.code !== 'ENOENT' || !missing.message.includes('git') || !missing.cause
      || !invalid || invalid.status === 0 || typeof invalid.status !== 'number' || !invalid.stderr?.includes('unknown option')) {
      return simWorldFailure(`Expected ENOENT with message and cause, and a nonzero status with unknown-option stderr; got missing=${String(missing?.code)} message=${String(missing?.message)} cause=${String(missing?.cause)} invalid=${String(invalid?.status)} stderr=${String(invalid?.stderr)}`, 'Git failure details lost');
    }
    return { ok: true };
  },
}];
