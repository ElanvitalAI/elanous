import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { repairSimWorldScenarios as simWorldScenarios } from '../fleet/harvest-check-looks-at-the-copy-it-fetches.js';

test('readiness and HQ fetch inspect the same host checkout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-66295-'));
  try {
    const events: unknown[] = [];
    const ctx = { universeRoot: root, recorder: { event(_name: string, payload: unknown) { events.push(payload); } } } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios[0]!.id).toBe('GOAL-LAND-REPAIR-66295-PROOF');
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
// source: #66295 — the real scenario runs several shell probes and Git fetches.
}, 30000);
