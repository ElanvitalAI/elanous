import { expect, test } from 'bun:test';
import { acpToolDenialResult } from './tool-approval.js';
import { toolFailure } from './tool-outcome.js';
import { describeToolResult } from './server.js';

test('an answer that says it did not work is read as such', () => {
  expect(toolFailure({ ok: false, code: 'not-found', output: 'x' })).toBe('failed');
  expect(toolFailure({ ok: false, code: 'consent-denied' })).toBe('denied');
  expect(toolFailure({ ok: false, code: 'consent-timeout' })).toBe('timeout');
  // A command that waited for a yes: what the approval really returns.
  expect(toolFailure(acpToolDenialResult('Bash', 'rejected'))).toBe('denied');
  expect(toolFailure(acpToolDenialResult('Bash', 'timeout'))).toBe('timeout');
  expect(toolFailure(acpToolDenialResult('Bash', 'cancelled'))).toBe('failed');
  expect(toolFailure(acpToolDenialResult('Bash', 'error'))).toBe('failed');
  expect(toolFailure({ ok: false, code: 'refused' })).toBe('refused');
  expect(toolFailure({ ok: false, code: 'timeout' })).toBe('timeout');
  expect(toolFailure({ error: 'request timed out' })).toBe('timeout');
  expect(toolFailure({ isError: true, content: [] })).toBe('failed');
  expect(toolFailure({ output: 'x', structured: { ok: false, code: 'refused' } })).toBe('refused');
});

test('any other answer is not a failure', () => {
  for (const r of [undefined, null, 'error: text', [], {}, { ok: true, error: 'a warning' }, { error: '' }, { error: null }, { output: 'failed' }])
    expect(toolFailure(r)).toBeNull();
});

test('the log says the same as the screen', () => {
  expect(describeToolResult({ ok: false, code: 'timeout' }).ok).toBe(false);
  expect(describeToolResult({ ok: true, filled: true }).ok).toBe(true);
});
