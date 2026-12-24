import { expect, test } from 'bun:test';
import { readerText, readVerdict } from './reader.js';

const secret = 'sk-proj-' + 'a'.repeat(32);
const open = [{ id: 'D1', by: 'not measured' }];

test('reader question and verdict reasons redact secrets', () => {
  const question = readerText('read', 'piece', { do: `work ${secret}`, done: [{ id: 'D1', text: 'works' }] }, open, 'base', 'head', `+${secret}`);
  expect(question).not.toContain(secret);
  const result = readVerdict({ state: 'done', summary: '', reply: `GRID_READ piece\nD1 no exposed ${secret}\nGRID_END`, answeredBy: [{ provider: 'other', model: 'model' }] }, 'piece', open, ['author'], x => x.provider);
  expect(result.verdict).toBe('objected');
  expect(result.why).not.toContain(secret);
  expect(result.why).toContain('sk-proj-***');
});

test('part lists allow the same company but never a GLM model', () => {
  const end = { state: 'done', summary: '', reply: 'GRID_READ piece\nD1 yes the rows are complete\nGRID_END', answeredBy: [{ provider: 'codex', model: 'fixture' }] };
  expect(readVerdict(end, 'piece', open, ['codex'], x => x.provider).verdict).toBe('unread');
  expect(readVerdict(end, 'piece', open, ['codex'], x => x.provider, true).verdict).toBe('agreed');
  expect(readVerdict({ ...end, answeredBy: [{ provider: 'codex', model: 'glm-fixture' }] }, 'piece', open, ['codex'], x => x.provider, true).verdict).toBe('unread');
  expect(readVerdict({ ...end, reply: '[]' }, 'piece', open, ['codex'], x => x.provider, true).verdict).toBe('agreed');
  expect(readVerdict({ ...end, reply: '[{"row":"C1","fault":"missing","what":"close"}]' }, 'piece', open, ['codex'], x => x.provider, true).verdict).toBe('objected');
  expect(readVerdict({ ...end, reply: '[{"row":"C1"}]' }, 'piece', open, ['codex'], x => x.provider, true).verdict).toBe('unread');
  expect(readVerdict({ ...end, reply: '[]', answeredBy: [{ provider: 'codex', model: '' }] }, 'piece', open, ['codex'], x => x.provider, true).verdict).toBe('unread');
});
