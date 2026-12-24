// Run the actual train simulations, not a second implementation of the landing rules.
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/land-graph/train/batch-restore.sim.test.ts',
  'src/land-graph/train/verify-transient.sim.test.ts',
  'src/land-graph/train/pretsc-one-per-host.sim.test.ts',
];

export const simWorldScenarios = [{
  id: 'LANDING-LINE-STOPS-WHEN-TOLD',
  async run() {
    for (const file of files) {
      const child = Bun.spawn([process.execPath, 'test', file], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      if (code !== 0) return { ok: false, error: `${file} exited ${code}\n${stdout}\n${stderr}` };
    }
    return { ok: true };
  },
}];
