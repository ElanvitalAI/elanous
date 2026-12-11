import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createElsCore, type ElsPty } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-WORKSPACE-REGISTER',
  title: 'A hand tab registers its work root; an ordinary tab leaves the registry unchanged',
  async run(ctx) {
    const config = join(ctx.universeRoot, 'config');
    // HAND-07 is a hand in the seat-roles policy (workspace-by-need.test.ts).
    const cwd = join(ctx.universeRoot, 'seats', 'HAND-07');
    mkdirSync(cwd, { recursive: true });
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(config);
    try {
      let journal = emptyJournal();
      let childEnv: Record<string, string> = {};
      let spawnedCwd = '';
      const core = createElsCore({ load: () => journal, save: next => { journal = next; },
        spawn: (_cmd, cwd, _label, env) => { childEnv = env; spawnedCwd = cwd; return { id: 'pty', isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {} } as ElsPty; }, mailBadges: () => new Map() });
      core.start();
      const hand = core.newPane({ ws: 'HQ', cwd, command: ['sh'], title: 'workspace proof', ownerSeat: 'HAND-07' });
      const cli = () => simCli(['host', 'workspace', 'ls', '--json'], { mode: 'spawn', allowPaths: [['host', 'workspace', 'ls']], stateRoot: config, configRoot: config, cwd: ctx.universeRoot });
      const handTmp = childEnv.TMPDIR;
      const listed = await cli();
      const expected = [{ path: join(ctx.universeRoot, 'hands', 'HAND-07', 'work'), owner: 'HAND-07', purpose: 'workspace proof', ttl: null }];
      const ordinary = core.newPane({ ws: 'HQ', cwd: ctx.universeRoot, command: ['sh'], title: 'ordinary' });
      const ordinaryCwd = spawnedCwd;
      const ordinaryTmp = childEnv.TMPDIR;
      const after = await cli();
      const ok = hand.exitCode === 0 && ordinary.exitCode === 0 && listed.exitCode === 0 && after.exitCode === 0
        && handTmp === join(ctx.universeRoot, 'hands', 'HAND-07', 'tmp') && ordinaryCwd === ctx.universeRoot && ordinaryTmp === undefined
        && JSON.stringify(JSON.parse(listed.stdout)) === JSON.stringify(expected) && after.stdout === listed.stdout;
      ctx.recorder.event('host-workspace-register', { hand: hand.exitCode, ordinary: ordinary.exitCode, listed: listed.stdout, after: after.stdout, expected });
      return ok ? { ok: true } : { ok: false, reason: 'workspace-register-mismatch', diff: JSON.stringify({ hand, ordinary, listed, after, expected, childEnv }) };
    } finally {
      if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, previousSource);
    }
  },
}];
