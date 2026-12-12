import { runDesignModelRoundtrip } from '../desktop/design-model-core-roundtrip.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESIGN-MODEL-CORE-5',
    title: 'Design model pack preserves board state across device changes',
    run: runDesignModelRoundtrip,
  },
];
