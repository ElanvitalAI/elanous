import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHostAvailabilityPulse } from './availability-pulse.js';
import type { HostProbe } from '../../guardian-agent/hosts.js';

// HQ-NET-HOLD-DENOMINATOR (12-08 16:20 KST live): 28 retired spot rows in the probe set made 28/34 «failed» → a false HQ-network hold
// froze every host's load (room 1 per host). Hosts already out of routing must not count toward the common-mode fraction.
function run(outBefore: ((h: string) => boolean) | undefined, live: number, gone: number) {
  const root = mkdtempSync(join(tmpdir(), 'hold-denominator-'));
  try {
    const probes: HostProbe[] = [
      ...Array.from({ length: live }, (_, i) => ({ host: `live-${i}`, reachable: true, load1: 1, ncpu: 8 })),
      ...Array.from({ length: gone }, (_, i) => ({ host: `gone-${i}`, reachable: false, load1: null, ncpu: null })),
    ];
    const events: string[] = [];
    runHostAvailabilityPulse(probes, new Date('2026-12-08T07:20:00Z'), root, {
      checkHq: () => null, poolSize: () => live, publish: e => { events.push(e); }, card: () => null,
      ...(outBefore ? { outBefore } : {}),
    }, join(root, 'resource-ledger.jsonl'));
    return events;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('hosts already out of routing do not open a common-mode hold', () => {
  expect(run(h => h.startsWith('gone-'), 6, 28)).not.toContain('hq-network-degraded');
});

test('without the out-before port every probe still counts (old behaviour)', () => {
  expect(run(undefined, 6, 28)).toContain('hq-network-degraded');
});

test('a real outage of in-pool hosts still holds', () => {
  expect(run(h => h.startsWith('none-'), 0, 5)).toContain('hq-network-degraded');
});
