import { expect, test } from 'bun:test';
import { withPolicies } from '../loop-agent/policy-context.js';
import { loadCard } from '../loop-agent/card.js';
import { milestones, type ReleaseView } from '../loop-agent/bodies/release-rocket.js';
import { runShadowPromotion } from '../ux-sim/sim-world/release/shadow-promotion.js';

test('a completed shadow run reopens on its first live tick and waits for real dependencies', async () => {
  const result = await runShadowPromotion();
  expect(result.before.done).toBe(true);
  expect(result.before.steps.cut.status).toBe('would-run');
  expect(result.before.steps.notes.status).toBe('would-run');
  expect(result.shadowStarts).toEqual([]);
  expect(result.liveStarts).toContain('notes');
  expect(result.liveStarts).toContain('cut');
  expect(result.liveStarts).not.toContain('publish');
  expect(result.after.steps.go.status).toBe('pending');
  expect(result.after.steps.cut.wouldRunAt).toBe(result.before.steps.cut.wouldRunAt);
  expect(result.live.done).toBe(false);
  expect(result.nextStarts).not.toContain('cut');
  expect(result.nextStarts).toContain('cli-fresh');
});

test('release-rocket only counts a would-run cut as started in shadow', async () => {
  await withPolicies(loadCard('release-rocket').policies, async () => {
    const run = { exists: true, done: false, hardStop: null, steps: { cut: 'would-run' } } as const;
    const clock = { rehearsalAt: '2026-12-06T00:00:00Z', cutAt: '2026-12-06T01:00:00Z', publishAt: '2026-12-06T05:00:00Z' };
    const view: ReleaseView = { version: '0.4.6', published: false, clock, clockSource: 'run', run, rehearsal: null, yellow: [] };
    const cut = (mode: 'live' | 'shadow') => milestones({ ...view, run: { ...run, mode } }, new Date('2026-12-06T02:00:00Z')).find(m => m.id === 'cut')?.state;
    expect(cut('live')).toBe('late');
    expect(cut('shadow')).toBe('started');
  });
});
