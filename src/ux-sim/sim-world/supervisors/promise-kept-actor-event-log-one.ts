// Shipped entry: run every original actor-event-log check, including its bridge case.
import { simWorldScenarios as original } from './actor-event-log-one.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...original[0]!,
  id: 'PROMISE-KEPT-ACTOR-EVENT-LOG-ONE',
  title: 'Ordinary browser receipts reach the canonical actor event log',
}];
