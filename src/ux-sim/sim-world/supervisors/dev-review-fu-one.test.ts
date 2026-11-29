// DEV-REVIEW-FU-ONE sim scene under bun test (seeds 1–5 inside one run) — the pack row in sim-world-supervisors.yaml runs the
// same module through `eln sim world run supervisors`.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './dev-review-fu-one.js';
import { fuParentOf } from '../../../kit/dev-review/index.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('DEV-REVIEW-FU-ONE · seeds 1–5 green', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-dev-review-fu-one-')); dirs.push(universeRoot);
  const ctx = {
    world: 'supervisors', scenarioId: 'DEV-REVIEW-FU-ONE', seed: 1, engine: 'legacy', universeRoot,
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    random: () => 0.5, device: () => { throw new Error('no device'); },
  } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['DEV-REVIEW-FU-ONE']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  const rows = (events.find((e) => e.kind === 'dev-review-fu-one')?.data as { rows: Array<{ seed: number; fuOfFu: number; fus: number; beforeParent: number }> }).rows;
  expect(rows.map((r) => [r.seed, r.fuOfFu, r.fus, r.beforeParent])).toEqual([[1, 0, 1, 3], [2, 0, 1, 3], [3, 0, 1, 3], [4, 0, 1, 3], [5, 0, 1, 3]]);
});

test('fuParentOf · the FU id contract only', () => {
  expect(fuParentOf('CX7-GRAPH-WEBHOOK-DEDUPE-CURRENT-FU-E701950D')).toBe('CX7-GRAPH-WEBHOOK-DEDUPE-CURRENT');
  expect(fuParentOf('GH-BUDGET-PER-ACTOR-FU')).toBe('GH-BUDGET-PER-ACTOR');
  expect(fuParentOf('A-FU-0123ABCD-FU-89ABCDEF')).toBe('A-FU-0123ABCD');
  expect(fuParentOf('FUNNEL-FUZZ')).toBe(null);
  expect(fuParentOf('X-FU-2')).toBe(null);
  expect(fuParentOf('X-FU-0123abcd')).toBe(null);
});
