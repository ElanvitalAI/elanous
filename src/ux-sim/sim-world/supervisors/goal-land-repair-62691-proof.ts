import { runWinSignCommand } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62691-PROOF',
  title: 'Signing command retains output larger than the old default buffer',
  async run(ctx) {
    const result = runWinSignCommand(process.execPath, ['-e', 'process.stdout.write("x".repeat(2097152))'], ctx.universeRoot, 10_000);
    ctx.recorder.event('signing-command-output', { status: result.status, bytes: Buffer.byteLength(result.stdout) });
    if (result.status !== 0 || result.stdout !== 'x'.repeat(2097152) || result.stderr !== '') {
      return simWorldFailure(`status=${result.status}, bytes=${Buffer.byteLength(result.stdout)}, stderr=${result.stderr.slice(0, 200)}`, 'Signing command retains the complete output');
    }
    return { ok: true };
  },
}];
