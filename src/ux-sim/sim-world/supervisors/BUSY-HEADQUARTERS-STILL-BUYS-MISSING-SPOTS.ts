import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeFacts, relayRoomOf, saveFleet } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BUSY-HEADQUARTERS-STILL-BUYS-MISSING-SPOTS',
  title: 'Granted seats buy machines and an idle machine ends despite busy HQ',
  async run(ctx) {
    const observations: unknown[] = [], errors: string[] = [];
    for (const seats of [1, 5]) {
      let load = 0.1, free = seats, waiting = 1635;
      const running: Record<string, number> = {};
      const root = join(ctx.universeRoot, `seed-${seats}`), dir = join(root, 'conductor');
      mkdirSync(dir, { recursive: true });
      const w = spotWorld(join(root, 'world'), {
        conductorDir: dir, launchHosts: () => [], placedBatches: () => ({}), deskRunning: () => running,
        relayRoom: async () => relayRoomOf({ loadPerCpu: load, loadMax: w.deps().policy.demand.relayHqLoadPerCpuMax, relay: { slots: free } }),
        stageSlots: () => ({ stages: { impl: { queueDepth: waiting, localRoom: 0, fleetRoom: 0 } } }),
      });
      const writeDemand = () => {
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
        writeFileSync(join(dir, 'place-stuck.json'), JSON.stringify({ at: w.now.toISOString(), ids: [], placeable: waiting, placeableRepairs: 0 }));
      };
      const facts = () => JSON.parse(readFileSync(join(w.root, 'spot-workers/facts.json'), 'utf8'));
      const candidates = () => JSON.parse(readFileSync(join(w.root, 'spot-workers/candidates.json'), 'utf8')).candidates;
      try {
        w.setPressure(true); writeDemand();
        await nodeFacts(w.deps());
        load = w.deps().policy.demand.relayHqLoadPerCpuMax + 1;
        await w.walk('guardian-spot-workers');
        const row = facts().demand.plan.find((r: { stage: string }) => r.stage === 'impl');
        const bought = w.calls.filter(c => c.startsWith('launch:')).length;
        observations.push({ load, seats: free, machines: bought, row });
        if (row?.servable !== seats || row?.hqOverloaded !== true || bought !== Math.ceil(seats / w.deps().policy.demand.slotsPerWorker)) errors.push(`seed ${seats}: launch ${JSON.stringify({ row, bought })}`);
        // Next round: no granted sessions. No new machine, and the plan names the relay seats.
        free = 0; w.tick(1); w.setPressure(true); writeDemand();
        await w.walk('guardian-spot-workers');
        const noSeats = facts().demand.plan.find((r: { stage: string }) => r.stage === 'impl');
        if (noSeats?.servable !== 0 || !/relay capacity/i.test(noSeats?.reason ?? '') || w.calls.filter(c => c.startsWith('launch:')).length !== bought) errors.push(`seed ${seats}: no seats ${JSON.stringify(noSeats)}`);
        // Observe actual work first, so the first-work TTL cannot masquerade as idle retirement.
        for (const worker of w.fleet().workers) running[worker.host] = 1;
        w.tick(1); w.setPressure(false); writeDemand();
        await w.walk('guardian-spot-workers');
        for (const host of Object.keys(running)) delete running[host];
        // A fresh no-demand window: let the real idle clock and guard run until the next round ends it.
        waiting = 0;
        let idleCandidate = false;
        for (let i = 0; i < 11; i++) {
          w.tick(5); w.setPressure(false); writeDemand();
          await w.walk('guardian-spot-workers');
          idleCandidate ||= candidates().some((c: { action: string; allowed: boolean; why?: string }) => c.action === 'retire' && c.allowed && /^idle (?:3[0-9]|[4-9][0-9])\/30 min/.test(c.why ?? ''));
        }
        const ended = w.calls.filter(c => c.startsWith('terminate:')).length;
        observations.push({ load, seats: free, machines: w.fleet().workers.length, idleMinutes: 55, ended });
        if (!ended || !idleCandidate) errors.push(`seed ${seats}: idle not ended ${JSON.stringify(w.events().filter(e => e.kind === 'decision'))}`);
        // The same busy HQ with seats, but the day has already spent its budget.
        const fleet = w.fleet();
        const spent = fleet.workers[0]!;
        spent.launchedAt = new Date(+w.now - 60 * 60_000).toISOString();
        spent.endedAt = w.now.toISOString();
        spent.hourlyUsd = w.deps().policy.budget.stageDailyCapUsd + 1;
        saveFleet(w.deps(), fleet);
        free = seats; waiting = 1635; w.tick(1); w.setPressure(true); writeDemand();
        const beforeMoney = w.calls.filter(c => c.startsWith('launch:')).length;
        await w.walk('guardian-spot-workers');
        const denied = [...w.events()].reverse().find(e => e.kind === 'offer-skip' && /stage daily budget/i.test(String(e.why)));
        observations.push({ load, seats: free, money: 'spent', denied });
        if (!denied || w.calls.filter(c => c.startsWith('launch:')).length !== beforeMoney) errors.push(`seed ${seats}: budget ${JSON.stringify(denied)}`);

      } finally { w.restoreEnv(); }
    }
    ctx.recorder.event('busy-hq', { observations, errors });
    return errors.length ? { ok: false, reason: 'busy HQ judgment failed', diff: errors.join(' | ') } : { ok: true };
  },
}];
