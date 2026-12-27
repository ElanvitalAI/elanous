import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-TESTS-BROLL-AND-APPROVAL',
  title: 'broll-line and approval-grade tests pass on both old-form and Weave graphs',
  async run(ctx) {
    const files = ['graphs/video/broll-line.test.ts', 'src/graph-runner/approval-grade.test.ts'];
    const checks = [
      { name: 'both graph forms', args: ['-t', 'old form and Weave preserve the broll contract|lecture approval remains reversible in old form and Weave'], passes: /\b2 pass\b/u },
      { name: 'focused suite', args: [], passes: /\b17 pass\b/u },
    ];
    for (const check of checks) {
      const result = spawnSync('bun', ['test', ...files, ...check.args], {
        cwd: process.cwd(), encoding: 'utf8', timeout: 120_000,
      });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      ctx.recorder.event('weave-tests-broll-and-approval', { check: check.name, status: result.status, output, error: result.error?.message });
      if (result.error || result.status !== 0 || !check.passes.test(output) || !/\b0 fail\b/u.test(output)) {
        return simWorldFailure(`${check.name} failed or did not execute: ${output}`, 'both graph forms must pass');
      }
    }
    return { ok: true };
  },
}];
