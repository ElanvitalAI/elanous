import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const testFile = 'apps/desktop/src/atelier-app/app-shell.test.ts';
const testName = 'stop while importing pictures drops late pictures for open and panel';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-D1B68BE01461BEF99BD8-REST-OPEN',
  title: 'Stopping picture import drops late pictures and preserves the shell',
  async run(ctx) {
    // The shipped shell test enters through the real app command and renderer handlers.
    // Run the named case independently so a renamed or filtered-out test cannot pass.
    for (const [args, expected] of [
      [['--test-name-pattern', `^${testName}$`], 1],
      [[], 10],
    ] as const) {
      const child = Bun.spawn([process.execPath, 'test', testFile, ...args], {
        cwd: root, stdout: 'pipe', stderr: 'pipe',
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      const output = `${stdout}\n${stderr}`;
      const passes = output.match(/^\s*(\d+) pass\s*$/m);
      const failures = output.match(/^\s*(\d+) fail\s*$/m);
      if (code !== 0 || !passes || Number(passes[1]) < expected || !failures || failures[1] !== '0') {
        return { ok: false, reason: 'app-shell-test-failed-or-missing', diff: `exit=${code}\n${output}` };
      }
      if (args.length && Number(passes[1]) !== 1) {
        return { ok: false, reason: 'named-test-not-unique', diff: output };
      }
      ctx.recorder.event('picture-import-stop-test', { named: args.length > 0, pass: Number(passes[1]), fail: 0 });
    }
    return { ok: true };
  },
}];
