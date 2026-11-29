// GRAPH-WHEN-IF-ELSE — kernel-free run on both engines (same code the kernel runs via `sim world run graph --engine both`).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { simWorldScenarios } from './graph-when-if-else.js';
import expectTable from '../../worlds/expect/graph.json';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('GRAPH-WHEN-IF-ELSE is listed in the graph pack and green in the expect table', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['GRAPH-WHEN-IF-ELSE']);
  const pack = parseYaml(readFileSync(join(import.meta.dir, '../../worlds/sim-world-graph.yaml'), 'utf8')) as { scenarios: Array<{ id: string; module: string }> };
  expect(pack.scenarios.filter(r => r.module === 'src/ux-sim/sim-world/graph/graph-when-if-else.ts').map(r => r.id)).toEqual(['GRAPH-WHEN-IF-ELSE']);
  expect((expectTable as { entries: Record<string, { expect: string }> }).entries['graph/GRAPH-WHEN-IF-ELSE']?.expect).toBe('green');
});

for (const engine of ['graph', 'legacy'] as const) {
  test(`GRAPH-WHEN-IF-ELSE on ${engine}: seeds 1–5 route no · yes · no · no · yes`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), `gwe-${engine}-`)); roots.push(universeRoot);
    const events: Array<{ k: string; d: unknown }> = [];
    const ctx = { world: 'graph', scenarioId: 'GRAPH-WHEN-IF-ELSE', seed: 1, engine, universeRoot,
      recorder: { event: (k: string, d: unknown) => { events.push({ k, d }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } };
    expect(await simWorldScenarios[0]!.run(ctx as never)).toEqual({ ok: true });
    expect(events).toEqual([{ k: 'graph-when:if-else', d: { engine, rows: [
      { seed: 1, score: 37, to: 'no' }, { seed: 2, score: 74, to: 'yes' }, { seed: 3, score: 11, to: 'no' },
      { seed: 4, score: 48, to: 'no' }, { seed: 5, score: 85, to: 'yes' },
    ] } }]);
  });
}
