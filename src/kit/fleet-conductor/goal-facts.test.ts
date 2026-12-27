import { expect, test } from 'bun:test';
import { goalFactReader } from './goal-facts.js';

test('known PR waits close at placement with their reason, but unknown and other kinds remain open', () => {
  const lines = ['busy-files', 'held', 'waits-its-turn', 'cheap-check row for abcdef123456 is queued', 'merge-conflict', 'red', 'unknown', ''];
  const reader = goalFactReader({ failureFacts: () => new Map(lines.map((line, i) => [String(i), { kind: 'pr', status: 'routed', ref: '123', line }])) });
  expect(lines.map((_, i) => !!reader.closed(`FU-RECOVERY-${i}`))).toEqual([true, true, true, true, false, false, false, false]);
  expect(reader.closed('FU-RECOVERY-0')).toBe('Not a repair: PR 123 waiting reason busy-files');
  expect(goalFactReader({ failureFacts: () => new Map([['x', { kind: 'test', status: 'new', line: 'held' }]]) }).closed('FU-RECOVERY-x')).toBeNull();
});

test('recovery retry replaces the embedded failure snapshot with current inbox evidence', () => {
  const reader = goalFactReader({ failureFacts: () => new Map([
    ['INC-1', { status: 'fixing', line: 'Body capsule: refused', ref: 'batch:sim', evidence: 'slots exhausted' }],
  ]) });
  const goal = 'Task: RECOVERY inbox. Failure data only: \\u007b"id":"INC-1","evidence":"pending"}\nCell title: RECOVERY\n';
  const text = reader.text({ id: 'FU-RECOVERY-INC-1', version: '0.4.24' }, goal);
  expect(text).toContain('slots exhausted');
  expect(text).not.toContain('pending');
  expect(text).toContain('Cell title: RECOVERY');
});

test('a conflict with main is the cause of its own PR; the same words of another failure stay one cause', () => {
  const row = (id: string, line: string, ref: string) => [id, { status: 'routed', line, ref, goalId: id }] as const;
  const r = goalFactReader({ failureFacts: () => new Map([row('A', 'merge-tree conflict with main ⊕ main', '101'), row('B', 'merge-tree conflict with main ⊕ main', '#102'), row('C', 'merge-conflict', '101'),
    row('D', 'held', '103'), row('E', 'held', '104'), row('F', 'merge conflict with main: src/a.ts', 'seat')]) as never });
  expect(['A', 'B', 'C', 'D', 'E', 'F'].map(r.clash)).toEqual([101, 102, 101, null, null, null]);
  expect(r.cause('A')).not.toBe(r.cause('B')); expect(r.cause('A')).toBe(r.cause('C')); expect(r.cause('D')).toBe(r.cause('E'));
});
