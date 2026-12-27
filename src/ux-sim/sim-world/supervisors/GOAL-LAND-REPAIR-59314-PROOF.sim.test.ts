import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { productReader } from '../product-files.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-59314-PROOF.js';

test('PR 59314 proof runs the launcher and landing cases', async () => {
  const pack = readFileSync('src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-59314-PROOF.yaml', 'utf8');
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-59314-PROOF.json', 'utf8'));
  expect(pack).toContain('id: GOAL-LAND-REPAIR-59314-PROOF');
  expect(expected.entries['supervisors/GOAL-LAND-REPAIR-59314-PROOF'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-59314-'));
  const outcomes: string[] = [];
  try {
    const recorder = { event: (name: string, data: { outcome?: string }) => { if (name === 'land-repair.59314' && data.outcome) outcomes.push(data.outcome); } };
    const files = new Set<string>();
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder, readProduct: productReader(process.cwd(), recorder as never, files) } as never);
    expect([...files]).toEqual(['bin/elanous.cjs']);
    expect(result).toEqual({ ok: true });
    expect(outcomes).toEqual(['green', 'red', 'wrong-head', 'review-fail']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
