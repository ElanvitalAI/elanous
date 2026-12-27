import { simWorldScenarios as delivered } from './LAND-REPAIR-47097-REST-REMAINING.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = delivered.map((scenario) => ({
  ...scenario,
  id: 'LAND-REPAIR-47097-REST-REMAINING-REST-REMAINING',
  title: 'The remaining repair keeps the capped review rule through landing',
}));
