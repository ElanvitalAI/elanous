import { expect, test } from 'bun:test';
import { lintCrownExecutionConflict } from '../kit/restriction-policy/restrictions.js';

const now = new Date('2026-11-25T08:00:00Z');
const oneMinLater = new Date(now.getTime() + 60_000).toISOString();
const rule = { id: 'R-1', issuer: 'OP', reason: 'test', scope: 'cell:C-1', expires: oneMinLater };

test('only is an allowed scope, not evidence of a commanded execution', () => {
  const result = lintCrownExecutionConflict([rule], { source: 'directive:1', action: 'assign' }, now);
  expect(result.verdict).toBe('unknown');
  expect(result.evidence.join(' ')).toContain('missing explicit execution target');
});

test('actual sourced execution conflicts only with active matching restriction', () => {
  const command = { source: 'directive:1', action: 'assign', cell: 'C-1' };
  const active = lintCrownExecutionConflict([rule], command, now);
  expect(active.verdict).toBe('conflict');
  expect(active.evidence.join(' ')).toContain('restriction:R-1');
  expect(lintCrownExecutionConflict([rule], command, new Date(rule.expires)).verdict).toBe('clear');
  expect(lintCrownExecutionConflict([rule], { ...command, cell: 'C-2' }, now).verdict).toBe('clear');
});

test('unknown includes missing target kind and policy evidence', () => {
  const result = lintCrownExecutionConflict([{ ...rule, scope: 'hand:HAND-1' }], { source: 'directive:2', action: 'assign', cell: 'C-1' }, now);
  expect(result.verdict).toBe('unknown');
  expect(result.evidence.join(' ')).toContain('restriction:R-1 scope:hand:HAND-1 target missing');
});
