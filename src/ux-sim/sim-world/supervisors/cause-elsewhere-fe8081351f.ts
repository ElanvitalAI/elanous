// CAUSE-ELSEWHERE-FE8081351F — CLI timeout diagnostics remain visible in command-tree receipts.
// The scene enters through simCli (the real CLI entrypoint) and uses only an isolated fake state root.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

// source: 내부 문서 `SIMKIT`
const TIMEOUT_RECEIPT = 'CLI spawn timed out after 1ms';
const FILTER_REPAIR = "filter((line) => /error|timeout/iu.test(line))";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-FE8081351F',
  title: 'CLI timeout diagnostics remain visible in command-tree receipts',
  async run(ctx) {
    const checks: string[] = [];
    const check = (name: string, condition: boolean, expected: unknown, observed: unknown) => {
      if (!condition) checks.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };

    // E1: the existing command-tree checks still use the shipped entrypoint and remain green.
    for (const args of [['--help'], ['win', 'office', '--help']] as const) {
      const run = await simCli(args, {
        mode: 'spawn',
        allowPaths: [[], ['win', 'office']],
        stateRoot: ctx.universeRoot,
      });
      check(`E1 ${args.join(' ')}`, run.exitCode === 0 && run.stdout.includes('Usage:'),
        { exitCode: 0, usage: true }, { exitCode: run.exitCode, usage: run.stdout.includes('Usage:'), stderr: run.stderr });
    }

    // C1: force the real spawn receipt to fail, then require its literal timeout diagnosis and the repaired filter.
    // source: 내부 문서 `SIMKIT`
    const timedOut = await simCli(['--help'], {
      mode: 'spawn',
      allowPaths: [[]],
      stateRoot: ctx.universeRoot,
      // source: 내부 문서 `SIMKIT`
      timeoutMs: 1,
    });
    const commandTreeTest = readFileSync(resolve(import.meta.dir, '../../../cli-command-tree.test.ts'), 'utf8');
    check('C1 exit code is failure', timedOut.exitCode === 1, 1, timedOut.exitCode);
    check('C1 receipt keeps timeout diagnosis', timedOut.stderr.includes(TIMEOUT_RECEIPT), TIMEOUT_RECEIPT, timedOut.stderr);
    check('C1 stderr filter remains the pinned command-tree filter', commandTreeTest.includes(FILTER_REPAIR), FILTER_REPAIR, commandTreeTest);

    ctx.recorder.event('command-tree.timeout-receipt', {
      exitCode: timedOut.exitCode,
      diagnostic: timedOut.stderr.includes(TIMEOUT_RECEIPT),
      filterRepair: commandTreeTest.includes(FILTER_REPAIR),
      commandTreeChecks: 2,
    });
    return checks.length === 0 ? { ok: true } : { ok: false, diff: checks.join('\n') };
  },
}];
