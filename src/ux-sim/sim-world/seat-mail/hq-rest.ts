import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { SimWorldScenario } from '../types.js';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { createNextTuiQueue } from '../../../tui/core/queue.js';
import { createSeatMailArrivalWatcher } from '../../../tui/seat-mail-arrival.js';
import { queueResetSignalPath, readQueueResetDone } from '../../../msg/seat-queue-reset.js';
import { busPost } from '../../../op-context-bus/bus.js';
import { liveBusSpacesForSeat } from '../../../op-context-bus/spaces.js';
import { createHqMailRest, readHqSeatMail } from '../../../kit/remote-hand/hq-mail-rest.js';
import { HQ_MAIL_REST, type HqMailRestRequest, type QueueFacts, type ResetCounts } from '../../../kit/remote-hand/hq-mail-rest-contract.js';
import { runHqToolDoor } from '../../../kit/remote-hand/hq-tool-door.js';

export const remoteSeatMailHqRest: SimWorldScenario = {
  id: 'REMOTE-SEAT-MAIL-HQ-REST',
  title: 'HQ owns the remote seat gates, leader card, queue reset, bus digest and inbox heartbeat',
  async run(ctx) {
    const root = ctx.universeRoot;
    const msgPath = join(root, 'messages.db');
    const seat = 'HAND-42';
    const store = new MsgStore(msgPath);
    const hq = createHqMailRest({ msgPath: () => msgPath, instanceRoot: () => root, seatStateRoot: () => root, busRoot: () => root });
    const door = async (request: HqMailRestRequest) => {
      const argsB64 = Buffer.from(JSON.stringify(request)).toString('base64');
      const { answer } = await runHqToolDoor(HQ_MAIL_REST, { argsB64 }, {
        env: { ELANOUS_TRACK: seat, ELANOUS_REMOTE_HOST: 'synthetic' }, seatMailRest: hq,
      });
      if (!answer.ok) throw new Error(answer.error);
      return answer.result;
    };
    try {
      const hand = store.post({ from: 'ASKER', to: seat, body: 'Synthetic blocker', refs: ['block:synthetic', 'reason:permission'] });
      const question = store.post({ from: 'ASKER', to: seat, body: 'Synthetic question', kind: 'question' });
      assert.ok(readHqSeatMail(seat, 0, msgPath).leaderHandCard?.includes('#' + hand.id));
      const queries = { hands: [{ msgId: hand.id, sender: 'ASKER' }], questions: [{ msgId: question.id, sender: 'ASKER' }] };
      assert.deepEqual(await door({ op: 'check-gates', ...queries }), { handsClosed: [], questionsClosed: [] });
      store.post({ from: seat, to: 'ASKER', body: 'Synthetic answer', replyTo: hand.id });
      assert.deepEqual(await door({ op: 'sweep', ...queries }), { handsClosed: [hand.id], questionsClosed: [question.id] });
      ctx.recorder.event('hq-gates-closed', { handId: hand.id, questionId: question.id });

      store.ackMessage(seat, question.id);
      const at = new Date().toISOString();
      const signal = { version: 1, seat, at, by: 'ASKER', keptIds: [], foldedIds: [question.id], receipt: null, cardId: null };
      await Bun.write(queueResetSignalPath(root, seat), JSON.stringify(signal));
      const facts = await door({ op: 'queue', ids: [hand.id, question.id] }) as QueueFacts;
      assert.deepEqual(facts, { ackedIds: [question.id], reset: signal });
      const queue = createNextTuiQueue({});
      queue.enqueueNotice(hand.body, 'seat-mail', { msgId: hand.id });
      queue.enqueueNotice(question.body, 'seat-mail', { msgId: question.id });
      let counts: ResetCounts | undefined;
      createSeatMailArrivalWatcher(root, queue, { messages: {
        read: () => readHqSeatMail(seat, 0, msgPath),
        ackedIds: () => new Set(facts.ackedIds),
        queueReset: { read: () => facts.reset, done: (_seat, result) => { counts = result; } },
      } }).recheckQueue();
      assert.deepEqual(queue.logicalItems.filter((item) => item.status === 'queued').map((item) => item.msgId), [hand.id]);
      assert.deepEqual(counts, { before: 2, after: 1, seatMailBefore: 2, seatMailAfter: 1, dropped: 1 });
      assert.ok(counts);
      assert.equal(await door({ op: 'reset-done', at: 'superseded', counts }), false);
      assert.equal(await door({ op: 'reset-done', at, counts }), true);
      const done = readQueueResetDone(root, seat);
      assert.equal(done?.signalAt, at);
      assert.equal(done.dropped, 1);
      ctx.recorder.event('hq-reset-applied', { signalAt: at, ...counts });

      const space = liveBusSpacesForSeat(seat)[0]!.space;
      busPost(root, { type: 'handoff', from: 'ASKER', owner: seat, body: 'Synthetic bus body' }, { space });
      const digest = await door({ op: 'bus-digest' }) as import('../../../op-context-bus/seat-turn.js').SeatSpacesDigest;
      assert.ok(digest.text?.includes('Synthetic bus body'));
      assert.deepEqual(await door({ op: 'bus-ack', blocks: digest.blocks }), [space]);
      assert.equal((await door({ op: 'bus-digest' }) as typeof digest).text, null);

      const beat = { host: 'synthetic', pid: 42, sessionId: 'session', startedAt: at, beatAt: at };
      assert.equal(await door({ op: 'inbox-beat', beat }), true);
      assert.deepEqual(JSON.parse(readFileSync(join(root, seat, 'inbox.alive'), 'utf8')), beat);
      ctx.recorder.event('hq-bus-and-beat', { space, sessionId: beat.sessionId });
      return { ok: true };
    } finally {
      store.close();
    }
  },
};
