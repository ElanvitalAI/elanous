import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as original } from './atelier-gen3d-recover.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'FU-EDGE-ATELIER-GEN3D-RECOVER-E1',
  title: 'Stopped Meshy queue and billed recovery through the relay',
  run: ctx => original[0]!.run(ctx),
}];
