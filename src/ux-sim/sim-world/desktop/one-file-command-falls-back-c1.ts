// The desktop proof uses the existing real-entry loading-failure story and its regression checks.
import { simWorldScenarios as commandFallbackScenarios } from '../ops/one-file-command-falls-back.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-FILE-COMMAND-FALLS-BACK-C1',
  title: 'Commands fall back to source when the one file fails to load',
  run: (ctx) => commandFallbackScenarios[0]!.run(ctx),
}];
