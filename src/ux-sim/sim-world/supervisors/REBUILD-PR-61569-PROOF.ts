import { simWorldScenarios as desktopScenarios } from '../desktop/codex-cli-gets-only-named-elanous-values.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the existing subprocess scene so this proof exercises the same boundaries.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-61569-PROOF',
  title: 'Customer CLI environment remains bounded by policy',
  run: desktopScenarios[0]!.run,
}];
