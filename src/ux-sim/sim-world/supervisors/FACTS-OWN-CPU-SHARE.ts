import type { SimWorldScenario } from '../types.js';
import { proveOwnCpuShare } from './DESK-OWN-CPU-SHARE.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FACTS-OWN-CPU-SHARE',
    title: 'Guardian facts round receives its own CPU share via launchd job isolation',
    run: (ctx) => {
      // These are deferred live measurements, not assertions or simulated performance results.
      ctx.recorder.event('own-cpu-share.measurement-unverified', { row: 'C1', missing: 'guardian round duration and facts interval under representative load versus 8.5–10 and 9–11 minutes' });
      ctx.recorder.event('own-cpu-share.measurement-unverified', { row: 'E1', missing: 'controlled rollback comparison of guardian round duration and facts interval under representative load' });
      ctx.recorder.event('own-cpu-share.measurement-unverified', { row: 'U1', missing: 'guardian round duration and facts interval through the real shipped launchd path under representative load' });
      return proveOwnCpuShare(ctx, {
        cell: 'FACTS-OWN-CPU-SHARE',
        stageName: 'facts',
        maxChildren: 1,
        graphs: ['guardian'],
        liveMeasurementNote: 'Live HQ measurement (guardian round duration and facts interval vs 8.5-10m and 9-11m under HQ load) requires live HQ host CPU contention and is not imitated in deterministic sim.',
      });
    },
  },
];
