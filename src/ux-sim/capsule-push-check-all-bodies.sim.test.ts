import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('registered capsule push scene rechecks both bodies', async () => {
  const pack = readFileSync(join(import.meta.dir, 'worlds/packs/supervisors/capsule-push-check-all-bodies.yaml'), 'utf8');
  const expectations = JSON.parse(readFileSync(join(import.meta.dir, 'worlds/expect/supervisors/capsule-push-check-all-bodies.json'), 'utf8'));
  expect(pack).toContain('id: CAPSULE-PUSH-CHECK-ALL-BODIES');
  expect(pack).toContain('module: src/ux-sim/sim-world/supervisors/capsule-push-check-all-bodies.ts');
  expect(expectations.entries['supervisors/CAPSULE-PUSH-CHECK-ALL-BODIES'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'capsule-push-scene-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'capsule-push-check', worldId: 'supervisors', only: 'CAPSULE-PUSH-CHECK-ALL-BODIES', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
