import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './hand-raise-owner-direct.js';

test('seat-mail/HAND-RAISE-OWNER-DIRECT passes seeds 1..5 across legacy and graph', async () => {
  const pack = parse(
    readFileSync(join(import.meta.dir, '../../worlds/packs/seat-mail/hand-raise-owner-direct.yaml'), 'utf8'),
  ) as {
    world: string;
    scenarios: Array<{ id: string; module: string }>;
  };
  expect(pack.world).toBe('seat-mail');
  expect(pack.scenarios).toEqual([
    { id: 'HAND-RAISE-OWNER-DIRECT', module: 'src/ux-sim/sim-world/seat-mail/hand-raise-owner-direct.ts' },
  ]);
  const table = JSON.parse(
    readFileSync(join(import.meta.dir, '../../worlds/expect/seat-mail/hand-raise-owner-direct.json'), 'utf8'),
  ) as {
    entries: Record<string, { expect: string }>;
  };
  expect(table.entries['seat-mail/HAND-RAISE-OWNER-DIRECT']?.expect).toBe('green');

  const scenario = simWorldScenarios[0]!;
  for (const engine of ['legacy', 'graph'] as const) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const root = mkdtempSync(join(tmpdir(), `owner-direct-${engine}-${seed}-`));
      try {
        const events: Array<{ name: string; data: unknown }> = [];
        const ctx: SimWorldScenarioContext = {
          world: 'seat-mail',
          scenarioId: scenario.id,
          seed,
          engine,
          universeRoot: root,
          recorder: {
            ...createSimWorldRecorder({ dir: join(root, 'rec'), world: 'seat-mail', scenario: scenario.id, seed, engine }),
            event: (name, data) => events.push({ name, data }),
          },
          random: () => 0.5,
          device: () => { throw new Error('no devices'); },
          readProduct: () => { throw new Error('Unexpected product read'); },
        };
        const out = await scenario.run(ctx);
        expect(out).toEqual({ ok: true });
        expect(events.some((e) => e.name === 'mail.hand-raise-owner-direct')).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
