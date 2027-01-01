// Preserve every check of the existing promise-kept scene, without copying its assertions.
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as existing } from './promise-kept-coevo-growth-path-figma.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-05859D78-9EB6-410C-8D37-91A8FC59C72D-C2',
  title: 'The existing coevolution growth-path scene still holds',
  run: ctx => existing[0]!.run(ctx),
}];
