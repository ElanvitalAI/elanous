// GRAPH-PR-TRIAGE — kernel-free run on both engines, seeds 1–5 (same code the kernel runs via `sim world run graph --engine both`).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { simWorldScenarios } from './graph-pr-triage.js';
import expectTable from '../../worlds/expect/graph.json';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('GRAPH-PR-TRIAGE is listed in the graph pack and green in the expect table', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['GRAPH-PR-TRIAGE']);
  const pack = parseYaml(readFileSync(join(import.meta.dir, '../../worlds/sim-world-graph.yaml'), 'utf8')) as { scenarios: Array<{ id: string; module: string }> };
  expect(pack.scenarios.filter(r => r.module === 'src/ux-sim/sim-world/graph/graph-pr-triage.ts').map(r => r.id)).toEqual(['GRAPH-PR-TRIAGE']);
  expect((expectTable as { entries: Record<string, { expect: string }> }).entries['graph/GRAPH-PR-TRIAGE']?.expect).toBe('green');
});

for (const engine of ['graph', 'legacy'] as const) {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`GRAPH-PR-TRIAGE on ${engine} · seed ${seed}: one class per PR · no close without the cell · no PR handled twice`, async () => {
      const universeRoot = mkdtempSync(join(tmpdir(), `gpt-${engine}-${seed}-`)); roots.push(universeRoot);
      const events: Array<{ k: string; d: { engine: string; seed: number; blindCloses: number; run1: Record<string, number> } }> = [];
      const ctx = { world: 'graph', scenarioId: 'GRAPH-PR-TRIAGE', seed, engine, universeRoot,
        recorder: { event: (k: string, d: never) => { events.push({ k, d }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } };
      expect(await simWorldScenarios[0]!.run(ctx as never)).toEqual({ ok: true });
      expect(events.map(e => [e.k, e.d.engine, e.d.seed, e.d.blindCloses])).toEqual([['graph-pr-triage:seed', engine, seed, 0]]);
      for (const cls of ['ready', 'pregate', 'incident', 'close', 'candidate']) expect(events[0]!.d.run1[cls]).not.toBe(0);
    }, 30_000); // 출처: R-TST36 — three runGraph passes over a ~15-PR synthetic world with disk receipts; Bun's 5 s default is the cold-Pod risk named in TEST-INTERFERENCE-RATCHET.
  }
}
