import { spawnSync } from 'node:child_process';
import { closingListRows } from '../../../kit/gate-desk/failure-compare.js';
import { parseFailureAttempts } from '../../../../scripts/review-pregate-parser.js';
import type { SimWorldScenario } from '../types.js';

export const portablePregateParser: SimWorldScenario = {
  id: 'PORTABLE-PREGATE-PARSER',
  title: 'Portable parsing recognizes focused failures without checkout-local modules',
  async run(ctx) {
    const fixtures = [
      {
        output: [
          'root fixture.test.js:', '(fail) root JS [1ms]',
          'root.test.ts:', '(fail) root TS [2ms]',
          './nested/a.test.js:', '(fail) nested JS [3ms]',
          'nested suite/b.spec.ts:', '(fail) nested TS [4ms]',
        ].join('\n'),
        expected: ['root fixture.test.js > root JS', 'root.test.ts > root TS',
          'nested/a.test.js > nested JS', 'nested suite/b.spec.ts > nested TS'],
      },
      {
        output: '(fail) orphan\nnested/ok.test.ts:\n(pass) title includes (fail)\n  (fail) diagnostic',
        expected: [],
      },
    ];
    const source = `const closingListRows = ${closingListRows.toString()};
const parse = (${parseFailureAttempts.toString()});
      console.log(JSON.stringify(JSON.parse(await Bun.stdin.text()).map((output) => parse(output))));`;
    const run = spawnSync(process.execPath, ['-e', source], {
      cwd: ctx.universeRoot,
      input: JSON.stringify(fixtures.map(({ output }) => output)),
      encoding: 'utf8',
    });
    ctx.recorder.event('focused-parser', { exit: run.status, identities: run.stdout.trim() });
    if (run.status !== 0) return { ok: false, diff: run.error?.message ?? run.stderr };
    const expected = JSON.stringify(fixtures.map((fixture) => fixture.expected));
    return run.stdout.trim() === expected
      ? { ok: true }
      : { ok: false, diff: `Expected ${expected}, received ${run.stdout.trim()}` };
  },
};

export const simWorldScenarios = [portablePregateParser];
