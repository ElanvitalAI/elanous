import type { SimWorldScenario } from '../types.js';

// Run the actual regression; the recorder keeps the tested checkout and raw test output.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-5AC9D3BDEC1936518831-PROOF',
  title: 'Spot implement role regression passes on the tested checkout',
  async run(ctx) {
    // Historical reproduction, not a fresh test result or a claim about today's main.
    ctx.recorder.event('spot-implement-role.baseline', {
      revision: '15f7d056be36d6bb082afcfeda49eb661263d85d',
      command: 'bun test src/res-graphs/spot-implement-role.sim.test.ts',
      failure: 'SPOT-IMPLEMENT-ROLE → green',
      summary: '5 pass\n1 fail',
    });
    const revision = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { stdout: 'pipe', stderr: 'pipe' });
    if (revision.exitCode !== 0) return { ok: false, reason: 'Cannot identify tested checkout', diff: revision.stderr.toString() };
    const child = Bun.spawn(['bun', 'test', 'src/res-graphs/spot-implement-role.sim.test.ts'], { stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const output = stdout + stderr;
    ctx.recorder.event('spot-implement-role.regression', { revision: revision.stdout.toString().trim(), exitCode: code, output });
    if (code !== 0 || !/\b6 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return { ok: false, reason: 'Focused regression did not pass all six checks', diff: output };
    }
    return { ok: true };
  },
}];
