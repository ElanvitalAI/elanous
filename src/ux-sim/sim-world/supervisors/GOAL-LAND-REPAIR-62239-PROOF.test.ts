import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-62239-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('both retired-host KPI paths and registry reach are exercised', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62239-'));
  const events: string[] = [];
  try {
    const ctx = { universeRoot: root, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(['retired-host-selection-kpi', 'retired-selections']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
