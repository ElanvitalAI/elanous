import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './CHOSEN-MODEL-IS-USED.js';

const ID = 'CHOSEN-MODEL-IS-USED';
const MODULE = 'src/ux-sim/sim-world/supervisors/CHOSEN-MODEL-IS-USED.ts';

test('CHOSEN-MODEL-IS-USED resolves in supervisors world and expects green', () => {
  const registered = simWorldScenes('supervisors');
  expect(registered?.has(ID)).toBe(true);
  expect(sceneModule('supervisors', ID)).toBe(MODULE);
  const expectJson = JSON.parse(readFileSync(resolve(import.meta.dir, `../../worlds/expect/supervisors/${ID}.json`), 'utf8'));
  expect(expectJson.entries[`supervisors/${ID}`]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(ID);
});

test(simWorldScenarios[0]!.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-chosen-model-'));
  try {
    const events: unknown[] = [];
    const ctx = { universeRoot, seed: 1, recorder: { event: (_k: string, d: unknown) => events.push(d) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.length).toBeGreaterThan(0);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
