// Reuse every original ops check, including the shipped worker entry and synthetic platform APIs.
import { simWorldScenarios as original } from '../ops/browser-builtin-ext-worker.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...original[0]!,
  id: 'PROMISE-KEPT-BROWSER-BUILTIN-EXT-WORKER',
}];
