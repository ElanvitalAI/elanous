import { simWorldScenarios as doctorLightEntryScenes } from '../ops/doctor-light-entry.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the real bin/elanous.mjs import-trace fixture: it spawns each light
// doctor command (--version, doctor --help, doctor --version, doctor remedy)
// in a fresh process and checks that diagnostic subsystems stay unloaded.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DOCTOR-LIGHT-ENTRY-PROOF',
  title: 'Doctor help, version and remedy skip diagnostic subsystems',
  run: ctx => doctorLightEntryScenes[0]!.run(ctx),
}];
