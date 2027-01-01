import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('both Nexus scenarios survive the repair through the world kernel', async () => {
  const ids = ['GOAL-STOP-ENDS-THE-ANSWER-AT-THE-SERVICE-PROOF', 'GOAL-APP-PAGE-GOES-BACK-AND-SAYS-WHAT-RUNS-PROOF'];
  const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/nexus/build-sim-device.yaml', 'utf8')) as { scenarios: { id: string; module: string }[] };
  const allScenarios = pack.scenarios;
  pack.scenarios = allScenarios.filter(row => ids.includes(row.id));
  expect(pack.scenarios).toEqual(ids.map(id => ({ id, module: 'src/ux-sim/sim-world/nexus/build-sim-device.ts' })));
  expect(allScenarios).toEqual([
    { id: 'GOAL-STOP-ENDS-THE-ANSWER-AT-THE-SERVICE-PROOF', module: 'src/ux-sim/sim-world/nexus/build-sim-device.ts' },
    { id: 'NEXUS-APP-BUILD-SIM-DEVICE', module: 'src/ux-sim/sim-world/nexus/build-sim-device.ts' },
    { id: 'NEXUS-BUILD-SIM-DEVICE', module: 'src/ux-sim/sim-world/nexus/nexus-page-store-device.ts' },
    { id: 'NEXUS-GROW-PRESERVES-EXISTING-FOLDERS', module: 'src/ux-sim/sim-world/nexus/build-sim-device.ts' },
    { id: 'APP-FOLDER-IS-A-GIT-FOLDER-WITH-THE-HOOK', module: 'src/ux-sim/sim-world/nexus/APP-FOLDER-IS-A-GIT-FOLDER-WITH-THE-HOOK.ts' },
    { id: 'GOAL-APP-PAGE-GOES-BACK-AND-SAYS-WHAT-RUNS-PROOF', module: 'src/ux-sim/sim-world/nexus/build-sim-device.ts' },
  ]);
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/nexus/build-sim-device.json', 'utf8'));
  expect(ids.map(id => table.entries[`nexus/${id}`].expect)).toEqual(['green', 'green']);
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-65570-'));
  try {
    const result = await runSimWorlds({
      stateRoot, runId: 'repair-proof', worldId: 'supervisors',
      only: 'GOAL-LAND-REPAIR-65570-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120000); // source: #65570
