import { expect, test } from 'bun:test';
import { readerText, readVerdict } from './reader.js';
import { readOpsRegistry } from '../ops-values/registry.js';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

test('Codex reader defaults and its operating value are registered at headquarters', () => {
  const policy = parse(readFileSync('graphs/policies/fleet-conductor.yaml', 'utf8'));
  expect(policy.grid.reader_makers).toBe('codex, agy, claude, grok');
  expect(policy.grid.reader_limits.codex).toBe(85);
  const rows = readOpsRegistry('graphs/policies/ops-values.yaml').keys.filter(row => row.pattern === 'fleet-conductor.yaml#grid.reader_limits.codex');
  expect(rows).toHaveLength(1);
  expect(rows[0]?.reach).toBe('headquarters');
});

const secret = 'sk-proj-' + 'a'.repeat(32);
const open = [{ id: 'D1', by: 'not measured' }];

test('reader question and verdict reasons redact secrets', () => {
  const question = readerText('read', 'piece', { do: `work ${secret}`, done: [{ id: 'D1', text: 'works' }] }, open, 'base', 'head', `+${secret}`);
  expect(question).not.toContain(secret);
  const result = readVerdict({ state: 'done', summary: '', sessionId: 'reader', reply: `GRID_READ piece\nD1 no exposed ${secret}\nGRID_END`, answeredBy: [{ provider: 'other', model: 'model' }] }, 'piece', open, ['author'], x => x.provider, false, ['maker']);
  expect(result.verdict).toBe('objected');
  expect(result.why).not.toContain(secret);
  expect(result.why).toContain('sk-proj-***');
});

test('part lists allow the same company but never a GLM model', () => {
  const end = { state: 'done', summary: '', sessionId: 'reader', reply: 'GRID_READ piece\nD1 yes the rows are complete\nGRID_END', answeredBy: [{ provider: 'codex', model: 'fixture' }] };
  expect(readVerdict(end, 'piece', open, ['codex'], x => x.provider, false, ['maker']).verdict).toBe('agreed');
  expect(readVerdict(end, 'piece', open, ['codex'], x => x.provider, true, ['maker']).verdict).toBe('agreed');
  expect(readVerdict({ ...end, answeredBy: [{ provider: 'codex', model: 'glm-fixture' }] }, 'piece', open, ['codex'], x => x.provider, true, ['maker']).verdict).toBe('unread');
  expect(readVerdict({ ...end, reply: '[]' }, 'piece', open, ['codex'], x => x.provider, true, ['maker']).verdict).toBe('agreed');
  expect(readVerdict({ ...end, reply: '[{"row":"C1","fault":"missing","what":"close"}]' }, 'piece', open, ['codex'], x => x.provider, true, ['maker']).verdict).toBe('objected');
  expect(readVerdict({ ...end, reply: '[{"row":"C1"}]' }, 'piece', open, ['codex'], x => x.provider, true, ['maker']).verdict).toBe('unread');
  expect(readVerdict({ ...end, reply: '[]', answeredBy: [{ provider: 'codex', model: '' }] }, 'piece', open, ['codex'], x => x.provider, true, ['maker']).verdict).toBe('unread');
});
