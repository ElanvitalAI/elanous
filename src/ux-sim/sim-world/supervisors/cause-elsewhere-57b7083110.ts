import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { dispatchAgent } from '../../../skills/tools/agent.js';
import type { LLMProvider } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-57B7083110',
  title: 'An unspecified Agent mode returns the completed answer',
  async run(ctx) {
    const provider: LLMProvider = {
      name: 'fake', defaultModel: 'fake', available: () => true,
      async *streamChat() { yield { type: 'text', delta: 'completed answer' }; },
      async *chat() {},
    };
    const result = await dispatchAgent({ description: 'child', prompt: 'return answer' }, {
      provider, allowDefaultBridge: false,
      resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }),
    });
    const completed = result.background !== true && result.output.includes('completed answer');
    // source: 내부 문서 `SIMKIT` §7 — bound a failed or hanging external test.
    const overflow = spawnSync(process.execPath, ['test', 'src/skills/tools/agent-overflow.test.ts'], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
    });
    const preserved = overflow.status === 0 && overflow.signal === null && !overflow.error;
    ctx.recorder.event('agent-default-result', { background: result.background, output: result.output, completed, preserved, testStatus: overflow.status });
    return completed && preserved ? { ok: true } : { ok: false, reason: 'Agent default or overflow checks failed', diff: `background=${result.background}, output=${result.output}, overflow=${overflow.status}: ${overflow.stderr}` };
  },
}];
