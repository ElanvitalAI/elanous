import { expect, test } from 'bun:test';
import { limitRework } from './verify-stage';

test('review findings survive two repairs regardless of order or summary wording', () => {
  const rejection = { outcome: 'fail', 'must-fix': ['Title', 'Source'] };
  const first = limitRework(rejection);
  const second = limitRework({ outcome: 'fail', 'must-fix': ['Source', 'Title'], 'review-summary': 'Still missing' }, first);
  expect(first.outcome).toBe('fail');
  expect(second.outcome).toBe('fail');
  expect(limitRework(rejection, second).outcome).toBe('rework');
  expect(limitRework({ outcome: 'pass' }, second).outcome).toBe('pass');
  expect(limitRework({ outcome: 'fail', 'must-fix': ['Title'] }, second)).toMatchObject({ outcome: 'fail', repairs: 0 });
});

test('a different gate failure starts its own repair count', () => {
  const gate = { outcome: 'fail', 'gate-log': 'Missing file' };
  const twice = limitRework(gate, limitRework(gate));
  expect(limitRework(gate, twice).outcome).toBe('rework');
  expect(limitRework({ outcome: 'fail', 'gate-log': 'Empty file' }, twice)).toMatchObject({ outcome: 'fail', repairs: 0 });
});
