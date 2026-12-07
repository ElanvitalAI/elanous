import { expect, test } from 'bun:test';
import { exercisePhonePair, simWorldScenarios } from './phone-pair-relay.js';

test('PHONE-PAIR-E2E-RELAY uses protected endpoint traffic and rejects a mismatched QR key', async () => {
  expect(await exercisePhonePair({ phoneMessage: 'View task', desktopMessage: 'Task ready' })).toEqual({
    mode: 'protected',
    desktopReceived: 'View task',
    phoneReceived: 'Task ready',
    relaySawPlaintext: false,
    wrongDesktopKeyRejected: true,
  });
  expect(await simWorldScenarios[0]!.run({ recorder: { event() {} } } as never)).toEqual({ ok: true });
});
