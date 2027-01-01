import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { replayLandingChecks, expectedLandingChecks } from '../ops/ta-land-land-tsc-timeout.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TA-LAND-LAND-TSC-TIMEOUT',
  title: 'Remote landing check handles terminated and timed-out processes',
  async run(ctx) {
    const actual = replayLandingChecks(ctx.universeRoot);
    ctx.recorder.event('landing-typecheck', actual);
    if (JSON.stringify(actual) !== JSON.stringify(expectedLandingChecks)) {
      return { ok: false, diff: `Expected ${JSON.stringify(expectedLandingChecks)}, got ${JSON.stringify(actual)}` };
    }
    const stateRoot = join(ctx.universeRoot, 'cli-state');
    const configRoot = join(ctx.universeRoot, 'cli-config');
    const cli = await simCli(['--test', stateRoot, '--config-dir', configRoot, 'sim', 'world', 'run', 'ops', '--seed', String(ctx.seed), '--only', 'TA-LAND-LAND-TSC-TIMEOUT-OPS'], {
      mode: 'spawn', stateRoot, configRoot, allowPaths: [['sim', 'world', 'run']],
    });
    ctx.recorder.event('landing-cli', { exitCode: cli.exitCode, stdout: cli.stdout, stderr: cli.stderr });
    if (cli.exitCode !== 0) return { ok: false, diff: `CLI exit ${cli.exitCode}: ${cli.stderr} ${cli.stdout}` };
    let summary: { ok?: boolean; scenarios?: number; counts?: { pass?: number } };
    try { summary = JSON.parse(cli.stdout); } catch { return { ok: false, diff: `CLI did not return a JSON summary: ${cli.stdout}` }; }
    if (summary.ok !== true || summary.scenarios !== 1 || summary.counts?.pass !== 1) {
      return { ok: false, diff: `CLI scene did not pass: ${cli.stdout}` };
    }
    return { ok: true };
  },
}];
