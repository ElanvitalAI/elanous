// A deterministic design fixture for comparing SimKit design measurements across revisions.
import { contrastRatio, countClicks, countOverflows, countSmallTargets } from '../../simkit/design-metrics.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIMKIT-DESIGN-AB-BASE',
  title: 'Measure a baseline desktop design',
  async run(ctx) {
    const variant = process.env.DESIGN_AB_VARIANT ?? 'base';
    if (variant !== 'base') return { ok: false, reason: `Unknown design variant: ${variant}`, diff: `expected base, got ${variant}` };
    const metrics = {
      contrastFailures: Number(contrastRatio('#000000', '#ffffff') < 4.5),
      touchTargetFailures: countSmallTargets([{ width: 44, height: 44 }]),
      overflowCount: countOverflows({ x: 0, y: 0, width: 100, height: 100 }, [{ x: 0, y: 0, width: 100, height: 100 }]),
      clickCount: countClicks(['click']),
      calls: 1, completed: 1, hints: 0, tasks: 1, timeMs: 100,
    };
    ctx.recorder.event(SIMKIT_METRIC_EVENT, metrics);
    if (metrics.contrastFailures !== 0 || metrics.touchTargetFailures !== 0 || metrics.overflowCount !== 0 || metrics.clickCount !== 1) {
      return { ok: false, reason: 'Baseline design measurements did not match the expected fixture', diff: JSON.stringify(metrics) };
    }
    return { ok: true };
  },
}];
