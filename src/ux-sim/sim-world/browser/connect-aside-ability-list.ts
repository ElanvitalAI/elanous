// CONNECT-ASIDE-ABILITY-LIST — One command prints which Aside abilities are ours
// Exercises the shipped CLI entry (`bin/elanous.mjs browser aside-list`) in a test universe without calling the ledger directly.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

function runAsideListCli(configDir: string, repoRoot: string): { exitCode: number | null; stdout: string; stderr: string } {
  const res = spawnElanousSync(['--config-dir', configDir, 'browser', 'aside-list'], {
    stateDir: configDir,
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ELANOUS_CAPSULE_PROD_DISPATCH: undefined,
      ELANOUS_REPO_ROOT: repoRoot,
    },
    encoding: 'utf8',
  });
  return {
    exitCode: res.status,
    stdout: String(res.stdout ?? '').trim(),
    stderr: String(res.stderr ?? '').trim(),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CONNECT-ASIDE-ABILITY-LIST',
    title: 'One command prints which Aside abilities are ours',
    async run(ctx) {
      // U1 + C1: Test universe with one green scene (browser) and missing scenes (repl, selection).
      const universe = join(ctx.universeRoot, `connect-aside-u1-${ctx.seed}`);
      const configDir = join(universe, 'config');
      const expectDir = join(universe, 'src', 'ux-sim', 'worlds', 'expect', 'browser');
      mkdirSync(configDir, { recursive: true });
      mkdirSync(expectDir, { recursive: true });
      writeFileSync(
        join(expectDir, 'ASIDE-DOES-WHAT-OURS-CANNOT-YET.json'),
        JSON.stringify({
          schema: 1,
          entries: { 'browser/ASIDE-DOES-WHAT-OURS-CANNOT-YET': { expect: 'green' } },
        }),
      );

      const u1 = runAsideListCli(configDir, universe);
      const expectedU1 = [
        'browser: yes (ASIDE-DOES-WHAT-OURS-CANNOT-YET)',
        'repl: no (none)',
        'selection: no (none)',
      ].join('\n');
      if (u1.exitCode !== 0 || u1.stdout !== expectedU1) {
        return simWorldFailure(
          'browser aside-list did not print expected abilities in test universe',
          JSON.stringify({ expected: expectedU1, actual: u1 }),
        );
      }

      // E1: When no scene is green, every ability including browser prints no.
      const emptyUniverse = join(ctx.universeRoot, `connect-aside-e1-${ctx.seed}`);
      const emptyConfigDir = join(emptyUniverse, 'config');
      mkdirSync(emptyConfigDir, { recursive: true });
      const e1 = runAsideListCli(emptyConfigDir, emptyUniverse);
      const expectedE1 = [
        'browser: no (ASIDE-DOES-WHAT-OURS-CANNOT-YET)',
        'repl: no (none)',
        'selection: no (none)',
      ].join('\n');
      if (e1.exitCode !== 0 || e1.stdout !== expectedE1) {
        return simWorldFailure(
          'browser aside-list did not print no when scene is missing',
          JSON.stringify({ expected: expectedE1, actual: e1 }),
        );
      }

      ctx.recorder.event('connect-aside-ability-list', { seed: ctx.seed, rows: 3, yesCount: 1 });
      ctx.recorder.event('simkit.metric', { rows: 3, yesCount: 1, noCount: 2 });
      return { ok: true };
    },
  },
];
