// CAUSE-ELSEWHERE-AE69156995 — the actual RunPod suite under an unavailable signing key.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-AE69156995',
  title: 'RunPod snapshot test works with host signing enabled',
  async run(ctx) {
    const config = join(ctx.universeRoot, 'gitconfig');
    writeFileSync(config, '[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = /bin/false\n');
    const result = spawnSync(process.execPath, ['test', 'src/ux-sim/sim-world/desktop/atelier-engine-runpod.sim.test.ts'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: '0', TMPDIR: ctx.universeRoot },
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('runpod.signing-suite', { status: result.status, output });
    if (result.status !== 0 || !output.includes('2 pass') || !output.includes('0 fail')) {
      return simWorldFailure(output, 'C1/E1/U1: both real RunPod tests must pass with host signing enabled and no signing access');
    }
    return { ok: true };
  },
}];
