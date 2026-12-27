import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/supervisors/GOAL-RTCU-CARD-PROCESS-REPLAY-VIEW-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-RTCU-NEEDS-HUMAN-ONE-THING-CARD-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/rtcu-chat-voice-screen-next.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/rtcu-layer-badge-on-card.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-live-sweep.sim.test.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-460F2DBB397F-PROOF',
  title: 'Five scenario contexts satisfy the product reader contract',
  async run(ctx) {
    const tests = spawnSync(process.execPath, ['test', ...files], { cwd: root, env: { ...process.env, TMPDIR: ctx.universeRoot }, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    const output = tests.stdout + tests.stderr;
    if (tests.error || tests.signal || tests.status !== 0 || !/\b9 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`scenario tests failed: ${tests.error?.message ?? tests.signal ?? output.slice(-5000)}`, 'scenario-tests');
    }
    ctx.recorder.event('main-types.scenario-tests', { passed: 9, failed: 0 });
    const project = join(ctx.universeRoot, 'tsconfig.json');
    writeFileSync(project, JSON.stringify({ extends: join(root, 'tsconfig.json'), compilerOptions: { typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')] }, include: [], files: files.map(file => join(root, file)) }));
    const result = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', project, '--noEmit', '--pretty', 'false'], { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    if (result.error || result.signal || result.status !== 0) return simWorldFailure(`typecheck failed: ${result.error?.message ?? result.signal ?? (result.stdout + result.stderr).slice(0, 5000)}`, 'scenario-context-typecheck');
    ctx.recorder.event('main-types.scenario-contexts', { files: 5, status: 0 });
    return { ok: true };
  },
}];
