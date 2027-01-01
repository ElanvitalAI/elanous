import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simCli } from '../../in-process-cli.js';
import { formatDupResolution, resolveDupScenes } from '../pack-dup-resolve.js';
import { simPackCollisions } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';

test('ops device frames pack runs the real scene and green expectation', async () => {
  const pack = parse(readFileSync('src/ux-sim/worlds/packs/ops/design-device-frames-ui.yaml', 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'ops', scenarios: [{ id: 'DESIGN-DEVICE-FRAMES-UI', module: 'src/ux-sim/sim-world/ops/design-device-frames-ui.ts' }] });
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/ops/design-device-frames-ui.json', 'utf8'));
  expect(expected.schema).toBe(1);
  expect(expected.entries['ops/DESIGN-DEVICE-FRAMES-UI'].expect).toBe('green');
  const result = await simCli(['sim', 'run', 'ops/DESIGN-DEVICE-FRAMES-UI', '--cell', 'DESIGN-DEVICE-FRAMES-UI', '--seeds', '1..3'], { mode: 'spawn', allowPaths: [['sim', 'run']], timeoutMs: 120_000 });
  expect(result.stderr + result.stdout).toContain('GREEN ops:ops/DESIGN-DEVICE-FRAMES-UI');
  expect(result.exitCode).toBe(0);
}, 130_000);

test('desktop device frames pack is obsolete under single-owner pack contract', async () => {
  expect(simPackCollisions(DEFAULT_SIM_WORLD_PACK_ROOT).filter((c) => c.id === 'DESIGN-DEVICE-FRAMES-UI')).toEqual([]);
  const tempRoot = mkdtempSync(join(tmpdir(), 'device-frames-dup-'));
  try {
    mkdirSync(join(tempRoot, 'packs/ops'), { recursive: true });
    mkdirSync(join(tempRoot, 'packs/desktop'), { recursive: true });
    mkdirSync(join(tempRoot, 'expect/ops'), { recursive: true });
    writeFileSync(join(tempRoot, 'packs/ops/design-device-frames-ui.yaml'), readFileSync('src/ux-sim/worlds/packs/ops/design-device-frames-ui.yaml', 'utf8'));
    writeFileSync(join(tempRoot, 'expect/ops/design-device-frames-ui.json'), readFileSync('src/ux-sim/worlds/expect/ops/design-device-frames-ui.json', 'utf8'));
    const desktopPack = join(tempRoot, 'packs/desktop/design-device-frames-ui.yaml');
    writeFileSync(desktopPack, 'schema: 1\nworld: desktop\nscenarios:\n  - id: DESIGN-DEVICE-FRAMES-UI\n    module: src/ux-sim/sim-world/ops/design-device-frames-ui.ts\n');
    const resolutions = resolveDupScenes(tempRoot, new Set([desktopPack]));
    expect(resolutions).toHaveLength(1);
    expect(resolutions[0]?.verdict).toBe('drop-registration');
    expect(formatDupResolution(resolutions[0]!)).toContain('drop-registration');
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
  const desktopRun = await simCli(['sim', 'run', 'desktop/DESIGN-DEVICE-FRAMES-UI', '--cell', 'DESIGN-DEVICE-FRAMES-UI', '--seeds', '1'], { mode: 'spawn', allowPaths: [['sim', 'run']], timeoutMs: 120_000 });
  expect(desktopRun.exitCode).toBe(1);
  expect(desktopRun.stderr + desktopRun.stdout).toContain('desktop has no pack shard or scene named DESIGN-DEVICE-FRAMES-UI');
}, 130_000);
