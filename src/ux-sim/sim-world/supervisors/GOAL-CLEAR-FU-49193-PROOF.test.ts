import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-CLEAR-FU-49193-PROOF.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';

test('CLEAR-FU-49193 proof is registered and exercises harvest and replacement', async () => {
  expect(simWorldScenes('supervisors')?.has('GOAL-CLEAR-FU-49193-PROOF')).toBe(true);
  expect(sceneModule('supervisors', 'GOAL-CLEAR-FU-49193-PROOF')).toBe('src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.ts');
  const root = mkdtempSync(join(tmpdir(), 'clear-fu-proof-'));
  try {
    const ctx = { universeRoot: root, seed: 1, scenarioId: 'GOAL-CLEAR-FU-49193-PROOF', recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('E4 accepts both partial PR options and main target with cell', async () => {
  const root = mkdtempSync(join(tmpdir(), 'e4-merged-options-'));
  try {
    const head = '5b4331950b34e4edc2584011a58b9334926df49f';
    const path = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.test.ts';
    for (const [name, target] of [
      ['partial', { cell: 'SYNTH-E4-1', head, path }],
      ['complete', { cell: 'CLEAR-FU-49193', head, path }],
    ] as const) {
      expect(await exercise(join(root, name), 1, target)).toEqual({
        first: { runs: 1, breakerOpen: false, supply: 1, receipts: 1, verdict: 'scene-missing', counted: 0, signs: 0 },
        newHead: 'scene-missing', supplied: 'door-failed', supply: 2,
      });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('CLEAR-FU-49193 proof scene runs', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clear-fu-49193-'));
  try {
    const ctx = { universeRoot, seed: 1, engine: 'test', scenarioId: 'GOAL-CLEAR-FU-49193-PROOF', recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
