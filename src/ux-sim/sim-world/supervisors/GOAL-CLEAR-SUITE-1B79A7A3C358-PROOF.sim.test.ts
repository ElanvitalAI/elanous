import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-CLEAR-SUITE-1B79A7A3C358-PROOF.js';

setDefaultTimeout(120_000);
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const id = 'GOAL-CLEAR-SUITE-1B79A7A3C358-PROOF';
const ref = `supervisors/${id}`;

test('GOAL-CLEAR-SUITE-1B79A7A3C358-PROOF resolves to registered module and green expectation', () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/GOAL-CLEAR-SUITE-1B79A7A3C358-PROOF.ts');
  const expectJson = JSON.parse(
    readFileSync(resolve(import.meta.dir, '../../../..', 'src/ux-sim/worlds/expect/supervisors/GOAL-CLEAR-SUITE-1B79A7A3C358-PROOF.json'), 'utf8'),
  ) as { entries: Record<string, { expect?: string }> };
  expect(expectJson.entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual([id]);
});

test('GOAL-CLEAR-SUITE-1B79A7A3C358-PROOF · seeds 1..5 × legacy/graph green', async () => {
  const scene = simWorldScenarios[0]!;
  const out: string[] = [];
  for (const engine of ['legacy', 'graph'] as const) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const universeRoot = mkdtempSync(join(tmpdir(), `sim-${id}-`));
      dirs.push(universeRoot);
      const events: Array<{ kind: string; data: unknown }> = [];
      const ctx = {
        world: 'supervisors',
        scenarioId: id,
        seed,
        engine,
        universeRoot,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5,
        device: () => {
          throw new Error('no device');
        },
      } as unknown as SimWorldScenarioContext;
      const r = await scene.run(ctx);
      out.push(`${engine}:${seed}:${r.ok ? 'ok' : `${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
      if (r.ok) {
        const verified = events.find((e) => e.kind === 'clear-suite.verified')?.data as
          | { pinned?: boolean; batches?: number; status?: string; pr?: number }
          | undefined;
        expect(verified).toEqual({ pinned: true, batches: 2, status: 'done', pr: 50454 });
      }
    }
  }
  expect(out).toEqual(['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${e}:${s}:ok`)));
});
