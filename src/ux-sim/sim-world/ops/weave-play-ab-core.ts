import { runWeavePlayAb } from '../graph/weave-play-ab.js';
import type { SimWorldScenario } from '../types.js';
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'WEAVE-PLAY-AB-CORE', title: 'Weave Play A/B core', run: runWeavePlayAb }];
