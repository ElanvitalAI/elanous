import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/land/train-stall-watchdog-scan.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';

test('a synchronous GREEN scan stalls once, preserves the queue and exits 75', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'train-stall-scan-'));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (_name: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([expect.objectContaining({ exitCode: 75, rows: 1, queue: 'preserved', healthy: 'unchanged' })]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30000);
