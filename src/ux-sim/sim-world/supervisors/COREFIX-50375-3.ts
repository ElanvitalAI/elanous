import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spotAskPath } from '../../../res-graphs/kpi-capacity.js';
import { nodeFacts, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50375-3',
  title: 'Fresh conductor placeable=0 owns impl forecast and is not overwritten by an existing impl capacity ask',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'ask-overwrite');
    const dir = join(root, 'conductor');
    mkdirSync(dir, { recursive: true });
    const world = spotWorld(join(root, 'spots'), {
      conductorDir: dir,
      launchHosts: () => [],
      relayRoom: async () => ({ slots: 20 }),
      stageSlots: () => ({ stages: { impl: { queueDepth: 0, localRoom: 0, fleetRoom: 0 } } }) as StageSlots,
    });
    try {
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
      writeFileSync(join(dir, 'place-stuck.json'), JSON.stringify({
        at: world.now.toISOString(),
        ids: [],
        placeable: 0,
        placeableRepairs: 0,
      }));
      const askPath = spotAskPath(world.root);
      mkdirSync(dirname(askPath), { recursive: true });
      writeFileSync(askPath, JSON.stringify({
        at: world.now.toISOString(),
        stage: 'impl',
        extra: 5,
        until: new Date(+world.now + 3_600_000).toISOString(),
        why: 'existing impl capacity ask',
      }));
      await nodeFacts(world.deps());
      const facts = JSON.parse(readFileSync(join(world.root, 'spot-workers/facts.json'), 'utf8')) as {
        demand?: { plan?: Array<{ stage: string; forecast: number; servable: number; workers: number }> };
      };
      const row = facts.demand?.plan?.find(r => r.stage === 'impl') ?? null;
      ctx.recorder.event('corefix-50375-3', { row });
      return row === null
        ? { ok: true }
        : { ok: false, reason: 'conductor placeable=0 must own impl forecast and ignore impl capacity ask', diff: JSON.stringify({ got: row, want: null }) };
    } finally {
      world.restoreEnv();
    }
  },
}];
