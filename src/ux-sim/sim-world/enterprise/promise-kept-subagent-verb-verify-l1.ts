import { simWorldScenarios as existing } from './subagent-verb-verify-l1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-SUBAGENT-VERB-VERIFY-L1',
  title: 'Ordinary L1 verify reviews the shared pinned snapshot',
  run: ctx => existing[0]!.run(ctx),
}];
