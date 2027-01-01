// HQ-STANDBY-READINESS — kernel-free run on both engines (same code the kernel runs via `sim world run graph --engine both`).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { simWorldScenarios } from './hq-standby-readiness.js';
import expectTable from '../../worlds/expect/graph.json';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('HQ-STANDBY-READINESS is listed in the graph pack and green in the expect table', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['HQ-STANDBY-READINESS']);
  const pack = parseYaml(readFileSync(join(import.meta.dir, '../../worlds/sim-world-graph.yaml'), 'utf8')) as { scenarios: Array<{ id: string; module: string }> };
  expect(pack.scenarios.filter(r => r.module === 'src/ux-sim/sim-world/graph/hq-standby-readiness.ts').map(r => r.id)).toEqual(['HQ-STANDBY-READINESS']);
  expect((expectTable as { entries: Record<string, { expect: string }> }).entries['graph/HQ-STANDBY-READINESS']?.expect).toBe('green');
});

for (const engine of ['graph', 'legacy'] as const) {
  for (const seed of [1, 3]) {
    test(`HQ-STANDBY-READINESS on ${engine} seed ${seed}: open once · quiet · resolve ⊕ recovery · 연습 red · Sun 05:30 drill · green again`, async () => {
      const universeRoot = mkdtempSync(join(tmpdir(), `hqr-${engine}-`)); roots.push(universeRoot);
      const events: Array<{ k: string; d: unknown }> = [];
      const ctx = { world: 'graph', scenarioId: 'HQ-STANDBY-READINESS', seed, engine, universeRoot,
        recorder: { event: (k: string, d: unknown) => { events.push({ k, d }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } };
      expect(await simWorldScenarios[0]!.run(ctx as never)).toEqual({ ok: true });
      expect(events).toEqual([{ k: 'hq-standby:readiness', d: { engine, seed, rows: [
        { step: 1, red: ['지연'], lag: 'alert', incident: 'opened' },
        { step: 2, red: ['지연'], lag: 'quiet', incident: 'merged' },
        { step: 3, red: [], lag: 'recover', incident: 'resolved' },
        { step: 4, red: ['연습'], lag: 'none', incident: 'opened' },
        { step: 5, situation: 'hq_standby', verdict: 'not-ready', red: ['연습'] },
        { step: 6, fired: ['Sun 05:30'], promotes: 1, wayBack: 'way_back=«not started: the takeover named no test world»' },
        { step: 7, red: [], lag: 'none', incident: 'resolved' },
      ] } }]);
    });
  }
}
