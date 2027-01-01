import { simWorldScenarios as existing } from './docs-phone-small-edits.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { ...existing[0], id: 'DOCS-PHONE-SMALL-EDITS-C1', title: 'Phone edits preserve the other paragraphs' },
];
