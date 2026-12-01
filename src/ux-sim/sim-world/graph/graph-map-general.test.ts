// SIM-WORLD graph · GRAPH-MAP-GENERAL (0.4.2) — seeds 1–5 × legacy+graph through the kernel, plus literal receipts.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { SAMPLES, simWorldScenarios } from './graph-map-general.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const EXPECT = join(PACK_ROOT, 'expect/graph.json');
const MODULE = 'src/ux-sim/sim-world/graph/graph-map-general.ts';
const IDS = ['GRAPH-MAP-WF-ITERATION', 'GRAPH-MAP-CALL-DYNAMIC', 'GRAPH-MAP-FAIL'] as const;
// 출처: GRAPH-MAP-GENERAL 칸 완료 조건 — seed 1–5
const SEEDS = [1, 2, 3, 4, 5] as const;
// 출처: 3 장면 × 5 seed × 2 엔진 — 장면마다 runGraph 자식 런 수십 개(node-b 실측 여유 포함)
const kernelBudgetMs = 600_000;
// 출처: 한 장면 한 엔진 직접 실행(seed 1) 여유
const sceneBudgetMs = 120_000;

let universe = '';
const dirs: string[] = [];
beforeEach(() => {
  universe = mkdtempSync(join(tmpdir(), 'gmap-sim-'));
  dirs.push(universe);
  setElanousConfigDir(join(universe, 'config'));
});
afterEach(() => {
  resetElanousConfigDir();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function sceneContext(id: string, engine: 'legacy' | 'graph', seed: number) {
  const events: Array<{ k: string; d: unknown }> = [];
  const universeRoot = mkdtempSync(join(tmpdir(), `gmap-${engine}-`));
  dirs.push(universeRoot);
  const ctx = { world: 'graph', scenarioId: id, seed, engine, universeRoot,
    recorder: { event: (k: string, d: unknown) => { events.push({ k, d }); } }, random: () => 0.5,
    device: () => { throw new Error('no device'); } };
  return { ctx, events };
}

describe('GRAPH-MAP-GENERAL sim scenes', () => {
  test('scenes are registered in the graph pack and green in the expect table; the sample list is literal', () => {
    expect(simWorldScenarios.map(s => s.id)).toEqual([...IDS]);
    const pack = parseYaml(readFileSync(join(PACK_ROOT, 'sim-world-graph.yaml'), 'utf8')) as { scenarios: Array<{ id: string; module: string }> };
    expect(pack.scenarios.filter(row => row.module === MODULE).map(row => row.id)).toEqual([...IDS]);
    const table = JSON.parse(readFileSync(EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    for (const id of IDS) expect(table.entries[`graph/${id}`]?.expect).toBe('green');
    expect(SAMPLES.map(s => s.id)).toEqual(['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9']);
  });

  for (const engine of ['graph', 'legacy'] as const) {
    test(`GRAPH-MAP-WF-ITERATION on ${engine} (seed 1): literal receipts for max_parallel 1 and 2`, async () => {
      const { ctx, events } = sceneContext('GRAPH-MAP-WF-ITERATION', engine, 1);
      expect(await simWorldScenarios[0]!.run(ctx as never)).toEqual({ ok: true });
      const event = events[0] as { k: string; d: { rows: Array<Record<string, unknown>> } };
      expect(event.k).toBe('graph-map:wf-iteration');
      const s5 = event.d.rows.filter(row => row.sample === 'S5');
      expect(s5).toEqual([
        { sample: 'S5', window: 1, items: 3, ok: false, output: [], error: 'iteration[0] exit 7: boom', maxConcurrent: 1, calls: 1 },
        { sample: 'S5', window: 2, items: 3, ok: false, output: [], error: 'iteration[0] exit 7: boom', maxConcurrent: 2 },
      ]);
      expect(event.d.rows.filter(row => row.sample === 'S2')).toEqual([
        { sample: 'S2', window: 1, items: 3, ok: true, output: ['echo green', 'echo blue', 'echo red'], maxConcurrent: 1, calls: 3 },
        { sample: 'S2', window: 2, items: 3, ok: true, output: ['echo green', 'echo blue', 'echo red'], maxConcurrent: 2 },
      ]);
      expect(event.d.rows.filter(row => row.sample === 'S6').map(row => row.maxConcurrent)).toEqual([0, 0]);
    }, sceneBudgetMs);

    test(`GRAPH-MAP-CALL-DYNAMIC on ${engine} (seed 2): call: map over dynamic lists, sequential and parallel`, async () => {
      const { ctx, events } = sceneContext('GRAPH-MAP-CALL-DYNAMIC', engine, 2);
      expect(await simWorldScenarios[1]!.run(ctx as never)).toEqual({ ok: true });
      const rows = (events[0]!.d as { rows: Array<Record<string, unknown>> }).rows;
      expect(rows.map(row => [row.case, row.window, row.maxConcurrent ?? null])).toEqual([
        ['input-list', 1, 1], ['input-list', 2, 2], ['filtered-list', 1, 1], ['filtered-list', 2, 2], ['fail-fast', 1, null],
      ]);
      expect(rows[0]!.pieces).toEqual(['W3', 'W4', 'W1', 'W2']);
      expect(rows[0]!.starts).toEqual([0, 1, 2, 3]);
      expect(rows[4]).toEqual({ case: 'fail-fast', window: 1, failAt: 2, statuses: ['done', 'done', 'failed', 'cancelled'] });
    }, sceneBudgetMs);

    test(`GRAPH-MAP-FAIL on ${engine} (seed 1): failure at index 1 — same output prefix and error as the v1 executor`, async () => {
      const { ctx, events } = sceneContext('GRAPH-MAP-FAIL', engine, 1);
      expect(await simWorldScenarios[2]!.run(ctx as never)).toEqual({ ok: true });
      expect(events[0]!.d).toEqual({ engine, seed: 1, failItem: 'b', rows: [
        { mode: 'exit', window: 1, failAt: 1, output: ['cmd a'], error: 'iteration[1] exit 7: boom', calls: ['cmd a', 'cmd b'] },
        { mode: 'exit', window: 2, failAt: 1, output: ['cmd a'], error: 'iteration[1] exit 7: boom' },
        { mode: 'throw', window: 1, failAt: 1, output: ['cmd a'], error: 'iteration[1] failed: runner crashed', calls: ['cmd a', 'cmd b'] },
        { mode: 'throw', window: 2, failAt: 1, output: ['cmd a'], error: 'iteration[1] failed: runner crashed' },
        { mode: 'exec-error', error: 'map-child-runs source is not an array: $input.items' },
      ] });
    }, sceneBudgetMs);
  }

  test('kernel: GRAPH-MAP-* seeds 1–5 × legacy/graph all pass', async () => {
    for (const id of IDS) {
      for (const seed of SEEDS) {
        const out = await runSimWorldPackInProcess({
          world: 'graph', only: id, seed, engine: 'both', packRoot: PACK_ROOT, expectFile: EXPECT, expectBaseFile: null,
          runDir: join(universe, `${id}-s${seed}`),
        });
        const byEngine = Object.fromEntries(out.rows.map(row => [row.engine, `${row.actual}:${row.verdict}`]));
        expect({ id, seed, byEngine }).toEqual({ id, seed, byEngine: { legacy: 'pass:pass', graph: 'pass:pass' } });
      }
    }
  }, kernelBudgetMs);
});
