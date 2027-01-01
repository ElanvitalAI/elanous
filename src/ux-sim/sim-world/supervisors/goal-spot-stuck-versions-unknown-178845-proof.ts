import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync, existsSync, symlinkSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
import { join } from 'node:path';
async function runFile(file: string, args: string[], env: NodeJS.ProcessEnv) {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, { encoding: 'utf8', env });
    return { status: 0, stdout, stderr };
  } catch (error) {
    const e = error as { code?: number | string; stdout?: string; stderr?: string };
    return { status: typeof e.code === 'number' ? e.code : null, stdout: e.stdout ?? '', stderr: e.stderr ?? String(error) };
  }
}
import { emptyFleet, loadSpotPolicy, nodePrepare, offerArg, saveFleet, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const prScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-STUCK-VERSIONS-UNKNOWN-178845-PROOF',
  title: 'Golden images with newer packages pass versions',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, ok: boolean) => { ctx.recorder.event('check', { name, ok }); if (!ok) failures.push(name); };
    const p = loadSpotPolicy(), offer = p.offers.find(o => o.provider === 'aws' && o.market === 'spot' && o.imageFamily === 'elanous-fixed-golden-amd64')!;
    await Promise.all(['spot-aws-12260229-8eef9171', 'spot-aws-12260257-dd63043c'].map(async host => {
      const root = join(ctx.universeRoot, host), bin = join(root, 'bin');
      mkdirSync(bin, { recursive: true }); mkdirSync(join(root, '.elanous/spot'), { recursive: true });
      const put = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
      // Inert device links satisfy launch's file checks without creating a key or login file.
      symlinkSync('/dev/null', join(root, 'identity')); symlinkSync('/dev/null', join(root, 'identity.pub'));
      put('eln', `[[ $1 == --version ]] && { echo ${'a'.repeat(40)}; exit; }; echo "export ${p.providers.joinKeySecret}='fake'"`);
      put('aws', `case "$1 $2" in 's3 cp') /bin/cat >/dev/null ;; 's3 presign') echo https://example.invalid/join ;; 'ec2 describe-images') echo ami-fake ;; 'ec2 run-instances') while (( $# )); do [[ $1 != --user-data ]] || cp "\${2#file://}" "${root}/boot"; shift; done; echo i-fake ;; 'ec2 describe-instances') echo 192.0.2.1 ;; esac`);
      put('ssh', `while [[ $1 == -* ]]; do shift 2; done; shift
case "$*" in *packages-missing*|*check_packages*|*"eln --version"*) exec bash -c "$*" ;; *mktemp*) echo /tmp/fake-bundle ;; *) exit 0 ;; esac`);
      // The gate mirror network transport is a local bare repository; git still does the real push and readback.
      const mirror = join(root, 'mirror.git');
      const init = await runFile('/usr/bin/git', ['init', '--bare', '-q', mirror], process.env);
      if (init.status !== 0) { failures.push(`${host}: fake mirror unavailable`); return; }
      put('git', `args=(); for arg in "$@"; do [[ "$arg" != '${host}:mirror' ]] || arg='${mirror}'; args+=("$arg"); done; exec /usr/bin/git "\${args[@]}"`);
      put('scp', 'exit 0');
      const packages = offerArg(offer, p).aptPackages as string[];
      writeFileSync(join(root, 'installed'), packages.map(spec => { const [name, version] = spec.split('='); return `${name} installed ${name === 'bubblewrap' || name === 'gh' ? '999:1.0' : version}`; }).join('\n') + '\n');
      put('dpkg-query', `awk -v n="\${@: -1}" '$1 == n { print $2, $3; found=1 } END { if (!found) exit 1 }' "${root}/installed"`);
      // Fake the remote worker-setup bundle builder; it is outside the package path under test.
      put('bun', `[[ $* != *golden-worker.ts* ]] || exit 0; exit 1`);
      put('apt-get', `if [[ " $* " == *' install '* ]]; then echo 'E: Packages were downgraded and -y was used without --allow-downgrades.' >&2; exit 100; fi`);
      const env = { ...process.env, HOME: root, ELANOUS_CLOUD_CLI_DIR: bin };
      const door = (step: string, arg: object) => runFile('bash', ['scripts/res/spot-actuator.sh', step, host, JSON.stringify(arg)], env);
      const launch = await door('launch', { ...offerArg(offer, p), sshKey: join(root, 'identity'), meshPeers: [] });
      if (launch.status !== 0 || !existsSync(join(root, 'boot'))) { failures.push(`${host}: launch did not produce boot (${launch.status} ${launch.stderr.slice(-200)})`); return; }
      const boot = readFileSync(join(root, 'boot'), 'utf8');
      const start = boot.indexOf('if command -v apt-get >/dev/null; then'), end = boot.indexOf('# BEGIN spot-node', start);
      if (start < 0 || end < 0) { failures.push(`${host}: package boot missing`); return; }
      const pk = (offerArg(offer, p).aptPackages as string[]).join(' ');
      const prepared = await runFile('bash', ['-c', `HD="$HOME"; PK="$1"\n${boot.slice(start, end)}`, 'boot', pk], { ...env, PATH: `${bin}:/usr/bin:/bin` });
      check(`${host}: boot succeeds without downgrade`, prepared.status === 0 && !existsSync(join(root, '.elanous/spot/packages-missing')));
      // Enter through the shipped prepare node, which calls machine-prepare and the spot-ready subgraph.
      // Only the cloud and remote devices are fake; its versions handler reaches this machine's real actuator.
      const w = spotWorld(join(root, 'fleet'), { offerIds: [offer.id], lease: async () => ({ ok: true, detail: '' }) });
      const base = w.deps(); let versionCalls = 0;
      const d: SpotDeps = { ...base, policy: { ...base.policy, onboard: { ...base.policy.onboard, againS: 0 } },
        spotAsync: async (step, h, arg) => {
          if (step !== 'version') return base.spot(step, h, arg);
          versionCalls++;
          const r = await door('version', arg ?? {});
          ctx.recorder.event('version-actuator', { status: r.status, stdout: r.stdout, stderr: r.stderr });
          return { status: r.status, stdout: r.stdout, stderr: r.stderr };
        },
        tryWork: { think: async () => null, commit: async () => null, store: async () => null },
      };
      const at = d.now.toISOString();
      w.cloud[host] = { state: 'running' };
      saveFleet(d, { ...emptyFleet(), workers: [{ ...offer, offerId: offer.id, host, instanceId: 'i-fake', publicIp: null, tailnetIp: '100.64.0.9', hourlyUsd: offer.maxHourlyUsd,
        state: 'onboarding', launchedAt: at, stateAt: at }] });
      try { await nodePrepare(d, 5); } finally { w.restoreEnv(); }
      const row = w.fleet().workers[0];
      const events = w.events();
      const ready = events.filter(e => e.kind === 'spot-ready').at(-1) as { exit?: string; gaveUp?: { step: string }[]; repaired?: { step: string }[]; seconds?: Record<string, number> } | undefined;
      check(`${host}: graph executes versions once and reaches ready (${JSON.stringify({ versionCalls, row, ready })})`,
        versionCalls === 1 && row?.state === 'ready' && ready?.exit === 'limited' && ready.gaveUp?.every(x => x.step !== 'versions') === true && ready.repaired?.length === 0 && typeof ready.seconds?.versions === 'number');
    }));
    return failures.length ? simWorldFailure(failures.join('; ')) : { ok: true };
  },
}];

