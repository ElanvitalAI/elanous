import { join } from 'node:path';
import { runDeltaMergeFixture } from '../supervisors/review-delta-invalid-after-merge.js';
import type { SimWorldScenario } from '../types.js';

const rest = [2, 3, 4, 5].map(n => `DELTA-FINDING ${n}: FIXED | seen`);
const undecided = 'DELTA-FINDING 1: OPEN | the middle of `one.ts` is cut. OP-DECISION: read the whole file';
const MIDDLE = 'the line that answers it';
const file = (path: string): string => path === 'one.ts' ? `${'a'.repeat(50_000)}${MIDDLE}${'b'.repeat(50_000)}` : `body of ${path}`;

/** The real review command with the real reviewer, end to end. Only GitHub, git and the model's words are made up, and the model's
 *  second answer closes the finding only when the prompt it got shows the line. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-ASKS-AGAIN-WITH-WHOLE-FILES',
  title: 'A finding left open because its file was cut is asked once more with the whole file, and only a reasoned answer closes it',
  async run(ctx) {
    const closed = 'DELTA-FINDING 1: FIXED | one.ts:900 drops it';
    const cases = [
      ['answered', undecided, closed, [false, true], 'pass', 0],
      ['still undecided', undecided, undecided, [false, true], 'fail', 1],
      ['closed without a reason', undecided, 'DELTA-FINDING 1: FIXED | still undecided', [false, true], 'fail', 1],
      ['decided at once', 'DELTA-FINDING 1: OPEN | one.ts:3 still returns the old value', closed, [false], 'fail', 1],
      ['a change read in several parts', undecided, closed, [], 'fail', 1],
    ] as const;
    for (const [name, first, second, read, verdict, open] of cases) {
      const parts = name === 'a change read in several parts';
      const prompts: boolean[] = [];
      const seen = await runDeltaMergeFixture(join(ctx.universeRoot, `ask-again-${ctx.seed}-${ctx.engine}-${name.replaceAll(' ', '-')}`), {
        merge: false, overBudget: false, explicitBaseline: true, file, first: '두 틱이 동시에 실행되어 같은 칸을 중복 실행한다 (`one.ts:1`)', ...(parts ? { deltaChars: 179_198 } : {}),
        says: prompt => {
          prompts.push(prompt.includes(MIDDLE));
          return ['VERDICT: PASS', 'REQUIREMENTS:', ...[prompts.at(-1) && !parts ? second : first, ...rest].map(row => `- ${row}`)].join('\n');
        },
      });
      const got = { questions: seen.inputs.length, verdict: seen.result?.verdict, open: (seen.result?.mustFix as string[] | undefined)?.length, ...(parts ? {} : { read: prompts }) };
      ctx.recorder.event('review.asked-again', { name, ...got, turns: prompts.length });
      const want = { questions: read.length || 1, verdict, open, ...(parts ? {} : { read }) };
      if (JSON.stringify(got) !== JSON.stringify(want) || (parts && prompts.length < 2)) return { ok: false, reason: name, diff: JSON.stringify({ got, want, turns: prompts.length }) };
    }
    return { ok: true };
  },
}];
