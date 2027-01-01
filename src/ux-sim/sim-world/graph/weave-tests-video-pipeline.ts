// Exercise the real video-pipeline CLI with both graph representations.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-TESTS-VIDEO-PIPELINE',
  title: 'video pipeline reads old-form and Weave declarations',
  async run(ctx) {
    const checks = [
      {
        name: 'both graph forms',
        files: ['scripts/video-pipeline.test.ts'],
        args: ['-t', 'old form and Weave form both pass drift and catch drift/invalid declarations'],
        passes: /\b1 pass\b/u,
      },
      {
        name: 'focused suite',
        files: ['scripts/video-pipeline.test.ts'],
        args: [],
        passes: /\b147 pass\b/u,
      },
      {
        name: 'complete graph-form proof',
        files: ['scripts/video-pipeline-old-form.test.ts'],
        args: [],
        passes: /old form suite:[\s\S]*?\b147 pass\b[\s\S]*?\b0 fail\b[\s\S]*?weave form suite:[\s\S]*?\b147 pass\b[\s\S]*?\b0 fail\b/u,
      },
    ];
    for (const check of checks) {
      const result = spawnSync('bun', ['test', ...check.files, ...check.args], {
        cwd: resolve('.'), encoding: 'utf8', timeout: 480_000,
      });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      ctx.recorder.event('weave-tests-video-pipeline', {
        check: check.name,
        status: result.status,
        output,
        error: result.error?.message,
      });
      if (check.name === 'complete graph-form proof') {
        ctx.recorder.event('both-forms', { status: result.status, output: output.slice(-2000) });
      }
      if (result.error || result.status !== 0 || !check.passes.test(output) || !/\b0 fail\b/u.test(output)) {
        return simWorldFailure(`${check.name} failed or did not execute: ${output}`, 'both graph forms must pass');
      }
    }
    ctx.recorder.event('simkit.metric', { tasks: 292, completed: 292, hints: 0 });
    return { ok: true, summary: 'video pipeline reads old-form and Weave declarations' };
  },
}];
