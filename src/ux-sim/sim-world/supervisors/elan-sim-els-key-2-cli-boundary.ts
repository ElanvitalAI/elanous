// ELAN-SIM-ELS-KEY-2 — els-cli help and boundary directions 1 and 2 pass
import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function runFocusedTest(args: string[]) {
  const res = spawnSync(process.execPath, ['test', ...args], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 120_000,
  });
  const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  return { status: res.status, combined };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-SIM-ELS-KEY-2-CLI-BOUNDARY',
    title: 'els-cli help and boundary directions 1 and 2 pass',
    async run(ctx) {
      const boundary = runFocusedTest(['src/els/boundary.test.ts']);
      ctx.recorder.event('boundary_test', { status: boundary.status });
      if (boundary.status !== 0 || !boundary.combined.includes('3 pass') || !boundary.combined.includes('0 fail')) {
        return simWorldFailure(
          `boundary.test.ts failed (status=${String(boundary.status)})`,
          'boundary.test.ts failed',
        );
      }

      const help = runFocusedTest(['src/cli/els-cli.test.ts', '-t', 'both help screens']);
      ctx.recorder.event('els_cli_help_test', { status: help.status });
      if (help.status !== 0 || !help.combined.includes('1 pass') || !help.combined.includes('0 fail')) {
        return simWorldFailure(
          `els-cli.test.ts help screen failed (status=${String(help.status)})`,
          'els-cli.test.ts help screen failed',
        );
      }

      return { ok: true };
    },
  },
];
