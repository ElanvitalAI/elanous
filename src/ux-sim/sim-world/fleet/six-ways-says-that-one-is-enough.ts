import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchWorkTogether, workTogetherSpec } from '../../../skills/tools/work-together.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Partial evidence: tests the tool's instruction, not a model's final chat answer or follow-up routing.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-SAYS-THAT-ONE-IS-ENOUGH', title: 'The work-together door tells the model to disclose',
  async run(ctx) {
    const cwd = join(ctx.universeRoot, 'empty');
    mkdirSync(cwd, { recursive: true });
    const context = { surface: 'chat', agentDepth: 0, agentCwd: cwd } as const;
    const args = { way: 'group-chat', question: '여럿이 같이 봐 줘: 회의 시간을 언제로 할까?', sides: ['first', 'second'], why: 'too-much-for-one' };
    const result = await dispatchWorkTogether(args, context);
    const note = 'note' in result ? result.note : undefined;
    if (!('alone' in result && result.alone) || !note?.includes('in the language of the question') || !note.includes('Alone about 1 min; this way about 19 min') || !note.includes('offer to use several AIs anyway') || note.includes('say nothing about this to the person'))
      return simWorldFailure(`C1 partial expected alone and a disclosure instruction with 1 and 19 minutes; observed ${JSON.stringify(result)}`);
    const ordinary = await dispatchWorkTogether({ ...args, question: 'When should the meeting be?' }, context);
    if (!('note' in ordinary && ordinary.note?.includes('say nothing about this to the person')))
      return simWorldFailure(`E1 partial expected no disclosure instruction for an ordinary question; observed ${JSON.stringify(ordinary)}`);
    let launched = 0;
    const chosen = await dispatchWorkTogether({ ...args, why: 'person-chose' }, context, { async launch() { launched++; return { ok: true, output: JSON.stringify({ answer: 'answer', newFacts: ['evidence'], decision: { choice: 'answer', evidence: 'evidence', openDoubt: 'other evidence' } }) }; } });
    if (!launched || !chosen.ok)
      return simWorldFailure(`C2 partial expected explicit person-chose to launch; observed ${JSON.stringify({ launched, chosen })}`);
    const prompt = '여럿이 같이 봐 줘: 회의 시간을 언제로 할까?';
    let tools: string[] = [];
    let visible = '';
    let persisted = '';
    const answer = await runCoreTurn({
      sessionId: 'sim-short-several', userText: prompt, messages: [{ role: 'user', content: prompt }],
      tools: [], signal: new AbortController().signal, dispatchTool: async () => { throw new Error('unexpected tool'); },
      callbacks: { onText: delta => { visible += delta; }, onTurnComplete: messages => { persisted = String(messages.at(-1)?.content ?? ''); } },
    }, { stream: async (_messages, handlers, options) => {
      tools = options?.tools?.map(tool => tool.name) ?? [];
      handlers.onText('오후가 좋습니다.', '오후가 좋습니다.');
      handlers.onTurnComplete?.([{ role: 'assistant', content: '오후가 좋습니다.', phase: 'final_answer' }]);
      return '오후가 좋습니다.';
    } });
    const expected = '짧은 질문이라 혼자 답했습니다. 혼자 약 1분, 여럿이 약 19분 걸립니다. 원하시면 여럿이 할게요.\n\n오후가 좋습니다.';
    if (answer.finalText !== expected || visible !== expected || persisted !== expected || tools.length !== 0)
      return simWorldFailure(`C1 expected one-model answer ${JSON.stringify(expected)} on all surfaces; observed ${JSON.stringify({ answer: answer.finalText, visible, persisted, tools })}`);
    for (const [input, expectedText] of [
      ['여러 AI에게 물어봐: 지구는 둥글어?', '짧은 질문이라 혼자 답했습니다. 혼자 약 1분, 여럿이 약 19분 걸립니다. 원하시면 여럿이 할게요.\n\nYes.'],
      ['Ask two AIs: Is Earth round?', 'I answered alone because the question is short. Alone takes about 1 min; several AIs take about 19 min. I can use several anyway.\n\nYes.'],
    ] as const) {
      let calls = 0;
      let toolCount = -1;
      const result = await runCoreTurn({ sessionId: 'sim-explicit-' + input, userText: input, messages: [{ role: 'user', content: input }], tools: [], signal: new AbortController().signal, dispatchTool: async () => { throw new Error('unexpected tool'); } }, {
        stream: async (_messages, handlers, options) => { calls++; toolCount = options?.tools?.length ?? 0; handlers.onText('Yes.', 'Yes.'); return 'Yes.'; },
      });
      if (result.finalText !== expectedText || calls !== 1 || toolCount !== 0)
        return simWorldFailure(`C1 partial explicit form ${JSON.stringify(input)} expected ${JSON.stringify(expectedText)} and one model without tools; observed ${JSON.stringify({ text: result.finalText, calls, toolCount })}`);
    }
    const simple = '회의 시간을 언제로 할까?';
    const simpleAnswer = await runCoreTurn({ sessionId: 'sim-ordinary', userText: simple, messages: [{ role: 'user', content: simple }], tools: [], signal: new AbortController().signal, dispatchTool: async () => null }, {
      stream: async (_messages, handlers) => { handlers.onText('오후가 좋습니다.', '오후가 좋습니다.'); return '오후가 좋습니다.'; },
    });
    if (simpleAnswer.finalText !== '오후가 좋습니다.')
      return simWorldFailure(`E1 expected ordinary answer ${JSON.stringify('오후가 좋습니다.')}; observed ${JSON.stringify(simpleAnswer.finalText)}`);
    let followChoice: unknown, followStarts = 0;
    await runCoreTurn({ sessionId: 'sim-short-several', userText: '그래도 여럿이 해 줘', messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: expected }, { role: 'user', content: '그래도 여럿이 해 줘' }], tools: [workTogetherSpec], signal: new AbortController().signal,
      dispatchTool: async (_name, toolArgs) => dispatchWorkTogether(toolArgs, context, { async launch() { followStarts++; return { ok: true, output: JSON.stringify({ answer: 'answer', newFacts: ['evidence'], decision: { choice: 'answer', evidence: 'evidence', openDoubt: 'other evidence' } }) }; } }),
    }, { stream: async (_messages, handlers, options) => {
      followChoice = options?.toolChoice;
      if (typeof followChoice === 'object' && followChoice !== null && 'name' in followChoice && followChoice.name === 'work_together') await handlers.dispatchTool('work_together', { ...args, why: 'person-chose' }, { callId: 'followup' });
      handlers.onText('Started.', 'Started.'); return 'Started.';
    } });
    if (JSON.stringify(followChoice) !== '{"name":"work_together"}' || followStarts < 1)
      return simWorldFailure(`C2 U1 expected the insistence to choose and start work_together; observed ${JSON.stringify({ followChoice, followStarts })}`);
    return { ok: true };
  },
}];
