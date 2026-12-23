import type { SimWorldScenario } from '../types.js';
import { runCorefix } from './corefix-51100-helper.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51100-1', title: 'Worker watch retention finding 1',
  run: ctx => runCorefix(ctx, 1),
}];
