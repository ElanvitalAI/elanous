import { simWorldScenarios as restScenarios } from './heal-fix-gate-capacity-low-2612231107-rest-c1.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the delivered family replay (REST-C1, #56806) — the real watch → wake → rest-of-line-continues
// → auto-close proof of the recorded 2026-12-23 11:07 incident, not a duplicate driver.
const rest = restScenarios.find(s => s.id === 'HEAL-FIX-GATE-CAPACITY-LOW-2612231107-REST-C1');
if (!rest) throw new Error('Gate capacity low rest-of-line replay is missing');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...rest,
  id: 'HEAL-FIX-GATE-CAPACITY-LOW-2612231107',
  title: 'Replay Gate capacity low and show that the rest of the line goes on and nobody has to free it',
}];
