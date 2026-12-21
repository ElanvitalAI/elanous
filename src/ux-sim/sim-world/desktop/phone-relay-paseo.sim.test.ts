import { expect, test } from 'bun:test';
import { simWorldScenarios } from './phone-relay-paseo.js';

test('PHONE-RELAY-PASEO scene: the link alone carries an authenticated request through the relay', async () => {
  expect(await simWorldScenarios[0]!.run({ recorder: { event() {} }, seed: 1 } as never)).toEqual({ ok: true });
}, 30000);
