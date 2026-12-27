import { simWorldScenarios as originalScenarios } from './note-on-work-is-done-by-ai.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the delivered scenario: its literal checks cover both note targets,
// execution at second 12, and the existing undo and failure behaviour.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NOTE-ON-WORK-IS-DONE-BY-AI-REST-U1',
  title: 'Price table and film notes run together',
  run: originalScenarios[0]!.run,
}];
