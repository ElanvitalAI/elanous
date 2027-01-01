import type { SimWorldScenario } from '../types.js';
import { askDatabaseTest } from './member-db-not-measured.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-60331-PROOF',
  title: 'The keys and devices tests say «not measured here» without PostgreSQL, are red when a given one does not answer, and refuse one on another machine',
  run: async ctx => askDatabaseTest(ctx, 'proprietary/members/pg/keys-devices.test.ts'),
}];
