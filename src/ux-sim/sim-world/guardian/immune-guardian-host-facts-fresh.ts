// IMMUNE-GUARDIAN-HOST-FACTS-FRESH — Stale own-host facts trigger exactly one guardian refresh and the stored facts are current.
// Done-when «낡은 사실 합성 → 갱신 1»: the guardian probes its OWN host (hosts.ts probeHost · the local path, no ssh), writes
// its facts into a world ledger inside ctx.universeRoot (hosts.ts writeHostFacts · the real write door), and then:
//   fresh facts (1 min old)        → 0 rows (no refresh storm)
//   synthetic stale facts (6 min)  → exactly 1 row, and the folded row's factsAt is the refresh time
//   the same pulse again           → 0 rows (one refresh, not two)
// Every expected value below is an independent literal.
import { writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { probeHost, writeHostFacts } from '../../../guardian-agent/hosts.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T_SEED = '2026-12-22T10:00:00.000Z';
const T_FRESH = '2026-12-22T10:01:00.000Z';
const T_STALE = '2026-12-22T10:06:00.000Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'IMMUNE-GUARDIAN-HOST-FACTS-FRESH',
    title: 'Stale own-host facts trigger exactly one guardian refresh and the stored facts are current',
    async run(ctx) {
      const self = hostname().split('.')[0]!.toLowerCase();
      const ledger = join(ctx.universeRoot, 'events.jsonl');
      writeFileSync(ledger, '');
      // One real probe of the guardian's own host, reused for every pulse so the measurement itself never moves.
      const probe = probeHost(self);
      ctx.recorder.event('own-host-probe', { reachable: probe.reachable, measured: probe.load1 !== null && !!probe.ncpu });
      const factsAt = (at: string) => {
        const row = foldWorld(readResourceLedger(ledger), new Date(at)).actors.find(a => a.host === self && a.kind === 'host');
        return row?.meta?.factsAt ?? null;
      };
      const seeded = writeHostFacts([probe], new Date(T_SEED), ledger);
      const fresh = writeHostFacts([probe], new Date(T_FRESH), ledger);
      const afterFresh = factsAt(T_FRESH);
      const refreshed = writeHostFacts([probe], new Date(T_STALE), ledger);
      const afterStale = factsAt(T_STALE);
      const again = writeHostFacts([probe], new Date(T_STALE), ledger);
      const observed = { reachable: probe.reachable, seeded, fresh, afterFresh, refreshed, afterStale, again };
      ctx.recorder.event('host-facts-refresh', observed);
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: refreshed === 1 ? 1 : 0, calls: 4 });
      const expected = { reachable: true, seeded: 1, fresh: 0, afterFresh: T_SEED, refreshed: 1, afterStale: T_STALE, again: 0 };
      if (JSON.stringify(observed) !== JSON.stringify(expected)) {
        return simWorldFailure(`observed ${JSON.stringify(observed)} · expected ${JSON.stringify(expected)}`, 'stale own-host facts not refreshed exactly once');
      }
      return { ok: true };
    },
  },
];
