import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { listRuns } from '../../../kit/union-spec/run-book.js';

const id = 'SIX-WAYS-LONG-PAPERS-ARRIVE-WHOLE';
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'Long papers arrive whole', async run(ctx) {
  const old = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
  try {
    const secret = 'sk-proj-abcdefghijklmnopqrstuvwxyz123456';
    const lesson = (n: number) => `# Lesson ${n}\n${('ordinary material. ').repeat(220)}\n${n === 5 ? `The final answer is violet. ${secret}` : 'No answer here.'}\n`;
    const paper = [1, 2, 3, 4, 5].map(lesson).join('');
    let calls = 0, prompt = '';
    const outside = { launch: async ({ task }: any) => {
      calls++;
      if (calls === 1) return { ok: true, output: paper };
      prompt = task.prompt;
      return { ok: true, output: prompt.includes('The final answer is violet.') ? 'violet' : 'unknown' };
    } } as any;
    const result = await dispatchWorkTogether({ way: 'sequential', question: 'Use the fifth lesson.', stages: ['Write lessons', 'Use Lesson 5'], why: 'person-chose' }, { surface: 'chat', agentDepth: 0, agentCwd: ctx.universeRoot } as const, outside);
    const run = listRuns(effectiveInstanceRoot())[0];
    if (!result.ok || !run || calls < 2 || !prompt.includes('The final answer is violet.')) return simWorldFailure(`Expected the last stage to receive the fifth lesson and use violet; observed ${JSON.stringify({ result, calls, received: prompt.includes('The final answer is violet.'), length: paper.length })}`);
    const file = join(effectiveInstanceRoot(), 'union-runs', run.id);
    const files = (await import('node:fs')).readdirSync(file);
    const stored = readFileSync(join(file, files[0]!), 'utf8');
    if (!stored.includes('The final answer is violet.') || stored.includes(secret)) return simWorldFailure(`Expected complete redacted material in the run; observed final fact=${stored.includes('The final answer is violet.')} secret=${stored.includes(secret)}`);
    return { ok: true };
  } finally { if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old; }
} }];
