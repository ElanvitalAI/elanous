import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SPOT-REPAIR-VIA-HQ-SHIP.js';

test('supervisors/SPOT-REPAIR-VIA-HQ-SHIP', async () => {
  expect(simWorldScenarios).toHaveLength(1);
  expect(simWorldScenarios[0]!.id).toBe('SPOT-REPAIR-VIA-HQ-SHIP');
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, loadFleetConductorPolicy().placement.launchTimeoutSec * 1000);
