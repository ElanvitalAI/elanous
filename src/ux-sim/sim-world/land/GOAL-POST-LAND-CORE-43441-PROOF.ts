import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyCliUniverseFlags } from '../../../cli/universe-flags.js';
import { configuredWorktreeRoot } from '../../../user-config.js';
import type { SimWorldScenario } from '../types.js';

if (import.meta.main) {
  // Use the sim entry path so --test never copies operating credentials.
  applyCliUniverseFlags();
  const [, , , configPath] = process.argv.slice(2);
  console.log(JSON.stringify({
    pool: configuredWorktreeRoot(configPath),
    stateSource: process.env.ELANOUS_STATE_DIR_SOURCE,
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-43441-PROOF',
  title: 'Worktree pools follow the runtime universe',
  async run({ universeRoot, recorder }) {
    const configPath = join(universeRoot, 'config.json');
    const configuredPool = join(universeRoot, 'configured-pool');
    const isolatedPool = join(universeRoot, 'worktrees');
    writeFileSync(configPath, JSON.stringify({ tools: { selfImplement: { worktreeRoot: configuredPool } } }));

    const failures: string[] = [];
    const check = (claim: string, mode: string, expected: string, args: string[], stateSource?: string) => {
      const result = Bun.spawnSync([process.execPath, import.meta.path, ...args], {
        env: {
          HOME: universeRoot,
          ELANOUS_STATE_DIR: universeRoot,
          ...(stateSource === undefined ? {} : { ELANOUS_STATE_DIR_SOURCE: stateSource }),
        },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      if (result.exitCode !== 0) throw new Error(`${mode}: ${result.stderr.toString()}`);
      const observed = JSON.parse(result.stdout.toString()) as { pool: string; stateSource?: string };
      const pass = observed.pool === expected;
      recorder.event('done-when', { claim, mode, expected, actual: observed.pool, pass, source: 'synthetic' });
      if (!pass) failures.push(`${mode}: expected ${expected}, got ${observed.pool}`);
      return observed.stateSource;
    };

    const testArgs = [`--test=${universeRoot}`, 'sim', 'world', 'run'];
    check('C1', 'relocated operating root', configuredPool, [], 'explicit');
    const testSource = check('U1', 'explicit test root', isolatedPool, testArgs);
    check('E1', 'test child', isolatedPool, [], testSource);
    check('E1', 'explicit config read in test mode', configuredPool, [...testArgs, configPath]);
    return failures.length === 0 ? { ok: true } : { ok: false, diff: failures.join('\n') };
  },
}];
