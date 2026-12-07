import { join } from 'node:path';
import { firstClassReason } from '../../../kit/first-class-lane/index.js';
import { handAskAnswer, handAskReference } from '../../../kit/mail-route/hand-dedupe.js';
import { routeHandMail } from '../../../kit/mail-route/hand-route.js';
import { beaconHands, buildFederationLadder, handClosedOn, readHandMail } from '../../../msg/hand-raise-ladder.js';
import { MsgStore, type MessageEnvelope } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-RAISE-OWNER-ROUTE-4',
  title: 'Deliver to the original owner and escalate to OP only after ten minutes without an owner reply',
  async run(ctx) {
    const store = new MsgStore(join(ctx.universeRoot, 'messages.sqlite'));
    const cell = 'SIM-OWNER-ROUTE';
    const asker = 'SIM-ASKER';
    const owner = 'SIM-OWNER';
    const newOwner = 'SIM-NEW-OWNER';
    const hq = 'OP';
    const ladder = buildFederationLadder({ hq, spaces: [{ coordinator: owner, seats: [owner, asker] }] });
    let currentOwner = owner;
    try {
      async function sendHand(block: string) {
        const envelope: MessageEnvelope = {
          from: asker, to: 'TC', kind: 'request', intent: 'decision',
          body: 'Does the synthetic cell include this change?',
          refs: [`cell:${cell}`, `block:${block}`, 'cause:cell-scope', 'reason:DEPENDENCY_WAIT'],
        };
        const route = await routeHandMail(envelope, null, { cellOwnerOf: (id) => id === cell ? currentOwner : null });
        return store.post(route ? { ...envelope, to: route.to, body: route.body, refs: route.refs } : envelope, { dedupe: true });
      }

      const first = await sendHand('initial');
      const hand = readHandMail(store, first.id);
      const ownerInbox = store.list(owner).map((mail) => mail.id);
      const tcInbox = store.list('TC').map((mail) => mail.id);
      ctx.recorder.event('owner-delivery', { recipient: first.to, ownerInbox, tcInbox });
      if (!hand || first.to !== owner || ownerInbox.length !== 1 || ownerInbox[0] !== first.id || tcInbox.length !== 0) {
        return { ok: false, diff: `Expected only the original owner to receive the hand, got ${first.to}` };
      }

      currentOwner = newOwner;
      const outsider = store.post({ from: newOwner, to: asker, kind: 'reply', replyTo: first.id, body: 'The change is in scope.' });
      const repeat = await sendHand('repeat');
      const reference = handAskReference(store, repeat);
      const directAnswer = handAskAnswer(store, first.id, asker);
      const closed = handClosedOn(store, hand, ladder);
      ctx.recorder.event('non-owner-reply', { outsiderId: outsider.id, repeatId: repeat.id, reference, directAnswer, closed });
      if (!repeat.handAskRepeat || repeat.id !== first.id || reference.to !== owner || reference.answer || directAnswer || closed !== null) {
        return { ok: false, diff: 'Expected the repeat to stay with the original owner and the new owner reply to leave the hand open' };
      }

      // Use the durable arrival time as the origin of the fake steward clock.
      let now = hand.createdAtMs + 599_999;
      const deps: Parameters<typeof beaconHands>[1] = {
        ladder, now: () => now, dormantSeats: [], live: true, log: ctx.recorder.event,
        raiseDecision: () => { throw new Error('The OP rung must stay in the seat-mail ledger'); },
      };
      const early = beaconHands(store, deps);
      const earlyInbox = store.list(hq);
      now += 1;
      const atDeadline = beaconHands(store, deps);
      const replay = beaconHands(store, deps);
      const inbox = store.list(hq);
      const card = inbox[0];
      const lane = card ? firstClassReason(card) : null;
      const escalation = handClosedOn(store, hand, ladder);
      ctx.recorder.event('op-escalation', {
        early: early.fired, earlyInbox: earlyInbox.length, atDeadline: atDeadline.fired, replay: replay.fired,
        inbox: inbox.map(({ id, from, to, intent, refs }) => ({ id, from, to, intent, refs })), lane, escalation,
      });
      if (early.fired.length !== 0 || earlyInbox.length !== 0 || atDeadline.fired.length !== 1 || replay.fired.length !== 0
        || inbox.length !== 1 || !card || card.id !== atDeadline.fired[0]?.cardId || card.from !== owner || card.to !== hq
        || !card.refs?.includes('hand-beacon') || !card.refs.includes(`hand-escalated-from:${first.id}`)
        || lane !== 'card' || escalation !== 'escalated') {
        return { ok: false, diff: 'Expected one first-class OP beacon at exactly ten minutes, linked to the original hand' };
      }
      return { ok: true };
    } finally {
      store.close();
    }
  },
}];
