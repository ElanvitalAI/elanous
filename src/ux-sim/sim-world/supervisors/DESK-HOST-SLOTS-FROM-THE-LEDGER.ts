import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeHostFacts } from '../../../guardian-agent/hosts.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { resourceFacts, resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { placementPolicy, typecheckKeepGb } from '../../../kit/gate-desk/placement.js';
import { reserveGbFor } from '../../../land-graph/land-checks-remote.js';
import { capacityLedgerPath, deskRoot, liveDispatchRoom, liveDeskStore, liveScaleTick } from '../../../kit/gate-desk/live.js';
import { getUserConfig, runWithUserConfigSnapshot } from '../../../user-config/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESK-HOST-SLOTS-FROM-THE-LEDGER',
  title: 'Guardian facts through the ledger decide desk seats',
  async run(ctx) {
    const slots = placementPolicy().slots;
    if (!slots) return simWorldFailure('The slot policy is missing: expected a policy, observed none.');
    const mem = (n: number) => Math.max(reserveGbFor(slots, 'permanent'), typecheckKeepGb({})) + (n + 0.5) * slots.memGb.tsc;
    // Expected seats are independent of the implementation: memory for four, one or zero;
    // one server has only three cores, and the very large server reaches the shipped cap.
    const cases = [
      { cores: 8, memory: mem(4), expected: 4 },
      { cores: 3, memory: mem(4), expected: 3 },
      { cores: 8, memory: mem(1), expected: 1 },
      { cores: 8, memory: mem(0), expected: 0 },
      { cores: 256, memory: mem(12), expected: 8 },
      { cores: 8, memory: mem(4), expected: 3, override: 3 },
      { cores: null, memory: null, expected: 2 },
    ] as const;
    const now = Date.parse('2026-12-22T05:10:00Z');
    const host = `sim-${ctx.seed}`;
    const keys = ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY'];
    const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
    // The capsule's TMPDIR can be inside the production ~/.elanous tree, where the
    // ledger write guard rightly refuses even a simulated write. Use a private test
    // universe outside that tree rather than bypassing the guard.
    const universe = mkdtempSync('/tmp/sim-desk-ledger-');
    try {
      for (const [i, item] of cases.entries()) {
        const root = join(universe, `desk-ledger-${i}`);
        const ledger = join(root, 'world.jsonl');
        mkdirSync(deskRoot(root), { recursive: true });
        process.env.ELANOUS_STATE_DIR = root;
        process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
        process.env.RESOURCE_FACTS_LEDGER = ledger;
        process.env.RESOURCE_FACTS_POLICY = join(root, 'facts-policy.json');
        writeFileSync(process.env.RESOURCE_FACTS_POLICY, JSON.stringify({ hosts: {} }));
        if (item.cores !== null) {
          const written = writeHostFacts([{ host, reachable: true, load1: 0.1, ncpu: item.cores, memAvailGb: item.memory, diskFreeMb: 100_000 }], new Date(now), ledger);
          if (written !== 1) return simWorldFailure(`Guardian facts rows written for ${host}: expected 1, observed ${written}.`);
          const rows = readResourceLedger(ledger);
          if (!rows.some(r => r.event === 'world-actor' && r.actor.meta?.ncpu === item.cores && r.actor.meta?.memAvailGb === item.memory))
            return simWorldFailure(`Guardian ledger row for ${host} cores ${item.cores} and memory ${item.memory}: expected 1 matching row, observed 0.`);
          resetResourceFactsCache();
          const fact = resourceFacts({ now: new Date(now), fresh: true }).hosts.find(f => f.host === host);
          if (fact?.ncpu !== item.cores || fact?.memAvailGb !== item.memory || fact?.source !== 'ledger')
            return simWorldFailure(`Ledger facts for ${host}: expected cores ${item.cores}, memory ${item.memory}, source ledger; observed cores ${fact?.ncpu}, memory ${fact?.memAvailGb}, source ${fact?.source}.`);
        }
        writeFileSync(capacityLedgerPath(root), JSON.stringify({ v: 1, id: 'room', type: 'room', at: new Date(now).toISOString(), by: 'GUARDIAN', why: 'test universe', lanes: { 'cheap-check': [{ host, slots: 100, freeSlots: 100, leaseId: 'lease', grantedAt: new Date(now).toISOString(), expiresAt: null }] } }) + '\n');
        resetResourceFactsCache();
        const config = getUserConfig();
        const gateRemote = 'override' in item ? { hostCaps: { [host]: item.override } } : {};
        const store = liveDeskStore(root);
        const rows = runWithUserConfigSnapshot({ ...config, gateRemote }, () => liveDispatchRoom(root, now, store).room('cheap-check'));
        const actual = rows.find(r => r.host === host)?.slotCap ?? 0;
        let events: Record<string, unknown>[] = [];
        try { events = readFileSync(join(deskRoot(root), 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); } catch { /* no events */ }
        const defaults = events.filter(e => e.ev === 'host-slots-defaulted' && e.host === host);
        const expectedEvents = Number(item.cores === null);
        ctx.recorder.event('desk-ledger', { ...item, actual, defaults });
        if (actual !== item.expected) return simWorldFailure(`Host ${host} cores ${item.cores} memory ${item.memory} seats: expected ${item.expected}, observed ${actual}.`);
        if (defaults.length !== expectedEvents) return simWorldFailure(`Host ${host} default events: expected ${expectedEvents}, observed ${defaults.length}.`);
        if (defaults.some(e => e.slotCap !== item.expected)) return simWorldFailure(`Host ${host} default event seats: expected ${item.expected}, observed ${defaults[0]?.slotCap}.`);
        if (i === 0) {
          const tick = runWithUserConfigSnapshot({ ...config, gateRemote: {} }, () => liveScaleTick(root, { nowMs: now }));
          const actualTick = tick.lanes.find(l => l.lane === 'cheap-check')?.hostRoom ?? null;
          ctx.recorder.event('desk-tick', { expected: 4, actual: actualTick, phases: tick.budget.phasesSec });
          if (actualTick !== 4) return simWorldFailure(`Live desk tick cheap-check seats for ${host}: expected 4, observed ${actualTick}.`);
        }
      }
      return { ok: true };
    } finally {
      for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
      resetResourceFactsCache();
      rmSync(universe, { recursive: true, force: true });
    }
  },
}];
