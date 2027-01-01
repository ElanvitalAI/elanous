import { simWorldScenarios as inspection } from './scans-get-their-names.js';
import { simWorldScenarios as rename } from './scans-get-their-names-c2.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCANS-GET-THEIR-NAMES-C1', title: 'Scan naming through inspection, approval and undo',
  async run(ctx) {
    const first = await inspection[0]!.run(ctx);
    if (!first.ok) return first;
    return rename[0]!.run(ctx);
  },
}];
