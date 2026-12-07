import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { remoteScript, withoutGitRepositoryOverrides } from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario } from '../types.js';

export interface ScratchCleanupObservation {
  requestedExit: number;
  observedExit: number | null;
  allocated: boolean;
  scratchRemains: boolean;
  neighborPreserved: boolean;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-REMOTE-SCRATCH-LEAK',
  title: 'Remote gate removes only its own scratch directory',
  async run({ universeRoot, recorder }) {
    const home = realpathSync(universeRoot);
    const scratchRoot = join(home, 'scratch');
    const neighbor = join(scratchRoot, 'elanous-gate-remote-neighbor');
    const marker = join(neighbor, 'owner');
    const bin = join(home, '.bun', 'bin');
    mkdirSync(bin, { recursive: true });
    mkdirSync(neighbor, { recursive: true });
    writeFileSync(marker, 'other run');
    const shim = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/bin/sh
${body}
`, { mode: 0o755 });
    };
    shim('bun', 'test "$1" = install');
    shim('df', 'printf "Filesystem blocks used available capacity mounted\nfixture 20000000 0 20000000 0%% /\n"');
    shim('realpath', `test "$1" = -e && shift
exec perl -MCwd=realpath -e 'exit 1 unless -e $ARGV[0]; print realpath($ARGV[0]), "\n"' "$1"`);

    const env = withoutGitRepositoryOverrides({
      HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', NODE_ENV: 'test',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
    });
    const git = (...args: string[]) => {
      const result = spawnSync('git', args, { cwd: home, env, encoding: 'utf8', timeout: 5_000 });
      if (result.status !== 0) throw new Error(`Fixture git ${args[0]} failed: ${result.error ?? result.stderr}`);
      return result.stdout.trim();
    };
    const mirror = join(home, 'mirror');
    git('init', '-q', mirror);
    git('-C', mirror, '-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid',
      'commit', '-q', '--allow-empty', '-m', 'SimKit gate fixture');
    const commit = git('-C', mirror, 'rev-parse', 'HEAD');
    git('-C', mirror, 'update-ref', `refs/elanous/gate/${commit}`, commit);

    const failed: number[] = [];
    for (const requestedExit of [0, 3]) {
      const script = remoteScript({
        mirror, commit, fetchShas: [commit], installPwa: false, hostCap: 1,
        slotDir: join(home, 'slots'), runLimitSeconds: 5,
        argv: ['sh', '-c', 'mkdir "$W/cache" && chmod 500 "$W/cache" && printf "%s\n" "$W" && exit "$1"', 'fixture', String(requestedExit)],
      });
      // Redirect the production script's disk root into the scene; keep its cleanup and locking intact.
      const isolatedScript = script.replace('TMPDIR=/var/tmp', 'TMPDIR="$HOME/scratch"')
        .replace('mktemp -d /var/tmp/elanous-gate-remote-XXXXXXXX', 'mktemp -d "$TMPDIR/elanous-gate-remote-XXXXXXXX"')
        .replace('realpath -e /var/tmp', 'realpath -e "$TMPDIR"');
      if (isolatedScript.includes('/var/tmp')) return { ok: false, diff: 'Gate scratch root could not be isolated' };
      const result = spawnSync('sh', ['-s'], {
        cwd: home, env, encoding: 'utf8', timeout: 15_000, input: isolatedScript,
      });
      if (result.status !== 0) return { ok: false, diff: `Gate shell failed: ${result.error ?? result.stderr}` };
      const scratch = result.stdout.trim();
      const observedExit = result.stderr.match(/^__GATE_REMOTE_RC=(\d+)$/m)?.[1];
      const observation: ScratchCleanupObservation = {
        requestedExit,
        observedExit: observedExit === undefined ? null : Number(observedExit),
        allocated: dirname(scratch) === scratchRoot && scratch !== neighbor,
        scratchRemains: existsSync(scratch),
        neighborPreserved: existsSync(marker) && readFileSync(marker, 'utf8') === 'other run',
      };
      const pass = observation.allocated && observation.observedExit === requestedExit &&
        !observation.scratchRemains && observation.neighborPreserved;
      recorder.event('scratch.cleanup', { ...observation });
      recorder.event('done-when', { requestedExit, pass, source: 'synthetic' });
      if (!pass) failed.push(requestedExit);
    }
    return failed.length === 0 ? { ok: true } : { ok: false, diff: `Scratch cleanup failed for gate exits ${failed.join(', ')}` };
  },
}];
