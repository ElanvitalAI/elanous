import { runStaticReviewScene } from '../elan-organ/subagent-verify-l1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINDING-REPAIR-SUBAGENT-VERB-VERIFY-L1',
  title: 'Non-string snapshot operations are refused at the subagent door',
  run: ctx => runStaticReviewScene('non-string', (event, data) => ctx.recorder.event(event, data)),
}];
