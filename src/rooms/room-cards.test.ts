// ROOMS-CARD-APPROVAL — an agent's decision card (closed choice) in the room; people answer; the first answer closes it.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRoomLedger, type RoomPrincipal } from './room-ledger.js';
import { readRoomsPolicy } from './room-policy.js';
import { createRoomsApi } from './rooms-api.js';

const policy = readRoomsPolicy();
const alice: RoomPrincipal = { kind: 'human', address: 'human:alice', name: 'Alice', spaces: ['org:acme'] };
const bob: RoomPrincipal = { kind: 'human', address: 'human:bob', name: 'Bob', spaces: ['org:acme'] };
const mallory: RoomPrincipal = { kind: 'human', address: 'human:mallory', name: 'Mallory', spaces: ['org:globex'] };
const tc: RoomPrincipal = { kind: 'agent', address: 'seat:TC' };
const options = [{ key: 'approve', label: 'Approve' }, { key: 'reject', label: 'Reject' }];

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'room-cards-'));
  const ledger = createRoomLedger({ dir, policy });
  const r = ledger.createRoom(alice, { space: 'org:acme', title: 'Deploy' });
  if (!r.ok) throw new Error(r.message);
  ledger.invite(alice, r.value.id, 'seat:TC');
  const card = ledger.post(tc, r.value.id, { body: 'Deploy 0.4.4 to production?', card: { options, decisionRef: 'dec-42' } });
  if (!card.ok) throw new Error(card.message);
  return { dir, ledger, room: r.value.id, card: card.value.message };
}

describe('decision cards', () => {
  test('an invited agent posts a card; a member approves; the first answer closes it and the room gets one line', () => {
    const { ledger, room, card } = setup();
    expect(card.card).toEqual({ kind: 'approval', options, decisionRef: 'dec-42' });
    const answered = ledger.answerCard(bob, room, card.id, 'approve');
    if (!answered.ok) throw new Error(answered.message);
    expect(answered.value.line.body).toBe('Bob chose «Approve» (dec-42)');
    const again = ledger.answerCard(alice, room, card.id, 'reject');
    expect(again.ok ? 'ok' : `${again.status} ${again.message}`).toBe('409 already answered «Approve» by Bob');
    const page = ledger.read(alice, room);
    expect(page.ok && page.value.cards[card.id]?.choice).toBe('approve');
  });
  test('people cannot post cards; agents cannot answer; another org cannot see the card; a bad choice is refused', () => {
    const { ledger, room, card } = setup();
    expect(ledger.post(alice, room, { body: 'x', card: { options } }).ok).toBe(false);
    expect(ledger.answerCard(tc, room, card.id, 'approve').ok).toBe(false);
    const foreign = ledger.answerCard(mallory, room, card.id, 'approve');
    expect(foreign.ok ? 'ok' : foreign.status).toBe(404);
    const bad = ledger.answerCard(alice, room, card.id, 'maybe');
    expect(bad.ok ? 'ok' : bad.message).toBe('choice must be one of approve, reject');
    expect(ledger.post(tc, room, { body: 'one option', card: { options: [options[0]!] } }).ok).toBe(false);
  });
  test('the answer survives a restart', () => {
    const { dir, ledger, room, card } = setup();
    ledger.answerCard(alice, room, card.id, 'reject');
    const again = createRoomLedger({ dir, policy });
    const page = again.read(bob, room);
    expect(page.ok && page.value.cards[card.id]).toMatchObject({ choice: 'reject', by: 'human:alice', byName: 'Alice' });
  });
  test('HTTP: POST /cards/<id> answers for the signed-in person', async () => {
    const { ledger, room, card } = setup();
    const api = createRoomsApi({ ledger, policy, authenticate: () => ({ principal: bob as Extract<RoomPrincipal, { kind: 'human' }>, operator: false }) });
    const res = await api.handle(new Request(`http://n/v1/rooms/${room}/cards/${card.id}`, { method: 'POST', body: JSON.stringify({ choice: 'approve' }) }));
    expect(res!.status).toBe(200);
    expect(((await res!.json()) as { answer: { choice: string } }).answer.choice).toBe('approve');
  });
});
