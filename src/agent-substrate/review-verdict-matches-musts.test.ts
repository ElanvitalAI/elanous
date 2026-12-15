import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, HEAD_NORMAL, isolateReviewState, OPTS } from './self-review-cli-test-fixture.js';
import { runSelfReviewCliCommand } from './self-review-cli.js';

const state = isolateReviewState();
test('saved verdict follows open findings while preserving the model verdict', async () => {
  const cases = [
    { pr: '60101', verdict: 'fail' as const, mustFix: [], shouldFix: ['a', 'b', 'c'], expected: 'warn' },
    { pr: '60102', verdict: 'fail' as const, mustFix: [], shouldFix: [], expected: 'pass' },
    { pr: '60103', verdict: 'warn' as const, mustFix: ['Core functionality is broken'], shouldFix: [], expected: 'fail' },
    { pr: '60104', verdict: 'warn' as const, mustFix: [], shouldFix: ['edge'], expected: 'warn' },
  ];
  for (const c of cases) {
    const h = harness({ review: { verdict: c.verdict, mustFix: c.mustFix, shouldFix: c.shouldFix, reviewed: true } });
    const out = await runSelfReviewCliCommand([c.pr], { ...OPTS, json: true }, h.deps);
    expect(out.failed).toBe(0);
    const row = JSON.parse(readFileSync(join(state.root, 'review-results', `pr-${c.pr}-${HEAD_NORMAL.slice(0, 12)}.json`), 'utf8'));
    expect(row.verdict).toBe(c.expected);
    expect(row.modelVerdict).toBe(c.verdict);
    expect(row.mustFix.length).toBe(c.mustFix.length);
    expect(row.shouldFix.length).toBe(c.shouldFix.length);
  }
});
