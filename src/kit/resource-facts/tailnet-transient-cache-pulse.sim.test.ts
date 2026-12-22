import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveTailnetPresence, liveTailnetProbeError, liveTransientPeer, resetTailnetMemo } from './availability.js';
import { runHostAvailabilityPulse } from './availability-pulse.js';
import type { HostProbe } from '../../guardian-agent/hosts.js';

// Exercise the actual memo refresh and its production predicate, not a copied set.
test('transient exclusions survive a failed cached status refresh through the pulse', () => {
  const root = mkdtempSync(join(tmpdir(), 'tailnet-cache-pulse-'));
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
    process.env.PATH = `${root}:${path}`;
    Date.now = () => now;
    resetTailnetMemo();
    liveTailnetPresence('spot-0');
    expect(liveTransientPeer('spot-0')).toBe(true);
    // Expire any normal policy TTL and cause an actual spawn failure.
    writeFileSync(join(root, 'tailscale'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    now += 24 * 60 * 60 * 1000;
    expect(liveTailnetProbeError()?.probe).toBe('tailnet-status');
    expect(liveTailnetPresence('spot-0')).toBe('unknown');
    const probes: HostProbe[] = [
      ...Array.from({ length: 6 }, (_, i) => ({ host: `live-${i}`, reachable: true, load1: 1, ncpu: 8 })),
      ...Array.from({ length: 28 }, (_, i) => ({ host: `spot-${i}`, reachable: false, load1: null, ncpu: null })),
    ];
    const events: string[] = [];
    runHostAvailabilityPulse(probes, new Date(now), root, {
      checkHq: () => null, poolSize: () => 6, publish: e => { events.push(e); }, card: () => null,
      transientPeer: liveTransientPeer,
    }, join(root, 'ledger.jsonl'));
    expect(events).not.toContain('hq-network-degraded');
  } finally {
    Date.now = clock;
    if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
    resetTailnetMemo();
    rmSync(root, { recursive: true, force: true });
  }
});
