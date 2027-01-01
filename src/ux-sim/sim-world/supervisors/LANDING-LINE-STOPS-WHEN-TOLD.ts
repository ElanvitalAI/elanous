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
    // Three programs that share nothing: side by side they take as long as the longest one. One after the other, twice (the replay), they took 23 s of the
    // 30 s of the test on an idle server, and ran past it on a busy one (12-28). Every one is waited for and any red is the answer, in the order of the list.
    const red = (await Promise.all(files.map(async file => {
      const child = Bun.spawn([process.execPath, 'test', file], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      return code === 0 ? null : `${file} exited ${code}\n${stdout}\n${stderr}`;
    }))).filter(error => error !== null);
    if (red.length) return { ok: false, error: red.join('\n') };
    return { ok: true };
  },
}];
