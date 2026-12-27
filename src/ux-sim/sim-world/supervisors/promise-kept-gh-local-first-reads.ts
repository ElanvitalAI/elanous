// Run the existing cell's shipped scenario, including its regression check.
import { simWorldScenarios as existing } from './gh-local-first-reads.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-GH-LOCAL-FIRST-READS',
  title: 'Expose unknown paginated REST usage',
  async run(ctx) { return existing[0]!.run(ctx); },
}];
