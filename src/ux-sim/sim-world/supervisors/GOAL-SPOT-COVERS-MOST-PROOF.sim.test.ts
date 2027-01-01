import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-SPOT-COVERS-MOST-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('synthetic workday reports the missing review source, not a green proof', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'spot-proof-'));
  const events: Array<{ name: string; value: unknown }> = [];
  try {
    const ctx = { universeRoot, recorder: { event: (name: string, value: unknown) => events.push({ name, value }) } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result).toMatchObject({ ok: false, reason: 'daily review does not measure review events' });
    const workday = events.find(event => event.name === 'spot-workday')!.value as { rows: Array<{ workKind: string; counts: unknown }> };
    expect(workday.rows.find(row => row.workKind === 'impl')?.counts).toEqual({ spot: 690, fixed: 3, local: 2, unknown: 0 });
    expect(workday.rows.find(row => row.workKind === 'pregate')?.counts).toEqual({ spot: 778, fixed: 3, local: 2, unknown: 0 });
    expect(workday.rows.find(row => row.workKind === 'shard')?.counts).toEqual({ spot: 997, fixed: 3, local: 2, unknown: 0 });
    expect(workday.rows.find(row => row.workKind === 'review')?.counts).toBeNull();
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
