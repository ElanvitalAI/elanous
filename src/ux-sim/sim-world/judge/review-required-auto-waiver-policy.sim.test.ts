import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('review waiver pack and expectation identify the actual green scene', () => {
  const worlds = resolve(import.meta.dir, '../../worlds');
  const pack = Bun.YAML.parse(readFileSync(join(worlds, 'packs/judge/review-required-auto-waiver-policy.yaml'), 'utf8'));
  expect(pack).toEqual({
    schema: 1,
    world: 'judge',
    scenarios: [{ id: 'REVIEW-REQUIRED-AUTO-WAIVER-POLICY', module: 'src/ux-sim/sim-world/judge/review-required-auto-waiver-policy.ts' }],
  });
  const expectation = JSON.parse(readFileSync(join(worlds, 'expect/judge/review-required-auto-waiver-policy.json'), 'utf8'));
  expect(expectation.entries['judge/REVIEW-REQUIRED-AUTO-WAIVER-POLICY'].expect).toBe('green');
});

test('review waiver scene is registered green and passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'review-waiver-sim-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const summary = await runSimWorlds({
      worldId: 'judge', seed: 1, engine: 'both', only: 'REVIEW-REQUIRED-AUTO-WAIVER-POLICY',
      expectBaseFile: null, runId: 'review-waiver-policy', stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline',
    });
    expect(summary.ok).toBe(true);
    expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
      ['REVIEW-REQUIRED-AUTO-WAIVER-POLICY', 'legacy', 'green', 'pass', 'pass'],
      ['REVIEW-REQUIRED-AUTO-WAIVER-POLICY', 'graph', 'green', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
