import { expect, test } from 'bun:test';
import { replay } from './train-host-env-red-as-car-fault.js';

test('TRAIN-HOST-ENV-RED-AS-CAR-FAULT · 23:44Z shard through the divert decision', async () => {
  expect(await replay()).toEqual({ ok: true });
});
