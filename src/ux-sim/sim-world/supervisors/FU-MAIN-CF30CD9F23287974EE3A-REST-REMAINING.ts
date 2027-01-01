import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-CF30CD9F23287974EE3A-REST-REMAINING';
const file = 'apps/pwa/src/components/terminal/XtermView.test.tsx';
const name = 'routes external and keyboard input through the same sender for its terminalId';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Terminal external and keyboard input share the real view sender',
  async run(ctx) {
    for (const [label, args, minimum] of [
      ['named regression', ['--test-name-pattern', name], 1],
      ['existing file regressions', [], 68],
    ] as const) {
      const child = Bun.spawn(['bun', 'test', file, ...args], { stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      const output = stdout + stderr;
      ctx.recorder.event('terminal-input-regression', { label, code, output });
      const passed = output.match(/(?:^|\n)\s*(\d+) pass\b/);
      const failed = output.match(/(?:^|\n)\s*(\d+) fail\b/);
      if (code !== 0 || !passed || Number(passed[1]) < minimum || !failed || Number(failed[1]) !== 0 || (label === 'named regression' && Number(passed[1]) !== 1)) {
        return { ok: false, reason: `${label} did not complete successfully`, diff: output };
      }
    }
    return { ok: true };
  },
}];
