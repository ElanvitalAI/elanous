// The promise scene exercises the shipped judge entry with every guarded kind in E1.
import type { SimWorldScenario } from '../types.js';
import { run } from './SIGN-WITHOUT-A-NEW-RUN.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-SIGN-WITHOUT-A-NEW-RUN',
  title: 'Guarded cells are measured again before a signature without a new run',
  run,
}];
