import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DR_TOOLS, workerFixture, WORKER_OUTPUT } from '../../../../scripts/dr/hq-golden-bake.test-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49513-1',
  title: 'hq-golden-bake --apply ships golden-build-guest.sh with valid bash syntax for the els-hand-prep unit heredoc',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'golden-49513');
    const bin = join(root, 'bin');
    const repo = join(root, 'repo');
    const remoteTmp = join(root, 'remote-tmp');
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
    git('add', 'file');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'fixture');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const sha = git('rev-parse', 'HEAD');

    for (const f of DR_TOOLS) writeFileSync(join(tools, f), `#!/bin/bash\necho ${f}\n`);
    workerFixture(root);

    const log = join(root, 'calls.log');
    const fakeGcloud = join(bin, 'gcloud');
    // Replace only the external gcloud CLI boundary; compute scp captures the real staged scripts and
    // compute ssh runs bash -n on the staged golden-build-guest.sh before reporting BUILD-OK.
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
        *.sh) cp -p "$arg" "$REMOTE_TMP/$(basename "$arg")" ;;
      esac
    done ;;
  *" compute ssh "*)
    case "$args" in
      *worker-readiness*) ${WORKER_OUTPUT}; echo "origin_url=https://github.com/joosung80/elanous-agent.git" ;;
      *SSH-OK*) echo SSH-OK ;;
      *golden-build-guest.sh*)
        bash -n "$REMOTE_TMP/golden-build-guest.sh" || exit $?
        bash -n "$REMOTE_TMP/golden-els-hand-prep.sh" || exit $?
        echo "STEP els-hand-prep 1 0"
        echo "STEP eln-install 200 0"
        echo "ELN 0.4.14-dev.0 261213_0510 $FAKE_SHA"
        echo "NODE v26.15.0"
        echo "BUILD-OK" ;;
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
    const r = spawnSync('bash', [script, '--apply', '--sha', sha], {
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
      },
    });

    const combined = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    if (r.status !== 0 || !combined.includes('"outcome":"ok"') || !combined.includes('STEP els-hand-prep 1 0')) {
      return simWorldFailure(
        `hq-golden-bake --apply failed (rc=${r.status})`,
        combined.slice(-800),
      );
    }

    const calls = readFileSync(log, 'utf8');
    if (!calls.includes('golden-build-guest.sh')) {
      return simWorldFailure('golden-build-guest.sh was never invoked by hq-golden-bake.sh', calls);
    }

    ctx.recorder.event('golden.build.guest.syntax', { ok: true });
    return { ok: true };
  },
}];
