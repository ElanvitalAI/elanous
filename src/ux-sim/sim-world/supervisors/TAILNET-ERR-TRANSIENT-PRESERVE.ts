import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hqNetworkDegraded, liveTailnetPresence, liveTailnetProbeError, liveTransientPeer, resetTailnetMemo } from '../../../kit/resource-facts/availability.js';
import { checkHqNetwork, runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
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
      const pulseProbes: HostProbe[] = [
        ...Array.from({ length: 6 }, (_, i) => ({ host: `live-${i}`, reachable: true, load1: 1, ncpu: 8 })),
        ...Array.from({ length: 28 }, (_, i) => ({ host: `spot-${i}`, reachable: i === 0, load1: i === 0 ? 1 : null, ncpu: i === 0 ? 8 : null })),
      ];
      const openRoot = join(root, 'open'), heldRoot = join(root, 'held');
      const openLedger = join(root, 'open.jsonl'), heldLedger = join(root, 'held.jsonl');
      const pulseEvents: string[] = [];
      const ports = {
        checkHq: () => checkHqNetwork('https://example.invalid', liveTailnetProbeError(), () => ({ status: 0 })),
        poolSize: () => 6, publish: (e: string) => { pulseEvents.push(e); }, card: () => null,
        transientPeer: liveTransientPeer,
      };
      runHostAvailabilityPulse(pulseProbes, new Date(now), openRoot, ports, openLedger);
      const openBefore = hqNetworkDegraded(openRoot);
      // Establish an actual prior incident via the product pulse, not a fabricated state file.
      runHostAvailabilityPulse(pulseProbes, new Date(now), heldRoot, { ...ports, checkHq: () => 'upstream down' }, heldLedger);
      const heldBefore = hqNetworkDegraded(heldRoot);
      pulseEvents.length = 0;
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
      // C1/C2 depend on availability.ts readTailnetStatus: `if (status.probeError && previous) return { ...status, transient: previous }`.
      // The failed status must not turn the 27 genuinely dark transient probes into a common-mode hold;
      // the independently reachable transient still receives a healthy host fact through the real writer.
      const openWritten = runHostAvailabilityPulse(pulseProbes, new Date(now), openRoot, ports, openLedger);
      const openAfter = hqNetworkDegraded(openRoot);
      // Read with the product's own reader: the rows on disk may be stored in another shape than they were written.
      const spotFacts = foldWorld(readResourceLedger(openLedger), new Date(now)).actors
        .filter(a => a.host === 'spot-0').map(a => a.meta);
      const spotHealthy = spotFacts.length === 1 && spotFacts[0]!.factsAt === new Date(now).toISOString() && spotFacts[0]!.health === 'healthy';
      // E1 depends on availability-pulse.ts `((inconclusive || counted.length === 0) && previous.since !== null)`.
      const heldWritten = runHostAvailabilityPulse(pulseProbes, new Date(now), heldRoot, ports, heldLedger);
      const heldAfter = hqNetworkDegraded(heldRoot);
      const decisions = { openBefore, openAfter, openWritten, spotFacts, spotHealthy, heldBefore, heldAfter, heldWritten, pulseEvents };
      const observed = { initiallyTransient, error: error?.probe, presence, preserved, events, decisions };
      ctx.recorder.event('transient-cache-refresh', observed);
      return initiallyTransient && error?.probe === 'tailnet-status' && presence === 'unknown' && preserved && !events.includes('hq-network-degraded')
        && !openBefore && !openAfter && openWritten > 0 && spotHealthy
        && heldBefore && heldAfter && heldWritten === 0 && !pulseEvents.includes('hq-network-cleared') && !pulseEvents.includes('hq-network-degraded')
        ? { ok: true } : { ok: false, reason: 'Failed refresh lost transient peer exclusions or degraded the pulse', diff: JSON.stringify(observed) };
    } finally {
      Date.now = clock;
      if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
      resetTailnetMemo();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
