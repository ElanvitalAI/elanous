import { runOtpTest, simWorldScenarios as repaired } from './FU-MAIN-998AD2BB43ED20AE8A3B-REST-REMAINING.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63794-PROOF',
  title: 'OTP proof has a bounded test timeout and still exercises the real scene',
  async run(ctx) {
    let args: readonly string[] = [];
    let limit: unknown;
    const outside = ((_command: string, argv: string[], options: { timeout?: number }) => {
      args = argv;
      limit = options.timeout;
      return { status: 1, stdout: '', stderr: '1 fail', signal: null };
    }) as typeof import('node:child_process').spawnSync;
    const failure = runOtpTest(outside);
    if (args.at(-2) !== '--timeout' || args.at(-1) !== '60000' || limit !== 120000 || failure.status !== 1) {
      return { ok: false, reason: 'The test or process timeout is missing, or failure was hidden', diff: `Expected --timeout 60000, process timeout 120000, status 1; observed args=${JSON.stringify(args)}, timeout=${String(limit)}, status=${String(failure.status)}` };
    }
    const result = await repaired[0]!.run(ctx);
    if (!result.ok) return result;
    ctx.recorder.event('otp-timeout.checked', { testTimeout: 60000, processTimeout: 120000, failedStatus: 1 });
    return { ok: true };
  },
}];
