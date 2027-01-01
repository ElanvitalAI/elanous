// Exercise the existing end-to-end board-kind scenario under the registration contract.
import { simWorldScenarios as boardKindScenarios } from './DOCS-BOARD-KIND.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...boardKindScenarios[0]!,
  id: 'BOARD-KIND-REGISTRATION',
}];
