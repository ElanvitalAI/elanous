import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './child-harness-salvage-push-2.js';

test('GOAL-CHILD-HARNESS-SALVAGE-PUSH-2-PROOF', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'salvage-receipts-'));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot, recorder: { event(_kind: string, data: unknown) { events.push(data); } } } as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([
      { outcome: 'draft-failed', rows: 2 },
      { outcome: 'push-failed', rows: 1 },
      { outcome: 'opened', rows: 2 },
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
