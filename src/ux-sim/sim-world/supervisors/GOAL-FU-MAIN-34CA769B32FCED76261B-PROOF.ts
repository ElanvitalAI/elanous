import { fail, head, row, wake, yellow } from './judge-binding.js';
import { declared, full, runs, side, simWorldScenarios as receiptScenes, withCriterion } from './judge-sim-receipt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-34CA769B32FCED76261B-PROOF',
  title: 'JB-SIM-GREEN passes with simSourceAt and fails with no-source-reader when the port is removed',
  async run(ctx) {
    const jbSimGreen = receiptScenes.find(s => s.id === 'JB-SIM-GREEN');
    if (!jbSimGreen) return fail('missing-scene', 'JB-SIM-GREEN is not registered');

    // U1/C1: repaired JB-SIM-GREEN passes across 5 seeds
    const repaired = await jbSimGreen.run(ctx);
    if (!repaired.ok) return repaired;

    // E1: removing the simSourceAt port brings back the main failure
    const { stem, pr } = row(ctx.seed);
    const [a, b] = [`${stem}-SIMA`, `${stem}-SIMB`];
    const withoutFix = await wake(ctx, `unfixed-${ctx.engine}-s${ctx.seed}`, ctx.engine, [
      withCriterion(yellow(a, `#${pr}`), 'JB-CRIT-EMPTY 장면이 5 seeds · 두 엔진에서 초록'),
      withCriterion(yellow(b, `#${pr + 1}`), 'PR 본문 장면 표의 장면이 초록 · focused 0 fail'),
    ], [declared(pr, a), declared(pr + 1, b, '\n\n| 장면 | 기대 |\n|---|---|\n| JB-DECLARED | 선언 PR 만 초록 |')], [], undefined,
      side([...runs(pr, head(pr), full('JB-CRIT-EMPTY')), ...runs(pr + 1, head(pr + 1), full('JB-DECLARED'))]));
    if (withoutFix.signed.length !== 0) {
      return fail('e1-still-signed', `expected [] without simSourceAt, got ${JSON.stringify(withoutFix.signed)}`);
    }
    if (!withoutFix.why[a]?.includes('has no source reader')) {
      return fail('e1-wrong-why', `expected has no source reader for ${a}, got ${withoutFix.why[a] ?? 'none'}`);
    }
    ctx.recorder.event('goal-fu-main-34ca769b32fced76261b:proof', { seed: ctx.seed, engine: ctx.engine, repaired: repaired.ok, unfixedSigned: withoutFix.signed.length });
    return { ok: true };
  },
}];
