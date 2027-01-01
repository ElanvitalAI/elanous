import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/rebuild-pr-66309-proof.js';

const SCENARIO = 'REBUILD-PR-66309-PROOF';

test('the PR 66309 rebuild proof is registered and runs on both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([SCENARIO]);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/rebuild-pr-66309-proof.yaml', 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id: SCENARIO, module: 'src/ux-sim/sim-world/supervisors/rebuild-pr-66309-proof.ts' }],
  });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/rebuild-pr-66309-proof.json', 'utf8'));
  expect(table.entries[`supervisors/${SCENARIO}`].expect).toBe('green');

  const root = mkdtempSync(join(tmpdir(), 'rebuild-pr-66309-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'both', only: SCENARIO,
      stateRoot: root, runId: 'rebuild-pr-66309', expectBaseFile: null, isolate: 'inline',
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
