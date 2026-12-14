import { simWorldScenarios as refillScenes } from '../dsp/dsp-conductor-queue-pin-refill.js';

// Use the real refill scene, including the repair-backlog and lock-race checks.
const refill = refillScenes.find(scene => scene.id === 'DSP-CONDUCTOR-QUEUE-PIN-REFILL');
if (!refill) throw new Error('DSP conductor queue refill scene is missing');
export const simWorldScenarios = [{ ...refill, id: 'SUPPLY-QUEUE-COUNT-FEATURE-GOALS' }];
