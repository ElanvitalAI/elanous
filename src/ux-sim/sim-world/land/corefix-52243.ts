import { runTransferPolicyFailures } from './child-harness-pregate-from-host.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-52243',
  title: 'Transfer failure wins over scratch policy failure',
  async run(ctx) {
    const cases = await runTransferPolicyFailures(ctx);
    const reason = ['host-timed-out', 'host-unreachable', 'host-refused'][Math.abs(Math.floor(ctx.seed)) % 3]!;
    const failures: string[] = [];
    for (const { failPolicy, result, head, pr } of cases) {
      const label = failPolicy ? 'C1' : 'E1';
      const receipt = result.redReceipt;
      const observed = { failure: receipt?.failure ?? null, status: receipt?.status ?? null, head: receipt?.head ?? null, pr: receipt?.pr ?? null, worker: result.workerInvoked, green: result.greenReceiptExists };
      const expected = { failure: reason, status: 'ERROR', head, pr, worker: false, green: false };
      if (JSON.stringify(observed) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      if (failPolicy && (result.exitCode === 0 || result.exitCode === null || !result.sshInvoked)) failures.push(`U1: expected real remote dispatch failure, observed exit=${result.exitCode}, ssh=${result.sshInvoked}`);
      if (failPolicy && JSON.stringify(observed) !== JSON.stringify(expected)) failures.push(`U1: expected shipped entry receipt ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
