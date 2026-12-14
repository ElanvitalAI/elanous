import { expect, test } from 'bun:test';
import { simCli } from '../../in-process-cli.js';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

for (const world of ['ops', 'desktop'] as const) {
  test(`${world} device frames pack runs the real scene and green expectation`, async () => {
    const pack = parse(readFileSync(`src/ux-sim/worlds/packs/${world}/design-device-frames-ui.yaml`, 'utf8'));
    expect(pack).toEqual({ schema: 1, world, scenarios: [{ id: 'DESIGN-DEVICE-FRAMES-UI', module: 'src/ux-sim/sim-world/ops/design-device-frames-ui.ts' }] });
    const expected = JSON.parse(readFileSync(`src/ux-sim/worlds/expect/${world}/design-device-frames-ui.json`, 'utf8'));
    expect(expected.schema).toBe(1);
    expect(expected.entries[`${world}/DESIGN-DEVICE-FRAMES-UI`].expect).toBe('green');
    const result = await simCli(['sim', 'run', `${world}/DESIGN-DEVICE-FRAMES-UI`, '--cell', 'DESIGN-DEVICE-FRAMES-UI', '--seeds', '1..3'], { mode: 'spawn', allowPaths: [['sim', 'run']], timeoutMs: 120_000 });
    expect(result.stderr + result.stdout).toContain(`GREEN ${world}:${world}/DESIGN-DEVICE-FRAMES-UI`);
    expect(result.exitCode).toBe(0);
  }, 130_000);
}
