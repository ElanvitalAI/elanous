import { simWorldScenarios as screenChecks } from './coevo-design-mock-screen-verify.js';
import type { SimWorldScenario } from '../types.js';

// The same real API replay also checks PNG persistence, two differences, repair and capture refusal.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...screenChecks[0]!,
  id: 'GOAL-COEVO-DESIGN-MOCK-SCREEN-VERIFY-LIVE-PROOF',
  title: 'Capture the live screen beside its mockup and highlight two mismatched elements',
}];
