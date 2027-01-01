import type { SimWorldScenario } from '../types.js';
import { askDatabaseTest } from './member-db-not-measured.js';

export function isConnectionRefused(result: { status: number | null; output: string; error?: Error }): boolean {
  return !result.error && result.status !== null && result.status !== 0 &&
    result.output.includes('ERR_POSTGRES_CONNECTION_REFUSED');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-60153-PROOF',
  title: 'The company tests say «not measured here» without PostgreSQL, are red when a given one does not answer, and refuse one on another machine',
  run: async ctx => askDatabaseTest(ctx, 'proprietary/members/pg/company.test.ts'),
}];
