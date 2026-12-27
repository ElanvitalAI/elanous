import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRoomLedger } from './room-ledger.js';
import { createRoomRouter } from './room-mention-route.js';
import { personaRoomResponder } from './room-persona-responder.js';
import { readRoomsPolicy } from './room-policy.js';
import type { PersonaProfile } from '../persona/types.js';

test('human mentions alone start bot turns; replies and reactions do not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-bot-route-'));
  const policy = readRoomsPolicy();
  const ledger = createRoomLedger({ dir, policy });
  const alice = { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const] };
  const calls: string[] = [];
  const profile = (id: string): PersonaProfile => ({ personaId: id, displayName: id, brand: 'auto', bot: { memory: false, connections: [], automations: [], callableBy: 'room' } });
  const router = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({ load: async id => profile(id), complete: async (_s, prompt) => { calls.push(prompt); return '@bot:beta @codex'; } }), cliResponder: () => async () => { throw new Error('bot reply woke agent'); } });
  try {
    const room = ledger.createRoom(alice, { space: 'org:acme', title: 'Team' });
    if (!room.ok) throw Error(room.message);
    for (const bot of ['bot:alpha', 'bot:beta', 'bot:gamma', 'codex']) expect(ledger.invite(alice, room.value.id, bot).ok).toBe(true);
    expect(ledger.post(alice, room.value.id, { body: 'hello all' }).ok).toBe(true);
    expect(ledger.post(alice, room.value.id, { body: '@bot:alpha hi' }).ok).toBe(true);
    await router.idle();
    let page = ledger.read(alice, room.value.id);
    if (!page.ok) throw Error(page.message);
    const answers = page.value.messages.filter(m => m.fromKind === 'agent');
    expect(answers.map(m => [m.from, m.body])).toEqual([['bot:alpha', '@bot:beta @codex']]);
    expect(calls).toHaveLength(1);
    expect(ledger.react(alice, room.value.id, answers[0]!.id, '❌').ok).toBe(true);
    await router.idle();
    expect(calls).toHaveLength(1);
    expect(ledger.post({ kind: 'agent', address: 'agent:codex' }, room.value.id, { body: '@bot:gamma hi' }).ok).toBe(true);
    await router.idle();
    expect(calls).toHaveLength(1);
    expect(ledger.post(alice, room.value.id, { body: 'please', to: ['bot:gamma'] }).ok).toBe(true);
    await router.idle();
    expect(calls).toHaveLength(2);
    page = ledger.read(alice, room.value.id);
    if (!page.ok) throw Error(page.message);
    expect(page.value.messages.filter(m => m.fromKind === 'agent').map(m => m.from)).toEqual(['bot:alpha', 'agent:codex', 'bot:gamma']);
  } finally { router.dispose(); rmSync(dir, { recursive: true, force: true }); }
});
