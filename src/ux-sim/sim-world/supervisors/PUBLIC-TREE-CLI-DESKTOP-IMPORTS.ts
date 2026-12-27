import { simWorldScenarios as installed } from './pwa-install-tree-desktop-import.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...installed[0]!,
  id: 'PUBLIC-TREE-CLI-DESKTOP-IMPORTS',
}];
