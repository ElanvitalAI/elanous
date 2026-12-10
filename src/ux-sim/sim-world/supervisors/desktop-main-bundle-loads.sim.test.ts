import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './desktop-main-bundle-loads.js';

test('supervisors/DESKTOP-MAIN-BUNDLE-LOADS passes clean/dirty/E1-control differential check', async () => {
  const pack = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/supervisors/desktop-main-bundle-loads.yaml'), 'utf8')) as {
    world: string;
    scenarios: Array<{ id: string; module: string }>;
  };
  expect(pack.world).toBe('supervisors');
  expect(pack.scenarios).toEqual([
    { id: 'DESKTOP-MAIN-BUNDLE-LOADS', module: 'src/ux-sim/sim-world/supervisors/desktop-main-bundle-loads.ts' },
  ]);
  const table = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors/desktop-main-bundle-loads.json'), 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  expect(table.entries['supervisors/DESKTOP-MAIN-BUNDLE-LOADS']?.expect).toBe('green');
  const scenario = simWorldScenarios[0]!;
  const root = mkdtempSync(join(tmpdir(), 'desktop-bundle-sim-'));
  try {
    const events: Array<{ name: string; data: unknown }> = [];
    const ctx: SimWorldScenarioContext = {
      world: 'supervisors',
      scenarioId: scenario.id,
      seed: 1,
      engine: 'graph',
      universeRoot: root,
      now: () => new Date('2026-12-10T03:05:00.000Z'),
      sleep: async () => {},
      recorder: {
        ...createSimWorldRecorder({ dir: join(root, 'rec'), world: 'supervisors', scenario: scenario.id, seed: 1, engine: 'graph' }),
        event: (name: string, data?: unknown) => events.push({ name, data }),
      },
      log: () => {},
    } as unknown as SimWorldScenarioContext;
    const result = await scenario.run(ctx);
    expect(result).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
