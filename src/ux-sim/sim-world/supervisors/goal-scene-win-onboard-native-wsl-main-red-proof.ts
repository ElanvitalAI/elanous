import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as desktopScenarios } from '../desktop/win-onboard-native-first-wsl-add.js';

// Exercise the original onboarding scene, including its no-ask boundary, without a shadow implementation.
const onboarding = desktopScenarios.find((scenario) => scenario.id === 'WIN-ONBOARD-NATIVE-FIRST-WSL-ADD');
if (!onboarding) throw new Error('Windows native-first onboarding scene is missing');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SCENE-WIN-ONBOARD-NATIVE-WSL-MAIN-RED-PROOF',
  title: 'Windows native-first onboarding no-ask regression proof',
  run: (ctx) => onboarding.run(ctx),
}];
