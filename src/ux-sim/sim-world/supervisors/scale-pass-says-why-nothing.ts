// SCALE-PASS-SAYS-WHY-NOTHING — exercise the pass and the tick that tells it.
import { join } from 'node:path';
import { handOffScale, runScalePass, scaleHandOffResult } from '../../../loop-agent/v3/scale-outside.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCALE-PASS-SAYS-WHY-NOTHING',
  title: 'A finished scale pass explains when nothing starts',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'scale-pass');
    // The external dispatcher returns no status when there is no work.
    await runScalePass(home, async () => ({ leased: 0, line: null }));
    const tick = () => scaleHandOffResult('judge', handOffScale(home, null, 1000));
    const idle = tick();
    if (!idle.text.includes('nothing to start') || idle.text.includes('null') || idle.acted)
      return simWorldFailure(`idle completion was not explained: ${idle.text}`);
    if (tick().summary.last !== null) return simWorldFailure('the same completion was told twice');
    // A separate home avoids relying on clock resolution for report identities.
    const failedHome = join(ctx.universeRoot, 'failed-pass');
    await runScalePass(failedHome, async () => { throw new Error('dispatch broke'); });
    const failed = scaleHandOffResult('judge', handOffScale(failedHome, null, 1000));
    if (!failed.text.includes('error') || !failed.text.includes('dispatch broke') || failed.text.includes('nothing to start') || failed.acted)
      return simWorldFailure(`failure was not identified as an error: ${failed.text}`);
    const workingHome = join(ctx.universeRoot, 'working-pass');
    await runScalePass(workingHome, async () => ({ leased: 2, line: null }));
    const working = scaleHandOffResult('judge', handOffScale(workingHome, null, 1000));
    if (!working.acted || !working.text.includes('scale status unknown · leased 2') || working.text.includes('nothing to start'))
      return simWorldFailure(`unknown status was misreported: ${working.text}`);
    ctx.recorder.event('scale-pass.completed', { idle: idle.text, failed: failed.text });
    return { ok: true };
  },
}];
