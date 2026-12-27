import type { SimWorldScenario } from '../types.js';
import { proveOwnCpuShare } from './DESK-OWN-CPU-SHARE.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CLASH-ROUND-OWN-CPU-SHARE',
    title: 'The round of clashing pull requests has a CPU share of its own',
    run: ctx => proveOwnCpuShare(ctx, {
      cell: 'CLASH-ROUND-OWN-CPU-SHARE',
      stageName: 'clashes',
      maxChildren: 1,
      graphs: ['head-moves'],
      liveMeasurementNote: 'The length of a round (170 to 295 s on 12-26 at HQ load 70) is read from head-moves-tick.json (tookMs) after the install.',
    }),
  },
];
