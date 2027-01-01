import { measureReviewWindow } from '../../../guardian/host-pools.js';
import { simWorldScenarios as guardianScenarios } from '../guardian/GUARDIAN-REVIEWS-EVERY-MACHINE.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// PR #58996 is already on main. Reuse its full fleet scene, including the
// second review and rollback, and pin the observation-window boundaries here.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-58996-PROOF',
  title: 'Two-hour fleet review acts safely and rechecks its decisions',
  async run(ctx) {
    const scene = await guardianScenarios[0]!.run(ctx);
    if (!scene.ok) return scene;
    const now = new Date('2026-12-27T03:37:00Z');
    const sample = (minutesAgo: number, load1 = 1, reachable = true) => ({
      at: new Date(+now - minutesAgo * 60_000).toISOString(), load1, ncpu: 32, memAvailGb: 48, reachable,
    });
    const cases = [
      ['complete idle', [sample(120), sample(90), sample(60), sample(30), sample(0)], true, true],
      ['one observation', [sample(0)], false, null],
      ['missing interval', [sample(120), sample(60), sample(0)], false, null],
      ['unreachable', [sample(120), sample(90), sample(60, 1, false), sample(30), sample(0)], false, null],
      ['busy interval', [sample(120), sample(90), sample(60, 24), sample(30), sample(0)], true, false],
    ] as const;
    for (const [label, samples, measured, idle] of cases) {
      const result = measureReviewWindow(samples, now, 120, 30, 0.5);
      ctx.recorder.event('review-window.check', { label, measured: result.measured, idle: result.idle });
      if (result.measured !== measured || result.idle !== idle) return simWorldFailure(`${label}: expected ${measured}/${idle}, got ${result.measured}/${result.idle}`);
    }
    return { ok: true };
  },
}];
