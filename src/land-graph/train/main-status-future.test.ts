import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { mainStatus, watchMainStatus } from './main-status.js';

test('future moved green remains stale and raises its diagnostic', () => {
  const root = mkdtempSync(join(tmpdir(), 'main-status-future-'));
  try {
    writeJsonAtomic(join(root, 'land-rail/main-status.json'), { status: 'green', head: 'a'.repeat(40), checkedAt: '2026-12-28T04:50:00.000Z', failingChecks: [] });
    const now = new Date('2026-12-28T04:49:41.881Z'), head = 'b'.repeat(40);
    expect(mainStatus(root, now, head)).toMatchObject({ stale: true, movedGreen: false });
    expect(watchMainStatus(root, now, head)).toMatchObject({ status: 'stale', silent: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
