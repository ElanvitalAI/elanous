import { simWorldScenarios as sceneB } from '../browser/scene-b.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...sceneB[0]!,
  id: 'GOAL-BROWSER-DEMO-FAKE-PORTAL-PACK-PROOF',
  title: 'Scene B uses the hosted expense portal for every repeated row',
}];
