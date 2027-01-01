// The cell reuses the existing UML scene, including the gesture checks added there.
import { simWorldScenarios as uml } from './uml-library-shapes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...uml[0]!,
  id: 'ELAN-ASK-RUN-26399640-7540-43BD-B03B-1CBAAD280848-2-REST-OPEN',
  title: 'UML library through drawing gestures',
}];