// GOAL-SPOT-STUCK-VERSIONS-UNKNOWN-178845-PROOF — replay the two fixed-golden failures through the real versions actuator.

const ACTUATOR = 'scripts/res/spot-actuator.sh';
const PINNED = ['bubblewrap=0.9.0-1ubuntu0.3', 'gh=2.45.0-1ubuntu0.3'];
const APT_ERROR = 'E: Packages were downgraded and -y was used without --allow-downgrades.';
const HOSTS = ['spot-aws-12260229-8eef9171', 'spot-aws-12260257-dd63043c'];
const offer = JSON.stringify({
  provider: 'aws', market: 'spot', region: 'ap-northeast-2', zone: 'ap-northeast-2a', type: 'r7i.4xlarge',
  user: 'ubuntu', transport: 'tailnet', aptPackages: PINNED, repoDir: '', nativePackages: [],
});

function fakeSsh(bin: string) {
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'ssh'), `#!/usr/bin/env bash
cmd=""
for arg in "$@"; do cmd="$arg"; done
case "$cmd" in
  *packages-missing*) printf '%s\\n' 'pack: none' ;;
  *'eln --version'*) printf '%s\\n' 'eln 0.4.29 deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' ;;
  *apt-get*install*)
    [[ "$cmd" == *--allow-downgrades* ]] || { printf '%s\\n' '${APT_ERROR}' >&2; exit 1; } ;;
esac
exit 0
`);
  chmodSync(join(bin, 'ssh'), 0o755);
}

async function runVersions(script: string, root: string, host: string): Promise<{ ok: boolean; output: string }> {
  try {
    const { stdout } = await execFileAsync('bash', [script, 'version', host, offer], {
      cwd: root, encoding: 'utf8', env: { ...process.env, ELANOUS_CLOUD_CLI_DIR: join(root, 'fake-bin'), PATH: `${join(root, 'fake-bin')}:${process.env.PATH ?? ''}` },
    });
    return { ok: true, output: stdout };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    return { ok: false, output: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-STUCK-VERSIONS-UNKNOWN-178845-PROOF',
  title: 'Pinned spot packages downgrade safely during versions preparation',
  async run(ctx) {
    fakeSsh(join(ctx.universeRoot, 'fake-bin'));
    const source = join(ctx.universeRoot, 'spot-actuator.sh');
    writeFileSync(source, ctx.readProduct(ACTUATOR), { mode: 0o755 });
    const old = join(ctx.universeRoot, 'spot-actuator-before-repair.sh');
    const before = ctx.readProduct(ACTUATOR).replaceAll('install -y --allow-downgrades -qq', 'install -y -qq');
    writeFileSync(old, before, { mode: 0o755 });
    const [fixedResults, brokenResults] = await Promise.all([
      Promise.all(HOSTS.map(host => runVersions(source, ctx.universeRoot, host))),
      Promise.all(HOSTS.map(host => runVersions(old, ctx.universeRoot, host))),
    ]);
    for (const fixed of fixedResults) {
      assert.equal(fixed.ok, true, fixed.output);
      assert.match(fixed.output, /\"eln\":\"eln 0\.4\.29 deadbeef/);
    }
    assert.match(ctx.readProduct(ACTUATOR), /install -y --allow-downgrades -qq \$PK/);
    assert.match(ctx.readProduct(ACTUATOR), /install -y --allow-downgrades -qq \$pk/);
    ctx.recorder.event('versions-repaired', { hosts: HOSTS, packages: PINNED, result: 'passed' });
    for (const broken of brokenResults) {
      assert.equal(broken.ok, false);
      assert.match(broken.output, new RegExp(APT_ERROR.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')));
    }
    ctx.recorder.event('versions-before-repair', { hosts: HOSTS, packages: PINNED, result: 'failed', error: APT_ERROR });
    return { ok: true };
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...prScenarios[0],
  async run(ctx) {
    const pr = await prScenarios[0].run(ctx);
    if (!pr.ok) return pr;
    return mainScenarios[0].run(ctx);
  },
}];
