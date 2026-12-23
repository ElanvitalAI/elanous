import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios as cosScenarios } from './GOAL-RAIL-START-OWN-SLOT-PROOF.js';
import { simWorldScenarios as deskScenarios } from './DESK-OWN-CPU-SHARE.js';
import { simWorldScenarios as factsScenarios } from './FACTS-OWN-CPU-SHARE.js';

const root = resolve(import.meta.dir, '../../../..');

const SCENES: { id: string; file: string; scenarios: readonly SimWorldScenario[] }[] = [
  { id: 'GOAL-RAIL-START-OWN-SLOT-PROOF', file: 'GOAL-RAIL-START-OWN-SLOT-PROOF', scenarios: cosScenarios },
  { id: 'DESK-OWN-CPU-SHARE', file: 'DESK-OWN-CPU-SHARE', scenarios: deskScenarios },
  { id: 'FACTS-OWN-CPU-SHARE', file: 'FACTS-OWN-CPU-SHARE', scenarios: factsScenarios },
];

for (const entry of SCENES) {
  test(`supervisors/${entry.id} is registered in pack and expect`, () => {
    const ref = `supervisors/${entry.id}`;
    expect(simWorldScenes('supervisors')?.has(entry.id)).toBe(true);
    expect(sceneModule('supervisors', entry.id)).toBe(`src/ux-sim/sim-world/supervisors/${entry.file}.ts`);
    const pack = parse(readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${entry.file}.yaml`), 'utf8')) as {
      scenarios?: { id: string }[];
    };
    expect(pack.scenarios?.some(s => s.id === entry.id)).toBe(true);
    const exp = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${entry.file}.json`), 'utf8')) as {
      entries?: Record<string, { expect?: string }>;
    };
    expect(exp.entries?.[ref]?.expect).toBe('green');
  });

  test(`supervisors/${entry.id} runs green`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), `proof-${entry.id.toLowerCase()}-`));
    const events: { kind: string; data: unknown }[] = [];
    try {
      const ctx = {
        world: 'supervisors',
        scenarioId: entry.id,
        seed: 1,
        engine: 'graph',
        universeRoot,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      const scenario = entry.scenarios.find(s => s.id === entry.id)!;
      const result = await scenario.run(ctx);
      expect(result, JSON.stringify(events)).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 60_000);
}
