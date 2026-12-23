import type { SimWorldScenario } from '../types.js';
import { runCorefix } from './corefix-51100-helper.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51100-2', title: 'Worker watch retention finding 2',
  run: ctx => runCorefix(ctx, 2),
}];
