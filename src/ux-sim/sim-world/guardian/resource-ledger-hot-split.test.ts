import { expect, test } from 'bun:test';
import * as ledger from '../../../resource-ledger/resource-ledger.js';
import * as measurement from '../../../resource-ledger/resource-lease-measurement.js';
import { simWorldScenarios } from './resource-ledger-hot-split.js';
import type { SimWorldScenarioContext } from '../types.js';

test('resource lease measurement moves to its own module and reduces overlap for the board cell', async () => {
  expect(measurement).toMatchObject({
    reconcileResourceLeases: ledger.reconcileResourceLeases,
    resourceMatrix: ledger.resourceMatrix,
  });

  const events: Array<{ name: string; data?: Readonly<Record<string, unknown>> }> = [];
  const ctx = {
    recorder: { event: (name, data) => { events.push({ name, data }); } },
  } satisfies { recorder: Pick<SimWorldScenarioContext['recorder'], 'event'> };
  expect(await simWorldScenarios[0]!.run(ctx as SimWorldScenarioContext)).toEqual({ ok: true });
  expect(events.filter(event => event.name === 'feature-overlap.hot-split.measured')).toEqual([
    { name: 'feature-overlap.hot-split.measured', data: expect.objectContaining({
      cell: 'HOT-FILE-SPLIT-RESOURCE-LEDGER-95A4A4',
      file: 'src/resource-ledger/resource-ledger.ts',
      before: 19.98,
      after: 13.58,
      decreased: true,
    }) },
  ]);
});
