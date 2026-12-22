import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FACTS_REFRESH_MS, writeHostFacts, type HostProbe } from '../../../guardian-agent/hosts.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

// C1/U1: synthetic stored facts enter the real Guardian ledger writer. No transport or process lifecycle changes:
// E2–E7 setsid/double-fork/sync-busy/reaper/windows/inherited-fd are not applicable.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-GUARDIAN-HOST-FACTS-FRESH-PROOF',
  title: 'Guardian repairs stale or untrustworthy host facts once without changing host ownership',
  async run(ctx) {
    const now = new Date('2026-12-21T12:00:00.000Z');
    const host = `fixture-guardian-${ctx.seed}`;
    const path = join(ctx.universeRoot, 'host-facts.jsonl');
    const stamps = [new Date(+now - FACTS_REFRESH_MS).toISOString(), 'invalid', new Date(+now + FACTS_REFRESH_MS).toISOString()];
    for (const factsOnly of [false, true]) for (const full of [false, true]) for (const stamp of stamps) {
      const probe: HostProbe = { host, paid: false, reachable: true, load1: 1, ncpu: 4, factsOnly,
        ...(full ? { memAvailGb: 8, diskFreeMb: 2048 } : {}) };
      // Keep the capacity heartbeat fresh to exercise factsAt independently.
      const meta = { health: 'reserved', maintenance: { phase: 'maintenance' }, load1: 1, ncpu: 4, leases: 0,
        factsAt: stamp, ownerMarker: 'preserved', ...(full ? { memAvailGb: 8, diskFreeMb: 2048,
          capacity: { cores: 4, load1: 1, memAvailGb: 8, diskFreeGb: 2 },
          lastHeartbeatAt: now.toISOString(), lastHeartbeatSource: 'loop:guardian/lease' } : {}) };
      writeFileSync(path, JSON.stringify({ event: 'world-actor', at: new Date(+now - FACTS_REFRESH_MS).toISOString(),
        by: 'fixture', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', host, registered: true, meta } }) + '\n');
      const repaired = writeHostFacts([probe, probe], now, path);
      const repeat = writeHostFacts([probe], now, path);
      const events = readResourceLedger(path);
      const row = foldWorld(events, now).actors.find(a => a.id === `host:${host}`);
      const observed = { stamp, factsOnly, full, repaired, repeat, rows: events.length, meta: row?.meta };
      ctx.recorder.event('guardian.host-facts-fresh', observed);
      if (repaired !== 1 || repeat !== 0 || events.length !== 2 || row?.meta.factsAt !== now.toISOString()
        || row.meta.health !== 'reserved' || row.meta.ownerMarker !== 'preserved')
        return { ok: false, reason: 'Host facts did not converge in one refresh', diff: JSON.stringify(observed) };
    }
    return { ok: true };
  },
}];
