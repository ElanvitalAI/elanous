// GOAL-SPOT-STUCK-VERSIONS-UNKNOWN-E5AFFC-PROOF — replay the two aws/golden-aws spot failures
// (spot-aws-12261933-96483f6d, spot-aws-12261950-3afd42a3) through graphs/units/spot-ready.yaml
// (prepareMachine -> scripts/res/spot-actuator.sh version -> scripts/install.sh) and stuck-preparation.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { prepareMachine } from '../../../res-graphs/machine-prepare.js';
import { askForRepairs, notePreparation, stuckKinds } from '../../../res-graphs/stuck-preparation.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../../../kit/resource-facts/defaults.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const ACTUATOR = join(REPO_ROOT, 'scripts/res/spot-actuator.sh');
const GATEWAY_POLICY = join(REPO_ROOT, 'graphs/policies/guardian-spot-workers/gateway.yaml');
const ORIGIN_URL = 'https://github.com/joosung80/elanous-agent.git';
const HOSTS = [
  { host: 'spot-aws-12261933-96483f6d', devStage: false, installSummary: '2 packages installed [369.00ms]', addTime: '1453.00ms' },
  { host: 'spot-aws-12261950-3afd42a3', devStage: true, installSummary: 'Checked 797 installs across 829 packages (no changes) [32.00ms]', addTime: '1.64s' },
] as const;

const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

