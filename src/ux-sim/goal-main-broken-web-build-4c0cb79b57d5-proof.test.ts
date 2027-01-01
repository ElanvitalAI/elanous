import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/goal-main-broken-web-build-4c0cb79b57d5-proof.js';

const SCENARIO = 'GOAL-MAIN-BROKEN-WEB-BUILD-4C0CB79B57D5-PROOF';

test('MAIN-BROKEN-WEB-BUILD-4C0CB79B57D5 proof runs through both supervisor world engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([SCENARIO]);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/goal-main-broken-web-build-4c0cb79b57d5-proof.yaml', 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id: SCENARIO, module: 'src/ux-sim/sim-world/supervisors/goal-main-broken-web-build-4c0cb79b57d5-proof.ts' }],
  });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-main-broken-web-build-4c0cb79b57d5-proof.json', 'utf8'));
  expect(table.entries[`supervisors/${SCENARIO}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'goal-main-broken-web-build-4c0cb79b57d5-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: SCENARIO,
      stateRoot: root,
      runId: 'goal-main-broken-web-build-4c0cb79b57d5',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null, null],
      ['graph', 'pass', null, null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240_000);
