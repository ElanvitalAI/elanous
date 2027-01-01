import { join } from 'node:path';
import { DecisionCardService } from '../../../decisions/decision-cards.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { webPushRings, webPushUrgency } from '../../../decisions/web-push-decision-cards.js';
import { handleDecisions } from '../../../nexus/api/decisions-route.js';
import { decisionNotices } from '../../../notices/decision-notices.js';
import { noticePolicy } from '../../../notices/notice-policy.js';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { _setPushSubsPathForTest, addSubscription, listSubscriptions, removeSubscription } from '../../../web-push/subscriptions.js';
import { askStamper } from '../../../work-canvas/hitl.js';
import type { SimWorldScenario } from '../types.js';

function syntheticSubscriptions(path: string) {
  _setPushSubsPathForTest(path);
  try {
    const subscribe = (label: string) => addSubscription({
      label,
      subscription: { endpoint: label, keys: { p256dh: 'synthetic', auth: 'synthetic' } },
    });
    subscribe('subscribed-install');
    const muted = subscribe('unsubscribed-install');
    const before = listSubscriptions().map(record => record.label);
    removeSubscription(muted.id);
    return { before, active: listSubscriptions() };
  } finally {
    _setPushSubsPathForTest(null);
  }
}

// The clock, the open page and the push network are synthetic. The decision API, the door with its ledger and the subscription store are real.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-PUSH-NOTIFY',
  title: 'A waiting approval reaches the computer in use, then the subscribed phone, once each',
  run: (ctx) => {
    const { before, active } = syntheticSubscriptions(join(ctx.universeRoot, 'push-subs.json'));
    return withTrialDoor(ctx.universeRoot, async (trial) => {
      const now = () => new Date('2026-12-06T00:00:00Z');
      const ledger = new DecisionLedger({ stateDir: ctx.universeRoot, now, pointToBus: () => undefined, resolveVersion: () => ({ released: '0.4.6', dev: '0.4.7', codename: null }) });
      const cards = new DecisionCardService({ ledger, transport: decisionNotices(ledger, now), ownerIds: [], now, signer: null, statePath: join(ctx.universeRoot, 'cards.json'),
        sendFilter: (entry, at) => webPushRings(webPushUrgency(entry, at)) });
      await cards.tick();
      const stamp = askStamper({ ledger, now });
      const ask = { v: 1 as const, at: now().toISOString(), organ: 'release', gen: 1, type: 'human.needed', dueAt: '2026-12-06T03:00:00Z', ask: 'Approve the release?', options: ['Approve', 'Hold'] };
      stamp({ ...ask, seq: 1, node: 'draft', tier: 'delegated' });
      const id = stamp({ ...ask, seq: 2, node: 'ship', tier: 'first_class' })?.decisionId;
      if (typeof id !== 'string') return { ok: false, diff: 'The waiting release did not raise an approval' };

      const tag = `decision-${id}`, { road, looking } = noticePolicy();
      trial.beat({ front: false });
      await cards.tick(); await cards.tick();
      await trial.pass();
      const shown = trial.beat({ front: false }).show, again = trial.beat({ front: false }).show, atComputer = trial.sent.length;
      await trial.pass(road.follow_ms + looking.hands_off_ms);
      await trial.pass(road.follow_ms);
      const phone = trial.sent.splice(0);
      ctx.recorder.event('desktop.push-notify.delivery', { before, shown, again: again.length, atComputer, phone });
      if (before.length !== 2 || shown.length !== 1 || shown[0]!.key !== tag || shown[0]!.url !== `/app/work/?organ=release&decision=${id}` || again.length || atComputer ||
          phone.length !== 1 || phone[0]!.to.join() !== 'subscribed-install' || phone[0]!.payload.tag !== tag) {
        return { ok: false, diff: 'The release approval did not reach the computer in use and then only the subscribed install, once each' };
      }

      const answer = await handleDecisions(new Request(`https://sim.invalid/v1/decisions/${id}/decide`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ choice: 'a' }) }),
        { ledger, authorize: () => true, signer: null });
      const over = trial.beat({ front: false }).over;
      await cards.tick();
      ctx.recorder.event('desktop.push-notify.answer', { over, phone: trial.sent });
      if (!answer.ok || ledger.show(id).choice !== 'a' || over.join() !== tag || trial.door.waiting() || trial.sent.length !== 1 || trial.sent[0]!.payload.tag !== tag || trial.sent[0]!.payload.data?.silent !== true)
        return { ok: false, diff: 'The answer did not take the notice back on the computer and on the phone' };
      return { ok: true };
    }, { subscriptions: () => active });
  },
}];
