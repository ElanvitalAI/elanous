// This is a simulation of the existing rehearsal, not inspection of a Figma document.
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as existing } from './promise-kept-coevo-growth-path-figma.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-PROMISE-KEPT-COEVO-GROWTH-PATH-FIGMA',
  title: 'The existing coevolution growth-path rehearsal stays intact',
  run: ctx => existing[0]!.run(ctx),
}];
