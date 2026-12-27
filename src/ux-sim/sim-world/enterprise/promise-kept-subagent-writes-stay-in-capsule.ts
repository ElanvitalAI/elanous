import { simWorldScenarios as capsuleScenarios } from './subagent-writes-stay-in-capsule.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-SUBAGENT-WRITES-STAY-IN-CAPSULE',
    title: 'Capsule writes stay confined',
    run: capsuleScenarios[0]!.run,
  },
];
