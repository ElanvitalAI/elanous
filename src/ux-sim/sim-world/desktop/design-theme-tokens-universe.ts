import { resolve } from 'node:path';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import type { SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const TEST = 'apps/pwa/src/components/providers/ThemeProvider.test.tsx';
const APPLIED = 'design.theme.applied {"theme":"nord-light","scope":{"kind":"organization","id":"team/a"}}';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESIGN-THEME-TOKENS-UNIVERSE',
    title: 'Theme application emits design.theme.applied',
    async run(ctx) {
      const child = Bun.spawn(sceneChildTestCommand(['--test-name-pattern', 'scoped selection reports the applied theme and scope', TEST]), {
        cwd: ROOT,
        env: sceneChildTestEnv(),
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [exit, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      const output = stdout + stderr;
      const ok = exit === 0 && output.includes(APPLIED) && /\b1 pass\b/.test(output) && /\b0 fail\b/.test(output);
      ctx.recorder.event('design.theme.applied', { observed: output.includes(APPLIED), exit });
      return ok ? { ok: true } : { ok: false, diff: `expected ${APPLIED} and 1 pass / 0 fail; got ${output.slice(-600)}` };
    },
  },
];
