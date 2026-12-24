import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DR_TOOLS, workerFixture, WORKER_OUTPUT } from '../../../../scripts/dr/hq-golden-bake.test-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-49513-PROOF',
  title: 'hq-golden-bake --apply ships golden-build-guest.sh with valid bash syntax for the els-hand-prep unit heredoc',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'golden-49513');
    const bin = join(root, 'bin');
    const repo = join(root, 'repo');
    const remoteTmp = join(root, 'remote-tmp');
    mkdirSync(bin, { recursive: true });
    const home = join(root, 'home');
    const systemd = join(root, 'systemd');
    const localbin = join(root, 'localbin');
    for (const d of [home, systemd, localbin, join(home, process.env.USER || 'nobody')]) mkdirSync(d, { recursive: true });
    writeFileSync(join(localbin, 'node'), '#!/bin/sh\necho v26.15.0\n', { mode: 0o755 });
    for (const name of ['chown', 'loginctl', 'systemctl', 'dpkg']) writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(bin, 'sudo'), `#!/bin/bash
if [ "$1" = -u ]; then shift 2; [ "$1" = -H ] && shift; fi
if [ "$1" = bash ] && [ "$2" = -lc ]; then
  case "$3" in *self-update*) exit 0 ;; *) echo "ELN 0.4.14-dev.0 261213_0510 $FAKE_SHA"; echo 'BUN 1'; echo 'NODE v26.15.0'; exit 0 ;; esac
fi
exec "$@"
`, { mode: 0o755 });
    const tools = join(root, 'dr', 'tools');
    mkdirSync(bin, { recursive: true });
    mkdirSync(repo, { recursive: true });
    mkdirSync(remoteTmp, { recursive: true });
    mkdirSync(tools, { recursive: true });

    const git = (...args: string[]) => {
      const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
      return r.stdout.trim();
    };
    git('init', '-q');
    writeFileSync(join(repo, 'file'), 'fixture\n');
    writeFileSync(join(repo, 'package.json'), '{}\n');
    git('add', 'file', 'package.json');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'fixture');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const sha = git('rev-parse', 'HEAD');

    for (const f of DR_TOOLS) writeFileSync(join(tools, f), `#!/bin/bash\necho ${f}\n`);
    workerFixture(root);

    const log = join(root, 'calls.log');
    const fakeGcloud = join(bin, 'gcloud');
    // Fake the cloud boundary; run the staged guest script inside a disposable filesystem namespace.
    writeFileSync(fakeGcloud, `#!/bin/bash
echo "$*" >> "$FAKE_LOG"
args=" $* "
case "$args" in
  *" images describe-from-family "*) echo "elanous-hq-golden-20261212-0510" ;;
  *" images list "*) ;;
  *" images describe "*) echo 61000000000 ;;
  *" disks list "*) ;;
  *" disks describe "*) ;;
  *" instances describe "*)
    vm=$(echo "$args" | sed -E 's/.* instances describe ([^ ]+) .*/\\1/')
    grep -q "instances create $vm " "$FAKE_LOG" && ! grep -q "instances delete $vm " "$FAKE_LOG" && { echo "$vm"; exit 0; }
    echo "ERROR: The resource 'projects/p/zones/z/instances/$vm' was not found" >&2; exit 1 ;;
  *" compute scp "*)
    for arg in "$@"; do
      case "$arg" in
        */golden-els-hand-prep.sh) [ "\${FAKE_MISSING_PREP:-0}" = 1 ] || cp -p "$arg" "$REMOTE_TMP/" ;;
        /*) [ -f "$arg" ] && cp -p "$arg" "$REMOTE_TMP/" ;;
      esac
    done ;;
  *" compute ssh "*)
    case "$args" in
      *worker-readiness*) ${WORKER_OUTPUT}; echo "origin_url=https://github.com/joosung80/elanous-agent.git"; printf "mirror_clean=ok\nsource_managed=ok\nsource_whole=ok\nhistory_whole=ok\nlogins=LOGINS none\n" ;;
      *SSH-OK*) echo SSH-OK ;;
      *golden-build-guest.sh*)
        command=""
        while [ "$#" -gt 0 ]; do [ "$1" = --command ] && { shift; command="$1"; break; }; shift; done
        command="\${command/#sudo /}"
        exec bwrap --ro-bind / / --bind "$REMOTE_TMP" /tmp --bind "$FAKE_HOME" /home --bind "$FAKE_SYSTEMD" /etc/systemd/system --bind "$FAKE_LOCALBIN" /usr/local/bin --ro-bind "$FAKE_BIN" /opt --setenv PATH /opt:/usr/local/bin:/usr/bin:/bin --dev /dev --proc /proc --unshare-user --unshare-pid /bin/bash -c "$command" ;;
      *"hq standby-units --install"*) echo "units 4/4" ;;
      *golden-sanitize-live.sh*) echo "SECRET-LEFT none"; echo "LAYOUT ok" ;;
      */usr/local/bin/hq-cloud-startup.sh*) echo "TOOLS-OK"; echo '[hq-cloud-startup] {"outcome":"noop-no-decision"}' ;;
      *eln\\ --version*|*"eln --version"*) echo "0.4.14-dev.0 261213_0510 $FAKE_SHA" ;;
    esac ;;
esac
exit 0
`);
    chmodSync(fakeGcloud, 0o755);

    const script = resolve('scripts/dr/hq-golden-bake.sh');
    const syntax = spawnSync('bash', ['-n', resolve('scripts/dr/golden-build-guest.sh')], { encoding: 'utf8' });
    if (syntax.status !== 0) return simWorldFailure('guest bash syntax invalid', syntax.stderr);
    const bake = (missingPrep = false) => spawnSync('bash', [script, '--apply', '--sha', sha], {
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        ELANOUS_SEAT_STATE: root,
        ELANOUS_STATE_DIR: root,
        ELANOUS_STATE_DIR_SOURCE: 'explicit',
        DR_DIR: join(root, 'dr'),
        DR_WORK: join(root, 'work'),
        GOLDEN_LEDGER: join(root, 'dr', 'golden-ledger.tsv'),
        DR_HQ_REPO: repo,
        DR_GCP_SA: '',
        DR_GOLDEN_KEEP: '3',
        FAKE_LOG: log,
        FAKE_SHA: sha,
        REMOTE_TMP: remoteTmp,
        FAKE_MISSING_PREP: missingPrep ? '1' : '0', FAKE_BIN: bin, FAKE_HOME: home, FAKE_SYSTEMD: systemd, FAKE_LOCALBIN: localbin, GOLDEN_USER: process.env.USER || 'nobody',
      },
    });

    const r = bake();
    const combined = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    if (r.status !== 0 || !combined.includes('"outcome":"ok"') || !/^\s*STEP els-hand-prep \d+ 0$/m.test(combined)) {
      return simWorldFailure(
        `hq-golden-bake --apply failed (rc=${r.status})`,
        combined.slice(-800),
      );
    }

    const calls = readFileSync(log, 'utf8');
    if (!calls.includes('golden-build-guest.sh') || !calls.includes('images create')) {
      return simWorldFailure('golden-build-guest.sh was never invoked by hq-golden-bake.sh', calls);
    }

    const unit = readFileSync(join(systemd, 'golden-els-hand-prep.service'), 'utf8');
    if (!unit.includes('ExecStart=/usr/local/bin/golden-els-hand-prep.sh') || !combined.includes('STEP gate-mirror ') || !combined.includes('BUILD-OK')) return simWorldFailure('guest output or unit missing', combined.slice(-1000));
    rmSync(join(localbin, 'golden-els-hand-prep.sh'), { force: true });
    rmSync(join(remoteTmp, 'golden-els-hand-prep.sh'), { force: true });
    writeFileSync(log, '');
    const failed = bake(true);
    const failureOutput = `${failed.stdout ?? ''}\n${failed.stderr ?? ''}`;
    if (failed.status === 0 || !failureOutput.includes('BUILD-FAIL els-hand-prep') || readFileSync(log, 'utf8').includes('images create')) return simWorldFailure('missing prep must fail without imaging', failureOutput.slice(-1200));
    ctx.recorder.event('golden.build.guest.executed', { ok: true });
    return { ok: true };
  },
}];
