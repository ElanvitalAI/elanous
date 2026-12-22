import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveTailnetPresence, liveTailnetProbeError, liveTransientPeer, resetTailnetMemo } from '../../../kit/resource-facts/availability.js';
import { runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import type { HostProbe } from '../../../guardian-agent/hosts.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TAILNET-ERR-TRANSIENT-PRESERVE',
  title: 'Transient peer exclusions survive a failed cached tailnet refresh',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'tailnet-cache-pulse-'));
    const path = process.env.PATH;
    const clock = Date.now;
    let now = clock();
    try {
      const fixture = join(root, 'status.json');
      const peers = Object.fromEntries(Array.from({ length: 28 }, (_, i) => [String(i), {
        HostName: `spot-${i}`, DNSName: `spot-${i}.example.`, TailscaleIPs: [`100.64.0.${i + 1}`], Online: false, Ephemeral: true,
      }]));
      writeFileSync(fixture, JSON.stringify({ BackendState: 'Running', Peer: peers }));
      writeFileSync(join(root, 'tailscale'), `#!/bin/sh\ncat '${fixture}'\n`, { mode: 0o755 });
      process.env.PATH = `${root}:${path ?? ''}`;
      Date.now = () => now;
      resetTailnetMemo();
      liveTailnetPresence('spot-0');
      const initiallyTransient = liveTransientPeer('spot-0');
      writeFileSync(join(root, 'tailscale'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      now += 24 * 60 * 60 * 1000;
      const error = liveTailnetProbeError();
      const presence = liveTailnetPresence('spot-0');
      const preserved = Array.from({ length: 28 }, (_, i) => liveTransientPeer(`spot-${i}`)).every(Boolean);
      const probes: HostProbe[] = [
        ...Array.from({ length: 6 }, (_, i) => ({ host: `live-${i}`, reachable: true, load1: 1, ncpu: 8 })),
        ...Array.from({ length: 28 }, (_, i) => ({ host: `spot-${i}`, reachable: false, load1: null, ncpu: null })),
      ];
      const events: string[] = [];
      runHostAvailabilityPulse(probes, new Date(now), root, {
        checkHq: () => null, poolSize: () => 6, publish: e => { events.push(e); }, card: () => null,
        transientPeer: liveTransientPeer,
      }, join(root, 'ledger.jsonl'));
      const observed = { initiallyTransient, error: error?.probe, presence, preserved, events };
      ctx.recorder.event('transient-cache-refresh', observed);
      return initiallyTransient && error?.probe === 'tailnet-status' && presence === 'unknown' && preserved && !events.includes('hq-network-degraded')
        ? { ok: true } : { ok: false, reason: 'Failed refresh lost transient peer exclusions or degraded the pulse', diff: JSON.stringify(observed) };
    } finally {
      Date.now = clock;
      if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
      resetTailnetMemo();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
