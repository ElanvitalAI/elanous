import { connectorScenario } from './docs-board-connectors-c1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { ...connectorScenario, id: 'DOCS-BOARD-CONNECTORS-C3', title: 'Deleting a note removes its arrows only' },
];
