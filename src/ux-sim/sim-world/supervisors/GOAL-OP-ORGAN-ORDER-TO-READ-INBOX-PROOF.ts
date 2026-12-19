// Reuse the landed real CEO tick scene, including its no-reader routing assertion.
import { simWorldScenarios as existing } from './OP-ELAN-DECIDES-FIRST.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-OP-ORGAN-ORDER-TO-READ-INBOX-PROOF',
  title: 'OP CEO tick routes no-reader orders to OP decision',
  run: existing[0]!.run,
}];
