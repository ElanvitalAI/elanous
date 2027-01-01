import { expect, test } from 'bun:test';
import { judgeBlind } from './blind-judge.js';

const signal = new AbortController().signal;
const input = { question: 'How many?', facts: 'Three fit.', points: ['capacity', 'colour'], answers: ['Three fit.', 'Four fit. It is red. Extra padding. Extra padding.'] as [string, string] };

test('two orders are reconciled per answer, not per position', async () => {
  const prompts: string[] = [];
  const judge = async (prompt: string) => {
    prompts.push(prompt);
    const { answers } = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    return JSON.stringify(answers.map((answer: string, position: number) => answer === input.answers[0]
      ? [{ status: 'found', quote: 'Three fit.' }, { status: position === 0 ? 'found' : 'not found', quote: 'Three fit.' }]
      : [{ status: 'wrong', quote: 'Four fit.' }, { status: 'found', quote: 'invented quote' }]));
  };
  const result = await judgeBlind(input, judge, signal);
  expect(result.map(r => [r.found, r.wrong])).toEqual([[1, 0], [0, 1]]);
  expect(result[0].points[1]!.status).toBe('not sure');
  expect(result[1].points[1]!.status).toBe('not found');
  expect(prompts).toHaveLength(2);
  const reverse = await judgeBlind({ ...input, answers: [input.answers[1], input.answers[0]] }, judge, signal);
  expect(reverse).toEqual([result[1], result[0]]);
});

test('malformed judgments fail closed', async () => {
  await expect(judgeBlind(input, async () => '[]', signal)).rejects.toThrow();
});

test('removes explicit production language and member labels from either answer', async () => {
  const { neutralizeAnswer } = await import('./blind-judge.js');
  expect(neutralizeAnswer('We discussed this. reader: Three fit.', ['reader'])).toBe('Three fit.');
  expect(neutralizeAnswer('readerboard is useful.', ['reader'])).toBe('readerboard is useful.');
});
