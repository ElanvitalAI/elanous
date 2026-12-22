// Reuse the real script-entry scene, including its synthetic carrier and PC boundary.
import { simWorldScenarios as previous } from './goal-rtcu-reversible-computer-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...previous[0]!,
  id: 'RTCU-REVERSIBLE-COMPUTER-NEXT',
  title: 'VM receipt → explicit confirmation → one PC attempt; failure invalidates approval',
}];
