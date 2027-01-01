import type { SimWorldScenario } from '../types.js';

// Drive the production stream handler with fake brains and isolated session storage.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STOP-ENDS-THE-ANSWER-AT-THE-SERVICE',
  title: 'Stop an active streaming answer',
  async run(ctx) {
    const proc = Bun.spawn({
      cmd: [process.execPath, 'test', 'src/nexus/api/stream-stop.test.ts', 'src/nexus/api/webchat-reentry-resume.test.ts', 'apps/pwa/src/components/chat/ChatLayout.stream-stop.test.tsx'],
      cwd: process.cwd(),
      env: { ...process.env, HOME: ctx.universeRoot, TMPDIR: ctx.universeRoot },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
    ]);
    const output = stdout + stderr;
    if (exit !== 0 || !output.includes('7 pass') || !output.includes('0 fail')) {
      return { ok: false, diff: `Stream stop tests failed: exit ${exit}: ${output}` };
    }
    ctx.recorder.event('nexus.stream.stop.tests', { passed: 7, failed: 0 });
    return { ok: true };
  },
}];
