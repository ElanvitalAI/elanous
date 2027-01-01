import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WEAVE-VERB-UNIT-TESTS-C1-3',
    title: 'verb unit tests pass on both old-form and Weave graphs',
    async run(ctx) {
      const files = [
        'scripts/graph-units/verbs/headless-goal-loop.test.ts',
        'scripts/graph-units/verbs-envelope.test.ts',
      ];
      const result = spawnSync('bun', ['test', ...files], {
        cwd: resolve(import.meta.dir, '../../../..'),
        encoding: 'utf8',
        timeout: 120_000,
      });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      ctx.recorder.event('weave-verb-unit-tests-c1-3', {
        status: result.status,
        output,
        error: result.error?.message,
      });
      if (
        result.error ||
        result.status !== 0 ||
        !/\b10 pass\b/u.test(output) ||
        !/\b0 fail\b/u.test(output) ||
        !/\b152 expect\(\) calls\b/u.test(output)
      ) {
        return simWorldFailure(
          `verb unit tests failed or did not pass all 10 tests: ${output}`,
          'verb unit tests must pass on both old-form and Weave graphs',
        );
      }
      return { ok: true };
    },
  },
];
