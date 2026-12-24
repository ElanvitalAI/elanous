import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48405',
  title: 'Doctor help commands through the shipped CLI',
  async run(ctx) {
    const failures: string[] = [];
    const run = (args: string[]) => {
      const child = spawnElanousSync([`--test=${ctx.universeRoot}`, 'doctor', ...args], {
        stateDir: ctx.universeRoot, encoding: 'utf8', timeout: 60_000,
        env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_FAST_ROUTER: '1' },
      });
      return { status: child.status, output: child.stdout?.toString() ?? '', error: (child.stderr?.toString() ?? '').trim().split('\n').slice(-2).join(' ').slice(-240) };
    };
    const help = run(['help']);
    const remedy = run(['help', 'remedy']);
    const ordinary = run(['--help']);
    const check = (part: string, label: string, result: typeof help, expected: string) => {
      if (result.status !== 0 || !result.output.includes(expected))
        failures.push(`${part}: ${label} expected exit 0 and ${JSON.stringify(expected)}, observed exit ${result.status} and ${JSON.stringify(result.error || result.output.slice(0, 120))}`);
    };
    for (const part of ['C1', 'E1', 'U1']) {
      check(part, 'doctor help', help, 'Usage: elanous doctor [options] [command]');
      for (const command of ['node-modules', 'remedy', 'network', 'pregate-runtime', 'host', 'auto-long-run', 'visit', 'review-brief', 'status', 'help']) check(part, `doctor help subcommand ${command}`, help, `  ${command}`);
      check(part, 'doctor help remedy', remedy, 'Usage:');
    }
    check('E1', 'doctor --help', ordinary, 'Usage:');
    if (!remedy.output.includes('--symptom')) for (const part of ['C1', 'E1', 'U1']) failures.push(`${part}: doctor help remedy expected --symptom, observed ${JSON.stringify(remedy.error || remedy.output.slice(0, 120))}`);
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true as const };
  },
}];
