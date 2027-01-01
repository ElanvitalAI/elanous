import { simWorldScenarios as original } from './heal-fix-train-manager-stage-train-2612271350.js';
import type { SimWorldScenario } from '../types.js';

const intake = original.find(scene => scene.id === 'HEAL-FIX-TRAIN-MANAGER-STAGE-TRAIN-2612271350-REST-REMAINING');
if (!intake) throw new Error('Stage train intake backoff scenario is missing');
export const simWorldScenarios: readonly SimWorldScenario[] = [{ ...intake, id: 'HEAL-FIX-TRAIN-MANAGER-STAGE-TRAIN-2612271350-INTAKE-BACKOFF' }];
