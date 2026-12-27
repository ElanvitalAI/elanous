import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './core-findings-els-rest-e1.js';

test('ELS composition is registered and runs all preserved scenes on both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['CORE-FINDINGS-ELS-REST-E1']);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/els/core-findings-els-rest-e1.yaml', 'utf8'))).toEqual({
    schema: 1, world: 'els', scenarios: [{ id: 'CORE-FINDINGS-ELS-REST-E1', module: 'src/ux-sim/sim-world/els/core-findings-els-rest-e1.ts' }],
  });
  expect(JSON.parse(readFileSync('src/ux-sim/worlds/expect/els/core-findings-els-rest-e1.json', 'utf8')).entries['els/CORE-FINDINGS-ELS-REST-E1'].expect).toBe('green');
  const stateRoot = mkdtempSync(join(tmpdir(), 'els-rest-e1-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'els-rest-e1', worldId: 'els', only: 'CORE-FINDINGS-ELS-REST-E1', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict]), JSON.stringify(result.scenarios)).toEqual([
      ['legacy', 'green', 'pass', 'pass'], ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'preserved-scene').map(event => event.data)).toEqual([
        { name: 'SIDE-GIT-LABEL-STORM', ok: true },
        { name: 'GOAL-FLEET-REPAIR-CAPSULE-SHAPE-PROOF', ok: true },
        { name: 'POOL-ASSIGN-PICKS-BUSY-HAND', ok: true },
        { name: 'CORE-FINDINGS-ELS-REST-C1', ok: true },
      ]);
      expect(events.filter(event => event.kind === 'core-findings-els-rest-e1').map(event => event.data)).toEqual([{
        required: ['els/SIDE-GIT-LABEL-STORM', 'supervisors/GOAL-FLEET-REPAIR-CAPSULE-SHAPE-PROOF', 'supervisors/POOL-ASSIGN-PICKS-BUSY-HAND', 'els/CORE-FINDINGS-ELS-REST-C1'],
        allPreserved: true,
      }]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);
