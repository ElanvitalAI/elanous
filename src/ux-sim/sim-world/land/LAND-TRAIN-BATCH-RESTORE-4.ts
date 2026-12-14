import { fileURLToPath } from 'node:url';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-TRAIN-BATCH-RESTORE-4',
  title: 'Run the actual ten batch train scenes',
  async run(ctx) {
    const child = Bun.spawn(sceneChildTestCommand(['--timeout', '60000', 'src/land-graph/train/batch-scenes.sim.test.ts']), {
      cwd: fileURLToPath(new URL('../../../../', import.meta.url)),
      env: sceneChildTestEnv(), stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    const output = stdout + stderr;
    const counts = output.match(/\b(\d+) pass\s+(\d+) fail\b/);
    const pass = counts ? Number(counts[1]) : 0;
    const fail = counts ? Number(counts[2]) : -1;
    ctx.recorder.event('land.batch-scenes.executed', { exit, pass, fail, output });
    return exit === 0 && pass >= 12 && fail === 0 ? { ok: true } : { ok: false, diff: output };
  },
}];
