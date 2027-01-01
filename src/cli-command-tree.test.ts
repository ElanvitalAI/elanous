import { expect, test } from 'bun:test';
import { simCli } from './ux-sim/in-process-cli.js';

// Two pieces that each add a command of the same name land apart and are green apart; together the CLI does not start. Only the whole tree shows it.
test('the whole command tree is built: no name stands twice', async () => {
  for (const args of [['--help'], ['win', 'office', '--help']]) {
    const run = await simCli(args, { mode: 'spawn', allowPaths: [[], ['win', 'office']] });
    expect([args.join(' '), run.exitCode, run.stderr.split('\n').filter((line) => /error|timeout/iu.test(line))]).toEqual([args.join(' '), 0, []]);
    expect(run.stdout).toContain('Usage:');
  }
}, 60_000);
