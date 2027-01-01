import { connectorScenario } from './docs-board-connectors-c1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { ...connectorScenario, id: 'DOCS-BOARD-CONNECTORS-C2', title: 'Dropping a connector on empty board creates a joined note' },
];
