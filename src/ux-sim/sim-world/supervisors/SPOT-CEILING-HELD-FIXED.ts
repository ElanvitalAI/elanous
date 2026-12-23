import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { decideCapacity, parseCapacityPolicy, type RequestRow } from '../../../kit/gate-desk/capacity.js';
import { readResBudget } from '../../../res-graphs/spend.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const GRAPH = 'guardian-spot-workers';
const NOW = new Date('2026-12-15T01:00:00Z');

function seedWorkers(
  world: ReturnType<typeof spotWorld>,
  hosts: string[],
  market: 'spot' | 'on-demand',
) {
  const dir = join(world.deps().root, 'spot-workers');
  const offer = world.deps().policy.offers.find(o => o.provider === 'aws')!;
  const at = '2026-12-14T23:00:00Z';
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'fleet.json'), JSON.stringify({
    workers: hosts.map((host, i) => ({
      host,
      provider: 'aws',
      offerId: offer.id,
      zone: `${offer.zone}-${i}`,
      type: offer.type,
      hourlyUsd: 0.2,
      market,
      fixed: market === 'on-demand',
      state: 'ready',
      stateAt: at,
      launchedAt: at,
      instanceId: `i-${market}-${i}`,
    })),
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-CEILING-HELD-FIXED',
  title: 'Fixed server slots in desk room do not consume the spot ACCEL ceiling; spot slots at the ceiling block launch',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const cap = parse(readFileSync(join(REPO, 'graphs/loop-agents/gate-desk/agent.yaml'), 'utf8')).phase.knobs.scale_slots_max.ACCEL as number;
    const budget = readResBudget()!;
    const capPolicy = parseCapacityPolicy(readFileSync(join(REPO, 'graphs/policies/job-kinds.yaml'), 'utf8'));
    const fixedCount = Math.ceil(cap / capPolicy.slotsPerHost);
    const fixedHosts = Array.from({ length: fixedCount }, (_, i) => `fixed-srv-${i}`);

    // Scene 1: fixed servers hold >= ACCEL cap (27 slots) in the desk's room ledger, and 0 spots are running.
    // Launching a spot must pass.
    const fillReq: RequestRow = {
      v: 1, id: 'desk-fill', type: 'request', kind: 'scale-up', at: '2026-12-15T00:55:00Z',
      by: 'GATE-DESK', why: 'queue', lane: 'test-run', slots: cap, ttlMin: 10, expiresAt: '2026-12-15T01:05:00Z',
      reason: { queued: 30, oldestAgeMin: 5, estMin: 3, targetMin: 10, running: 0, room: 0, needSlots: cap },
    };
    const leases = fixedHosts.map((host, i) => ({ id: `lease-${i}`, host, state: 'active' as const, at: '2026-12-15T00:55:00Z', endsAt: '2026-12-15T02:00:00Z' }));
    const first = decideCapacity({
      rows: [fillReq],
      nowMs: Date.parse('2026-12-15T00:55:00Z'),
      planCapSlots: fixedCount * capPolicy.slotsPerHost,
      policy: capPolicy,
      candidates: fixedHosts.map(host => ({ host, ratePerHourUsd: 0.2, lanes: ['test-run'] })),
      leases: [],
      failures: [],
      spend: { estKrw: 0, capKrw: budget.monthlyCapKrw, usdKrw: budget.usdKrw },
    }, {
      requestLease: (host) => leases[fixedHosts.indexOf(host)]!.id,
      releaseLease: () => {},
      card: () => 'unexpected',
    });
    const askReq: RequestRow = {
      v: 1, id: 'desk-ask', type: 'request', kind: 'scale-up', at: '2026-12-15T00:59:00Z',
      by: 'GATE-DESK', why: 'queue', lane: 'test-run', slots: 3, ttlMin: 10, expiresAt: '2026-12-15T01:09:00Z',
      reason: { queued: 30, oldestAgeMin: 5, estMin: 3, targetMin: 10, running: 0, room: 0, needSlots: 3 },
    };
    const refused = decideCapacity({
      rows: [...first.rows, askReq],
      nowMs: NOW.getTime(),
      planCapSlots: fixedCount * capPolicy.slotsPerHost + 3,
      policy: capPolicy,
      candidates: fixedHosts.map(host => ({ host, ratePerHourUsd: 0.2, lanes: ['test-run'] })),
      leases,
      failures: [],
      spend: { estKrw: 0, capKrw: budget.monthlyCapKrw, usdKrw: budget.usdKrw },
    }, {
      requestLease: () => { throw new Error('unexpected lease'); },
      releaseLease: () => {},
      card: () => 'unexpected',
    });
    const heldSlots = Object.values(refused.room.lanes).flat().reduce((s, e) => s + e.slots, 0);
    assert.ok(heldSlots >= cap, `expected fixed servers in room to hold >= ${cap} slots, got ${heldSlots}`);

    const op1: string[] = [];
    const w1 = spotWorld(join(ctx.universeRoot, 'fixed-held'), {
      now: NOW,
      monthlyKrw: budget.monthlyCapKrw * 2,
      quotaAvailable: () => 100,
      deskRows: () => [fillReq, ...first.rows, askReq, ...refused.rows],
      askOp: (_, detail) => op1.push(detail),
    });
    seedWorkers(w1, fixedHosts, 'on-demand');
    await w1.walk(GRAPH);
    const launches1 = w1.events().filter(e => e.kind === 'launch');
    const denies1 = w1.events().filter(e => e.kind === 'standing-deny');
    w1.restoreEnv();

    if (denies1.length > 0 || launches1.length === 0 || op1.length > 0) {
      return {
        ok: false,
        reason: 'fixed-held-blocked-spot-launch',
        diff: JSON.stringify({ heldSlots, denies1, launches1, op1 }),
      };
    }

    // Scene 2: spot workers themselves reach the ACCEL cap (27 slots) -> launch must be blocked.
    const spotAsk = decideCapacity({
      rows: [askReq],
      nowMs: NOW.getTime(),
      planCapSlots: cap,
      policy: capPolicy,
      candidates: [],
      leases: [],
      failures: [],
      spend: { estKrw: 0, capKrw: budget.monthlyCapKrw, usdKrw: budget.usdKrw },
    }, {
      requestLease: () => { throw new Error('unexpected lease'); },
      releaseLease: () => {},
      card: () => 'unexpected',
    });
    const op2: string[] = [];
    const w2 = spotWorld(join(ctx.universeRoot, 'spot-full'), {
      now: NOW,
      monthlyKrw: budget.monthlyCapKrw * 2,
      quotaAvailable: () => 100,
      deskRows: () => [askReq, ...spotAsk.rows],
      askOp: (_, detail) => op2.push(detail),
    });
    const per = w2.deps().policy.demand.slotsPerWorker;
    const spotCount = Math.floor(cap / per);
    seedWorkers(w2, Array.from({ length: spotCount }, (_, i) => `spot-srv-${i}`), 'spot');
    await w2.walk(GRAPH);
    const denies2 = w2.events().filter(e => e.kind === 'standing-deny');
    const launchCalls2 = w2.calls.filter(c => c.startsWith('launch:'));
    w2.restoreEnv();

    if (launchCalls2.length > 0 || denies2.length === 0 || !op2.some(m => m.includes('scale_slots_max'))) {
      return {
        ok: false,
        reason: 'spot-at-ceiling-not-blocked',
        diff: JSON.stringify({ spotCount, launchCalls2, denies2, op2 }),
      };
    }

    return { ok: true };
  },
}];
