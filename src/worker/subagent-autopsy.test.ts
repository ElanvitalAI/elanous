import { expect, test } from 'bun:test';
import { recordSubagentAutopsy, type SubagentAutopsyFacts } from './subagent-autopsy.js';
import type { MemoryRow } from '../kit/immune/types.js';

const facts: SubagentAutopsyFacts = { level: 'L0', body: 'subagent', brain: null,
  refusedTools: [], promotionReason: null, failureClass: 'agent-failed' };

test('ambiguous write success retries without duplicating either receipt or lesson', () => {
  const rows: MemoryRow[] = [];
  let calls = 0;
  const port = { read: () => [...rows], write(row: MemoryRow) {
    rows.push(row);
    if (++calls === 1 || calls === 3) throw new Error('acknowledgment lost');
  } };
  recordSubagentAutopsy('a', facts, port);
  recordSubagentAutopsy('b', facts, port);
  recordSubagentAutopsy('b', facts, port);
  recordSubagentAutopsy('c', facts, port);
  expect(rows.map(row => row.body.type)).toEqual(['subagent-autopsy', 'subagent-autopsy', 'subagent-lesson', 'subagent-autopsy']);
  expect(calls).toBe(4);
});

test('refusal order is irrelevant but different brain and failure class do not merge', () => {
  const rows: MemoryRow[] = [];
  const port = { read: () => [...rows], write: (row: MemoryRow) => { rows.push(row); } };
  recordSubagentAutopsy('a', { ...facts, refusedTools: ['a', 'b'] }, port);
  recordSubagentAutopsy('b', { ...facts, refusedTools: ['b', 'a', 'a'] }, port);
  recordSubagentAutopsy('c', { ...facts, brain: 'fixture-other' }, port);
  recordSubagentAutopsy('d', { ...facts, failureClass: 'aborted' }, port);
  expect(rows.filter(row => row.body.type === 'subagent-lesson')).toHaveLength(1);
});

test('persistent write error is surfaced after exactly one retry', () => {
  let calls = 0;
  expect(() => recordSubagentAutopsy('a', facts, { read: () => [], write() { calls++; throw new Error('disk'); } })).toThrow('disk');
  expect(calls).toBe(2);
});
