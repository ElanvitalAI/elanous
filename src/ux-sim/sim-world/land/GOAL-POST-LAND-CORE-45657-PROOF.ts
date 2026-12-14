import { strict as assert } from 'node:assert';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { MsgStore, type MessageEnvelope } from '../../../msg/msg-store.js';
import { seatBellPath } from '../../../msg/seat-bell.js';
import type { SimWorldScenario } from '../types.js';

export const doorPostEntrances = ['post', 'provenance', 'request'] as const;

export function exerciseDoorPosts(path: string, entrance: typeof doorPostEntrances[number]) {
  const options = { readers: null, addressBook: null, cosDoor: null, batonDir: null };
  let store = new MsgStore(path, options);
  try {
    const send = (key: string, input: MessageEnvelope) => entrance === 'post'
      ? store.post(input, { dedupe: true, outcome: true })
      : entrance === 'provenance'
        ? store.appendWithProvenance(input, key, { outcome: true })
        : store.postIdempotent(key, input, { outcome: true });
    const door = 'graph:synthetic';
    const request = send('ask', { from: 'UX', to: 'MK', kind: 'request', body: 'Inspect', door });
    assert.ok('id' in request && request.id > 0);

    const reply = { from: 'MK', to: 'UX', kind: 'reply', body: 'Accepted', replyTo: request.id, door };
    const receipt = send('reply', reply);
    const replyRows = store.listByRecipient('UX');
    const rangForReply = existsSync(seatBellPath(path, 'UX'));
    const receipts = store.listReceipts({ messageId: request.id }).filter(row => row.state === 'accepted');

    const legacy = store.post({ from: 'MK', to: 'UX', kind: 'reply', body: 'Legacy answer', replyTo: request.id });
    store.db.query('UPDATE msg_messages SET door = ? WHERE id = ?').run(door, legacy.id);
    const answer = { from: 'UX', to: 'MK', kind: 'reply', body: 'Finished', replyTo: legacy.id, door };
    const loop = send('answer', answer);
    const result = { state: 'done', summary: 'Verified' } as const;
    const posted = send('result', { ...answer, result });
    assert.ok('id' in posted && posted.id > 0 && posted.from === 'UX' && posted.to === 'MK');
    assert.deepEqual(store.getMessage(posted.id)?.result, result);
    assert.equal(store.getMessage(posted.id)?.replyTo, legacy.id);

    assert.deepEqual(receipt, { consumed: 'receipt', from: 'MK', to: 'UX', originalId: request.id });
    assert.deepEqual(replyRows, []);
    assert.equal(rangForReply, false);
    assert.equal(receipts.length, 1);
    assert.deepEqual(loop, { consumed: 'reply-loop', from: 'UX', to: 'MK', originalId: legacy.id });
    assert.deepEqual(store.listReceipts({ messageId: legacy.id }).map(row => row.state), ['posted']);

    const wake = { from: 'TC', to: 'TC', kind: 'event', body: 'Tick', door };
    const wakeOutcome = { consumed: 'wake', from: 'TC', to: 'TC' };
    assert.deepEqual(send('wake', wake), wakeOutcome);
    const bell = seatBellPath(path, 'TC');
    assert.equal(existsSync(bell), true);
    assert.deepEqual(store.listByRecipient('TC'), []);
    if (entrance !== 'post') {
      rmSync(bell);
      store.close();
      store = new MsgStore(path, options);
      if (entrance === 'request') {
        assert.throws(() => send('wake', { ...wake, body: 'Changed tick' }), /requestId payload conflict/);
      }
      assert.deepEqual(send('wake', wake), wakeOutcome);
      assert.equal(existsSync(bell), false);
    }

    return { entrance, request: request.id, receipt, loop, result: posted.id, wake: wakeOutcome, rangForReply };
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-45657-PROOF',
  title: 'Automatic replies and wakes share the posting boundary',
  async run(ctx) {
    for (const entrance of doorPostEntrances) {
      const observation = exerciseDoorPosts(join(ctx.universeRoot, entrance, 'messages.db'), entrance);
      ctx.recorder.event('land.mail.door-post', observation);
    }
    return { ok: true };
  },
}];
