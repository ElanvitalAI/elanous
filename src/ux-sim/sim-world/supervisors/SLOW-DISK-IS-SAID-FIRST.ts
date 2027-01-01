// SLOW-DISK-IS-SAID-FIRST · test universe: the real install device, the real look in a real shell, a server played by its answers.
// S: 01-01 msb1 made 10 small files a second. C: its install ran into the time limit after 13 minutes and every other server waited.
// Q: is a slow server told apart at once, before anything is touched there, and does a fast one or one with a bad moment install as before?
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRailInstallDevice } from '../../../kit/stage-ledger/rail-world-install.js';
import type { SimWorldScenario } from '../types.js';

const SHA = 'a'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SLOW-DISK-IS-SAID-FIRST', title: 'A server whose disk is slow says so before the install starts, and nothing there is touched',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'server-home'); mkdirSync(home, { recursive: true });
    /** `looks` = what the look says each time · undefined = the real script in a real shell */
    const install = async (looks: (string | undefined)[], host = 'm1') => {
      const steps: string[] = [];
      const device = createRailInstallDevice('hq', undefined, { origin: async () => 'https://example.invalid/r.git', run: async (_host, argv) => {
        if (argv.includes('disk-look')) {
          steps.push('look');
          const said = looks.shift();
          return said ?? execFileSync(argv[0], argv.slice(1), { cwd: home, encoding: 'utf8' });
        }
        steps.push(argv.join(' '));
        throw Error('the played server ends here');
      } }, { restMs: 0 });
      return { result: await device({ host, sha: SHA, env: {} } as never), steps };
    };
    const slow = await install(['DISK_LOOK 44\n', 'DISK_LOOK 51\n']);
    assert.deepEqual([slow.result.ok, slow.result.limit, slow.steps.filter(s => s !== 'look' && !s.startsWith('df '))], [false, 'disk speed', []], 'no install step ran');
    assert.match(slow.result.detail ?? '', /its disk is slow now: 51 small files in 4 s.*the version it runs is unchanged/u);
    const starts = (r: { steps: string[] }) => r.steps.some(s => s.includes('git'));
    const real = await install([undefined]);
    assert.ok(starts(real), 'a server whose disk is fast installs as before');
    assert.deepEqual([real.steps.filter(s => s === 'look').length, readdirSync(home)], [1, []], 'the look leaves nothing behind');
    assert.ok(starts(await install(['DISK_LOOK 44\n', 'DISK_LOOK 300\n'])), 'one bad moment is no slow disk');
    assert.ok(starts(await install(['', ''])), 'no readable answer: as before');
    const hq = await install([], 'hq');
    assert.ok(starts(hq) && !hq.steps.includes('look'), 'HQ is not looked at');
    ctx.recorder.event('slow.disk', { said: slow.result.detail });
    return { ok: true };
  },
}];
