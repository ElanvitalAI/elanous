import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './fu-edge-contractless-cells-backfill-0413.js';
import type { SimWorldScenarioContext } from '../types.js';

test('retarget apply preserves legacy requirements and evidence through the real CLI', async () => {
  const universeRoot = mkdtempSync(join('/tmp', 'contractless-proof-'));
  const events: Array<{ name: string; value: unknown }> = [];
  try {
    const ctx = { universeRoot, recorder: { event(name: string, value: unknown) { events.push({ name, value }); } } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.find(event => event.name === 'fu-edge-contractless-backfill')).toBeDefined();
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
