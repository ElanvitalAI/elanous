import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-elan-gap-dsp-da7ed0b044989470-proof.js';

test('supervisors/GOAL-ELAN-GAP-DSP-DA7ED0B044989470-PROOF passes seeds 1..5 across legacy and graph', async () => {
  const pack = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/supervisors/goal-elan-gap-dsp-da7ed0b044989470-proof.yaml'), 'utf8')) as {
    world: string;
    scenarios: Array<{ id: string; module: string }>;
  };
  expect(pack.world).toBe('supervisors');
  expect(pack.scenarios).toEqual([
    { id: 'GOAL-ELAN-GAP-DSP-DA7ED0B044989470-PROOF', module: 'src/ux-sim/sim-world/supervisors/goal-elan-gap-dsp-da7ed0b044989470-proof.ts' },
  ]);
  const table = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors/goal-elan-gap-dsp-da7ed0b044989470-proof.json'), 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  expect(table.entries['supervisors/GOAL-ELAN-GAP-DSP-DA7ED0B044989470-PROOF']?.expect).toBe('green');
  const scenario = simWorldScenarios[0]!;
  for (const engine of ['legacy', 'graph'] as const) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const root = mkdtempSync(join(tmpdir(), `dsp-stop-${seed}-`));
      try {
        const events: Array<{ name: string; data: unknown }> = [];
        const ctx: SimWorldScenarioContext = {
          world: 'supervisors',
          scenarioId: scenario.id,
          seed,
          engine,
          universeRoot: root,
          now: () => new Date('2026-12-09T09:12:23.691Z'),
          sleep: async () => {},
          recorder: {
            ...createSimWorldRecorder({ dir: join(root, 'rec'), world: 'supervisors', scenario: scenario.id, seed, engine }),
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
    }
  }
}, 60_000);
