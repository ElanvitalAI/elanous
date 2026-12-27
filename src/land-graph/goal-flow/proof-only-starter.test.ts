import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startWalks, takeRun } from './starter.js';

test('old proof-only owner wait is walked once, even after its process takes the claim', () => {
  const root = mkdtempSync(join(tmpdir(), 'proof-old-wait-'));
  try {
    const head = 'a'.repeat(40), rows = [{ at: '2026-01-01', pr: 12, head, node: 'decide', outcome: 'person', code: 'proof-only', why: 'old limit', sec: 0, mode: 'run' }];
    const ports = { root, prs: () => [{ number: 12, headRefOid: head, headRefName: 'fleet/example' }], rows: () => rows,
      born: (_pid: number) => null, now: () => Date.now(), start: () => 12345 };
    expect(startWalks(ports, 1, ['fleet/']).started).toEqual([12]);
    takeRun(root, 12, head, () => null, 12345);
    expect(startWalks(ports, 1, ['fleet/']).started).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
