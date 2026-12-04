// DESKTOP-HITL-CARD — a Rooms card's answer is its decision's answer: the decisions ledger decides first; a decision
// answered on another surface closes the card. Expectations are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { roomsDecisions } from './room-decisions.js';
import { createRoomLedger, type RoomPrincipal } from './room-ledger.js';
import { readRoomsPolicy } from './room-policy.js';
import { createRoomsApi } from './rooms-api.js';

const policy = readRoomsPolicy();
const alice: RoomPrincipal = { kind: 'human', address: 'human:alice', name: 'Alice', spaces: ['org:acme'] };
const bob: RoomPrincipal = { kind: 'human', address: 'human:bob', name: 'Bob', spaces: ['org:acme'] };
const tc: RoomPrincipal = { kind: 'agent', address: 'seat:TC' };

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'room-decisions-'));
  const decisions = new DecisionLedger({ stateDir: join(dir, 'state'), now: () => new Date('2026-12-03T20:45:00.000Z'),
    resolveVersion: () => ({ released: '0.4.5', dev: '0.4.6', codename: null }), pointToBus: () => undefined });
  const entry = decisions.raise({ title: 'Which wall gets the logo', category: 'other', scqa: { s: 'Booth image v1 is ready', c: 'The Elan waits for your answer' },
    options: [{ key: 'a', label: 'Left wall', consequence: 'Logo on the left' }, { key: 'b', label: 'Right wall', consequence: 'Logo on the right' }],
    recommendation: { option: 'a', why: 'Entrance side' }, raisedBy: { agent: 'elan:elan-design' } });
  const ledger = createRoomLedger({ dir: join(dir, 'rooms'), policy });
  const r = ledger.createRoom(alice, { space: 'org:acme', title: 'Booth' });
  if (!r.ok) throw new Error(r.message);
  ledger.invite(alice, r.value.id, 'seat:TC');
  const card = ledger.post(tc, r.value.id, { body: 'Which wall?', card: { options: [{ key: 'left', label: 'Left wall' }, { key: 'right', label: 'Right wall' }], decisionRef: entry.id } });
  if (!card.ok) throw new Error(card.message);
  const gate = roomsDecisions(decisions);
  return { decisions, ledger, gate, room: r.value.id, card: card.value.message, id: entry.id };
}

describe('room card ⇄ decisions ledger', () => {
  test('a member answer decides the ledger entry by the option label', () => {
    const { decisions, ledger, gate, room, card, id } = setup();
    const answered = ledger.answerCard(bob, room, card.id, 'right', gate.decide);
    if (!answered.ok) throw new Error(answered.message);
    const entry = decisions.show(id);
    expect([entry.status, entry.choice, entry.decidedBy, entry.note]).toEqual(['decided', 'b', { kind: 'human', via: 'pwa' }, 'room card answer by Bob']);
  });

  test('a decision answered elsewhere refuses the room answer and reads as closed', async () => {
    const { decisions, ledger, gate, room, card, id } = setup();
    decisions.decide(id, 'a', { kind: 'human', via: 'telegram', platformUserId: '7' }, undefined, '2026-12-03T20:46:00.000Z');
    const refused = ledger.answerCard(bob, room, card.id, 'right', gate.decide);
    expect(refused.ok ? 'ok' : `${refused.status} ${refused.message}`).toBe('409 already answered «Left wall» on telegram');
    const api = createRoomsApi({ ledger, policy, decisions: gate,
      authenticate: () => ({ principal: alice as Extract<RoomPrincipal, { kind: 'human' }>, operator: false }) });
    const res = await api.handle(new Request(`http://nexus/v1/rooms/${room}/messages?after=0`));
    const body = await res!.json() as { cards: Record<string, unknown> };
    expect(body.cards[card.id]).toEqual({ choice: 'left', by: 'human:elsewhere', byName: 'Answered on telegram', at: 1796330760000 });
  });

  test('a card whose ref is not a ledger id stays a plain room card', () => {
    const { ledger, gate, room } = setup();
    const other = ledger.post(tc, room, { body: 'Lunch?', card: { options: [{ key: 'yes', label: 'Yes' }, { key: 'no', label: 'No' }], decisionRef: 'dec-lunch' } });
    if (!other.ok) throw new Error(other.message);
    const answered = ledger.answerCard(bob, room, other.value.message.id, 'yes', gate.decide);
    expect(answered.ok && answered.value.line.body).toBe('Bob chose «Yes» (dec-lunch)');
  });
});
