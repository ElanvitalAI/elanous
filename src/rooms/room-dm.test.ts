// ROOMS-DM — direct messages: with an agent in my personal space, or with a person of the same org space. Literals only.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRoomLedger, type RoomPrincipal } from './room-ledger.js';
import { readRoomsPolicy } from './room-policy.js';

const policy = readRoomsPolicy();
const alice: RoomPrincipal = { kind: 'human', address: 'human:alice', name: 'Alice', spaces: ['personal:alice', 'org:acme'] };
const bob: RoomPrincipal = { kind: 'human', address: 'human:bob', name: 'Bob', spaces: ['personal:bob', 'org:acme'] };
const carol: RoomPrincipal = { kind: 'human', address: 'human:carol', name: 'Carol', spaces: ['personal:carol', 'org:acme'] };
const mallory: RoomPrincipal = { kind: 'human', address: 'human:mallory', name: 'Mallory', spaces: ['personal:mallory', 'org:globex'] };

function setup() {
  const ledger = createRoomLedger({ dir: mkdtempSync(join(tmpdir(), 'room-dm-')), policy });
  const general = ledger.createRoom(alice, { space: 'org:acme', title: 'general' });
  if (!general.ok) throw new Error(general.message);
  ledger.join(bob, general.value.id);
  ledger.join(carol, general.value.id);
  return { ledger };
}

describe('direct messages', () => {
  test('a person DM is seen by the two of them only; opening it again reuses it', () => {
    const { ledger } = setup();
    expect(ledger.people(alice, 'org:acme').map((p) => p.name)).toEqual(['Bob', 'Carol']);
    const dm = ledger.openDm(alice, { with: 'human:bob' });
    if (!dm.ok) throw new Error(dm.message);
    expect([dm.value.space, dm.value.title, dm.value.dm]).toEqual(['org:acme', 'Bob', ['human:alice', 'human:bob']]);
    expect(ledger.post(bob, dm.value.id, { body: 'hi alice' }).ok).toBe(true);
    expect(ledger.read(carol, dm.value.id).ok).toBe(false);
    expect(ledger.join(carol, dm.value.id).ok).toBe(false);
    expect(ledger.listRooms(carol).map((r) => r.title)).toEqual(['general']);
    const again = ledger.openDm(bob, { with: 'human:alice' });
    expect(again.ok && again.value.id).toBe(dm.value.id);
    expect(ledger.people(carol, 'org:acme').map((p) => p.name)).toEqual(['Alice', 'Bob']);
  });
  test('an agent DM lives in my personal space with the agent invited', () => {
    const { ledger } = setup();
    const dm = ledger.openDm(alice, { with: '@codex' });
    if (!dm.ok) throw new Error(dm.message);
    expect([dm.value.space, dm.value.agents, dm.value.dm]).toEqual(['personal:alice', ['agent:codex'], ['agent:codex', 'human:alice']]);
    expect(ledger.read({ kind: 'agent', address: 'agent:codex' }, dm.value.id).ok).toBe(true);
    expect(ledger.read(bob, dm.value.id).ok).toBe(false);
    expect(dm.value.title).toBe('Codex');
    const said = ledger.post(alice, dm.value.id, { body: 'what is left for Friday?' });
    expect(said.ok && said.value.route).toEqual(['agent:codex']);
  });
  test('no DM across orgs, with myself, or with someone never seen in the space', () => {
    const { ledger } = setup();
    const foreign = ledger.openDm(mallory, { with: 'human:alice' });
    expect(foreign.ok ? 'ok' : foreign.error).toBe('person-not-found');
    const self = ledger.openDm(alice, { with: 'human:alice' });
    expect(self.ok ? 'ok' : self.error).toBe('bad-target');
    const ghost = ledger.openDm(alice, { with: 'human:zed' });
    expect(ghost.ok ? 'ok' : ghost.error).toBe('person-not-found');
  });
  test('DMs have fixed participants and reject out-of-policy agent DMs', () => {
    const { ledger } = setup();
    const outOfPolicy = ledger.openDm(alice, { with: '@rogue' });
    expect(outOfPolicy.ok ? 'ok' : [outOfPolicy.status, outOfPolicy.error]).toEqual([403, 'agent-not-allowed']);
    const humanDm = ledger.openDm(alice, { with: 'human:bob' });
    if (!humanDm.ok) throw new Error(humanDm.message);
    const expand = ledger.invite(alice, humanDm.value.id, 'codex');
    expect(expand.ok ? 'ok' : [expand.status, expand.error]).toEqual([403, 'dm-fixed-participants']);
    const agentDm = ledger.openDm(alice, { with: '@codex' });
    if (!agentDm.ok) throw new Error(agentDm.message);
    const remove = ledger.removeAgent(alice, agentDm.value.id, 'agent:codex');
    expect(remove.ok ? 'ok' : [remove.status, remove.error]).toEqual([403, 'dm-fixed-participants']);
  });
});
