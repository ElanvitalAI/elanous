// Done when: a replayed KD human.needed (delegated) becomes one ledger decision whose id keys the Work Needs you card.
// Done when: a delegated ask reaches no Telegram card and no phone push; a first-class ask reaches both (tier routing).
// Done when: answering the delegated ask on a Rooms card decides the ledger, the Work card closes and the Elan resumes
//            (a human.replied line on its organ) — one answer, every surface closed.
// Done when: answering the first-class ask on Telegram closes its Work card, its phone notification and its Rooms card.
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { DecisionCardService, type CardRef, type CardTransport, type CardView } from '../../../decisions/decision-cards.js';
import { webPushDecisionTransport, webPushRings, webPushUrgency } from '../../../decisions/web-push-decision-cards.js';
import { roomsDecisions } from '../../../rooms/room-decisions.js';
import { createRoomLedger, type RoomPrincipal } from '../../../rooms/room-ledger.js';
import { readRoomsPolicy } from '../../../rooms/room-policy.js';
import { createRoomsApi } from '../../../rooms/rooms-api.js';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { askStamper, decisionSurfaces, syncAskAnswers } from '../../../work-canvas/hitl.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { workBoard } from '../../../work-canvas/work-board.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';

// The KD event-prep run (kd-event-prep gen 3 · 12-03) trimmed to the lines the ask needs — shapes as the runner wrote them.
const KD = [
  { type: 'goal.received', gen: 3, goal: 'Every RFP unit has an artifact', project: 'NURION fair' },
  { type: 'organ.formed', gen: 3, title: 'Event prep organ',
    depts: { mice: { label: 'MICE', color: '#5b5bd6', elan: 'elan-mice' }, design: { label: 'Design', color: '#b4387a', elan: 'elan-design' } },
    nodes: [
      { id: 'rfp-analyze', label: 'RFP analysis', dept: 'mice', deps: [], tool: 'research' },
      { id: 'booth-image', label: 'Booth image', dept: 'design', deps: ['rfp-analyze'], tool: 'make' },
      { id: 'budget', label: 'Budget', dept: 'mice', deps: ['rfp-analyze'], tool: 'make' },
    ] },
  { type: 'node.started', gen: 3, node: 'booth-image', dept: 'design' },
  { type: 'artifact.produced', gen: 3, node: 'booth-image', dept: 'design', artifact: { id: 'design/booth-v1.png', kind: 'image', title: 'booth concept' } },
  { type: 'human.needed', gen: 3, node: 'booth-image', dept: 'design', elan: 'elan-design', ask: 'Which part should change?', options: ['Logo on the left wall', 'Keep as is'] },
];
const FIRST_CLASS = [
  { type: 'node.started', gen: 3, node: 'budget', dept: 'mice' },
  { type: 'human.needed', gen: 3, node: 'budget', dept: 'mice', elan: 'elan-mice', ask: 'Spend over the booth budget?', tier: 'first_class', options: ['Approve', 'Cut scope'], default: 'Cut scope' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-HITL-CARD-CLOSE-ALL',
  title: 'An Elan ask is one decision: tiered notifications, answered once, closed everywhere, the Elan resumes',
  async run(ctx) {
    let clock = Date.parse('2026-12-03T20:50:00.000Z');
    const now = () => new Date(clock);
    const decisions = new DecisionLedger({ stateDir: join(ctx.universeRoot, 'state'), now, resolveVersion: () => ({ released: '0.4.5', dev: '0.4.6', codename: null }), pointToBus: () => undefined });
    const policy = workCanvasPolicy();
    const store = createOrganEventStore({ dir: join(ctx.universeRoot, 'organs'), policy, ledger: createArtifactsLedger(join(ctx.universeRoot, 'artifacts'), policy), now, stampAsk: askStamper({ ledger: decisions, now }) });
    const tgSent: CardView[] = [];
    const tgEdits: CardView[] = [];
    const pushes: Array<{ title: string; body?: string; url?: string; tag?: string; data?: unknown }> = [];
    const telegram: CardTransport = {
      platform: 'telegram', ownerChats: async () => ['owner'],
      send: async (chat, view) => { tgSent.push(view); return { chat, message: String(tgSent.length) }; },
      edit: async (_ref: CardRef, view) => { tgEdits.push(view); }, notify: async () => {},
    };
    const phone = webPushDecisionTransport(decisions, {
      subscriptions: (() => [{ endpoint: 'fake-phone' }]) as never,
      push: (async (payload: (typeof pushes)[number]) => { pushes.push(payload); return { attempted: 1, delivered: 1 }; }) as never,
    });
    // The daemon's filters: Telegram by the tier's switch, phone push by urgency ⊕ tier (src/nexus/index.ts · telegram-decision-cards.ts).
    const tg = new DecisionCardService({ ledger: decisions, transport: telegram, ownerIds: ['owner'], now, signer: null, statePath: join(ctx.universeRoot, 'tg.json'),
      sendFilter: (entry) => decisionSurfaces(entry).telegram });
    const web = new DecisionCardService({ ledger: decisions, transport: phone, ownerIds: [], now, signer: null, statePath: join(ctx.universeRoot, 'push.json'),
      sendFilter: (entry, at) => webPushRings(webPushUrgency(entry, at)) });
    await tg.tick(); await web.tick();

    // 1 — the replayed KD ask (delegated by default).
    store.append('kd-event-prep', KD, { reset: true });
    const asked = store.all('kd-event-prep')!.find((e) => e.type === 'human.needed')!;
    const delegatedId = typeof asked.decisionId === 'string' ? asked.decisionId : '';
    const needs = () => workBoard(store.all('kd-event-prep')!, policy, now()).columns.find((c) => c.label === 'Needs you')!.cards.map((c) => c.id);
    const stampOk = delegatedId !== '' && decisions.show(delegatedId).status === 'open' && needs().join() === delegatedId && asked.tier === 'delegated';
    ctx.recorder.event('desktop.hitl.stamp', { decisionId: delegatedId, needs: needs(), tier: asked.tier ?? null });
    await tg.tick(); await web.tick();
    const quietOk = tgSent.length === 0 && pushes.length === 0;

    // 2 — a first-class ask: Telegram card ⊕ phone push.
    clock += 60_000;
    store.append('kd-event-prep', FIRST_CLASS);
    const loud = store.all('kd-event-prep')!.filter((e) => e.type === 'human.needed').at(-1)!;
    const firstId = typeof loud.decisionId === 'string' ? loud.decisionId : '';
    await tg.tick(); await web.tick();
    const loudOk = firstId !== '' && loud.default === 'b' && tgSent.length === 1 && tgSent[0]!.text.includes(firstId) && pushes.length === 1 && pushes[0]!.tag === `decision-${firstId}`;
    ctx.recorder.event('desktop.hitl.tiers', { quiet: { telegram: 0, push: 0 }, loud: { telegram: tgSent.length, push: pushes.length }, firstId });

    // 3 — the delegated ask answered on a Rooms card (the room's people · first answer closes).
    const roomsPolicy = readRoomsPolicy();
    const rooms = createRoomLedger({ dir: join(ctx.universeRoot, 'rooms'), policy: roomsPolicy });
    const owner: Extract<RoomPrincipal, { kind: 'human' }> = { kind: 'human', address: 'human:owner', name: 'Owner', spaces: ['personal:owner'] };
    const room = rooms.createRoom(owner, { space: 'personal:owner', title: 'Booth' });
    if (!room.ok) return { ok: false, reason: room.message, diff: room.message };
    rooms.invite(owner, room.value.id, 'elan:elan-design');
    const card = rooms.post({ kind: 'agent', address: 'elan:elan-design' }, room.value.id, { body: 'Which part should change?', card: { options: [{ key: 'left', label: 'Logo on the left wall' }, { key: 'keep', label: 'Keep as is' }], decisionRef: delegatedId } });
    const loudCard = rooms.post({ kind: 'agent', address: 'elan:elan-design' }, room.value.id, { body: 'Budget?', card: { options: [{ key: 'ok', label: 'Approve' }, { key: 'cut', label: 'Cut scope' }], decisionRef: firstId } });
    if (!card.ok || !loudCard.ok) return { ok: false, reason: 'room cards not posted', diff: 'room cards not posted' };
    const gate = roomsDecisions(decisions);
    clock += 60_000;
    const answered = rooms.answerCard(owner, room.value.id, card.value.message.id, 'left', gate.decide);
    const resumedBefore = syncAskAnswers({ store, ledger: decisions }).replied;
    const lines = store.all('kd-event-prep')!;
    const replied = lines.at(-1)!;
    const roomOk = answered.ok && decisions.show(delegatedId).choice === 'a' && resumedBefore === 1 && replied.type === 'human.replied' && replied.node === 'booth-image' &&
      replied.text === 'Logo on the left wall' && needs().join() === firstId &&
      workBoard(lines, policy, now()).columns.find((c) => c.id === 'doing')!.cards.some((c) => c.id === 'booth-image');
    ctx.recorder.event('desktop.hitl.room-answer', { answered: answered.ok, decision: decisions.show(delegatedId).status, replied: replied.text ?? null, needs: needs() });

    // 4 — the first-class ask answered on Telegram: the Work card, the phone notification and the Rooms card all close.
    clock += 60_000;
    const tap = await tg.tap('owner', `dec:${firstId}:b`);
    await tg.tick(); await web.tick();
    const resumedAfter = syncAskAnswers({ store, ledger: decisions }).replied;
    const api = createRoomsApi({ ledger: rooms, policy: roomsPolicy, decisions: gate, authenticate: () => ({ principal: owner, operator: true }) });
    const page = await (await api.handle(new Request(`http://nexus/v1/rooms/${room.value.id}/messages?after=0`)))!.json() as { cards: Record<string, { choice: string; byName?: string }> };
    const late = rooms.answerCard(owner, room.value.id, loudCard.value.message.id, 'ok', gate.decide);
    const closeOk = tap.kind === 'decided' && resumedAfter === 1 && needs().length === 0 && tgEdits.length === 1 && tgEdits[0]!.buttons.length === 0 &&
      pushes.length === 2 && JSON.stringify(pushes[1]!.data) === '{"silent":true}' && page.cards[loudCard.value.message.id]?.choice === 'cut' &&
      !late.ok && late.status === 409;
    ctx.recorder.event('desktop.hitl.close-all', { tap: tap.kind, needs: needs(), telegramEdits: tgEdits.length, pushes: pushes.length, roomCard: page.cards[loudCard.value.message.id] ?? null, lateAnswer: late.ok ? 'accepted' : late.status });

    const checks = [
      { ok: stampOk, reason: 'The replayed ask did not become one open ledger decision keying the Needs you card' },
      { ok: quietOk, reason: 'A delegated ask reached Telegram or the phone' },
      { ok: loudOk, reason: 'A first-class ask did not reach both Telegram and the phone with its decision id' },
      { ok: roomOk, reason: 'The Rooms card answer did not decide the ledger, close the Work card and resume the Elan' },
      { ok: closeOk, reason: 'The Telegram answer did not close the Work card, the phone notification and the Rooms card' },
    ];
    for (const check of checks) ctx.recorder.event('desktop.hitl.check', check);
    const failure = checks.find((check) => !check.ok);
    return failure ? { ok: false, reason: failure.reason, diff: failure.reason } : { ok: true };
  },
}];
