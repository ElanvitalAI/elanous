import { expect, test } from 'bun:test';
import { simWorldScenarios } from './WRITE-STAYS-INSIDE-THROUGH-LINKS.js';
import type { SimWorldScenarioContext } from '../types.js';

test('a yes to a file of the project never writes outside it', async () => {
  expect(await simWorldScenarios[0]!.run({ universeRoot: '', world: 'nexus', scenarioId: 'WRITE-STAYS-INSIDE-THROUGH-LINKS', engine: 'graph', seed: 1, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
}, 60_000);
