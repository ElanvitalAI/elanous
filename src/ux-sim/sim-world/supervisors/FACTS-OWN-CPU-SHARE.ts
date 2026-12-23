import type { SimWorldScenario } from '../types.js';
import { proveOwnCpuShare } from './DESK-OWN-CPU-SHARE.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FACTS-OWN-CPU-SHARE',
    title: 'Guardian facts round receives its own CPU share via launchd job isolation',
    run: (ctx) => proveOwnCpuShare(ctx, {
      cell: 'FACTS-OWN-CPU-SHARE',
      stageName: 'facts',
      maxChildren: 1,
      graphs: ['guardian'],
      liveMeasurementNote: 'Live HQ measurement (guardian round duration and facts interval vs 8.5-10m and 9-11m under HQ load) requires live HQ host CPU contention and is not imitated in deterministic sim.',
    }),
  },
];
