// A room's real ledger and router, with only the personas and brain faked.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRoomLedger } from '../../../rooms/room-ledger.js';
import { createRoomRouter } from '../../../rooms/room-mention-route.js';
import { personaRoomResponder } from '../../../rooms/room-persona-responder.js';
import { readRoomsPolicy } from '../../../rooms/room-policy.js';
import type { PersonaProfile } from '../../../persona/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-A-ROOM-GIVES-ONE-ANSWER-REST-U1',
  title: 'Three bots give one answer about a rent contract',
  async run(ctx) {
    const policy = readRoomsPolicy();
    const ledger = createRoomLedger({ dir: join(ctx.universeRoot, 'rent-room'), policy });
    const person = { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const] };
    const prompts: string[] = [];
    const profile = (id: string): PersonaProfile => ({ personaId: id, displayName: id, brand: 'auto', bot: { memory: false, connections: [], automations: [], callableBy: 'room' } });
    const router = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({
      load: async id => profile(id),
      complete: async (system, prompt) => {
        prompts.push(prompt);
        if (system.includes('Your name is alpha.')) return 'Check the deposit.';
        if (system.includes('Your name is beta.')) return 'Check the notice period.';
        if (prompt.includes('one consolidated answer') && prompt.includes('Check the deposit.') && prompt.includes('Check the notice period.')) return 'Check the deposit, notice period, and repairs.';
        return 'Check repairs.';
      },
    }) });
    try {
      const room = ledger.createRoom(person, { space: 'org:acme', title: 'Rent' });
      assert.ok(room.ok);
      for (const bot of ['bot:alpha', 'bot:beta', 'bot:gamma']) assert.equal(ledger.invite(person, room.value.id, bot).ok, true);
      assert.equal(ledger.post(person, room.value.id, { body: '@bot:alpha @bot:beta @bot:gamma Review this rent contract.' }).ok, true);
      await router.idle();
      assert.equal(prompts.length, 3, 'the one rent line reaches three bots');
      for (const prompt of prompts) assert.ok(prompt.includes('Review this rent contract.'), 'each bot receives the rent line');
      assert.ok(prompts[2]!.includes('one consolidated answer'), 'the last bot is asked to consolidate');
      const page = ledger.read(person, room.value.id);
      assert.ok(page.ok);
      assert.deepEqual(page.value.messages.filter(m => m.fromKind === 'agent').map(m => [m.from, m.body]), [
        ['bot:alpha', 'Check the deposit.'], ['bot:beta', 'Check the notice period.'], ['bot:gamma', 'Check the deposit, notice period, and repairs.'],
      ], 'the room contains the three contributions and a consolidated final answer');
      assert.equal(ledger.post(person, room.value.id, { body: '@bot:alpha Hello again.' }).ok, true);
      await router.idle();
      assert.equal(prompts.length, 4, 'a single mention still wakes only one bot');
      assert.ok(!prompts[3]!.includes('one consolidated answer'), 'a single bot is not asked to consolidate');
      ctx.recorder.event('rooms.rent-contract', { calls: 3, consolidated: true, singleBotCalls: 1 });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), String(error));
    } finally { router.dispose(); }
  },
}];
