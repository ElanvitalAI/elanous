import { expect, test } from 'bun:test';
import { goalFactReader } from './goal-facts.js';

test('recovery retry replaces the embedded failure snapshot with current inbox evidence', () => {
  const reader = goalFactReader({ failureFacts: () => new Map([
    ['INC-1', { status: 'fixing', line: 'Body capsule: refused', ref: 'batch:sim', evidence: 'slots exhausted' }],
  ]) }, 500);
  const goal = 'Task: RECOVERY inbox. Failure data only: \\u007b"id":"INC-1","evidence":"pending"}\nCell title: RECOVERY\n';
  const text = reader.text({ id: 'FU-RECOVERY-INC-1', version: '0.4.24' }, goal);
  expect(text).toContain('slots exhausted');
  expect(text).not.toContain('pending');
  expect(text).toContain('Cell title: RECOVERY');
});
