// Reconstruct the 12-13 placement bias (80 of 140 launches on 16 GB c8g)
// with representative offers and explicit cloud scores at the guardian's launch boundary.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseCapLedger } from '../../../kit/gate-desk/capacity.js';
import { spotAskPath } from '../../../res-graphs/kpi-capacity.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export async function replayPlacement(root: string, demand: 'pregate' | 'land' | 'capacity' | 'test', stockMisses = false) {
  const now = new Date('2026-12-13T08:00:00Z');
  const ledger = join(root, 'seat/gate-desk/capacity.jsonl');
  if (demand === 'pregate') {
    mkdirSync(dirname(ledger), { recursive: true });
    writeFileSync(ledger, JSON.stringify({
      v: 1, type: 'request', kind: 'scale-up', lane: 'pregate', id: 'replay-gate', by: 'GATE-DESK',
      at: '2026-12-13T07:58:00Z', expiresAt: '2026-12-13T08:15:00Z', ttlMin: 17, slots: 3,
      reason: { queued: 9, oldestAgeMin: 6, estMin: 3, targetMin: 2, running: 0, room: 0, needSlots: 3 },
    }) + '\n');
  }
  const world = spotWorld(root, {
    now,
    offerIds: ['aws-spot-c8g-2xl-a', 'aws-spot-m8g-2xl-a', 'aws-spot-r8g-2xl-a'],
    prices: { 'aws-spot-c8g-2xl-a': 0.06, 'aws-spot-m8g-2xl-a': 0.14, 'aws-spot-r8g-2xl-a': 0.12 },
    scores: { 'aws-spot-c8g-2xl-a': 10, 'aws-spot-m8g-2xl-a': 7, 'aws-spot-r8g-2xl-a': 4 },
    stock: stockMisses ? { 'aws-spot-m8g-2xl-a': 'nostock', 'aws-spot-r8g-2xl-a': 'nostock' } : undefined,
    stageSlots: demand === 'land' || demand === 'test' ? () => ({
      at: now.toISOString(),
      stages: { [demand]: { cap: 1, localRoom: 0, signalAgeMin: 0, queueDepth: 3, blocked: 'host-room', kpi: { waitPerSlot: 3 } } },
    }) : undefined,
    deskRows: demand === 'pregate' ? () => parseCapLedger(readFileSync(ledger, 'utf8')) : undefined,
  });
  if (demand === 'capacity') {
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
        const ok = demand === 'test'
          ? first?.id === 'aws-spot-c8g-2xl-a' && first.memGb === 16
          : first?.id === 'aws-spot-m8g-2xl-a' && first.memGb === 32 && first.memGb >= 25;
        if (!ok) return { ok: false, reason: `unexpected first offer for ${demand}`, diff: JSON.stringify(attempts) };
      }
      const fallback = await replayPlacement(join(ctx.universeRoot, 'pregate-stock-misses'), 'pregate', true);
      ctx.recorder.event('spot.placement', { demand: 'pregate', stockMisses: true, attempts: fallback });
      if (fallback.map(offer => offer.id).join(',') !== 'aws-spot-m8g-2xl-a,aws-spot-r8g-2xl-a,aws-spot-c8g-2xl-a') {
        return { ok: false, reason: 'gate fallback broke the memory bands or cloud score order', diff: JSON.stringify(fallback) };
      }
      return { ok: true };
    },
  },
];