function git(cwd: string, args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function makeFakeSeatState(root: string): string {
  const seatState = join(root, 'seat-state');
  const seatPrefix = DEFAULT_SEAT_STATE_SEGMENTS.join('/') + '/';
  for (const rel of loadReadinessPolicy().gateRuntimeFiles.filter(f => f.startsWith(seatPrefix))) {
    const target = join(seatState, rel.slice(seatPrefix.length));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }
  return seatState;
}

interface HostFixture {
  readonly home: string;
  readonly bin: string;
  readonly curlLog: string;
  readonly aptLog: string;
  readonly targetSha: string;
  readonly oldSha: string;
  readonly mirror: string;
}

function makeHostFixture(root: string, opts: {
  readonly host: string;
  readonly devStage: boolean;
  readonly installSummary: string;
  readonly addTime: string;
  readonly installerSource: string;
  readonly failSelfUpdate?: string;
}): HostFixture {
  const home = join(root, 'hosts', opts.host);
  const bin = join(home, 'fake-bin');
  const mirror = join(home, 'elanous-hq/repo.git');
  const srcCheckout = join(home, 'source/elanous-agent');
  const readyLink = join(home, 'source/elanous-ready');
  const installRoot = join(home, '.local/share/elanous');
  const curlLog = join(home, 'curl.log');
  const aptLog = join(home, 'apt.log');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(home, 'elanous-hq'), { recursive: true });
  mkdirSync(join(home, 'source'), { recursive: true });
  mkdirSync(join(home, '.elanous/spot'), { recursive: true });
  mkdirSync(join(home, '.bun/bin'), { recursive: true });
  mkdirSync(join(home, '.local/bin'), { recursive: true });
  writeFileSync(curlLog, '');
  writeFileSync(aptLog, '');

  // Build a real git repo with old commit (baked golden-aws) and target commit (0.4.29-dev.0, .bun-version=1.5.0, real scripts/install.sh).
  mkdirSync(join(srcCheckout, 'scripts'), { recursive: true });
  mkdirSync(join(srcCheckout, 'bin'), { recursive: true });
  mkdirSync(join(srcCheckout, 'src/version'), { recursive: true });
  git(srcCheckout, ['init', '-q', '-b', 'main']);
  git(srcCheckout, ['config', 'user.name', 'Elanous Spot Worker']);
  git(srcCheckout, ['config', 'user.email', 'spot-worker@elanous.local']);
  writeFileSync(join(srcCheckout, 'package.json'), JSON.stringify({ name: 'elanous', version: '0.4.28-dev.0', bin: { elanous: 'bin/elanous.mjs' } }, null, 2) + '\n');
  writeFileSync(join(srcCheckout, 'bun.lock'), '{}\n');
  writeFileSync(join(srcCheckout, '.bun-version'), '1.4.2\n');
  writeFileSync(join(srcCheckout, 'bin/elanous.mjs'), '#!/usr/bin/env bun\n');
  writeFileSync(join(srcCheckout, 'scripts/npm-postinstall.cjs'), 'process.exit(0);\n');
  git(srcCheckout, ['add', '.']);
  git(srcCheckout, ['commit', '-q', '-m', 'golden-aws base']);
  const oldSha = git(srcCheckout, ['rev-parse', 'HEAD']);

  writeFileSync(join(srcCheckout, 'package.json'), JSON.stringify({ name: 'elanous', version: '0.4.29-dev.0', bin: { elanous: 'bin/elanous.mjs' } }, null, 2) + '\n');
  writeFileSync(join(srcCheckout, '.bun-version'), '1.5.0\n');
  writeFileSync(join(srcCheckout, 'scripts/install.sh'), opts.installerSource, { mode: 0o755 });
  git(srcCheckout, ['add', '.']);
  git(srcCheckout, ['commit', '-q', '-m', 'target build with bun 1.5.0 pin']);
  const targetSha = git(srcCheckout, ['rev-parse', 'HEAD']);

  // Bare mirror + insteadOf rewrite (same as spot-source.sh, zero GitHub network).
  git(home, ['clone', '-q', '--bare', srcCheckout, mirror]);
  git(mirror, ['update-ref', 'refs/remotes/origin/main', targetSha]);
  git(home, ['clone', '-q', '--bare', mirror, join(home, 'mirror/elanous-agent.git')]);
  git(srcCheckout, ['checkout', '-q', oldSha]);
  git(srcCheckout, ['remote', 'add', 'origin', ORIGIN_URL]);
  writeFileSync(join(srcCheckout, '.git/elanous-source-tree-managed'), '');
  mkdirSync(join(srcCheckout, 'node_modules'), { recursive: true });
  symlinkSync(srcCheckout, readyLink);
  writeFileSync(join(home, '.gitconfig'), `[url "${mirror}"]\n\tinsteadOf = ${ORIGIN_URL}\n[user]\n\tname = Elanous Spot Worker\n\temail = spot-worker@elanous.local\n`);

  // Existing golden-aws eln install at oldSha with servable PWA index.html.
  const oldVerName = `0.4.28-dev.0-${oldSha.slice(0, 12)}`;
  const oldVerDir = join(installRoot, 'versions', oldVerName);
  mkdirSync(join(oldVerDir, 'node_modules/elanous/apps/pwa/out'), { recursive: true });
  writeFileSync(join(oldVerDir, 'node_modules/elanous/apps/pwa/out/index.html'), '<html>ok</html>\n');
  symlinkSync(join('versions', oldVerName), join(installRoot, 'current'));
  const oldRecord = { version: '0.4.28-dev.0', versionDir: `versions/${oldVerName}`, source: srcCheckout, installedAt: '2026-12-26T00:00:00Z', channel: 'dev', commit: oldSha };
  writeFileSync(join(installRoot, 'install.json'), JSON.stringify(oldRecord) + '\n');
  writeFileSync(join(oldVerDir, 'install.json'), JSON.stringify(oldRecord) + '\n');

  const tool = (name: string, body: string) => {
    const p = join(bin, name);
    writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  };

  // Fake bun 1.4.2 reproducing the exact workerSetup stdout/stderr lines while delegating real JS/tarball work to process.execPath.
  const bunScript = `
case "\${1:-}" in
  --version) printf '1.4.2\\n'; exit 0 ;;
  install)
    printf 'bun install v1.4.2 (744846f84)\\n\\n$ node scripts/npm-postinstall.cjs\\n\\n%s\\n' ${quote(opts.installSummary)} >&2
    exit 0 ;;
  add)
    if [[ " $* " == *" --ignore-scripts "* ]]; then
      tgz="\${@: -1}"
      mkdir -p "$PWD/node_modules"
      rm -rf "$PWD/node_modules/elanous" "$PWD/node_modules/package"
      tar -xzf "$tgz" -C "$PWD/node_modules" && mv "$PWD/node_modules/package" "$PWD/node_modules/elanous"
      exit $?
    fi
    printf 'bun add v1.4.2 (744846f84)\\n\\n$ node scripts/npm-postinstall.cjs\\n\\ninstalled node-pty@1.1.0\\ninstalled bufferutil@4.3.0\\n\\n2 packages installed [%s]\\n' ${quote(opts.addTime)} >&2
    exit 0 ;;
  pm)
    if [[ "\${2:-}" == "pack" ]]; then
      dest="."
      shift 2
      while [[ $# -gt 0 ]]; do
        if [[ "$1" == "--destination" ]]; then dest="$2"; shift 2; else shift; fi
      done
      stage=$(mktemp -d)
      mkdir -p "$stage/package/bin" "$stage/package/src/version"
      cp package.json "$stage/package/package.json"
      cp bin/elanous.mjs "$stage/package/bin/elanous.mjs"
      printf '{"commit":"%s"}\\n' "$(git rev-parse HEAD)" > "$stage/package/src/version/packed-revision.json"
      tar -czf "$dest/elanous-0.4.29-dev.0.tgz" -C "$stage" package
      rm -rf "$stage"
      exit 0
    fi ;;
  -e)
    if [[ "\${2:-}" == *"process.execPath"* ]]; then
      printf '%s' ${quote(join(bin, 'bun'))}
      exit 0
    fi ;;
esac
exec ${quote(process.execPath)} "$@"
`;
  tool('bun', bunScript);
  copyFileSync(join(bin, 'bun'), join(home, '.bun/bin/bun'));
  chmodSync(join(home, '.bun/bin/bun'), 0o755);

  // Spot-egress firewall blocks release-assets.githubusercontent.com / bun.sh bootstrap and Ubuntu apt mirrors.
  tool('curl', `printf '%s\\n' "$*" >> ${quote(curlLog)}\nprintf 'curl: (28) Failed to connect to release-assets.githubusercontent.com port 443: Connection timed out\\n' >&2\nexit 28`);
  tool('apt-get', `printf '%s\\n' "$*" >> ${quote(aptLog)}\nprintf 'E: Failed to fetch http://archive.ubuntu.com/ubuntu/dists/noble/InRelease\\n' >&2\nexit 100`);
  tool('sudo', `if [[ "\${1:-}" == "-n" ]]; then shift; fi\nif [[ "\${1:-}" == "DEBIAN_FRONTEND="* ]]; then shift; fi\nif [[ "\${1:-}" == "apt-get" ]]; then exec ${quote(join(bin, 'apt-get'))} "\${@:2}"; fi\nexit 0`);
  tool('dpkg-query', `printf 'installed 99.0-1\\n'`);
  tool('codex', `printf 'codex-cli 0.173.0\\n'`);
  tool('gh', `printf 'gh version 2.45.0\\n'`);
  tool('make', `exit 0`);
  tool('g++', `exit 0`);
  tool('python3', `exit 0`);
  tool('node', `exit 0`);
  tool('unshare', `exit 0`);
  tool('loginctl', `exit 0`);
  tool('systemd-run', `printf '67108864\\n'`);

  // Fake eln that drives the REAL scripts/install.sh from the checked-out target repo.
  const elnBody = opts.failSelfUpdate
    ? `case "\${1:-}" in
  --version)
    ${quote(process.execPath)} -e 'const r=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); console.log("elanous " + r.version + " " + r.commit);' ${quote(join(installRoot, 'install.json'))}
    exit 0 ;;
  self-update)
    printf '%s\\n' ${quote(opts.failSelfUpdate)} >&2
    exit 127 ;;
esac`
    : `case "\${1:-}" in
  --version)
    ${quote(process.execPath)} -e 'const r=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); console.log("elanous " + r.version + " " + r.commit);' ${quote(join(installRoot, 'install.json'))}
    exit 0 ;;
  self-update)
    from=""
    shift
    while [[ $# -gt 0 ]]; do
      if [[ "$1" == "--from" ]]; then from="$2"; shift 2; else shift; fi
    done
    prev_pwa=${quote(join(installRoot, 'current/node_modules/elanous/apps/pwa/out/index.html'))}
    ${opts.devStage
      ? `stage="deadbeef-1234-5678-9abc-def012345678"
    (cd "$from" && ELANOUS_DEV_STAGE="$stage" bash "$from/scripts/install.sh" --no-modify-path --yes --no-setup --prefix ${quote(installRoot)}) || exit $?
    receipt=${quote(installRoot)}"/.stage-$stage.json"
    ver=$(${quote(process.execPath)} -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).versionDir)' "$receipt")
    mkdir -p ${quote(installRoot)}"/$ver/node_modules/elanous/apps/pwa/out"
    cp "$prev_pwa" ${quote(installRoot)}"/$ver/node_modules/elanous/apps/pwa/out/index.html"
    ln -sfn "$ver" ${quote(join(installRoot, 'current'))}
    mv -f "$receipt" ${quote(join(installRoot, 'install.json'))}`
      : `(cd "$from" && bash "$from/scripts/install.sh" --no-modify-path --yes --no-setup --prefix ${quote(installRoot)}) || exit $?
    mkdir -p ${quote(join(installRoot, 'current/node_modules/elanous/apps/pwa/out'))}
    cp ${quote(join(oldVerDir, 'node_modules/elanous/apps/pwa/out/index.html'))} ${quote(join(installRoot, 'current/node_modules/elanous/apps/pwa/out/index.html'))}`}
    exit 0 ;;
esac`;
  tool('eln', elnBody);
  copyFileSync(join(bin, 'eln'), join(home, '.local/bin/eln'));
  chmodSync(join(home, '.local/bin/eln'), 0o755);

  return { home, bin, curlLog, aptLog, targetSha, oldSha, mirror };
}

