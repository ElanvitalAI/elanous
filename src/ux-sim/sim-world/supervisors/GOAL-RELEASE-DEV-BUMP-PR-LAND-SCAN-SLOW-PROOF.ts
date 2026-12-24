import { heldBumpReplay } from '../land/release-dev-bump-pr-land-scan-slow.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RELEASE-DEV-BUMP-PR-LAND-SCAN-SLOW-PROOF',
  title: 'Held dev bump skips the open PR scan even with color.ui=always',
  // Exercise the isolated replay with Git color forced at the command boundary.
  run: heldBumpReplay(true),
}];
