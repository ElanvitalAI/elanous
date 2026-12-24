import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function testPassed(status: number | null, output: string): boolean {
  return status === 0 && /^\s*[1-9]\d* pass\s*$/m.test(output) && /^\s*0 fail\s*$/m.test(output);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-3239AF1A677BE2C8D6B6-PROOF',
  title: 'Run the background worker recovery test',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['test', 'src/skills/tools/agent.test.ts'], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('recovery.test', { status: result.status, output });
    if (result.error || !testPassed(result.status, output)) {
      return simWorldFailure(`exit=${result.status}; error=${result.error?.message ?? 'none'}\n${output.slice(-5000)}`, 'recovery test failed or did not run');
    }
    return { ok: true };
  },
}];
