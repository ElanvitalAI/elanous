import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-45769-PROOF.js';

test('PR 45769 proof keeps AUTOPSY-PR-DUPLICATE green and gates landing on same-head green receipt', async () => {
  const pack = readFileSync('src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-45769-PROOF.yaml', 'utf8');
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-45769-PROOF.json', 'utf8'));
  expect(pack).toContain('id: GOAL-LAND-REPAIR-45769-PROOF');
  expect(expected.entries['supervisors/GOAL-LAND-REPAIR-45769-PROOF'].expect).toBe('green');

  const universeRoot = mkdtempSync(join(tmpdir(), 'land-45769-'));
  const outcomes: string[] = [];
  try {
    const recorder = {
      event: (name: string, data: { outcome?: string }) => {
        if (name === 'land-repair.45769' && data.outcome) outcomes.push(data.outcome);
      },
    };
    const result = await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder } as never);
    expect(result).toEqual({ ok: true });
    expect(outcomes).toEqual(['green', 'wrong-head', 'red', 'conflict', 'review-fail']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
