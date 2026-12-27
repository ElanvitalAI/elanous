import { expect, test } from 'bun:test';
import { withoutFinalSupplement } from './final-supplement.js';
import type { LLMMessage } from '../llm.js';

const added = { answer: '만들었습니다.', supplement: '검증 명령: bun test', finalText: '만들었습니다.\n\n검증 명령: bun test' };
const said = (content: LLMMessage['content']): LLMMessage[] => [{ role: 'user', content: 'x' }, { role: 'assistant', content }];

test('the exact final text becomes the answer, as a string, one block or several', () => {
  expect(withoutFinalSupplement(said(added.finalText), added)).toEqual(said(added.answer));
  expect(withoutFinalSupplement(said([{ type: 'text', text: added.finalText }]), added)).toEqual(said([{ type: 'text', text: added.answer }]));
  expect(withoutFinalSupplement(said([{ type: 'text', text: '만들었습니다.' }, { type: 'text', text: '\n\n검증 명령: bun test' }]), added)).toEqual(said([{ type: 'text', text: added.answer }]));
});

test('answer, tool call, answer, notes: only the notes go, the order stays', () => {
  const tool = { type: 'tool_use' as const, id: 't1', name: 'Read', input: {} };
  const content: LLMMessage['content'] = [{ type: 'text', text: '만들었' }, tool, { type: 'text', text: '습니다.\n\n검증' }, { type: 'text', text: ' 명령: bun test' }];
  expect(withoutFinalSupplement(said(content), added)).toEqual(said([{ type: 'text', text: '만들었' }, tool, { type: 'text', text: '습니다.' }]));
});

test('last text alone is cleaned without moving an earlier text or tool, and repeated cleaning is safe', () => {
  const tool = { type: 'tool_use' as const, id: 'read-1', name: 'Read', input: {} };
  const input = said([{ type: 'text', text: 'Before.' }, tool, { type: 'text', text: '만들었습니다.\n\n검증 명령: bun test' }]);
  const expected = said([{ type: 'text', text: 'Before.' }, tool, { type: 'text', text: '만들었습니다.' }]);
  expect(withoutFinalSupplement(input, added)).toEqual(expected);
  expect(withoutFinalSupplement(withoutFinalSupplement(input, added), added)).toEqual(expected);
  expect(withoutFinalSupplement(said([{ type: 'text', text: 'Before.' }, tool, { type: 'text', text: 'Other.' }]), added)).toEqual(said([{ type: 'text', text: 'Before.' }, tool, { type: 'text', text: 'Other.' }]));
});

test('anything else is left alone', () => {
  for (const text of ['만들었습니다.\n검증 명령: bun test', '만들었습니다. \n\n검증 명령: bun test', '다른 답', '']) expect(withoutFinalSupplement(said(text), added)).toEqual(said(text));
  expect(withoutFinalSupplement(said(added.finalText), null)).toEqual(said(added.finalText));
  expect(withoutFinalSupplement([], added)).toEqual([]);
});
