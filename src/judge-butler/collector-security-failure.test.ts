import { describe, expect, test } from 'bun:test';
import { collectPrFacts } from './collector.js';
import { judgeCell } from './done-when.js';

const head = 'a'.repeat(40);
const cell = { id: 'CAPACITY-1', status: 'yellow', evidence: '#123' };
const collect = (security: () => string[]) => collectPrFacts([123], {
  merged: new Map([[123, 'b'.repeat(40)]]), landedHead: () => head,
  prMeta: () => ({ head, files: ['src/feature.ts'], title: 'CAPACITY-1', body: '칸: CAPACITY-1' }),
  receipt: () => ({ head, dir: `PREGATE-GREEN/123-${head.slice(0, 12)}-minim5`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 }),
  cells: [{ id: 'CAPACITY-1' }], security,
});

describe('judge collector security failure', () => {
  test('unavailable security check routes to JUD, never auto-signs', () => {
    const facts = collect(() => { throw new Error('unavailable'); });
    expect(facts.get(123)?.securityFindings).toEqual(['security check unavailable']);
    expect(judgeCell(cell, facts)).toMatchObject({ kind: 'security', why: expect.stringContaining('security check unavailable') });
  });
  test('successful clean check preserves auto-sign', () => {
    expect(judgeCell(cell, collect(() => []))).toMatchObject({ kind: 'sign' });
  });
});
