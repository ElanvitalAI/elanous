import { simWorldScenarios as source } from '../ops/train-wake-ended-cheap-check.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { ...source[0]!, id: 'REBUILD-PR-51381-PROOF' },
];
