import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-7DD8BA0FC5',
  title: 'Brain fast tests respect fake LLM mode',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['test', 'src/self-implement/brain-fast.test.ts'], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8',
      env: { ...process.env, HOME: ctx.universeRoot, XDG_CONFIG_HOME: ctx.universeRoot,
        ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_LLM_MODE: 'fake' },
      // source: 내부 문서 `SIMKIT`
      timeout: 90000,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('brain-fast-test', { status: result.status, output: output.slice(-4000) });
    if (result.status !== 0 || !output.includes('10 pass') || !output.includes('0 fail')) {
      return { ok: false, diff: `brain-fast fake-mode test failed: ${output.slice(-2000)}` };
    }
    return { ok: true };
  },
}];
