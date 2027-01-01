import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compareQuestion, parseCompareQuestion } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65356-PROOF',
  title: 'Reading retry and debate statement collection survive together',
  async run() {
    const question = parseCompareQuestion(readFileSync('docs/evidence/six-ways/asked-medicine-table/question.yaml', 'utf8'));
    const events: string[] = [];
    const medicine = await compareQuestion(question, {
      now: () => 0, random: () => 0,
      reserve: async () => ({
        release() { events.push('release'); },
        async launch({ task }) {
          if (task.taskId === 'compare-alone') return { ok: true, output: 'single answer' };
          if (task.taskId === 'reading-check') {
            const prompt = JSON.parse(task.prompt.slice(0, task.prompt.lastIndexOf('}') + 1));
            events.push(`read:${prompt.draft}`);
            return { ok: true, output: JSON.stringify({ checks: [{ check: '각 약 봉투 줄과 표의 모든 내용을 비교', status: prompt.draft === '가람정: 오전 8시' ? 'failed' : 'passed', quote: prompt.draft }] }) };
          }
          const prompt = JSON.parse(task.prompt);
          if (prompt.role) { events.push('verify'); return { ok: true, output: '{"pass":true}' }; }
          events.push(`make:${prompt.previousResult}`);
          return { ok: true, output: prompt.previousResult ? '가람정: 오전 7시' : '가람정: 오전 8시' };
        },
        async judge() { return ''; },
      }),
    });
    assert.equal(medicine.way?.status, 'done');
    assert.equal(medicine.verdict, null);
    assert.deepEqual(events, ['make:', 'read:가람정: 오전 8시', 'make:가람정: 오전 8시', 'read:가람정: 오전 7시', 'verify', 'release']);
    // source: 내부 문서 `UNION-SPEC` — two members speak before the chair decides.
    question.way.spec.topology = { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 6, decide: 'evidence' };
    let turns = 0;
    const debate = await compareQuestion(question, {
      now: () => 0, random: () => 0,
      reserve: async () => ({
        release() {},
        async launch({ task }) {
          if (task.taskId === 'compare-alone') return { ok: true, output: 'single answer' };
          turns++;
          const output = turns === 3
            ? { answer: 'final position', newFacts: [], decision: { choice: 'final position', evidence: 'evidence', openDoubt: 'doubt' } }
            : { answer: 'discussion', newFacts: [turns === 1 ? 'first fact' : 'second fact'] };
          return { ok: true, output: `\`\`\`json\n${JSON.stringify(output)}\n\`\`\`` };
        },
        async judge() { return ''; },
      }),
    });
    assert.equal(debate.way?.status, 'done');
    assert.deepEqual(debate.way?.statements, ['discussion', 'first fact', 'discussion', 'second fact', 'final position']);
    assert.equal(debate.verdict, null);
    return { ok: true };
  },
}];
