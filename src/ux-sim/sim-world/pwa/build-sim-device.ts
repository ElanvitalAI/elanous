import { simWorldScenarios as detail } from './apps-card-detail.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PWA-BUILD-SIM-DEVICE',
  title: 'PWA app page device opens and operates',
  run: detail[0]!.run,
}];
