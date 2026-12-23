import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-TAILNET-EPHEMERAL-TAG-ACL-PROOF', title: 'Tagged spot launches and HQ network isolation',
  async run(ctx) {
    spotTailnetProof(ctx.universeRoot);
    ctx.recorder.event('spot.tailnet', { providers: ['aws', 'gcp'], offlineSpots: 700 });
    return { ok: true };
  },
}];
