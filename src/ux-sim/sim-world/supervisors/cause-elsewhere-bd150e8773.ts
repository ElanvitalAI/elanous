import { REPO_ROOT } from '../../elan-sim/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-BD150E8773',
  title: 'Hourly ordinary starvation turns the trigger gate RED with an incident',
  async run(ctx) {
    const child = Bun.spawn([
      process.execPath, 'test', 'src/ux-sim/elan-sim/worlds/trigger-share.sim.test.ts',
      '-t', '#45212/#45324 shape',
    ], { cwd: REPO_ROOT, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    const [exit, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    const output = stdout + stderr;
    const passed = exit === 0 && /\b1 pass\b/u.test(output) && /\b3 expect\(\) calls\b/u.test(output);
    ctx.recorder.event('trigger-share.cause-elsewhere', { exit, output });
    return passed ? { ok: true } : simWorldFailure(`Target regression test did not pass: exit=${exit}\n${output}`);
  },
}];
