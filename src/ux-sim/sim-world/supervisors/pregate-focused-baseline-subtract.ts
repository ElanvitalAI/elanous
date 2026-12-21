import { simWorldScenarios as ops } from '../ops/pregate-focused-baseline-subtract.js';

// Share the real desk fixture while keeping scene IDs unique across worlds.
export const simWorldScenarios = [{ ...ops[0]!, id: 'PREGATE-FOCUSED-BASELINE-SUBTRACT-PATHS' }];
