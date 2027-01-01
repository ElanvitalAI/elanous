import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import { dispatchWorkTogether, workTogetherSpec } from '../../../skills/tools/work-together.js';
import { simWorldScenarios as previous } from './six-ways-says-that-one-is-enough.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-SAYS-THAT-ONE-IS-ENOUGH-REST-REMAINING',
  title: 'A short multi-AI question and accepting the offer',
  async run(ctx) {
    const existing = await previous[0]!.run(ctx);
    if (!existing.ok) return existing;
    const prompt = '여럿이 같이 봐 줘: 회의 시간을 언제로 할까?';
    const first = await runCoreTurn({ sessionId: 'followup-scene', userText: prompt, messages: [{ role: 'user', content: prompt }], tools: [workTogetherSpec], signal: new AbortController().signal, dispatchTool: async () => { throw new Error('unexpected first-turn tool'); } }, {
      stream: async (_messages, handlers, options) => {
        if ((options?.tools?.length ?? 0) !== 0) throw new Error('first answer was not alone');
        handlers.onText('오후가 좋습니다.', '오후가 좋습니다.');
        return '오후가 좋습니다.';
      },
    });
    if (first.finalText !== '짧은 질문이라 혼자 답했습니다. 혼자 약 1분, 여럿이 약 19분 걸립니다. 원하시면 여럿이 할게요.\n\n오후가 좋습니다.')
      return simWorldFailure(`C1 expected one answer with both timings; observed ${JSON.stringify(first.finalText)}`);
    const cwd = join(ctx.universeRoot, 'followup');
    mkdirSync(cwd, { recursive: true });
    let launched = 0;
    let choice: unknown;
    let result: unknown;
    await runCoreTurn({ sessionId: 'followup-scene', userText: '그래도 해 줘', messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: first.finalText }, { role: 'user', content: '그래도 해 줘' }], tools: [workTogetherSpec], signal: new AbortController().signal,
      dispatchTool: async (name, args) => {
        if (name !== 'work_together') throw new Error(`unexpected tool ${name}`);
        result = await dispatchWorkTogether(args, { surface: 'chat', agentDepth: 0, agentCwd: cwd }, { async launch() { launched++; return { ok: true, output: JSON.stringify({ answer: 'answer', newFacts: [] }) }; } });
        return result;
      },
    }, { stream: async (_messages, handlers, options) => {
      choice = options?.toolChoice;
      if (typeof options?.toolChoice === 'object' && options.toolChoice.name === 'work_together') await handlers.dispatchTool('work_together', { why: 'person-chose', way: 'group-chat', question: prompt, sides: ['first', 'second'] }, { callId: 'followup' });
      handlers.onText('Started.', 'Started.');
      return 'Started.';
    } });
    if (JSON.stringify(choice) !== '{"name":"work_together"}' || launched < 1 || typeof result !== 'object' || result === null || !('ok' in result) || result.ok !== true)
      return simWorldFailure(`C2 expected selected work_together and a real workflow launch; observed ${JSON.stringify({ choice, launched, result })}`);
    return { ok: true };
  },
}];
