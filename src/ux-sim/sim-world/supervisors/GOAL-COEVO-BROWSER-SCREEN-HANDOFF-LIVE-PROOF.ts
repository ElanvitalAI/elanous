import { simWorldScenarios as handoff } from '../hands/coevo-browser-screen-handoff.js';
import type { SimWorldScenario } from '../types.js';

// The shared scene enters the registered desktop feature and authenticated recipe bridge.
// Electron/CDP/OS devices are synthetic; dispatch, handoff, controller and ledger are real.
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd)
// are not applicable: this boundary crosses devices without launching a process.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...handoff[0]!,
  id: 'GOAL-COEVO-BROWSER-SCREEN-HANDOFF-LIVE-PROOF',
  title: 'Live DOM to OS dialog and back records two boundary events',
}];
