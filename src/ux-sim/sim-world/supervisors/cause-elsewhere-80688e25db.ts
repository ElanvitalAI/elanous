// Keep this scene aligned with the successor's shipped registry checks.
import { simWorldScenarios as successor } from './cause-elsewhere-80688e25db-2.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...successor[0]!,
  id: 'CAUSE-ELSEWHERE-80688E25DB',
  title: 'Main red registrations remain valid',
}];
