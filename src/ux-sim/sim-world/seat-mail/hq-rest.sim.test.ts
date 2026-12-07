import { expect, test } from 'bun:test';
import { HQ_MAIL_REST, type HqMailRestPort } from '../../../kit/remote-hand/hq-mail-rest-contract.js';
import { runHqToolDoor } from '../../../kit/remote-hand/hq-tool-door.js';

test('REMOTE-SEAT-MAIL-HQ-REST binds the queue read to the wrapper seat', async () => {
  const seatMailRest: HqMailRestPort = (seat, request) => {
    expect(seat).toBe('HAND-42');
    expect(request).toEqual({ op: 'queue', ids: [17] });
    return { ackedIds: [17], reset: null };
  };
  const argsB64 = Buffer.from(JSON.stringify({ op: 'queue', ids: [17], seat: 'OTHER' })).toString('base64');
  const result = await runHqToolDoor(HQ_MAIL_REST, { argsB64 }, {
    env: { ELANOUS_TRACK: 'HAND-42', ELANOUS_REMOTE_HOST: 'synthetic' },
    runtimes: () => [],
    seatMailRest,
  });
  expect(result.answer).toEqual({ ok: true, result: { ackedIds: [17], reset: null } });
});
