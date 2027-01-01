import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-data-el-ids-3.js';
import type { SimWorldScenarioContext } from '../types.js';

describe('desktop data-el supervisors shard evidence', () => {
  test('runs the registered lint, edge and universe scenarios', async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-data-el-ids-'));
    const events: string[] = [];
    let state = 1;
    const ctx = {
      universeRoot,
      scenarioId: 'DESKTOP-DATA-EL-IDS-3',
      random: () => ((state = (state * 16807) % 2147483647) / 2147483647),
      recorder: { event: (name: string, payload: { id?: string }) => { if (name === 'desktop.shard-check') events.push(payload.id!); } },
    } as unknown as SimWorldScenarioContext;
    try {
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(events).toEqual(['DESKTOP-DATA-EL-IDS-SUPERVISORS', 'DESKTOP-DATA-EL-IDS-EDGE', 'DESKTOP-DATA-EL-IDS-UNIVERSE']);
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
});
