import { simWorldScenarios as landed } from '../land/release-dev-bump-pr-land-scan-slow.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RELEASE-DEV-BUMP-PR-LAND-SCAN-SLOW-PROOF',
  title: 'Held release bump avoids the open PR file scan',
  run: landed[0]!.run,
}];
