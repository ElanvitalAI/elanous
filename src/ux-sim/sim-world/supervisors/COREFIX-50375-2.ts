import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeFacts, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

async function runCase(root: string, eligible: boolean) {
  const dir = join(root, 'conductor');
  mkdirSync(dir, { recursive: true });
  const world = spotWorld(join(root, 'spots'), {
    conductorDir: dir,
    launchHosts: () => (eligible ? ['spot-ready-1'] : []),
    relayRoom: async () => ({ slots: 20 }),
    stageSlots: () => ({ stages: { impl: { queueDepth: 0, localRoom: 0, fleetRoom: 0 } } }) as StageSlots,
  });
  try {
    if (eligible) {
      const fleetDir = join(world.root, 'spot-workers');
      mkdirSync(fleetDir, { recursive: true });
      writeFileSync(join(fleetDir, 'fleet.json'), JSON.stringify({
        workers: [{
          host: 'spot-ready-1',
          market: 'spot',
          provider: 'aws',
          offerId: 'c6i.xlarge',
          zone: 'us-east-1a',
          type: 'c6i.xlarge',
          state: 'ready',
          launchedAt: world.now.toISOString(),
          stateAt: world.now.toISOString(),
          hourlyUsd: 0.05,
        }],
        preemptions: [],
      }));
    }
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'place-stuck.json'), JSON.stringify({
      at: world.now.toISOString(),
      ids: [],
      placeable: 4,
      placeableRepairs: 4,
    }));
    await nodeFacts(world.deps());
    const facts = JSON.parse(readFileSync(join(world.root, 'spot-workers/facts.json'), 'utf8')) as {
      demand?: { plan?: Array<{ stage: string; forecast: number; servable: number; workers: number }> };
    };
    const row = facts.demand?.plan?.find(r => r.stage === 'impl');
    return row ? { forecast: row.forecast, servable: row.servable, workers: row.workers } : null;
  } finally {
    world.restoreEnv();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50375-2',
  title: 'Fresh placeable repair-only demand creates workers within the proof limit even when ledger repairs is 0',
  async run(ctx) {
    const got = {
      unproven: await runCase(join(ctx.universeRoot, 'unproven'), false),
      proven: await runCase(join(ctx.universeRoot, 'proven'), true),
    };
    const want = {
      unproven: { forecast: 4, servable: 4, workers: 1 },
      proven: { forecast: 4, servable: 4, workers: 2 },
    };
    ctx.recorder.event('corefix-50375-2', got);
    return JSON.stringify(got) === JSON.stringify(want)
      ? { ok: true }
      : { ok: false, reason: 'fresh repair-only placeable demand must allocate workers within proof limit', diff: JSON.stringify({ got, want }) };
  },
}];
