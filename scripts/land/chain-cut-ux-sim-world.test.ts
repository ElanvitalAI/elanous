import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';

interface CutPlan {
  cycle: readonly string[];
  edge: readonly [from: string, to: string];
}

const plan: CutPlan = {
  cycle: [
    'src/ux-sim/world.ts',
    'src/ux-sim/fake-gh.ts',
    'src/release-loop/landed-but-yellow.ts',
    'src/release-loop/checklist.ts',
    'src/release-loop/checklist-evidence-run.ts',
    'src/self-implement/gate-remote.ts',
    'src/guardian-agent/live.ts',
    'src/ops-dashboard/current-version.ts',
    'src/release-loop/working-version.ts',
    'src/loops/throughput-controller-live.ts',
    'src/judge-butler/body.ts',
    'src/kit/requirement-judge/sim-evidence.ts',
    'src/ux-sim/sim-world/kernel.ts',
    'src/ux-sim/world.ts',
  ],
  edge: ['src/ux-sim/fake-gh.ts', 'src/release-loop/landed-but-yellow.ts'],
};

test('the world baseline records the dependency cycle and a measured single-edge cut', () => {
  const reportUrl = new URL('./chain-cut-ux-sim-world.md', import.meta.url);
  expect(existsSync(reportUrl)).toBe(true);
  const report = readFileSync(reportUrl, 'utf8');
  expect(report).toMatch(/^TSC_WHY src\/ux-sim\/world\.ts closure=\d+ inLargestScc=true /m);
  expect(report).toMatch(/^TSC_WHY_EDGE src\/ux-sim\/world\.ts → src\/ux-sim\/fake-gh\.ts closure=\d+ inLargestScc=true$/m);
  expect(report).toContain(plan.cycle.join('\n→ '));
  expect(report).toContain(`Cut edge: ${plan.edge.join(' → ')}`);

  const baseline = /^TSC_GRAPH .*\blargestScc=(\d+) /m.exec(report);
  const trial = /^CUT_TRIAL largestScc=(\d+) worldScc=(\d+) fakeGhScc=(\d+)$/m.exec(report);
  expect(baseline).not.toBeNull();
  expect(trial).not.toBeNull();
  expect(Number(trial?.[1])).toBeLessThan(Number(baseline?.[1]));
  expect(trial?.[2]).toBe(trial?.[1]);
  expect(Number(trial?.[3])).toBe(1);
});
