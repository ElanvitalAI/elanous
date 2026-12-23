import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spotTailnetProof } from './GOAL-SPOT-TAILNET-EPHEMERAL-TAG-ACL-PROOF.js';
import { hqNetworkDegraded, hqNetworkStatePath, liveAvailabilityPolicy, liveTailnetProbeError, liveTransientPeer, resetTailnetMemo } from '../../../kit/resource-facts/availability.js';
import { tailnetStatusBufferLimit } from '../../../kit/tailnet-status.js';
import { liveHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-TAILNET-EPHEMERAL-TAG-ACL-REPAIR', title: 'Missing transient peers through the live guardian pulse',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'spot-repair-'));
    const envKeys = ['PATH', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'RESOURCE_FACTS_POLICY', 'RESOURCE_FACTS_LEDGER'] as const;
    const saved = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
    const oldNow = Date.now;
    let clock = oldNow();
    try {
      process.env.PATH = `${root}:${saved.PATH ?? ''}`;
      process.env.ELANOUS_STATE_DIR = root;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      assert.equal(hqNetworkStatePath(), join(root, 'loop-agents', 'guardian', 'hq-network.json'), 'guardian identity storage is isolated');
      process.env.RESOURCE_FACTS_POLICY = join(root, 'policy.json');
      process.env.RESOURCE_FACTS_LEDGER = join(root, 'ledger.jsonl');
      writeFileSync(process.env.RESOURCE_FACTS_POLICY, JSON.stringify({ hosts: {} }));
      writeFileSync(join(root, 'tailscale'), `#!/bin/sh\n/bin/cat '${join(root, 'status.json')}'\n`, { mode: 0o755 });
      writeFileSync(join(root, 'curl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      Date.now = () => clock;
      resetTailnetMemo();
      const spots = Array.from({ length: 700 }, (_, i) => `ephemeral-${i}`);
      const status = (peers: object) => writeFileSync(join(root, 'status.json'), JSON.stringify({ BackendState: 'Running', Peer: peers }));
      status(Object.fromEntries(spots.map(host => [host, { HostName: host, Tags: ['tag:spot'], Online: false }])));
      assert.equal(liveTransientPeer(spots[0]!), true, 'initial trusted tag was observed');
      const probes = (down = false) => [
        { host: 'ordinary-worker', reachable: !down, load1: 1, ncpu: 8 },
        ...spots.map(host => ({ host, reachable: false, load1: null, ncpu: null })),
      ];
      status({ one: { HostName: spots[0], Tags: ['tag:spot'], Online: false } }); // partial peer list after guardian restart
      resetTailnetMemo(); // a fresh process has no in-memory peer history
      clock += (liveAvailabilityPolicy().tailnetStatusTtlSec + 1) * 1000;
      liveHostAvailabilityPulse(probes(), new Date(clock), root, () => null);
      assert.equal(hqNetworkDegraded(root), false, 'missing tagged peers must not create a false HQ HOLD');
      writeFileSync(join(root, 'status.json'), Buffer.alloc(tailnetStatusBufferLimit() + 1024 * 1024, 0x20));
      resetTailnetMemo();
      assert.equal(liveTailnetProbeError()?.reason, 'ENOBUFS', 'oversized status is actually rejected');
      liveHostAvailabilityPulse(probes(), new Date(clock), root, () => null);
      assert.equal(hqNetworkDegraded(root), false, 'oversized status must not create a false HQ HOLD');
      status({}); // successful status after all ephemeral nodes have been auto-deleted
      clock += (liveAvailabilityPolicy().tailnetStatusTtlSec + 1) * 1000;
      liveHostAvailabilityPulse(probes(), new Date(clock), root, () => null);
      assert.equal(hqNetworkDegraded(root), false, 'empty peer list must not create a false HQ HOLD');
      status({ reused: { HostName: spots[0], Online: true } });
      clock += (liveAvailabilityPolicy().tailnetStatusTtlSec + 1) * 1000;
      assert.equal(liveTransientPeer(spots[0]!), false, 'a current permanent peer revokes its old transient identity');
      liveHostAvailabilityPulse(probes(true), new Date(clock + 1), root, () => null);
      assert.equal(hqNetworkDegraded(root), true, 'ordinary permanent host failure still creates HQ HOLD');
      // C1/U1: run the shipped launch door and its existing AWS/GCP assertions; E1: the same assertions reject each mutation.
      spotTailnetProof(root);
      const original = readFileSync(resolve(import.meta.dir, '../../../../scripts/res/spot-actuator.sh'), 'utf8');
      for (const [label, from, to, expected] of [
        ['old-key', 'secret=$(j .joinKeySecret)', 'secret=TAILSCALE_AUTHKEY', /TAILSCALE_SPOT_AUTHKEY/],
        ['no-tag', '--advertise-tags=%s', '--no-advertise-tags=%s', /tailscale up/],
      ] as const) {
        assert(original.includes(from), `${label} mutation applies`);
        const mutant = join(root, `${label}.sh`);
        const here = 'HERE=$(cd "$(dirname "$0")" && pwd)';
        assert(original.includes(here), 'actuator helper path is known');
        writeFileSync(mutant, original.replace(from, to).replace(here, `HERE=${JSON.stringify(resolve(import.meta.dir, '../../../../scripts/res'))}`));
        assert.throws(() => spotTailnetProof(root, mutant), expected, `${label} must fail the C1 launch assertion`);
      }
      ctx.recorder.event('spot-live-pulse', { missing: spots.length, falseHold: false, realHold: true });
      return { ok: true };
    } finally {
      Date.now = oldNow;
      for (const k of envKeys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
      resetTailnetMemo();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
