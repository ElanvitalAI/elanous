import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './vm-stepdown-local.js';
import type { SimWorldScenarioContext } from '../types.js';

test('synthetic stepdown events prove a two on-demand work-VM reduction', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'vm-stepdown-events-'));
  const events: Array<{ at: string; step: number | null; activeCount: number }> = [];
  try {
    const ctx = {
      scenarioId: 'VM-STEPDOWN-LOCAL',
      universeRoot,
      recorder: {
        event(name: string, data: { at: string; step: number | null; activeCount: number }) {
          if (name === 'ops.vm-stepdown') events.push(data);
        },
      },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.map(({ at, step, activeCount }) => ({ at, step, activeCount }))).toEqual([
      { at: '2026-12-08T07:00:00.000Z', step: 0, activeCount: 4 },
      { at: '2026-12-08T07:15:00.000Z', step: 0, activeCount: 3 },
      { at: '2026-12-08T08:00:00.000Z', step: 1, activeCount: 3 },
      { at: '2026-12-08T08:15:00.000Z', step: 1, activeCount: 2 },
    ]);
    expect(events[0]!.activeCount - events[events.length - 1]!.activeCount).toBe(2);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('synthetic stepdown events demonstrate two fewer on-demand work VMs', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'vm-stepdown-events-'));
  const events: Array<{ at: string; step: number | null; activeCount: number }> = [];
  try {
    const context = {
      scenarioId: 'VM-STEPDOWN-LOCAL',
      universeRoot,
      recorder: {
        event(name: string, data: { at: string; step: number | null; activeCount: number }) {
          if (name === 'ops.vm-stepdown') events.push({ at: data.at, step: data.step, activeCount: data.activeCount });
        },
      },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
    expect(events).toEqual([
      { at: '2026-12-08T07:00:00.000Z', step: 0, activeCount: 4 },
      { at: '2026-12-08T07:15:00.000Z', step: 0, activeCount: 3 },
      { at: '2026-12-08T08:00:00.000Z', step: 1, activeCount: 3 },
      { at: '2026-12-08T08:15:00.000Z', step: 1, activeCount: 2 },
    ]);
    expect(events[0]!.activeCount - events[3]!.activeCount).toBe(2);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
