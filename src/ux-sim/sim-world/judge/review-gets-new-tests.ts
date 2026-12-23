import { join } from 'node:path';
import { runDeltaMergeFixture } from '../supervisors/review-delta-invalid-after-merge.js';
import type { SimWorldScenario } from '../types.js';

const TEST = 'src/kit/thing/thing.test.ts', SCENE = 'src/ux-sim/sim-world/supervisors/thing-holds.ts', CODE = 'src/kit/thing/thing.ts', HUGE = 'src/kit/thing/huge.test.ts';
const SMALL = Array.from({ length: 17 }, (_, n) => `src/kit/thing/small-${n}.test.ts`);
const middle = (path: string): string => `the middle of ${path}`;
const body = (path: string, half: number): string => `${'a'.repeat(half)}${middle(path)}${'b'.repeat(half)}`;

/** The real review command with the real reviewer. Only GitHub, git and the model's words are made up: the model closes the earlier
 *  finding only in a prompt that shows the test and the scene uncut, as the reviewers of 12-23 did. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-GETS-NEW-TESTS',
  title: 'The tests and scenes a PR brings go whole into a review of its repair, in every part of it, though no finding names them',
  async run(ctx) {
    const cases = [
      ['one turn', {}, [TEST, SCENE, CODE], 'pass'],
      ['a change read in several parts', { deltaChars: 179_198 }, [TEST, SCENE, CODE], 'pass'],
      ['one test too large to show', {}, [HUGE, TEST, SCENE], 'pass'],
      ['many small tests', {}, [...SMALL, TEST, SCENE], 'pass'],
      ['the PR brings none', {}, [CODE], 'fail'],
    ] as const;
    for (const [name, more, newFiles, verdict] of cases) {
      const prompts: { tests: boolean; code: boolean; huge: boolean }[] = [];
      const seen = await runDeltaMergeFixture(join(ctx.universeRoot, `new-tests-${ctx.seed}-${ctx.engine}-${name.replaceAll(' ', '-')}`), {
        merge: false, overBudget: false, explicitBaseline: true, ...more, newFiles, first: '두 틱이 동시에 실행되어 같은 칸을 중복 실행한다 (`one.ts:1`)',
        file: path => path === HUGE ? body(path, 200_000) : SMALL.includes(path) ? body(path, 100) : [TEST, SCENE, CODE].includes(path) ? body(path, 20_000) : `body of ${path}`,
        says: prompt => {
          const tests = [TEST, SCENE, ...SMALL.filter(path => (newFiles as readonly string[]).includes(path))].every(path => prompt.includes(middle(path)));
          prompts.push({ tests, code: prompt.includes(middle(CODE)), huge: prompt.includes(middle(HUGE)) });
          return ['VERDICT: PASS', 'REQUIREMENTS:', tests ? '- DELTA-FINDING 1: FIXED | src/kit/thing/thing.test.ts:9 runs the two ticks together'
            : '- DELTA-FINDING 1: OPEN | the test that runs both ticks is not in the part given', ...[2, 3, 4, 5].map(n => `- DELTA-FINDING ${n}: FIXED | seen`)].join('\n');
        },
      });
      const wants = verdict === 'pass';
      const got = { verdict: seen.result?.verdict, tests: prompts.every(p => p.tests === wants), code: prompts.some(p => p.code), huge: prompts.some(p => p.huge), parts: prompts.length > 1 };
      ctx.recorder.event('review.new-tests', { name, ...got, turns: prompts.length });
      const want = { verdict, tests: true, code: false, huge: false, parts: 'deltaChars' in more };
      if (JSON.stringify(got) !== JSON.stringify(want)) return { ok: false, reason: name, diff: JSON.stringify({ name, got, want, turns: prompts.length, failed: seen.failed }) };
    }
    return { ok: true };
  },
}];
