import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './SPOT-RANK-BY-DESK-SLOT.js';
import type { SimWorldScenarioContext } from '../types.js';

test('desk and non-desk spot demand choose their respective offer through guardian', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'spot-rank-by-desk-slot-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  try {
    const ctx = { universeRoot, recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([{ kind: 'spot.rank-by-desk-slot', data: {
      slotMap: { 'sim-16g': 0, 'sim-30g': 1, 'sim-60g': 2 },
      sixtyFirst: 'aws-spot-r7g-2xl-a',
      thirtyFirst: 'aws-spot-m7g-2xl-a',
      onlyZeroLaunches: ['aws-spot-r7g-2xl-a', 'aws-spot-m7g-2xl-a'],
      nonDeskFirst: 'aws-spot-c8g-2xl-a',
      nonDeskStage: 'judge',
    } }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
