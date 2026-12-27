import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import type { HostProbe } from '../../../guardian-agent/hosts.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OFF-SERVER-NOT-STALE-REST-E1', title: 'Standby hosts remain excluded from stale facts',
  async run(ctx) {
    const root = ctx.universeRoot;
    const ledger = join(root, 'world.jsonl');
    const now = new Date('2026-12-24T00:00:00.000Z');
    const rows = [
      { host: 'reserve-a', health: 'standby', factsAt: '2026-12-22T16:19:00.000Z', tags: ['os:windows'] },
      { host: 'reserve-b', health: 'standby', factsAt: undefined, tags: [] },
      { host: 'stalled-c', health: 'ready', factsAt: '2026-12-22T16:19:00.000Z', tags: [] },
      { host: 'missing-d', health: 'ready', factsAt: undefined, tags: [] },
      { host: 'boundary-e', health: 'ready', factsAt: '2026-12-23T23:40:00.000Z', tags: [] },
    ].map(({ host, health, factsAt, tags }) => ({
      event: 'world-actor', at: now.toISOString(), by: 'SIM',
      actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host,
        meta: { roles: ['gate'], health: 'healthy', registryHealth: health, factsAt, tags } },
    }));
    writeFileSync(ledger, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    const bin = join(root, 'bin'); mkdirSync(bin, { recursive: true });
    for (const name of ['curl', 'tailscale']) {
      const file = join(bin, name); writeFileSync(file, '#!/bin/sh\nexit 0\n'); chmodSync(file, 0o755);
    }
    const oldPath = process.env.PATH, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.PATH = `${bin}:${oldPath ?? ''}`;
    process.env.RESOURCE_FACTS_LEDGER = ledger;
    try {
      // Command failures are observations, not successful measurements. They also avoid real SSH and writes.
      const probes = ['reserve-a', 'reserve-b', 'stalled-c', 'missing-d', 'boundary-e'].map(host => ({ host, reachable: false, load1: null, ncpu: null, commandFailure: 'simulated' })) as unknown as HostProbe[];
      const statePath = join(root, 'loop-agents/guardian/facts-freshness.json');
      for (let i = 0; i < 2; i++) {
        liveHostAvailabilityPulse(probes, now, root, () => 1);
        const state = JSON.parse(readFileSync(statePath, 'utf8'));
        ctx.recorder.event('conditions', { conditions: state.conditions });
        assert.deepEqual(state.conditions, [
          { kind: 'facts-stale', host: 'missing-d', ageMin: 'Infinity', lastFactsAt: null },
          { kind: 'facts-stale', host: 'stalled-c', ageMin: 1901, lastFactsAt: '2026-12-22T16:19:00.000Z' },
        ]);
      }
      return { ok: true };
    } finally {
      if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    }
  },
}];
