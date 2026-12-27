import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './TRAIN-MANAGER-AGENT-LINT-REFUSED.js';

setDefaultTimeout(120_000);

test('land/TRAIN-MANAGER-AGENT-LINT-REFUSED pack and expect table are wired and green', () => {
  const pack = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/land/TRAIN-MANAGER-AGENT-LINT-REFUSED.yaml'), 'utf8')) as {
    world: string;
    scenarios: Array<{ id: string; module: string }>;
  };
  expect(pack.world).toBe('land');
  expect(pack.scenarios).toEqual([
    { id: 'TRAIN-MANAGER-AGENT-LINT-REFUSED', module: 'src/ux-sim/sim-world/land/TRAIN-MANAGER-AGENT-LINT-REFUSED.ts' },
  ]);
  const table = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/land/TRAIN-MANAGER-AGENT-LINT-REFUSED.json'), 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  expect(table.entries['land/TRAIN-MANAGER-AGENT-LINT-REFUSED']?.expect).toBe('green');
});

test('land/TRAIN-MANAGER-AGENT-LINT-REFUSED passes (shipped parity, pregate drift/regen/outside, clean runtime tick)', async () => {
  const scenario = simWorldScenarios[0]!;
  const root = mkdtempSync(join(tmpdir(), 'train-manager-lint-refused-'));
  try {
    const events: Array<{ name: string; data: unknown }> = [];
    const ctx: SimWorldScenarioContext = {
      world: 'land',
      scenarioId: scenario.id,
      seed: 1,
      engine: 'legacy',
      universeRoot: root,
      recorder: {
        ...createSimWorldRecorder({ dir: join(root, 'rec'), world: 'land', scenario: scenario.id, seed: 1, engine: 'legacy' }),
        event: (name, data) => events.push({ name, data }),
      },
      random: () => 0.5,
      device: () => { throw new Error('no devices'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
    };
    expect(await scenario.run(ctx)).toEqual({ ok: true });
    expect(events.map(e => e.name)).toEqual([
      'land.train-manager.shipped-lint',
      'land.train-manager.pregate',
      'land.train-manager.runtime',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
