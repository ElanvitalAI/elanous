import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSpotPolicy, nodeFacts, relayRoomOf, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

async function runCase(root: string, opts: { directSlots: number; load?: number; relaySlots: number; placeable: number }) {
  const dir = join(root, 'conductor');
  mkdirSync(dir, { recursive: true });
  const loadMax = loadSpotPolicy().demand.relayHqLoadPerCpuMax;
  const world = spotWorld(join(root, 'spots'), {
    conductorDir: dir,
    launchHosts: () => [],
    relayRoom: async () => relayRoomOf({
      loadPerCpu: opts.load ?? 0.5,
      loadMax,
      directSlots: opts.directSlots,
      relay: { slots: opts.relaySlots },
    } as Parameters<typeof relayRoomOf>[0]),
    stageSlots: () => ({ stages: { impl: { queueDepth: 0, localRoom: 0, fleetRoom: 0 } } }) as StageSlots,
  });
  try {
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'place-stuck.json'), JSON.stringify({
      at: world.now.toISOString(),
      ids: [],
      placeable: opts.placeable,
      placeableRepairs: 0,
    }));
    await nodeFacts(world.deps());
    const facts = JSON.parse(readFileSync(join(world.root, 'spot-workers/facts.json'), 'utf8')) as {
      demand?: { plan?: Array<{ stage: string; forecast: number; servable: number; workers: number; reason?: string }> };
    };
    const row = facts.demand?.plan?.find(r => r.stage === 'impl');
    return row ? { forecast: row.forecast, servable: row.servable, reason: row.reason ?? null } : null;
  } finally {
    world.restoreEnv();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50375-1',
  title: 'Direct login only covers direct-capable slots; remaining impl demand is bounded by relay sessions',
  async run(ctx) {
    const over = loadSpotPolicy().demand.relayHqLoadPerCpuMax;
    const got = {
      relayOnly: await runCase(join(ctx.universeRoot, 'relay-only'), { directSlots: 0, relaySlots: 5, placeable: 30 }),
      boundedDirect: await runCase(join(ctx.universeRoot, 'bounded-direct'), { directSlots: 6, relaySlots: 5, placeable: 30 }),
      overloadedDirect: await runCase(join(ctx.universeRoot, 'overloaded-direct'), { directSlots: 6, load: over, relaySlots: 5, placeable: 30 }),
    };
    const want = {
      relayOnly: { forecast: 30, servable: 5, reason: 'Relay capacity' },
      boundedDirect: { forecast: 30, servable: 11, reason: 'Relay capacity' },
      overloadedDirect: { forecast: 30, servable: 11, reason: 'Relay capacity' },
    };
    ctx.recorder.event('corefix-50375-1', got);
    return JSON.stringify(got) === JSON.stringify(want)
      ? { ok: true }
      : { ok: false, reason: 'direct login must only cover direct-capable slots, with remaining impl demand bounded by relay', diff: JSON.stringify({ got, want }) };
  },
}];
