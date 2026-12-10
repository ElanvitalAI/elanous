// CONFLICT-REWORK-CLS-GAPS — the done-when scene. The tick is conflict-rework-auto-dispatch part 3
// (a train-pretsc head and a vanished head each reach one LAND-REPAIR cell). This file only renames
// that scenario to the cell's proof id so `eln sim run` can address it.
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as dispatch } from './conflict-rework-auto-dispatch.js';

const source = dispatch[0];
if (!source) throw new Error('conflict-rework-auto-dispatch exported no scenario');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...source,
  id: 'GOAL-CONFLICT-REWORK-CLS-GAPS-PROOF',
  title: 'A vanished head and a train-pretsc head each reach one owner action',
}];
