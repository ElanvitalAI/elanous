import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { scheduledProductLimit } from './scheduled-product-limit.js';
import { fixtureProductLimit } from './scheduled-product-limit.fixture.js';

for (const kind of ['owner', 'auto', 'other', 'withdrawn'] as const) {
  test(`scheduled limit accepts only the owner confirmation: ${kind}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'product-limit-'));
    try {
      fixtureProductLimit(dir, kind);
      expect(scheduledProductLimit(dir, 2, '111')).toBe(kind === 'owner' ? 2 : undefined);
      expect(scheduledProductLimit(dir, 3, '111')).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
test('daily and per-film approvals are distinct, and cents are exact', () => {
  const dir = mkdtempSync(join(tmpdir(), 'product-limit-cents-'));
  try {
    fixtureProductLimit(dir, 'owner', 0.29);
    expect(scheduledProductLimit(dir, 0.29, '111')).toBe(0.29);
    expect(scheduledProductLimit(dir, 0.29, '111', 'day')).toBeUndefined();
    expect(scheduledProductLimit(dir, 0.291, '111')).toBeUndefined();
    fixtureProductLimit(dir, 'owner', 0.29, 'day');
    expect(scheduledProductLimit(dir, 0.29, '111', 'day')).toBe(0.29);
    expect(scheduledProductLimit(dir, 0.291, '111', 'day')).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('proposal alone, missing owner and unreadable ledger never authorize', () => {
  const dir = mkdtempSync(join(tmpdir(), 'product-limit-'));
  try {
    expect(scheduledProductLimit(dir, 2, '111')).toBeUndefined();
    fixtureProductLimit(dir, 'owner');
    expect(scheduledProductLimit(dir, null, '111')).toBeUndefined();
    expect(scheduledProductLimit(dir, 2, '999')).toBeUndefined();
    mkdirSync(join(dir, 'decisions'), { recursive: true });
    writeFileSync(join(dir, 'decisions', 'decisions.jsonl'), '{invalid\n');
    expect(scheduledProductLimit(dir, 2, '111')).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
