import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSpotPolicy, offerArg } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50467-1',
  title: 'spot_relays rejects derp<number> without a trailing letter in real launch',
  async run({ universeRoot }) {
    const dir = join(universeRoot, 's1');
    const bin = join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    const put = (name: string, body: string) =>
      writeFileSync(join(bin, name), `#!/bin/bash\nset -eu\n${body}\n`, { mode: 0o755 });
    const policy = loadSpotPolicy();
    const aws = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
    const gateway = policy.gateway!;
    Object.assign(gateway, { admin: 'sim', isolated_group: 'sg-ab', family: 'clean', prefixes: { relay: 'pl-a', gcs: 'pl-b' } });

    put('ssh', 'if [[ "$*" == *" spot expect" ]]; then cat > "$HOME/seat"; fi');
    put('eln', 'echo "export $4=\x27fixture\x27"');
    put('aws', `case "$2" in
      cp) cat >/dev/null ;;
      presign) echo https://example.invalid/join ;;
      get-caller-identity) echo 111111111111 ;;
      describe-security-groups) cat "$HOME/group" ;;
      describe-images) echo ami-test ;;
      run-instances) for a in "$@"; do case "$a" in file://*) cp "\${a#file://}" "$HOME/boot";; esac; done; echo i-12345678 ;;
      wait) : ;;
      describe-instances) echo 192.0.2.1 ;;
      *) exit 2 ;; esac`);
    const derpMap = {
      Regions: {
        '7': { RegionCode: 'tok', Nodes: [{ HostName: 'derp7e.tailscale.com' }] },
        '3': { RegionCode: 'sin', Nodes: [{ HostName: 'derp3.tailscale.com' }, { HostName: 'derp3e.tailscale.com' }] },
        '20': { RegionCode: 'hkg', Nodes: [{ HostName: 'derp20b.tailscale.com' }] },
      },
    };
    writeFileSync(join(dir, 'map.json'), JSON.stringify(derpMap));
    put('curl', `cat "${join(dir, 'map.json')}"`);
    writeFileSync(join(dir, 'key'), 'test');
    writeFileSync(join(dir, 'key.pub'), 'ssh-ed25519 test');

    const launch = spawnSync('bash', [
      'scripts/res/spot-actuator.sh', 'launch', 'spot-sim-1',
      JSON.stringify({ ...offerArg(aws, policy), sshKey: join(dir, 'key'), meshPeers: [] }),
    ], { env: { ...process.env, HOME: dir, TMPDIR: dir, ELANOUS_CLOUD_CLI_DIR: bin }, encoding: 'utf8' });

    assert.equal(launch.status, 0, `launch failed: ${launch.stderr}`);
    assert.equal(JSON.parse(launch.stdout).relays, 'map');
    const boot = readFileSync(join(dir, 'boot'), 'utf8');
    const names = /^names='(.*)'$/m.exec(boot)![1]!.split(' ');
    assert.ok(names.includes('derp3e.tailscale.com'), 'valid derp3e.tailscale.com should be included');
    assert.ok(!names.includes('derp3.tailscale.com'), `invalid derp3.tailscale.com without letter entered allowlist: ${names.join(' ')}`);
    return { ok: true };
  },
}];
