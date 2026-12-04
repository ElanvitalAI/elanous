// Done when: a waiting Elan's ledger decision appears by its decision id in Work's Needs you column.
// Done when: the same decision reaches Telegram and phone push with its recommendation and deadline.
// Done when: answering on Telegram closes that decision and its phone notification by decision id.
// Scope: this scene does not yet exercise the inline tile, rail badge, OS notifications, pulse, or tier routing.
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { DecisionCardService, type CardRef, type CardTransport, type CardView } from '../../../decisions/decision-cards.js';
import { webPushDecisionTransport } from '../../../decisions/web-push-decision-cards.js';
import { workBoard } from '../../../work-canvas/work-board.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-HITL-CARD',
  title: 'One decision appears across desktop surfaces and closes everywhere',
  async run(ctx) {
    const now = () => new Date('2026-12-04T00:00:00.000Z');
    const ledger = new DecisionLedger({ stateDir: ctx.universeRoot, now, resolveVersion: () => ({ released: '0.4.5', dev: '0.4.6', codename: null }) });
    const sent: CardView[] = [];
    const edits: CardView[] = [];
    const pushes: Array<{ title: string; body?: string; url?: string; tag?: string; data?: unknown }> = [];
    const telegram: CardTransport = {
      platform: 'telegram', ownerChats: async () => ['owner'],
      send: async (chat, view) => { sent.push(view); return { chat, message: '1' }; },
      edit: async (_ref: CardRef, view) => { edits.push(view); }, notify: async () => {},
    };
    const phone = webPushDecisionTransport(ledger, {
      subscriptions: (() => [{ endpoint: 'fake-phone' }]) as never,
      push: (async (payload: (typeof pushes)[number]) => { pushes.push(payload); return { attempted: 1, delivered: 1 }; }) as never,
    });
    const tg = new DecisionCardService({ ledger, transport: telegram, ownerIds: ['owner'], now, signer: null, statePath: join(ctx.universeRoot, 'telegram.json') });
    const web = new DecisionCardService({ ledger, transport: phone, ownerIds: ['owner'], now, signer: null, statePath: join(ctx.universeRoot, 'phone.json') });
    await tg.tick(); await web.tick();
    const entry = ledger.raise({ title: 'Choose a release', category: 'scope', scqa: { s: 'A release is waiting', c: 'A choice is needed' },
      options: [{ key: 'a', label: 'Ship', consequence: 'Release now' }, { key: 'b', label: 'Wait', consequence: 'Release later' }],
      recommendation: { option: 'a', why: 'Ready' }, raisedBy: { agent: 'elan-1' }, dueAt: '2026-12-04T01:00:00.000Z' });
    await tg.tick(); await web.tick();
    const events = [{ v: 1 as const, seq: 1, at: now().toISOString(), organ: 'release', gen: 1,
      type: 'human.needed', node: 'release-task', ask: 'Choose a release', decisionId: entry.id }];
    const before = workBoard(events, workCanvasPolicy(), now());
    const needs = before.columns.find(column => column.label === 'Needs you');
    const boardOk = needs?.cards.some(card => card.id === entry.id) === true;
    ctx.recorder.event('desktop.hitl.board', { decisionId: entry.id, columns: before.columns.map(c => ({ label: c.label, ids: c.cards.map(card => card.id) })) });
    const deliveryOk = sent.length === 1 && sent[0]!.text.includes('기한: 12. 4. 10:00 KST') && sent[0]!.text.includes('권고: Ship') &&
      pushes.length === 1 && pushes[0]!.url === `/approvals?decision=${entry.id}` && pushes[0]!.body?.includes('추천안: A') === true;
    ctx.recorder.event('desktop.hitl.delivery', { telegram: sent, pushes: [...pushes] });
    const tap = await tg.tap('owner', `dec:${entry.id}:a`);
    await tg.tick(); await web.tick();
    const closeOk = tap.kind === 'decided' && ledger.show(entry.id).status === 'decided' && edits.length === 1 && edits[0]!.buttons.length === 0 &&
      pushes.length === 2 && pushes[1]!.tag === `decision-${entry.id}` && JSON.stringify(pushes[1]!.data) === '{"silent":true}';
    ctx.recorder.event('desktop.hitl.close', { tap: tap.kind, status: ledger.show(entry.id).status, edits, pushes });
    const checks = [
      { ok: boardOk, reason: 'Work has no Needs you column containing the ledger decision id' },
      { ok: deliveryOk, reason: 'Telegram and phone push do not both show the decision recommendation and deadline' },
      { ok: closeOk, reason: 'Telegram answer does not close the ledger and phone notification' },
    ];
    for (const check of checks) ctx.recorder.event('desktop.hitl.check', check);
    const failure = checks.find(check => !check.ok);
    return failure ? { ok: false, reason: failure.reason, diff: failure.reason } : { ok: true };
  },
}];
