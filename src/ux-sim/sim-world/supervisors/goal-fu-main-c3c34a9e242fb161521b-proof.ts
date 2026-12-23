import { cliVersionLine, type BuildIdentity } from '../../../version/build-stamp.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SHA = 'c3c34a9e242fb161521b00000000000000000000';

/** A stamped line still ends with the checkout revision (0B8F974881DE940D2633-117). */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-C3C34A9E242FB161521B-PROOF',
  title: 'Stamped version output still ends with the checkout revision',
  async run(ctx) {
    const stamped: BuildIdentity = {
      version: '0.4.23',
      sha: SHA,
      source: 'checkout',
      builtAt: Date.UTC(2026, 11, 21, 4, 37, 0) / 1000,
    };
    const bare: BuildIdentity = { version: '0.4.23', sha: SHA, source: 'unknown' };
    const stampedLine = cliVersionLine(stamped);
    const bareLine = cliVersionLine(bare);
    ctx.recorder.event('version-line', { stampedLine, bareLine });
    const stampOk = /^0\.4\.23 \d{6}_\d{4} c3c34a9e242fb161521b00000000000000000000$/.test(stampedLine);
    const bareOk = bareLine === `0.4.23 ${SHA}`;
    if (!stampOk || !bareOk) {
      return simWorldFailure(`expected stamp-then-sha and bare sha, observed ${JSON.stringify({ stampedLine, bareLine })}`);
    }
    return { ok: true };
  },
}];
