// ROOM-BOT-DOES-NOT-LEAK — partial evidence: an empty answer must not masquerade as a reply.
import { join } from 'node:path';
import { createRoomLedger } from '../../../rooms/room-ledger.js';
import { createRoomRouter } from '../../../rooms/room-mention-route.js';
import { readRoomsPolicy } from '../../../rooms/room-policy.js';
import { personaRoomResponder } from '../../../rooms/room-persona-responder.js';
import type { PersonaProfile } from '../../../persona/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROOM-BOT-DOES-NOT-LEAK',
  title: 'An empty room answer leaves a notice',
  async run(ctx) {
    const policy = readRoomsPolicy();
    const ledger = createRoomLedger({ dir: join(ctx.universeRoot, 'rooms'), policy });
    const alice = { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const] };
    const room = ledger.createRoom(alice, { space: 'org:acme', title: 'Launch' });
    if (!room.ok) return { ok: false, diff: 'room creation failed' };
    const invited = ledger.invite(alice, room.value.id, 'codex');
    if (!invited.ok) return { ok: false, diff: 'invite failed' };
    const router = createRoomRouter({ ledger, policy, responderFor: () => async () => '  ' });
    try {
      const posted = ledger.post(alice, room.value.id, { body: '@codex answer please' });
      if (!posted.ok) return { ok: false, diff: 'post failed' };
      await router.idle();
      const page = ledger.read(alice, room.value.id);
      if (!page.ok) return { ok: false, diff: 'room read failed' };
      const notices = page.value.messages.filter(m => m.body === 'agent:codex did not answer: empty answer');
      const answers = page.value.messages.filter(m => m.fromKind === 'agent');
      if (notices.length !== 1 || answers.length !== 0) return { ok: false, diff: 'empty answer must leave exactly one failure notice and no agent answer' };
      ctx.recorder.event('empty-answer-notice', { notices: notices.length, answers: answers.length });
      router.dispose();
      const botRoom = ledger.createRoom(alice, { space: 'org:acme', title: 'Team' });
      if (!botRoom.ok) return { ok: false, diff: 'bot room creation failed' };
      for (const id of ['bot:alpha', 'bot:beta', 'bot:gamma']) {
        if (!ledger.invite(alice, botRoom.value.id, id).ok) return { ok: false, diff: 'bot invite failed' };
      }
      const calls: string[] = [];
      const persona = (id: string): PersonaProfile => ({ personaId: id, displayName: id, brand: 'auto', bot: { memory: false, connections: [], automations: [], callableBy: 'room' } });
      const botRouter = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({
        load: async id => persona(id),
        complete: async (_system, prompt) => { calls.push(prompt); return 'Hello @bot:beta'; },
      }) });
      try {
        const bob = { kind: 'human' as const, address: 'human:bob' as const, spaces: ['org:acme' as const] };
        if (!ledger.post(bob, botRoom.value.id, { body: 'Hello everyone' }).ok) return { ok: false, diff: 'unaddressed post failed' };
        if (!ledger.post(alice, botRoom.value.id, { body: '@bot:alpha hello' }).ok) return { ok: false, diff: 'addressed post failed' };
        await botRouter.idle();
        const bots = ledger.read(alice, botRoom.value.id);
        if (!bots.ok) return { ok: false, diff: 'bot room read failed' };
        const replies = bots.value.messages.filter(m => m.fromKind === 'agent');
        if (calls.length !== 1 || replies.length !== 1 || replies[0]?.from !== 'bot:alpha' || replies[0]?.body !== 'Hello @bot:beta') {
          return { ok: false, diff: 'only the person-named bot may answer and its answer must wake nobody' };
        }
        if (!ledger.post({ kind: 'agent', address: 'bot:alpha' }, botRoom.value.id, { body: '@bot:gamma are you there?' }).ok) return { ok: false, diff: 'agent post failed' };
        await botRouter.idle();
        if (calls.length !== 1) return { ok: false, diff: 'agent message woke a bot' };
        ctx.recorder.event('human-only-bot-routing', { calls: calls.length, sender: replies[0].from });
      } finally { botRouter.dispose(); }
      return { ok: true };
    } finally { router.dispose(); }
  },
}];
