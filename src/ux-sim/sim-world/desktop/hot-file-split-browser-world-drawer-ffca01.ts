import { simWorldScenarios as stepChipsScenarios } from './desktop-browser-step-chips.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the isolated real-drawer journey to verify the extracted receipt writer and timeline together.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-BROWSER-WORLD-DRAWER-FFCA01',
  title: 'The desktop drawer preserves receipt recording and timeline replies after the split',
  run: (ctx) => stepChipsScenarios[0]!.run(ctx),
}];
