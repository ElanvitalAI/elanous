import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import type { PatternPorts } from '../../../kit/union-spec/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ONE-SENTENCE-IS-ENOUGH', title: 'A question enters each of the six ways',
  async run() {
    const question = `What about "this"?\n{shard} {goal}\n${'한'.repeat(3000)}`;
    for (const way of ['sequential', 'orchestrator-workers', 'handoff', 'generator-verifier', 'group-chat', 'blackboard']) {
      const prompts: string[] = [];
      const outside: Pick<PatternPorts, 'launch' | 'check'> = {
        async launch({ task }) {
          prompts.push(task.prompt);
          if (way === 'handoff') return { ok: true, output: JSON.stringify({ done: 'done', open: '', result: 'answer' }) };
          if (way === 'generator-verifier') return { ok: true, output: task.prompt.includes('Judge the result') ? '{"pass":true}' : 'answer' };
          if (way === 'group-chat') return { ok: true, output: JSON.stringify({ answer: 'answer', newFacts: ['evidence'], decision: { choice: 'answer', evidence: 'evidence', openDoubt: 'other evidence' } }) };
          if (way === 'blackboard') return { ok: true, output: '{"answer":"answer","shared":[]}' };
          return { ok: true, output: 'answer' };
        },
        async check() { return { status: 'passed', evidence: 'measured' }; },
      };
      const result = await dispatchWorkTogether({ way, question, why: 'person-chose', sides: ['yes', 'no'], stages: ['first', 'second'], parts: ['part'], checks: ['check'] }, { surface: 'chat' }, outside);
      if (!result.ok || !('record' in result) || result.record?.endReason !== 'done')
        return simWorldFailure(`C1 U1 expected ${way} to run to done; observed ${JSON.stringify(result)}`);
      const reached = prompts.some(prompt => {
        if (prompt.includes(question)) return true;
        // JSON embeds quotes and line breaks as escapes; the map template also escapes braces.
        const encoded = JSON.stringify(question).replaceAll('{', '\\u007b');
        return prompt.includes(JSON.stringify(question)) || prompt.includes(encoded);
      });
      if (!reached) return simWorldFailure(`E1 expected the unchanged question in a ${way} member prompt; observed ${JSON.stringify(prompts).slice(0, 1000)}`);
    }
    for (const [way, missing] of [['group-chat', 'Sides'], ['generator-verifier', 'Checks']]) {
      let starts = 0;
      const result = await dispatchWorkTogether({ way, question, why: 'person-chose' }, { surface: 'chat' }, { async launch() { starts++; return { ok: true, output: '' }; } });
      if (result.ok || starts !== 0 || !('error' in result) || typeof result.error !== 'string' || !result.error.startsWith(missing!) || !/^[^.!?]+\.$/.test(result.error))
        return simWorldFailure(`C2 U1 expected one sentence naming ${missing} and zero launches; observed ${JSON.stringify({ result, starts })}`);
    }
    return { ok: true };
  },
}];
