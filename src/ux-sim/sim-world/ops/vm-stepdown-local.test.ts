import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './vm-stepdown-local.js';
import type { SimWorldScenarioContext } from '../types.js';

test('live VM-count contract steps on-demand work-VM count two below its 07:00Z baseline', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'vm-stepdown-test-'));
  const events: Array<{ at: string; step: number | null; activeCount: number }> = [];
  try {
    const ctx = {
      scenarioId: 'VM-STEPDOWN-LOCAL',
      universeRoot,
      recorder: {
        event(name: string, data: { at: string; step: number | null; activeCount: number }) {
          if (name === 'ops.vm-stepdown') events.push({ at: data.at, step: data.step, activeCount: data.activeCount });
        },
      },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([
      { at: '2026-12-08T07:00:00.000Z', step: 0, activeCount: 4 },
      { at: '2026-12-08T07:15:00.000Z', step: 0, activeCount: 3 },
      { at: '2026-12-08T08:00:00.000Z', step: 1, activeCount: 3 },
      { at: '2026-12-08T08:15:00.000Z', step: 1, activeCount: 2 },
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
