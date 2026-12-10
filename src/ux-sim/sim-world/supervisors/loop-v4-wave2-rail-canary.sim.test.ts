import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './loop-v4-wave2-rail-canary.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('LOOP-V4-WAVE2-RAIL-CANARY · seeds 1–5 × legacy/graph green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/loop-v4-wave2-rail-canary.yaml'), 'utf8');
  expect(pack).toContain('id: LOOP-V4-WAVE2-RAIL-CANARY');
  expect(simWorldScenarios.map(s => s.id)).toEqual(['LOOP-V4-WAVE2-RAIL-CANARY']);

  const outcomes: string[] = [];
  for (const engine of ['legacy', 'graph'] as const) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const universeRoot = mkdtempSync(join(tmpdir(), `sim-rail-canary-v4-${seed}-`));
      dirs.push(universeRoot);
      const events: Array<{ kind: string; data: unknown }> = [];
      const ctx = {
        world: 'supervisors',
        scenarioId: 'LOOP-V4-WAVE2-RAIL-CANARY',
        seed,
        engine,
        universeRoot,
        recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      const r = await simWorldScenarios[0]!.run(ctx);
      outcomes.push(`${engine}:${seed}:${r.ok ? 'ok' : `${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
    }
  }
  expect(outcomes).toEqual(['legacy', 'graph'].flatMap(e => [1, 2, 3, 4, 5].map(s => `${e}:${s}:ok`)));
}, 60_000);
