// The predecessor exercises the real debate with synthetic member responses.
// Its checks cover delivery, not the quality of actual model-generated arguments.
import { simWorldScenarios as predecessor } from './six-ways-each-side-has-its-stand-rest-c1-rest-remaining.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-EACH-SIDE-HAS-ITS-STAND-REST-C1-REST-REMAINING-REST-REMAINING',
  title: 'Both arguments reach the chair before a decision',
  async run(ctx) {
    return predecessor[0]!.run(ctx);
  },
}];
