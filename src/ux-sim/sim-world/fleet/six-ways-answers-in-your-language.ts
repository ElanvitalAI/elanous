import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ANSWERS-IN-YOUR-LANGUAGE', title: 'Korean questions keep every member in Korean',
  async run(ctx) {
    for (const way of ['sequential', 'orchestrator-workers', 'handoff', 'generator-verifier', 'group-chat', 'blackboard']) {
      const prompts: string[] = [];
      const question = 'Background in English.\n\n이 내용을 살펴보고 답해 주세요. "keep this"';
      const args = { way, question, why: 'person-chose', stages: ['first', 'second'], parts: ['first', 'second'], sides: ['first', 'second'], checks: ['check'], ...(way === 'blackboard' ? { facts: ['English contract material '.repeat(60)] } : {}) };
      const result = await dispatchWorkTogether(args, { surface: 'chat', agentCwd: ctx.universeRoot }, {
        async launch({ task }) {
          prompts.push(task.prompt);
          let output = '답입니다';
          if (way === 'handoff') output = prompts.length === 1 ? JSON.stringify({ done: '첫째', open: '둘째', to: 'member-2', refusal: '다른 범위' }) : JSON.stringify({ done: '완료', open: '', result: '답입니다' });
          if (way === 'generator-verifier' && task.taskId === 'reading-check') output = JSON.stringify({ checks: [{ check: 'check', status: 'passed', quote: '답입니다' }] });
          else if (way === 'generator-verifier' && prompts.length >= 3) output = '{"pass":true}';
          if (way === 'group-chat' && task.taskId.startsWith('debate-')) output = task.taskId === 'debate-1'
            ? JSON.stringify({ answer: '답입니다', newFacts: ['근거'] })
            : task.taskId === 'debate-2'
              ? JSON.stringify({ answer: '답입니다', newFacts: ['다른 근거'] })
              : JSON.stringify({ answer: '답입니다', newFacts: [], decision: { choice: '답입니다', evidence: '근거', openDoubt: '다른 가능성' } });
          if (way === 'blackboard') output = JSON.stringify({ answer: '답입니다', shared: [] });
          return { ok: true, output };
        },
      });
      const expected = 'Use plain, polite Korean for all discussion and answers, without translated English wording. Leave field names, quotes, code and names unchanged.';
      if (!result.ok || prompts.length < 2 || prompts.some(prompt => !prompt.includes(expected))) {
        return simWorldFailure(`${way}: expected success and at least two member prompts containing ${JSON.stringify(expected)}; observed ${JSON.stringify({ result, prompts })}`);
      }
      ctx.recorder.event('checked', { way, members: prompts.length });
    }
    const englishPrompts: string[] = [];
    const englishSynthesis: string[] = [];
    const englishResult = await dispatchWorkTogether({ way: 'sequential', question: 'Explain this.', why: 'person-chose', stages: ['first', 'second'], facts: ['한국어 자료입니다.'] }, { surface: 'chat', agentCwd: ctx.universeRoot }, {
      async launch({ task }) { (task.taskId === 'one-answer-synthesis' ? englishSynthesis : englishPrompts).push(task.prompt); return { ok: true, output: 'answer' }; },
    });
    const englishRule = 'Use the language of the question for discussion and answers. Leave field names, quotes, code and names unchanged.';
    if (!englishResult.ok || englishPrompts.length !== 2 || englishPrompts.some(prompt => !prompt.includes(englishRule) || prompt.includes('Use plain, polite Korean'))) {
      return simWorldFailure(`English question with Korean facts: expected two English-question rules; observed ${JSON.stringify({ englishResult, englishPrompts })}`);
    }
    if (englishSynthesis.length !== 1 || englishSynthesis.some(prompt => !prompt.includes(englishRule) || prompt.includes('Use plain, polite Korean'))) {
      return simWorldFailure(`English synthesis: expected one English-question rule; observed ${JSON.stringify(englishSynthesis)}`);
    }
    return { ok: true };
  },
}];
