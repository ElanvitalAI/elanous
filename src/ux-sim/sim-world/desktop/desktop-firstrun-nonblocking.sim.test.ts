import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-firstrun-nonblocking.js';
import type { SimWorldScenarioContext } from '../types.js';

test('desktop first-run scene keeps the bridge responsive and can quit with a pending sheet', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-firstrun-'));
  const events: unknown[] = [];
  try {
    const ctx = {
      universeRoot, recorder: { event: (_name: string, data: unknown) => events.push(data) },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([
      { healthy: true, sheetShown: false, bridgeAnswered: true, quit: true },
      { healthy: false, sheetShown: true, bridgeAnswered: true, quit: true },
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
