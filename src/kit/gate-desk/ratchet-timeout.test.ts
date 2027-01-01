import { expect, test } from 'bun:test';
import { ratchetTestTimeoutEvidence } from './ratchet-timeout.js';

const log = 'src/a.test.ts:\n(fail) saves [1ms]\n  ^ this test timed out after 1ms.\nsrc/b.test.ts:\n1 tests failed:\n(fail) saves [1ms]\n\n 1 fail\nRan 1 test across 1 file.\n(fail) saves [1ms]\n  ^ this test timed out after 1ms.\n';
const junit = '<testsuites><testsuite file="src/a.test.ts"><testcase file="src/a.test.ts" name="saves"><failure type="TimeoutError" message="test timed out"/></testcase></testsuite><testsuite file="src/b.test.ts"><testcase file="src/b.test.ts" name="saves"><failure type="TimeoutError" message="test timed out"/></testcase></testsuite></testsuites>';

test('same-name same-time timeout after an inner recap keeps both files', () => {
  expect(ratchetTestTimeoutEvidence(log, ['src/a.test.ts > saves', 'src/b.test.ts > saves'], junit)).toEqual([
    'src/a.test.ts > saves (0.001s; limit 0.001s)',
    'src/b.test.ts > saves (0.001s; limit 0.001s)',
  ]);
});

test('missing, partial or assertion JUnit never becomes timeout evidence', () => {
  for (const xml of ['', '<testsuites>', junit.replaceAll('TimeoutError', 'AssertionError').replaceAll('test timed out', 'bad')]) {
    expect(ratchetTestTimeoutEvidence(log, ['src/a.test.ts > saves', 'src/b.test.ts > saves'], xml)).toEqual([]);
  }
});