function makeFakeSsh(sshBin: string, hostsRoot: string) {
  mkdirSync(sshBin, { recursive: true });
  const ssh = join(sshBin, 'ssh');
  writeFileSync(ssh, `#!/usr/bin/env bash
args=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    -o) shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
host="\${args[0]}"
cmd="\${args[1]:-}"
H=${quote(hostsRoot)}"/$host"
export HOME="$H"
export XDG_CONFIG_HOME="$H/.config"
export XDG_CACHE_HOME="$H/.cache"
export BUN_INSTALL="$H/.bun"
export PATH="$H/fake-bin:$H/.bun/bin:$H/.local/bin:/usr/bin:/bin"
export ELANOUS_INSTALL_PREFIX="$H/.local/share/elanous"
if [[ "$cmd" == "bash -s" ]]; then
  exec /usr/bin/env bash -s
else
  exec /usr/bin/env bash -c "$cmd"
fi
`, { mode: 0o755 });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SPOT-STUCK-VERSIONS-UNKNOWN-E5AFFC-PROOF',
    title: 'AWS golden-aws spot passes spot-ready versions without customer Bun re-bootstrap or workerSetup stderr truncation',
    async run(ctx) {
      const installerSource = ctx.readProduct('scripts/install.sh');
      assert.ok(ctx.readProduct('scripts/res/spot-actuator.sh').includes('worker setup failed on $host'));
      const root = join(ctx.universeRoot, `e5affc-${ctx.engine}-${ctx.seed}`);
      const sshBin = join(root, 'ssh-bin');
      const seatState = makeFakeSeatState(root);
      const stateDir = join(root, 'guardian-state');
      const inboxRoot = join(root, 'inbox');
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(inboxRoot, { recursive: true });
      makeFakeSsh(sshBin, join(root, 'hosts'));

      const env = {
        ...process.env,
        ELANOUS_SEAT_STATE: seatState,
        ELANOUS_CLOUD_CLI_DIR: sshBin,
        PATH: `${sshBin}:${process.env.PATH ?? ''}`,
      };

      const runActuator = (host: string, wantSha: string) => {
        const offer = JSON.stringify({
          provider: 'aws', market: 'spot', region: 'ap-northeast-2', zone: 'ap-northeast-2a', type: 'r8g.2xlarge',
          user: 'ubuntu', transport: 'tailnet',
          wantSha, sourceDir: 'source/elanous-ready',
          checkoutScript: 'true',
          gitIdentity: { name: 'Elanous Spot Worker', email: 'spot-worker@elanous.local' },
          aptPackages: [], nativePackages: [], repoPaths: [],
        });
        return spawnSync('bash', [ACTUATOR, 'version', host, offer], {
          cwd: REPO_ROOT, encoding: 'utf8', env,
        });
      };

      // C1 + U1: replay both reported aws/golden-aws machines through graphs/units/spot-ready.yaml (prepareMachine).
      let versionsCalls = 0;
      const hostResults: Array<{ host: string; exit: string; roles: string[]; version: string; curlCalls: number; aptCalls: number }> = [];
      for (const spec of HOSTS) {
        const fx = makeHostFixture(root, { ...spec, installerSource });
        let lastActuatorJson = '';
        const end = await prepareMachine(join(root, 'graph-runs', spec.host), {
          host: spec.host, kind: 'spot', roles: ['gate', 'test', 'hand'], laters: 0,
        }, {
          now: () => Date.now(),
          steps: {
            detect: async () => null,
            source: async () => null,
            versions: async () => {
              versionsCalls += 1;
              const r = runActuator(spec.host, fx.targetSha);
              lastActuatorJson = r.stdout.trim().split('\n').at(-1) ?? '';
              return r.status === 0 ? null : (r.stderr.trim() || r.stdout.trim() || `exit ${r.status}`);
            },
            logins: async () => null,
            check: async () => null,
            think: async () => null,
            commit: async () => null,
            store: async () => null,
            register: async () => null,
          },
          record: row => {
            notePreparation(stateDir, { ...row, kind: 'aws/golden-aws', prep: 'repaired', at: '2026-12-27T12:00:00.000Z' });
          },
        });

        assert.equal(end.exit, 'ready', `${spec.host} stopped at versions: ${end.why}`);
        assert.deepEqual(end.roles, ['gate', 'test', 'hand']);
        assert.equal(end.gaveUp.length, 0);

        const actuatorRow = JSON.parse(lastActuatorJson) as { eln?: string; built?: boolean };
        assert.equal(actuatorRow.eln, `elanous 0.4.29-dev.0 ${fx.targetSha}`);
        assert.equal(actuatorRow.built, true);
        const installRecord = JSON.parse(readFileSync(join(fx.home, '.local/share/elanous/install.json'), 'utf8')) as { version?: string; commit?: string };
        assert.equal(installRecord.version, '0.4.29-dev.0');
        assert.equal(installRecord.commit, fx.targetSha);
        const installed = actuatorRow.eln!;

        const curlLines = readFileSync(fx.curlLog, 'utf8').split('\n').filter(Boolean);
        const aptLines = readFileSync(fx.aptLog, 'utf8').split('\n').filter(Boolean);
        assert.deepEqual(curlLines, [], `${spec.host} attempted bun bootstrap over blocked firewall: ${curlLines.join('; ')}`);
        assert.deepEqual(aptLines, [], `${spec.host} attempted apt-get behind firewall: ${aptLines.join('; ')}`);

        // Never copy/write login files or create keys.
        for (const forbidden of ['.netrc', '.git-credentials', '.ssh/id_ed25519', '.codex/auth.json']) {
          assert.equal(existsSync(join(fx.home, forbidden)), false, `forbidden file created: ${forbidden}`);
        }

        // Repeated state (idempotency): second versions run on an already-caught-up machine also passes cleanly.
        const second = runActuator(spec.host, fx.targetSha);
        assert.equal(second.status, 0, `second versions run failed: ${second.stderr}`);
        assert.equal(readFileSync(fx.curlLog, 'utf8').trim(), '');

        hostResults.push({ host: spec.host, exit: end.exit, roles: end.roles, version: installed, curlCalls: curlLines.length, aptCalls: aptLines.length });
      }

      // Versions step was genuinely run for both hosts, never skipped.
      assert.equal(versionsCalls, 2);

      // No stuck-preparation failure inbox item is opened for aws/golden-aws.
      const stuck = stuckKinds(JSON.parse(readFileSync(join(stateDir, 'prepare-stops.json'), 'utf8')));
      assert.deepEqual(stuck, []);
      const repairs = await askForRepairs(stateDir, inboxRoot, Date.parse('2026-12-27T12:01:00.000Z'));
      assert.deepEqual(repairs.asked, []);

      // E1 + Failure-is-not-a-success: when catch-up genuinely fails after workerSetup succeeds,
      // prepareMachine fails closed (exit=lost) AND workerSetup's bun output no longer truncates the catch-up error.
      const brokenHost = 'spot-aws-12261959-broken01';
      const brokenFx = makeHostFixture(root, {
        host: brokenHost, devStage: true, installSummary: '2 packages installed [369.00ms]', addTime: '1453.00ms',
        installerSource,
        failSelfUpdate: 'dev install failed: simulated-catchup-error-visible',
      });
      const brokenEnd = await prepareMachine(join(root, 'graph-runs', brokenHost), {
        host: brokenHost, kind: 'spot', roles: ['gate', 'test', 'hand'], laters: 0,
      }, {
        now: () => Date.now(),
        steps: {
          detect: async () => null,
          source: async () => null,
          versions: async () => {
            const r = runActuator(brokenHost, brokenFx.targetSha);
            return r.status === 0 ? null : (r.stderr.trim() || r.stdout.trim() || `exit ${r.status}`);
          },
          logins: async () => null,
          check: async () => null,
          think: async () => null,
          commit: async () => null,
          store: async () => null,
          register: async () => null,
        },
        record: () => {},
      });
      assert.equal(brokenEnd.exit, 'lost');
      assert.equal(brokenEnd.gaveUp.length, 1);
      assert.equal(brokenEnd.gaveUp[0]!.step, 'versions');
      assert.match(brokenEnd.gaveUp[0]!.why, new RegExp(`^catch-up to ${brokenFx.targetSha.slice(0, 12)} failed on ${brokenHost}: .*simulated-catchup-error-visible`));
      assert.doesNotMatch(brokenEnd.gaveUp[0]!.why, /installed node-pty@1\.1\.0/);

      // Edge: missing bun on a checkout install still fails closed (never silently succeeds without bun).
      const noBunHome = join(root, 'no-bun-home');
      const noBunCheckout = join(noBunHome, 'checkout');
      const noBunBin = join(noBunHome, 'bin');
      mkdirSync(join(noBunCheckout, 'scripts'), { recursive: true });
      mkdirSync(noBunBin, { recursive: true });
      writeFileSync(join(noBunCheckout, 'scripts/install.sh'), installerSource, { mode: 0o755 });
      writeFileSync(join(noBunCheckout, 'package.json'), JSON.stringify({ name: 'elanous', version: '0.4.29-dev.0' }) + '\n');
      writeFileSync(join(noBunCheckout, '.bun-version'), '1.5.0\n');
      writeFileSync(join(noBunBin, 'curl'), '#!/bin/sh\nexit 28\n', { mode: 0o755 });
      const missingBun = spawnSync('/bin/bash', [join(noBunCheckout, 'scripts/install.sh'), '--no-modify-path', '--yes', '--no-setup', '--no-install-deps', '--prefix', join(noBunHome, 'prefix')], {
        cwd: noBunCheckout, encoding: 'utf8',
        env: { NODE_ENV: 'test', HOME: noBunHome, PATH: `${noBunBin}:/usr/bin:/bin`, ELANOUS_INSTALL_LANG: 'en', ELANOUS_DEV_STAGE: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
      });
      assert.notEqual(missingBun.status, 0, 'missing bun must fail closed');

      // Security never-clause: egress policy was not widened with release-assets.githubusercontent.com.
      assert.doesNotMatch(readFileSync(GATEWAY_POLICY, 'utf8'), /release-assets\.githubusercontent\.com/);

      ctx.recorder.event('spot-versions-repaired', { hosts: hostResults, brokenWhy: brokenEnd.gaveUp[0]!.why, missingBunRc: missingBun.status });
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: hostResults.length, versions_calls: versionsCalls, curl_calls: 0, apt_calls: 0 });
      return { ok: true };
    },
  },
];
