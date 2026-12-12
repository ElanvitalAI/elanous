import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './elan-sim-scene-trigger-starvation.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the registered scene is expected green', () => {
  const path = new URL('../../worlds/expect/elan-organ/elan-sim-scene-trigger-starvation.json', import.meta.url);
  const table = JSON.parse(readFileSync(path, 'utf8'));
  expect(table.entries['elan-organ/ELAN-SIM-SCENE-TRIGGER-STARVATION'].expect).toBe('green');
});

test('three missed ticks without a BRD wake emit exactly one silence alarm; a healthy KPI emits none', async () => {
  const root = mkdtempSync(join(tmpdir(), 'starvation-test-'));
  const events: Array<{ name: string; value: unknown }> = [];
  try {
    const ctx = { universeRoot: root, recorder: { event: (name: string, value: unknown) => events.push({ name, value }) } } as unknown as SimWorldScenarioContext;
    const outcome = await simWorldScenarios[0]!.run(ctx);
    expect(outcome).toEqual({ ok: true });
    expect(events.map(e => e.name)).toEqual(['starvation.observed', 'starvation.observed']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
