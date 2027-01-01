import { simWorldScenarios as existing } from './docs-phone-small-edits.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { ...existing[0], id: 'DOCS-PHONE-SMALL-EDITS-C2', title: 'Phone edits save after reconnecting' },
];
