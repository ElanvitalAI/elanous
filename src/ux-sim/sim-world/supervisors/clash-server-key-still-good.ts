import { simWorldScenarios as reachesBrains } from './clash-server-reaches-brains.js';
import type { SimWorldScenario } from '../types.js';

// Both evidence references exercise the same real solver, desk and head-move scene.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-SERVER-KEY-STILL-GOOD',
  title: 'Expired brain keys send clashes to a healthy server without a PR try',
  run: reachesBrains[0]!.run,
}];
