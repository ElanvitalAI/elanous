// Changes: tests only — the cell repairs top-level test isolation, not the production nesting boundary.
// Exercise the actual worker test entry from both top-level and subagent environments.
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const causeScene: SimWorldScenario = {
  id: 'CAUSE-ELSEWHERE-CCA963E381',
  title: 'Top-level Agent worker tests ignore inherited subagent depth',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const file = 'src/nexus/worker-registry/agent-worker.sim.test.ts';
    for (const depth of [undefined, '0', '1']) {
      const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: ctx.universeRoot };
      if (depth === undefined) delete env.ELANOUS_SUBAGENT_DEPTH;
      else env.ELANOUS_SUBAGENT_DEPTH = depth;
      const child = Bun.spawn([process.execPath, 'test', file], {
        cwd: repo,
        env,
        stdout: 'pipe', stderr: 'pipe',
      });
      const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      if (exit !== 0 || !/\b[1-9]\d* pass\b/.test(stderr) || !stderr.includes('0 fail'))
        return { ok: false, reason: `worker tests failed at inherited depth ${depth}`, diff: `${stdout}\n${stderr}` };
    }
    // The production nesting boundary must still refuse a real subagent launch.
    const child = Bun.spawn([process.execPath, 'test', 'src/skills/tools/agent-overflow.test.ts', '-t', 'a process marked ELANOUS_SUBAGENT_DEPTH=1'], {
      cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (exit !== 0 || !stderr.includes('1 pass') || !stderr.includes('0 fail'))
      return { ok: false, reason: 'subagent nesting boundary failed', diff: `${stdout}\n${stderr}` };
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  causeScene,
  { ...causeScene, id: 'GOAL-LAND-REPAIR-65005-PROOF' },
];
