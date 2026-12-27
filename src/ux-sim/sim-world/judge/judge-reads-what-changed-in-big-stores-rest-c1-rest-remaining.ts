// Strict-byte variant of the existing judge big-store scenario.
import { bigStoresScenario } from './judge-reads-what-changed-in-big-stores-rest-c1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  bigStoresScenario('JUDGE-READS-WHAT-CHANGED-IN-BIG-STORES-REST-C1-REST-REMAINING', true),
];
