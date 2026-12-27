// Reconstruct the 12-13 placement bias (80 of 140 launches on 16 GB c8g)
// with representative offers and explicit cloud scores at the guardian's launch boundary.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseCapLedger } from '../../../kit/gate-desk/capacity.js';
import { spotAskPath } from '../../../res-graphs/kpi-capacity.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export async function replayPlacement(root: string, demand: 'pregate' | 'land' | 'capacity' | 'test', stockMisses = false, testOnlyPressure = false) {
  const now = new Date('2026-12-13T08:00:00Z');
  const ledger = join(root, 'seat/gate-desk/capacity.jsonl');
  if (demand === 'pregate') {
    mkdirSync(dirname(ledger), { recursive: true });
    writeFileSync(ledger, JSON.stringify({
      v: 1, type: 'request', kind: 'scale-up', lane: 'pregate', id: 'replay-gate', by: 'GATE-DESK',
      at: '2026-12-13T07:58:00Z', expiresAt: '2026-12-13T08:15:00Z', ttlMin: 17, slots: 3,
      reason: { queued: 9, oldestAgeMin: 6, estMin: 3, targetMin: 2, running: 0, room: 0, needSlots: 3 },
    }) + '\n' + JSON.stringify({
      v: 1, type: 'response', id: 'replay-refusal', by: 'GUARDIAN', at: '2026-12-13T07:59:00Z',
      requestId: 'replay-gate', requestKind: 'scale-up', lane: 'pregate', decision: 'refused',
      grantedSlots: 0, hosts: [], leaseIds: [], costEstKrw: 0, why: 'No local lease candidate',
    }) + '\n');
  }
  // The former cheapest-c8g expectation for a named test stage was superseded on main by
  // SPOT-RANK-BY-DESK-SLOT (#50938, dea1e9ed91): test buys desk slots, ranks by
  // hourly price per slot and excludes zero-slot offers. This fixture retains the named
  // stage so its guardian path exercises that policy; generic pressure has no reservation.
  const world = spotWorld(root, {
    now,
    offerIds: ['aws-spot-c8g-2xl-a', 'aws-spot-m8g-2xl-a', 'aws-spot-r8g-2xl-a'],
    prices: { 'aws-spot-c8g-2xl-a': 0.06, 'aws-spot-m8g-2xl-a': 0.14, 'aws-spot-r8g-2xl-a': 0.12 },
    scores: { 'aws-spot-c8g-2xl-a': 10, 'aws-spot-m8g-2xl-a': 7, 'aws-spot-r8g-2xl-a': 4 },
    stock: stockMisses ? { 'aws-spot-m8g-2xl-a': 'nostock', 'aws-spot-r8g-2xl-a': 'nostock' } : undefined,
    stageSlots: !testOnlyPressure && (demand === 'land' || demand === 'test') ? () => ({
      at: now.toISOString(),
      stages: { [demand]: { cap: 1, localRoom: 0, signalAgeMin: 0, queueDepth: 3, blocked: 'host-room', kpi: { waitPerSlot: 3 } } },
    }) : undefined,
    deskRows: demand === 'pregate' ? () => parseCapLedger(readFileSync(ledger, 'utf8')) : undefined,
  });
  if (testOnlyPressure) world.setPressure(true);
  if (demand === 'capacity') {
    world.setPressure(true);
    const ask = spotAskPath(world.root);
    mkdirSync(dirname(ask), { recursive: true });
    writeFileSync(ask, JSON.stringify({ extra: 1, minMemGb: 25, why: 'TSC room', until: '2026-12-13T09:00:00Z' }));
  }
  try {
    await world.walk('guardian-spot-workers');
    const offers = world.deps().policy.offers;
    return world.calls.filter(call => call.startsWith('launch:')).map(call => {
      const id = call.split(':')[2];
      return { id, memGb: offers.find(offer => offer.id === id)?.memGb };
    });
  } finally {
    world.restoreEnv();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SPOT-PLACEMENT-MEM-TERM-PROOF',
    title: 'Gate and TSC spot demand prefers offers meeting the TSC memory floor',
    async run(ctx) {
      for (const demand of ['pregate', 'land', 'capacity', 'test'] as const) {
        const attempts = await replayPlacement(join(ctx.universeRoot, demand), demand);
        ctx.recorder.event('spot.placement', { demand, attempts });
        const first = attempts[0];
        const ok = demand === 'land'
          ? first?.id === 'aws-spot-m8g-2xl-a' && first.memGb === 32
          : first?.id === 'aws-spot-r8g-2xl-a' && first.memGb === 64;
        if (!ok) return { ok: false, reason: `unexpected first offer for ${demand}`, diff: JSON.stringify(attempts) };
      }
      const testOnly = await replayPlacement(join(ctx.universeRoot, 'test-only-pressure'), 'test', false, true);
      ctx.recorder.event('spot.placement', { demand: 'test-only-pressure', attempts: testOnly });
      if (testOnly[0]?.id !== 'aws-spot-c8g-2xl-a' || testOnly[0].memGb !== 16) {
        return { ok: false, reason: 'test-only guardian pressure did not choose the cheapest c8g offer', diff: JSON.stringify(testOnly) };
      }
      const fallback = await replayPlacement(join(ctx.universeRoot, 'pregate-stock-misses'), 'pregate', true);
      ctx.recorder.event('spot.placement', { demand: 'pregate', stockMisses: true, attempts: fallback });
      if (fallback.map(offer => offer.id).join(',') !== 'aws-spot-r8g-2xl-a,aws-spot-m8g-2xl-a') {
        return { ok: false, reason: 'gate fallback broke the desk-slot order or admitted a zero-slot offer', diff: JSON.stringify(fallback) };
      }
      return { ok: true };
    },
  },
];
