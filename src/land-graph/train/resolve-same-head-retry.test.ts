import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findSameHeadPregateReceipt } from '../../kit/receipt/index.js';
import { exerciseSameHeadRetry } from './same-head-retry.fixture.js';

test('same-head retry discovers a newly published actual GREEN receipt using the same resolver and deps', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-receipt-retry-'));
  try {
    const { before, after, again, head, dir, attempts, requeues, lines, resolved } = await exerciseSameHeadRetry(root);
    expect(before.cars).toHaveLength(0);
    expect(before.skipped[0]?.why).toContain('no same-head GREEN receipt');
    expect(findSameHeadPregateReceipt(root, 1, head)?.dir).toBe(dir);
    expect(after.skipped).toEqual([]);
    expect(after.cars).toHaveLength(1);
    expect(after.cars[0]?.head).toBe(head);
    expect(after.cars[0]?.receipt).toBe(dir);
    expect(again.cars[0]?.receipt).toBe(dir);
    expect(again.cars[0]?.head).toBe(head);
    expect(resolved).toEqual([dir, dir]);
    expect(attempts[0]?.detail).toContain('merge lock: deadline');
    expect(attempts.map(attempt => attempt.landed)).toEqual([false, true]);
    expect(attempts.map(({ head, receipt, held }) => ({ head, receipt, held }))).toEqual([{ head, receipt: dir, held: true }, { head, receipt: dir, held: false }]);
    expect(requeues[0]?.[0]?.pr).toBe(1);
    expect(requeues[0]?.[0]?.note).toContain(`receipt=1-${head.slice(0, 12)}-fixture`);
    expect(lines).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
