// Partial WEAVE-PLAY-AB-COVERAGE evidence: the existing SimKit A/B graph refuses unmatched coverage.
// This does not yet exercise the missing Weave Play adapter.
import { runSimKitAb } from '../../simkit/ab.js';
import type { SimKitReceipt } from '../../simkit/receipt.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY-AB-COVERAGE',
  title: 'SimKit A/B refuses different seed coverage',
  async run(ctx) {
    const side = (seed: number): SimKitReceipt => ({
      runs: [{ scene: 'synthetic', seed, ok: true, metrics: { hints: 0 } }],
      totals: { runs: 1, pass: 1, failures: 0, wallMs: 10, metrics: { timeMs: 10 } },
      digest: 'synthetic',
    } as unknown as SimKitReceipt);
    const { receipt } = await runSimKitAb({
      pack: 'synthetic', a: { ref: ctx.universeRoot }, b: { ref: ctx.universeRoot },
      seeds: [1], engine: 'both', parent: ctx.universeRoot,
      git: () => ({ status: 0, stdout: 'synthetic', stderr: '' }),
      runSide: async (which) => side(which === 'a' ? 1 : 2),
    });
    ctx.recorder.event('ab.coverage', { verdict: receipt.verdict, error: receipt.b.error, axes: receipt.axes });
    if (receipt.verdict !== 'error' || receipt.axes !== null || !receipt.b.error?.includes('coverage differs'))
      return simWorldFailure('Unmatched seeds must fail rather than produce an A/B decision');
    return { ok: true };
  },
}];
