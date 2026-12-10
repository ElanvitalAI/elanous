import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { simCli } from '../../in-process-cli.js';

const root = resolve(import.meta.dir, '../../../..');
const scenes = [
  { id: 'CHECKLIST-LIST-SLIM', pack: 'src/ux-sim/worlds/packs/supervisors/checklist-list-slim.yaml', expected: 'src/ux-sim/worlds/expect/supervisors/checklist-list-slim.json', module: 'src/ux-sim/sim-world/supervisors/checklist-list-slim.ts' },
  { id: 'CHECKLIST-LIST-SLIM-EDGE', pack: 'src/ux-sim/worlds/packs/supervisors/checklist-list-slim-edge.yaml', expected: 'src/ux-sim/worlds/expect/supervisors/checklist-list-slim-edge.json', module: 'src/ux-sim/sim-world/supervisors/checklist-list-slim-edge.ts' },
];

for (const scene of scenes) {
  test(`SimKit product entry runs ${scene.id} against its pack and expectation`, async () => {
    const pack = parse(readFileSync(resolve(root, scene.pack), 'utf8'));
    expect(pack).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id: scene.id, module: scene.module }] });
    const expected = JSON.parse(readFileSync(resolve(root, scene.expected), 'utf8'));
    expect(expected.schema).toBe(1);
    expect(expected.entries[`supervisors/${scene.id}`].expect).toBe('green');
    // R-LIVE10: test CLI calls go through simCli (the single test-facing CLI door) — spawn mode for the real product entry
    const result = await simCli(['sim', 'run', `supervisors/${scene.id}`, '--seeds', '1', '--engine', 'legacy'], { mode: 'spawn', allowPaths: [['sim', 'run']], timeoutMs: 60_000 });
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain(`GREEN supervisors:supervisors/${scene.id}`);
  }, 90000);
}
