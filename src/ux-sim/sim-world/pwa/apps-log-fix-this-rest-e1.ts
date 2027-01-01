// Exercise the shipped version-history screen through the existing detail scene.
// The log-line Fix this flow is not yet covered by this scene.
import { simWorldScenarios as detailScenarios } from './apps-card-detail.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-LOG-FIX-THIS-REST-E1',
  title: 'Earlier deployed app versions say they are not live',
  run: detailScenarios[0]!.run,
}];
