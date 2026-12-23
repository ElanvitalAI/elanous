import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios as clearFu } from './GOAL-CLEAR-FU-49193-PROOF.js';
import { simWorldScenarios as slotFull } from './TRAIN-SLOT-FULL-SHORT-BENCH.js';
import { simWorldScenarios as unmeasured } from './UNMEASURED-DOES-NOT-HOLD.js';

const SCENES: readonly { id: string; scenarios: readonly SimWorldScenario[] }[] = [
  { id: 'TRAIN-SLOT-FULL-SHORT-BENCH', scenarios: slotFull },
  { id: 'GOAL-CLEAR-FU-49193-PROOF', scenarios: clearFu },
  { id: 'UNMEASURED-DOES-NOT-HOLD', scenarios: unmeasured },
];

for (const { id, scenarios } of SCENES) {
  test(`${id} resolves in supervisors pack and expect registry`, () => {
    const ref = `supervisors/${id}`;
    const mod = `src/ux-sim/sim-world/supervisors/${id}.ts`;
    const expectPath = resolve(import.meta.dir, `../../worlds/expect/supervisors/${id}.json`);
    const expectJson = JSON.parse(readFileSync(expectPath, 'utf8'));
    expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
    expect(sceneModule('supervisors', id)).toBe(mod);
    expect(expectJson.entries[ref]?.expect).toBe('green');
    expect(scenarios[0]!.id).toBe(id);
  });

  test(`${id} scene runs green`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), `sc109-${id}-`));
    try {
      const events: unknown[] = [];
      const ctx = { universeRoot, seed: 1, recorder: { event: (_k: string, d: unknown) => events.push(d) } } as unknown as SimWorldScenarioContext;
      expect(await scenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 60_000);
}
