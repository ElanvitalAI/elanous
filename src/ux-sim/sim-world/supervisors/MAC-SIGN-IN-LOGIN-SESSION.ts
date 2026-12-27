import { simWorldScenarios as rehearsal } from './rehearsal-mac-sign-check.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...rehearsal[0]!,
  id: 'MAC-SIGN-IN-LOGIN-SESSION',
}];
