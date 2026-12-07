import { join } from 'node:path';
import { decisionHref, osNotificationPlan, type HitlDecision } from '../../../../apps/pwa/src/lib/hitl-card.js';
import { DecisionCardService } from '../../../decisions/decision-cards.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { webPushDecisionTransport, webPushRings, webPushUrgency } from '../../../decisions/web-push-decision-cards.js';
import { handleDecisions } from '../../../nexus/api/decisions-route.js';
import type { PushPayload } from '../../../web-push/sender.js';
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

// The browser focus and push network are synthetic. The decision API, OS
// notification plan, subscription store and web-push card transport are real.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-PUSH-NOTIFY',
  title: 'A waiting approval reaches the desktop and subscribed devices',
  async run(ctx) {
    const now = () => new Date('2026-12-06T00:00:00Z');
    const ledger = new DecisionLedger({
      stateDir: ctx.universeRoot, now, pointToBus: () => undefined,
      resolveVersion: () => ({ released: '0.4.6', dev: '0.4.7', codename: null }),
    });
    const { before, active } = syntheticSubscriptions(join(ctx.universeRoot, 'push-subs.json'));
    const deliveries: Array<{ device: string | undefined; payload: PushPayload }> = [];
    const transport = webPushDecisionTransport(ledger, {
      subscriptions: () => active,
      push: async payload => {
        for (const record of active) deliveries.push({ device: record.label, payload });
        return { attempted: active.length, delivered: active.length, removed: 0, errors: [] };
      },
    });
    const cards = new DecisionCardService({
      ledger, transport, ownerIds: [], now, signer: null, statePath: join(ctx.universeRoot, 'cards.json'),
      sendFilter: (entry, at) => webPushRings(webPushUrgency(entry, at)),
    });
    const api = (path: string, init?: RequestInit) =>
      handleDecisions(new Request(new URL(path, 'https://sim.invalid'), init), { ledger, authorize: () => true, signer: null });
    const open = async () => {
      const response = await api('/v1/decisions?status=open');
      if (!response.ok) throw new Error(`Decision list returned ${response.status}`);
      return ((await response.json()) as { decisions: HitlDecision[] }).decisions;
    };
    await cards.tick();

    const stamp = askStamper({ ledger, now });
    const ask = { v: 1 as const, at: now().toISOString(), organ: 'release', gen: 1,
      type: 'human.needed', dueAt: '2026-12-06T03:00:00Z', ask: 'Approve the release?', options: ['Approve', 'Hold'] };
    stamp({ ...ask, seq: 1, node: 'draft', tier: 'delegated' });
    const id = stamp({ ...ask, seq: 2, node: 'ship', tier: 'first_class' })?.decisionId;
    if (typeof id !== 'string') return { ok: false, diff: 'The waiting release did not raise an approval' };

    await cards.tick();
    await cards.tick();
    const pending = await open();
    const foreground = osNotificationPlan(pending, new Set(), true).show.map(decision => decision.id);
    const backgroundPlan = osNotificationPlan(pending, new Set(), false);
    const background = backgroundPlan.show.map(decision => decision.id);
    const shown = new Set(background);
    const repeated = osNotificationPlan(pending, shown, false).show;
    const sent = deliveries.splice(0);
    ctx.recorder.event('desktop.push-notify.delivery', { before, foreground, background, devices: sent.map(item => item.device) });
    const tag = `decision-${id}`;
    const approvalUrl = `/approvals?decision=${id}`;
    if (before.length !== 2 || pending.length !== 2 || foreground.length || background.join() !== id || repeated.length ||
        decisionHref(backgroundPlan.show[0]!) !== `/work?organ=release&decision=${id}` ||
        sent.length !== 1 || sent[0]?.device !== 'subscribed-install' ||
        sent[0].payload.tag !== tag || sent[0].payload.url !== approvalUrl) {
      return { ok: false, diff: 'The release approval did not reach the background desktop and only the subscribed install exactly once' };
    }

    const answer = await api(`/v1/decisions/${id}/decide`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ choice: 'a' }),
    });
    await cards.tick();
    const { close } = osNotificationPlan(await open(), shown, false);
    const update = deliveries[0];
    ctx.recorder.event('desktop.push-notify.answer', {
      closed: close, devices: deliveries.map(item => item.device), silent: update?.payload.data?.silent,
    });
    if (!answer.ok || ledger.show(id).choice !== 'a' || close.join() !== id || deliveries.length !== 1 ||
        update?.device !== 'subscribed-install' || update.payload.tag !== tag || update.payload.data?.silent !== true) {
      return { ok: false, diff: 'The answer did not close the OS plan and emit the same-tag web-push update' };
    }
    return { ok: true };
  },
}];
