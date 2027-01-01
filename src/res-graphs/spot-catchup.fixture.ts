import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { workerFixture } from '../../scripts/dr/hq-golden-bake.test-fixture.js';
import { loadFleetConductorPolicy } from '../kit/fleet-conductor/graph-nodes.js';
import { catchupStep, loadSpotPolicy, type SpotDeps } from './spot-workers.js';

export function spotCatchupFixture(home: string) {
  mkdirSync(join(home, 'bin'));
  workerFixture(home);
  // The actuator rebuilds PATH for the scratch HOME before staging the worker tools.
  symlinkSync(process.execPath, join(home, 'bun'));
  writeFileSync(join(home, 'gh'), '#!/bin/sh\nexit 0', { mode: 0o755 });
  writeFileSync(join(home, 'codex'), '#!/bin/sh\necho codex-cli 0.173.0\n', { mode: 0o755 });
  const out = join(home, '.local/share/elanous/current/node_modules/elanous/apps/pwa/out');
  mkdirSync(out, { recursive: true }); writeFileSync(join(out, 'index.html'), 'page');
  const origin = join(home, 'origin');
  const url = loadFleetConductorPolicy().placement.repoUrl;
  const env: NodeJS.ProcessEnv = {
    HOME: home, ELANOUS_SEAT_STATE: home, PATH: home + ':' + process.env.PATH, ELANOUS_CLOUD_CLI_DIR: home,
    NODE_ENV: process.env.NODE_ENV ?? 'test',
    FIXTURE_REPO: join(home, 'fleet-repo'), FIXTURE_INTERRUPT: join(home, 'interrupt'), FIXTURE_ADDS: join(home, 'fleet-adds'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${origin}.insteadOf`, GIT_CONFIG_VALUE_0: url,
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: home, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main', origin);
  writeFileSync(join(origin, 'package.json'), '{"name":"fixture","private":true}');
  writeFileSync(join(origin, 'bun.lock'), 'lock');
  git('-C', origin, 'add', 'package.json', 'bun.lock');
  git('-C', origin, '-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'seed');
  const addons = ['node-pty', 'bufferutil'];
  for (const name of addons) {
    mkdirSync(join(home, name));
    writeFileSync(join(home, name, 'package.json'), JSON.stringify({ name, version: '1.1.0' }));
    writeFileSync(join(home, name, 'index.js'), 'module.exports = {};');
  }
  writeFileSync(join(home, 'eln'), '#!/bin/sh\necho aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n', { mode: 0o700 });
  // Run the remote scripts locally. Supply offline packages at the SSH boundary and
  // acknowledge the image's OS checks without running privileged commands on the test host.
  writeFileSync(join(home, 'ssh'), `#!/bin/bash
cd "$HOME" || exit 1
cmd="\${@: -1}"
case "$cmd" in
  "dpkg -s "*|"unshare -rn "*) exit 0 ;;
esac
bun() {
  [ "$1" = install ] && return 0
  if [[ $PWD == "$FIXTURE_REPO" && $1 == add ]]; then
    if [[ -e "$FIXTURE_INTERRUPT" ]]; then return 75; fi
    echo add >> "$FIXTURE_ADDS"
  fi
  local args=("$1" "$2" "$3") pkg
  shift 3
  for pkg in "$@"; do args+=("$HOME/\${pkg%%@*}"); done
  "$REAL_BUN" "\${args[@]}" --offline
}
export -f bun
# macOS install cannot read the process substitution used by the Linux worker.
if [[ $OSTYPE == darwin* ]]; then
  install() {
    [[ $1 == -Dm755 && $2 == /dev/fd/* ]] || { command install "$@"; return; }
    { mkdir -p "$(dirname "$3")" && cat > "$3" && chmod 755 "$3"; } < "$2"
  }
  export -f install
fi
exec bash -c "$cmd"
`, { mode: 0o700 });
  const host = 'spot-sim';
  const repo = join(home, 'fleet-repo');
  const run = () => catchupStep({
    root: home,
    now: new Date('2026-12-23T00:00:00Z'),
    policy: loadSpotPolicy(),
    spot(step: string, target: string, offer: unknown) {
      return spawnSync('bash', [resolve(import.meta.dir, '../../scripts/res/spot-actuator.sh'), step, target, JSON.stringify(offer)],
        { encoding: 'utf8', env: { ...env, REAL_BUN: process.execPath } });
    },
  } as unknown as SpotDeps, host);
  return { run, repo, host, git, origin, addons, url, env };
}
