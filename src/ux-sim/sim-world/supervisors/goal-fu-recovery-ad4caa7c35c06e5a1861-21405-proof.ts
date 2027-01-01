import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-AD4CAA7C35C06E5A1861-21405-PROOF',
  title: 'Landing guard tests do not repeat the export scan',
  async run(ctx) {
    const tmp = join(ctx.universeRoot!, 'guard-tmp');
    mkdirSync(tmp, { recursive: true });
    // source: 내부 문서 `SIMKIT` — bound a focused test process and report timeouts as failures.
    const result = spawnSync(process.execPath, ['test', 'src/cli/pr-cli-base-guard.test.ts'], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000,
      env: { ...process.env, TMPDIR: tmp },
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.error || result.status !== 0 || !/\b25 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`focused landing tests failed: status=${result.status} error=${String(result.error)} ${output.slice(-4000)}`);
    }
    ctx.recorder.event('landing-guard-tests', { pass: 25, fail: 0 });
    return { ok: true };
  },
}];
