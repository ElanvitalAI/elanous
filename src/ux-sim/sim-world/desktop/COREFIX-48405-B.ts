import { resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48405-B',
  title: 'Doctor help commands through the shipped CLI',
  async run(ctx) {
    const failures: string[] = [];
    const cases = [
      { args: ['doctor', 'help'], expected: 'Usage: elanous doctor [options] [command]' },
      { args: ['doctor', 'help', 'remedy'], expected: 'Usage: elanous doctor remedy [options]' },
      { args: ['doctor', '--help'], expected: 'Usage: elanous doctor [options] [command]' },
      { args: ['doctor', 'remedy', '--help'], expected: 'Usage: elanous doctor remedy [options]' },
    ];
    for (const { args, expected } of cases) {
      const result = spawnElanousSync(args, {
        cwd: root, stateDir: ctx.universeRoot, encoding: 'utf8', timeout: 30_000,
        env: { ...process.env, HOME: ctx.universeRoot, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', NO_COLOR: '1' },
      });
      const output = String(result.stdout ?? '') + String(result.stderr ?? '');
      if (result.status !== 0 || !output.includes(expected)) {
        const observed = output.replace(/\s+/g, ' ').slice(0, 200);
        for (const part of ['C1', 'E1', 'U1']) failures.push(`${part}: elanous ${args.join(' ')} expected exit 0 and ${JSON.stringify(expected)}, observed exit ${result.status} and ${JSON.stringify(observed)}`);
      }
    }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
