import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-FORECAST-SERVABLE-DEMAND',
    title: 'Spot workers scale only to demand the shared brain relay can serve',
    async run(ctx) {
      // 45 queued slots would fill 15 workers if both stages ignored the relay.
      let slots = 0;
      const world = spotWorld(ctx.universeRoot, {
        stageSlots: () => ({ stages: { impl: { queueDepth: 39 }, review: { queueDepth: 6, room: 6 } } }),
        relayRoom: async () => ({ slots }),
      });
      try {
        world.setPressure(false);
        for (const available of [0, 6, 6]) {
          slots = available;
          const path = await world.walk('guardian-spot-workers');
          const events = world.events();
          const forecast = events.filter(e => e.kind === 'spot-forecast').slice(-2)
            .map(e => [e.stage, e.forecast, e.servable, e.workers]);
          const launches = world.calls.filter(c => c.startsWith('launch:')).length;
          const stages = world.fleet().workers.map(w => w.stage);
          ctx.recorder.event('guardian-tick', { slots, path, forecast, launches, stages });
          const expected = slots === 0
            ? { forecast: [['impl', 39, 0, 0], ['review', 6, 0, 0]], launches: 0, stages: [] }
            : { forecast: [['impl', 39, 6, 2], ['review', 6, 0, 0]], launches: 2, stages: ['impl', 'impl'] };
          const actual = { forecast, launches, stages };
          if (JSON.stringify(actual) !== JSON.stringify(expected)) {
            return simWorldFailure(`Relay slots ${slots}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
          }
          world.tick(1);
        }
        return { ok: true };
      } finally {
        world.restoreEnv();
      }
    },
  },
];
