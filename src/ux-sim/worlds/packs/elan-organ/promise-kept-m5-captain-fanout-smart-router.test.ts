// PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER — the gate covers this pack only when a changed test imports it.
import { expect, test } from 'bun:test';
import pack from './promise-kept-m5-captain-fanout-smart-router.yaml';

test('the promise-kept-m5-captain-fanout-smart-router pack registers the elan-organ scene', () => {
  const doc = pack as { schema?: number; world?: string; scenarios?: Array<{ id?: string; module?: string }> };
  expect(doc.schema).toBe(1);
  expect(doc.world).toBe('elan-organ');
  expect(doc.scenarios).toEqual([{
    id: 'PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER',
    module: 'src/ux-sim/sim-world/elan-organ/promise-kept-m5-captain-fanout-smart-router.ts',
  }]);
});
