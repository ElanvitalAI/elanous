import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './ONE-MAIN-TRIP-RECEIPTS.js';

test('ONE-MAIN-TRIP-RECEIPTS exercises the shipped desk with real git and two servers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'one-main-test-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as never);
    if (!result.ok) console.error(result.diff);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000); // Runner limit only; all assertions compare discrete observations.
