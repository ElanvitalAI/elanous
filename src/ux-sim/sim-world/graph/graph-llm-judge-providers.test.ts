// JEV-AS-LLM-JUDGE-PROVIDER — kernel-free run on both engines (same code the kernel runs via `sim world run graph --engine both`).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { simWorldScenarios } from './graph-llm-judge-providers.js';
import expectTable from '../../worlds/expect/graph.json';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('GRAPH-LLM-JUDGE-PROVIDERS is listed in the graph pack and green in the expect table', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['GRAPH-LLM-JUDGE-PROVIDERS']);
  const pack = parseYaml(readFileSync(join(import.meta.dir, '../../worlds/sim-world-graph.yaml'), 'utf8')) as { scenarios: Array<{ id: string; module: string }> };
  expect(pack.scenarios.filter(r => r.module === 'src/ux-sim/sim-world/graph/graph-llm-judge-providers.ts').map(r => r.id)).toEqual(['GRAPH-LLM-JUDGE-PROVIDERS']);
  expect((expectTable as { entries: Record<string, { expect: string }> }).entries['graph/GRAPH-LLM-JUDGE-PROVIDERS']?.expect).toBe('green');
});

for (const engine of ['graph', 'legacy'] as const) {
  test(`GRAPH-LLM-JUDGE-PROVIDERS on ${engine}: jev and solar each judge seeds 1–5 to the oracle; failures hand off alone`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), `gljp-${engine}-`)); roots.push(universeRoot);
    const events: Array<{ k: string; d: { engine: string; rows: Array<Record<string, unknown>> } }> = [];
    const ctx = { world: 'graph', scenarioId: 'GRAPH-LLM-JUDGE-PROVIDERS', seed: 1, engine, universeRoot,
      recorder: { event: (k: string, d: never) => { events.push({ k, d }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } };
    expect(await simWorldScenarios[0]!.run(ctx as never)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
    const rows = events[0]!.d.rows;
    const judged = rows.filter(r => r.failing === false).map(r => `${r.seed}:${r.provider}:${r.choice}@${r.probability}`);
    expect(judged).toEqual([
      '1:jev:review@0.9', '1:solar:continue@0.8', '2:jev:continue@0.8', '2:solar:review@0.65', '3:jev:review@0.7', '3:solar:review@0.9',
      '4:jev:continue@0.65', '4:solar:continue@0.55', '5:jev:review@0.6', '5:solar:continue@0.7',
    ]);
    const failed = rows.filter(r => r.failing === true);
    expect(failed).toHaveLength(10);
    for (const r of failed) expect(r).toMatchObject({ outcome: 'handoff', calls: [r.provider] });
    expect(rows.at(-1)).toEqual({ default: 'solar', outcome: 'handoff', error: 'shared-transport-pending' });
  });
}
