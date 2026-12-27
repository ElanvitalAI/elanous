import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadSpotPolicy, offerArg } from '../../../res-graphs/spot-workers.js';

// Enter the real Azure launch door, capture its custom-data at the fake cloud,
// then run the actual generated install step against synthetic outside devices.
export function spotTailscalePinProof(root: string) {
  const home = mkdtempSync(join(root, 'spot-ts-pin-'));
  try {
    const bin = join(home, 'bin'); mkdirSync(bin);
    const stub = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    const p = loadSpotPolicy(), offer = p.offers.find(o => o.provider === 'azure' && o.market === 'spot');
    if (!offer) throw Error('Azure spot offer missing');
    const key = join(home, 'key'), capture = join(home, 'boot');
    writeFileSync(key, 'fixture'); writeFileSync(key + '.pub', 'ssh-ed25519 fixture');
    stub('eln', `echo "export ${p.providers.joinKeySecret}='fixture'"`);
    stub('aws', `case "$1 $2" in 's3 cp') cat >/dev/null;; 's3 presign') echo https://example.invalid/key;; esac`);
    stub('az', `case "$1 $2" in
      'group exists') echo true;;
      'group create') :;;
      'group show') echo '{"tags":{"owner":"guardian-spot","elanous-host":"spot-azure-sim"}}';;
      'vm create') while (( $# )); do if [[ $1 == --custom-data ]]; then cp "$2" "$CAPTURE"; fi; shift; done; echo '{"id":"fixture","publicIp":"192.0.2.1"}';;
      *) exit 1;; esac`);
    const env = { ...process.env, HOME: home, TMPDIR: home, ELANOUS_CLOUD_CLI_DIR: bin, CAPTURE: capture };
    const launch = spawnSync('bash', [resolve('scripts/res/spot-actuator.sh'), 'launch', 'spot-azure-sim', JSON.stringify({ ...offerArg(offer, p), sshKey: key, meshPeers: [] })], { env, encoding: 'utf8', timeout: 30_000 });
    if (launch.status !== 0) throw Error(`Azure launch failed: ${launch.stderr} ${launch.stdout}`);
    const boot = readFileSync(capture, 'utf8');
    const step = boot.split('# BEGIN spot-tailscale-pin\n')[1]?.split('# END spot-tailscale-pin')[0];
    if (!step || boot.includes('tailscale.com/install.sh')) throw Error('Azure boot must contain the pinned installer only');
    const installRoot = join(home, 'installed');
    mkdirSync(join(installRoot, 'etc/systemd/system'), { recursive: true });
    stub('uname', 'echo "${ARCH:-x86_64}"');
    stub('systemctl', 'exit 0');
    stub('curl', `printf '%s\\n' "$*" >> "$HOME/downloads"\n[ "\${FAIL_DOWNLOAD:-0}" != 1 ] || exit 1\nwhile (( $# )); do if [[ $1 == -o ]]; then cp "$HOME/fixture.tgz" "$2"; exit; fi; shift; done; exit 1`);
    const makeArchive = (arch: string, version: string) => {
      const top = `tailscale_1.78.3_${arch}`, dir = join(home, top); mkdirSync(dir, { recursive: true });
      for (const name of ['tailscale', 'tailscaled']) writeFileSync(join(dir, name), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
      const tar = spawnSync('tar', ['-czf', join(home, 'fixture.tgz'), '-C', home, top]);
      if (tar.status !== 0) throw Error('fixture archive failed');
    };
    const isolatedStep = step.replaceAll('/usr/local/', `${installRoot}/usr/local/`).replaceAll('/etc/systemd/system/', `${installRoot}/etc/systemd/system/`);
    const run = (extra: Record<string, string> = {}) => spawnSync('bash', ['-c', isolatedStep], { env: { ...env, PATH: `${bin}:${process.env.PATH}`, ...extra }, encoding: 'utf8', timeout: 20_000 });
    makeArchive('amd64', '1.78.3');
    const first = run(), second = run();
    const downloads = readFileSync(join(home, 'downloads'), 'utf8');
    const installed = spawnSync(join(installRoot, 'usr/local/bin/tailscale'), ['version'], { encoding: 'utf8' });
    makeArchive('amd64', '1.99.0');
    const wrong = run();
    const failed = run({ FAIL_DOWNLOAD: '1' });
    const unsupported = run({ ARCH: 's390x' });
    makeArchive('arm64', '1.78.3');
    const arm = run({ ARCH: 'aarch64' });
    return { first: first.status, second: second.status, version: installed.stdout.trim(), downloadPinned: downloads.includes('https://pkgs.tailscale.com/stable/tailscale_1.78.3_amd64.tgz'), wrong: wrong.status, failed: failed.status, unsupported: unsupported.status, arm: arm.status };
  } finally { rmSync(home, { recursive: true, force: true }); }
}
