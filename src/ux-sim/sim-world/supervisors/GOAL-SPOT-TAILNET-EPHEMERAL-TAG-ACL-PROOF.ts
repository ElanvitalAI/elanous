import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadSpotPolicy, offerArg } from '../../../res-graphs/spot-workers.js';
import { hqNetworkDegraded, liveTransientPeer, resetTailnetMemo } from '../../../kit/resource-facts/availability.js';
import { checkHqNetwork, runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const read = (path: string) => readFileSync(path, 'utf8');

export function spotTailnetProof(root: string, actuator = join(repo, 'scripts/res/spot-actuator.sh')) {
  const home = mkdtempSync(join(root, 'spot-tailnet-'));
  const path = process.env.PATH;
  const file = (name: string) => join(home, name);
  const stub = (name: string, body: string) => writeFileSync(file(name), '#!/bin/bash\n' + body + '\n', { mode: 0o755 });
  try {
    const policy = loadSpotPolicy();
    writeFileSync(file('key'), 'sim');
    writeFileSync(file('key.pub'), 'sim');
    stub('keyless', 'echo "GCP_AUTH_MODE=legacy GCP_KEEP_ON_LABELS=sim"');
    stub('eln', `echo "$*" >> "$HOME/request"
      [[ $MISSING == yes ]] && exit 1
      echo "export $4='sim-private-token'"`);
    const cloud = `echo "$*" >> "$HOME/cloud"
      case "$1 $2" in
        's3 cp') cat > "$HOME/upload" ;;
        's3 presign') echo https://sim.invalid/object ;;
        'ec2 describe-images') echo ami-sim ;;
        'ec2 run-instances'|'compute instances')
          for a in "$@"; do case "$a" in
            file://*) cp "\${a#file://}" "$HOME/boot" ;;
            startup-script=*) cp "\${a#startup-script=}" "$HOME/boot" ;;
          esac; done
          echo i-sim ;;
      esac`;
    stub('aws', cloud);
    stub('gcloud', cloud);
    for (const provider of ['aws', 'gcp']) {
      const offer = policy.offers.find(o => o.provider === provider && o.market === 'spot')!;
      const arg = { ...offerArg(offer, policy), sshKey: file('key'), meshPeers: [] };
      for (const missing of [true, false]) {
        for (const name of ['request', 'cloud', 'boot', 'upload']) rmSync(file(name), { force: true });
        const result = spawnSync('bash', [actuator, 'launch', 'spot-sim-acl', JSON.stringify(arg)], {
          encoding: 'utf8', env: { NODE_ENV: 'test', HOME: home, TMPDIR: home, ELANOUS_CLOUD_CLI_DIR: home,
            ELANOUS_GCP_KEYLESS_ENV: file('keyless'), MISSING: missing ? 'yes' : 'no', TAILSCALE_SPOT_AUTHKEY: 'stale' },
        });
        assert.equal(read(file('request')).trim(), 'secret env --names TAILSCALE_SPOT_AUTHKEY');
        assert(![result.stdout, result.stderr].join('').includes('sim-private-token'));
        if (missing) {
          assert.equal(result.status, 1);
          assert.match(result.stdout, /missing in eln secret/);
          assert(!existsSync(file('cloud')));
          continue;
        }
        assert.equal(result.status, 0);
        assert(read(file('upload')) === 'sim-private-token');
        const boot = read(file('boot'));
        assert(![boot, read(file('cloud'))].join('').includes('sim-private-token'));
        assert.match(boot, /tailscale up --reset --auth-key=file:\S+ --hostname="\$HN" --advertise-tags=tag:spot &&/);
        const joined = runCapturedBoot(home, file('boot'));
        const argv = joined.calls.split('\n').filter(l => l.startsWith('ARGV:'));
        const expected = 'ARGV: up --reset --auth-key=file:/root/.ts.key --hostname=spot-sim-acl --advertise-tags=tag:spot';
        assert.equal(argv.join('\n'), expected, `tailscale join: expected ${expected}, observed ${argv.join('\n') || joined.calls}`);
        const seen = [joined.out, joined.err, joined.calls, joined.history].join('\n');
        assert.equal(seen.includes('sim-private-token'), false, `key value: expected absent from argv, stdout, stderr, and shell history, observed ${JSON.stringify({ out: joined.out, err: joined.err, calls: joined.calls, history: joined.history })}`);
      }
    }
    assert.match(read(join(repo, 'graphs/policies/res-service-hosts.yaml')), /authkey_secret: TAILSCALE_AUTHKEY\b/);
    assert(read(join(repo, 'scripts/dr/hq-cloud-tailnet-join.sh')).split('\n').some(l => l.startsWith('gssh ') && l.includes('TAILSCALE_AUTHKEY')));

    const spots = Array.from({ length: 700 }, (_, i) => ({
      HostName: 'sim-' + i, Online: false, Tags: ['tag:spot'], Padding: 'x'.repeat(1600),
    }));
    const permanent = ['sim-east', 'sim-west'];
    stub('tailscale', `[[ "$*" == 'status --json' ]] || exit 1
      cat "$(dirname "$0")/status"`);
    stub('curl', 'exit 0');
    process.env.PATH = home + ':' + path;
    for (const reachable of [true, false]) {
      const peers = [...spots, { HostName: 'sim-temp', Online: false, Ephemeral: true },
        ...permanent.map(HostName => ({ HostName, Online: reachable }))];
      writeFileSync(file('status'), JSON.stringify({ BackendState: 'Running', Self: { Online: true }, Peer: { ...peers } }));
      resetTailnetMemo();
      const probes = peers.map(p => ({ host: p.HostName, reachable: p.Online, load1: p.Online ? 1 : null, ncpu: p.Online ? 8 : null }));
      runHostAvailabilityPulse(probes, new Date(), home, {
        checkHq: checkHqNetwork, transientPeer: liveTransientPeer, poolSize: () => 2, card: () => null,
        publish(event, data) { if (event === 'hq-network-degraded') assert.equal(data.total, 2); },
      }, file('ledger.jsonl'));
      assert.equal(hqNetworkDegraded(home), !reachable);
    }
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
    resetTailnetMemo();
    rmSync(home, { recursive: true, force: true });
  }
}


// The launch door only writes this file. Run that file: curl, systemctl, apt-get, and tailscale are the other machines.
function runCapturedBoot(home: string, boot: string) {
  const bootText = read(boot);
  const guest = join(home, 'guest');
  const bin = join(guest, 'bin');
  const share = join(guest, 'share');
  mkdirSync(bin, { recursive: true });
  mkdirSync(share, { recursive: true });
  mkdirSync(join(guest, 'root'), { recursive: true });
  mkdirSync(join(guest, 'etc/systemd/system/tailscaled.service.d'), { recursive: true });
  mkdirSync(join(guest, 'etc/sysctl.d'), { recursive: true });
  mkdirSync(join(guest, 'var/lib/tailscale'), { recursive: true });
  mkdirSync(join(guest, 'run'), { recursive: true });
  mkdirSync(join(guest, 'home/ubuntu'), { recursive: true });
  mkdirSync(join(guest, 'usr-local/bin'), { recursive: true });
  mkdirSync(join(guest, 'usr-local/include/node'), { recursive: true });
  mkdirSync(join(guest, 'usr-local/sbin'), { recursive: true });
  writeFileSync(join(guest, 'etc/environment'), 'PATH="/usr/bin"\n');
  writeFileSync(join(guest, 'etc/passwd'), 'root:x:0:0::/root:/bin/bash\nubuntu:x:1000:1000::/home/ubuntu:/bin/bash\n');
  writeFileSync(join(guest, 'etc/group'), 'root:x:0:\nubuntu:x:1000:\nspotnotice:x:999:\n');
  const version = bootText.match(/x86_64\) ARCH=x64; NV=([^;]+);/)?.[1];
  if (!version) throw new Error('captured boot: expected the x64 node pin, observed none');
  writeFileSync(join(guest, 'usr-local/bin/node'), `#!/bin/sh\ncase "$1" in --version) echo ${version};; -p) echo x64;; esac\n`, { mode: 0o755 });
  writeFileSync(join(guest, 'usr-local/include/node/.version'), version + '\n');
  const log = (name: string, body: string) => writeFileSync(join(bin, name), '#!/bin/bash\n' + body + '\n', { mode: 0o755 });
  for (const name of ['hostnamectl', 'systemctl', 'apt-get', 'nft', 'groupadd', 'systemd-run', 'sysctl', 'chown']) {
    log(name, 'echo "$0 $*" >> "$SIM/calls"\nexit 0');
  }
  log('curl', `echo "curl $*" >> "$SIM/calls"
out=""; prev=""
for a in "$@"; do [[ $prev == -o ]] && out=$a; prev=$a; done
[[ -n $out ]] && printf '%s' 'sim-private-token' > "$out"
exit 0`);
  log('tailscale', `echo "tailscale $*" >> "$SIM/calls"
printf 'ARGV:' >> "$SIM/calls"
printf ' %q' "$@" >> "$SIM/calls"
echo >> "$SIM/calls"
exit 0`);
  log('getent', `echo "getent $*" >> "$SIM/calls"
case "$1" in
  passwd) echo "ubuntu:x:1000:1000::/home/ubuntu:/bin/bash" ;;
  group) echo "spotnotice:x:999:" ;;
  ahostsv4) echo "1.2.3.4 STREAM" ;;
esac
exit 0`);
  log('dpkg-query', 'echo "dpkg-query $*" >> "$SIM/calls"\necho "installed 99"');
  log('install', 'args=()\nwhile (($#)); do\n  case "$1" in\n    -o|-g) shift 2 ;;\n    *) args+=("$1"); shift ;;\n  esac\ndone\nexec /usr/bin/install "${args[@]}"');
  writeFileSync(join(share, 'calls'), '');
  const ran = spawnSync('bwrap', [
    '--unshare-user', '--uid', '0', '--gid', '0',
    '--ro-bind', '/bin', '/bin', '--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64',
    '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp',
    '--bind', join(guest, 'root'), '/root',
    '--bind', join(guest, 'etc'), '/etc',
    '--bind', join(guest, 'var'), '/var',
    '--bind', join(guest, 'run'), '/run',
    '--bind', join(guest, 'home'), '/home',
    '--bind', join(guest, 'usr-local'), '/usr/local',
    '--bind', bin, '/stubs',
    '--bind', boot, '/boot.sh',
    '--bind', share, '/sim',
    '--setenv', 'PATH', '/stubs:/usr/bin:/bin',
    '--setenv', 'HOME', '/root', '--setenv', 'TMPDIR', '/tmp', '--setenv', 'SIM', '/sim',
    '--setenv', 'HISTFILE', '/root/.bash_history', '--setenv', 'HISTSIZE', '5000',
    'bash', '/boot.sh',
  ], { encoding: 'utf8' });
  assert.equal(ran.status, 0, `captured boot: expected tailscale join to finish, observed status ${ran.status} ${ran.stderr}`);
  const history = existsSync(join(guest, 'root/.bash_history')) ? read(join(guest, 'root/.bash_history')) : '';
  return { calls: read(join(share, 'calls')), out: ran.stdout, err: ran.stderr, history };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-TAILNET-EPHEMERAL-TAG-ACL-PROOF', title: 'Tagged spot launches and HQ network isolation',
  async run(ctx) {
    spotTailnetProof(ctx.universeRoot);
    ctx.recorder.event('spot.tailnet', { providers: ['aws', 'gcp'], offlineSpots: 700 });
    return { ok: true };
  },
}];
