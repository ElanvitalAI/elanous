import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './elan-sweep-watchers-check-tick-no-action.js';
import type { SimWorldScenarioContext } from '../../../sim-world/types.js';

test('WATCHERS-CHECK scene fulfills its green fixture through the real patrol', async () => {
  const fixture = JSON.parse(readFileSync(join(import.meta.dir, '../../../worlds/expect/elan/elan-sweep-watchers-check-tick-no-action.json'), 'utf8'));
  expect(fixture.entries['elan/ELAN-SWEEP-WATCHERS-CHECK-TICK-NO-ACTION'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'watchers-scene-'));
  try {
    const events: { kind: string; data: unknown }[] = [];
    const context = { universeRoot: root, recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(context);
    expect(result).toEqual({ ok: true });
    // source: #67057 — the historical observation had 146 ticks and no action rows.
    expect(events).toContainEqual({ kind: 'healthy_history', data: { ticks: 146, actions: 0 } });
    expect(events).toContainEqual({ kind: 'watchers-check.patrol', data: { historical: 0, ticks: 146, monitorRows: 146, correctedFindingRows: 0 } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
