import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { loadSimWorldPack, simPackCollisions } from './sim-world/pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from './sim-world/world-registry.js';

const id = 'GOAL-FU-MAIN-FDA77235F18D5FB08EBC-PROOF';
const modulePath = 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-FDA77235F18D5FB08EBC-PROOF.ts';

test('registered harvest typecheck proof runs on both engines without pack collision', async () => {
  const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/GOAL-FU-MAIN-FDA77235F18D5FB08EBC-PROOF.yaml', 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id, module: modulePath }] });
  expect(loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.filter(s => s.id === id)).toEqual([{ id, module: modulePath }]);
  expect(simPackCollisions(DEFAULT_SIM_WORLD_PACK_ROOT).filter(c => c.id === id)).toEqual([]);
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/GOAL-FU-MAIN-FDA77235F18D5FB08EBC-PROOF.json', 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'fda-type-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'fda-type-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240_000);

test('compiler worker rejects broken input instead of reporting a clean check', async () => {
  const child = Bun.spawn([process.execPath, modulePath], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  child.stdin.write('{broken');
  child.stdin.end();
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect(exitCode).not.toBe(0);
  expect(stdout).toBe('');
  expect(stderr.length).toBeGreaterThan(0);
});
