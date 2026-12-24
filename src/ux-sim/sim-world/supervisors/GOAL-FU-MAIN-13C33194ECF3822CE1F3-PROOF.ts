import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const target = 'src/ux-sim/sim-world/desktop/org-code-batch.test.ts';
const scene = 'ORG-CODE-BATCH-AUTH-CONCURRENT';
const id = 'GOAL-FU-MAIN-13C33194ECF3822CE1F3-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Concurrent org-code redeem regression and its mutation',
  async run(ctx) {
    const live = spawnSync(process.execPath, ['test', target], { encoding: 'utf8', timeout: 60000 });
    const liveOutput = `${live.stdout ?? ''}\n${live.stderr ?? ''}`;
    if (live.error || live.status !== 0 || !/\b3 pass\b/.test(liveOutput) || !/\b0 fail\b/.test(liveOutput))
      return { ok: false, diff: `Current regression test did not pass: ${live.error?.message ?? live.status}\n${liveOutput}` };

    // An isolated copy of the actual scenario restores the former assertion, not the live checkout.
    const root = join(ctx.universeRoot, 'mutation');
    const desktop = join(root, 'src/ux-sim/sim-world/desktop');
    mkdirSync(desktop, { recursive: true });
    for (const path of ['src/kit', 'src/nexus', 'apps']) symlinkSync(resolve(path), join(root, path), 'dir');
    const source = readFileSync('src/ux-sim/sim-world/desktop/org-code-batch.ts', 'utf8');
    const fixed = 'assert.deepEqual(attempts.map(r => r.status).sort(), [200, 429]);';
    if (source.split(fixed).length !== 2) return { ok: false, diff: 'Expected exactly one repaired assertion to mutate.' };
    writeFileSync(join(desktop, 'org-code-batch.ts'), source.replace(fixed, 'assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);'));
    writeFileSync(join(desktop, 'org-code-batch.test.ts'), readFileSync(target));
    const mutated = spawnSync(process.execPath, ['test', join(desktop, 'org-code-batch.test.ts')], { encoding: 'utf8', timeout: 60000 });
    const mutationOutput = `${mutated.stdout ?? ''}\n${mutated.stderr ?? ''}`;
    if (mutated.error || mutated.status !== 1 || !mutationOutput.includes(`(fail) ${scene}`)
      || !/\b2 pass\b/.test(mutationOutput) || !/\b1 fail\b/.test(mutationOutput)
      || !mutationOutput.includes('+   429') || !mutationOutput.includes('-   409'))
      return { ok: false, diff: `Expected the original assertion to fail on 429 versus 409: ${mutated.error?.message ?? mutated.status}\n${mutationOutput}` };
    ctx.recorder.event('org-code-batch.regression', { scene, current: '3 pass / 0 fail', mutation: '2 pass / 1 fail' });
    return { ok: true };
  },
}];
