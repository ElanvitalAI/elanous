import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { observeTestOutcomes } from './unsteady-tests.js';

test('only explicit opposite outcomes on the same commit list a test and its observed share', () => {
  const root = mkdtempSync(join(tmpdir(), 'unsteady-'));
  const at = new Date('2026-12-24T00:00:00Z'), a = 'a'.repeat(40), b = 'b'.repeat(40);
  const read = () => JSON.parse(readFileSync(join(root, 'land-graph/unsteady-tests.json'), 'utf8'));
  try {
    observeTestOutcomes(root, a, 'RATCHET_TEST (fail) suite > flaky [1ms]\nRATCHET_TEST (fail) suite > always red [1ms]', at);
    observeTestOutcomes(root, b, 'RATCHET_TEST (pass) suite > flaky [2ms]\nRATCHET_TEST (fail) suite > always red [2ms]', at);
    expect(read().rows).toEqual([]);
    observeTestOutcomes(root, a, 'RATCHET_TEST (pass) suite > flaky [1ms]', at);
    expect(read().rows).toEqual([{ testId: 'suite > flaky', failures: 1, observations: 3, failureRate: 1 / 3 }]);
    observeTestOutcomes(root, a, 'unknown\nRATCHET_TEST (pass) malformed\nRATCHET_TEST (fail) suite > flaky [1ms]\nRATCHET_TEST (pass) suite > flaky [1ms]', at);
    expect(read().rows).toEqual([{ testId: 'suite > flaky', failures: 1, observations: 3, failureRate: 1 / 3 }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
