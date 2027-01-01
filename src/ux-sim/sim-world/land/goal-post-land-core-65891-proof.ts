import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { simCli } from '../../in-process-cli.js';
import { formatDupResolution, resolveDupScenes } from '../pack-dup-resolve.js';
import { simPackCollisions } from '../pack-loader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-65891-PROOF',
  title: 'Desktop device frames duplicate is obsolete under single-owner contract and ops canonical runs green',
  async run(ctx) {
    const cwd = resolve(import.meta.dir, '../../../..');
    const opsPackPath = resolve(cwd, 'src/ux-sim/worlds/packs/ops/design-device-frames-ui.yaml');
    const opsExpectPath = resolve(cwd, 'src/ux-sim/worlds/expect/ops/design-device-frames-ui.json');
    const opsPack = parse(readFileSync(opsPackPath, 'utf8'));
    const opsExpect = JSON.parse(readFileSync(opsExpectPath, 'utf8'));
    if (JSON.stringify(opsPack) !== JSON.stringify({ schema: 1, world: 'ops', scenarios: [{ id: 'DESIGN-DEVICE-FRAMES-UI', module: 'src/ux-sim/sim-world/ops/design-device-frames-ui.ts' }] })) {
      return simWorldFailure('ops pack differs from canonical scene', JSON.stringify(opsPack));
    }
    if (opsExpect.schema !== 1 || opsExpect.entries?.['ops/DESIGN-DEVICE-FRAMES-UI']?.expect !== 'green') {
      return simWorldFailure('ops expectation is not green', JSON.stringify(opsExpect));
    }
    const liveCollisions = simPackCollisions(DEFAULT_SIM_WORLD_PACK_ROOT).filter((c) => c.id === 'DESIGN-DEVICE-FRAMES-UI');
    if (liveCollisions.length !== 0) {
      return simWorldFailure('unexpected duplicate registration on live packs', JSON.stringify(liveCollisions));
    }

    const dupRoot = join(ctx.universeRoot, 'dup-pack-root');
    mkdirSync(join(dupRoot, 'packs/ops'), { recursive: true });
    mkdirSync(join(dupRoot, 'packs/desktop'), { recursive: true });
    mkdirSync(join(dupRoot, 'expect/ops'), { recursive: true });
    writeFileSync(join(dupRoot, 'packs/ops/design-device-frames-ui.yaml'), readFileSync(opsPackPath, 'utf8'));
    writeFileSync(join(dupRoot, 'expect/ops/design-device-frames-ui.json'), readFileSync(opsExpectPath, 'utf8'));
    const desktopPack = join(dupRoot, 'packs/desktop/design-device-frames-ui.yaml');
    writeFileSync(desktopPack, 'schema: 1\nworld: desktop\nscenarios:\n  - id: DESIGN-DEVICE-FRAMES-UI\n    module: src/ux-sim/sim-world/ops/design-device-frames-ui.ts\n');
    const resolutions = resolveDupScenes(dupRoot, new Set([desktopPack]));
    if (resolutions.length !== 1 || resolutions[0]?.verdict !== 'drop-registration') {
      return simWorldFailure('desktop duplicate was not rejected as drop-registration', JSON.stringify(resolutions));
    }
    ctx.recorder.event('single-owner-contract', { verdict: resolutions[0].verdict, formatted: formatDupResolution(resolutions[0]) });

    // source: src/ux-sim/sim-world/ops/design-device-frames-ui.test.ts
    const desktopRun = await simCli(['sim', 'run', 'desktop/DESIGN-DEVICE-FRAMES-UI', '--cell', 'DESIGN-DEVICE-FRAMES-UI', '--seeds', '1'], {
      mode: 'spawn', allowPaths: [['sim', 'run']], cwd, stateRoot: resolve(ctx.universeRoot, 'desktop'), env: { TMPDIR: ctx.universeRoot }, timeoutMs: 120_000,
    });
    ctx.recorder.event('desktop-obsolete-entry', { exitCode: desktopRun.exitCode, output: desktopRun.stdout + desktopRun.stderr });
    if (desktopRun.exitCode !== 1 || !(desktopRun.stdout + desktopRun.stderr).includes('desktop has no pack shard or scene named DESIGN-DEVICE-FRAMES-UI')) {
      return simWorldFailure('desktop entry did not fail as obsolete', desktopRun.stdout + desktopRun.stderr);
    }

    // source: src/ux-sim/sim-world/ops/design-device-frames-ui.test.ts
    const opsRun = await simCli(['sim', 'run', 'ops/DESIGN-DEVICE-FRAMES-UI', '--cell', 'DESIGN-DEVICE-FRAMES-UI', '--seeds', '1'], {
      mode: 'spawn', allowPaths: [['sim', 'run']], cwd, stateRoot: resolve(ctx.universeRoot, 'ops'), env: { TMPDIR: ctx.universeRoot }, timeoutMs: 120_000,
    });
    ctx.recorder.event('ops-canonical-entry', { exitCode: opsRun.exitCode, output: opsRun.stdout + opsRun.stderr });
    if (opsRun.exitCode !== 0 || !opsRun.stdout.includes('GREEN ops:ops/DESIGN-DEVICE-FRAMES-UI') || !opsRun.stdout.includes('pass 1/1')) {
      return simWorldFailure('ops canonical scene did not pass', opsRun.stdout + opsRun.stderr);
    }
    return { ok: true };
  },
}];
