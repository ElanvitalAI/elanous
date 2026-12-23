import type { SimWorldScenario } from '../types.js';
import { runCorefix } from './corefix-51100-helper.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51100-3', title: 'Worker watch retention finding 3',
  run: ctx => runCorefix(ctx, 3),
}];
