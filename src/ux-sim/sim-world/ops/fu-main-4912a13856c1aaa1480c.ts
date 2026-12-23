// The main failure was an obsolete /bin/sh fixture: isolated launches intentionally replace installed executables.
// Keep the real spawn, workspace provisioning and TUI resolver; fake only the child program and host filesystem.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { resolveHandWorkRoots } from '../../../instance/work-root.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-4912A13856C1AAA1480C',
  title: 'Fresh-host job and TUI launches preserve workspace provisioning and test isolation',
  async run(ctx) {
    const home = join(realpathSync(ctx.universeRoot), 'fresh-host');
    mkdirSync(home);
    const hq = `${home}/elanous-hq`;
    if (existsSync(hq)) return simWorldFailure('HQ already exists', 'fresh-host precondition');
    const probe = `${home}/child-probe.mjs`;
    writeFileSync(probe, 'console.log(JSON.stringify({ cwd: process.cwd(), state: process.env.ELANOUS_STATE_DIR, args: process.argv.slice(2) }));');
    const job = spawnElanousSync(['--version'], {
      executable: 'eln', bin: probe, stateDir: `${home}/state`, cwd: `${hq}/hands/HAND-A/work`,
      env: { NODE_ENV: 'test', PATH: '/usr/bin:/bin', ELANOUS_TRACK: 'HAND-A' }, encoding: 'utf8',
    });
    ctx.recorder.event('job-child', { status: job.status, stdout: job.stdout, stderr: job.stderr });
    if (job.status !== 0) return simWorldFailure(`job exit ${job.status}`, 'job must launch');
    const got = JSON.parse(String(job.stdout));
    const expected = { cwd: `${home}/elanous-hq/hands/HAND-A/work`, state: `${home}/state`, args: ['--config-dir', `${home}/state`, '--version'] };
    if (JSON.stringify(got) !== JSON.stringify(expected)) return simWorldFailure(JSON.stringify(got), 'child cwd and isolated state must match');
    for (const suffix of ['hands/HAND-A/tmp', 'hands/HAND-A/logs']) {
      if (!existsSync(`${hq}/${suffix}`)) return simWorldFailure(`missing ${suffix}`, 'job workspace must be provisioned');
    }
    const roots = resolveHandWorkRoots({ seat: 'HAND-T', cwd: hq, hqRoot: hq, homeDir: home, ensureDirs: true, kind: 'tui' });
    if (roots?.effectiveCwd !== `${home}/elanous-hq/hands/HAND-T/work`) return simWorldFailure(String(roots?.effectiveCwd), 'TUI must leave shared HQ root');
    const tui = spawnSync('/bin/sh', ['-c', 'pwd'], { cwd: roots.effectiveCwd, encoding: 'utf8', env: { NODE_ENV: 'test', PATH: '/usr/bin:/bin' } });
    ctx.recorder.event('tui-child', { status: tui.status, stdout: tui.stdout });
    if (tui.status !== 0 || tui.stdout.trim() !== `${home}/elanous-hq/hands/HAND-T/work`) return simWorldFailure(`TUI exit ${tui.status}`, 'TUI must launch in its own workspace');
    return { ok: true };
  },
}];
