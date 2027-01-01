import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRoomLedger } from '../../../rooms/room-ledger.js';
import { createRoomRouter } from '../../../rooms/room-mention-route.js';
import { createRoomsApi } from '../../../rooms/rooms-api.js';
import { readRoomsPolicy } from '../../../rooms/room-policy.js';
import { roomWorks, openAnswer } from '../../../../apps/pwa/src/lib/rooms-view.js';
import type { RoomMessageView } from '../../../../apps/pwa/src/lib/rooms-client.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** C2: the bots' own answers stay folded; one press is the combined answer standing open. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-A-ROOM-GIVES-ONE-ANSWER-REST-C2',
  title: "The bots' own answers stay folded and open with one press",
  async run(ctx) {
    try {
      const policy = readRoomsPolicy();
      const person = { kind: 'human' as const, address: 'human:owner' as const, spaces: ['personal:owner' as const] };
      const ledger = createRoomLedger({ dir: join(ctx.universeRoot, 'folded'), policy });
      const router = createRoomRouter({
        ledger, policy,
        personaResponder: async input => ({ 'bot:lawyer': 'Deposit may be at risk.', 'bot:finance': 'Budget for the deposit.', 'bot:marketing': 'Promote the property quickly.' } as Record<string, string>)[input.agent]!,
        synthesize: async () => 'bot:lawyer warns about the deposit; bot:finance budgets for it; bot:marketing wants speed. They differ on risk and timing. Open: the actual contract has not been examined.',
      });
      const api = createRoomsApi({ ledger, router, policy, authenticate: () => ({ principal: person, operator: true }) });
      const request = async (path: string, body?: unknown) => {
        const response = await api.handle(new Request(`http://room.test/v1/rooms${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }));
        assert.ok(response?.ok, `expected HTTP success for ${path}, observed ${response?.status}`);
        return response.json() as Promise<any>;
      };
      try {
        const created = await request('', { space: 'personal:owner', title: 'Rent' });
        const id = created.room?.id ?? created.id;
        assert.ok(id, `expected room id, observed ${JSON.stringify(created)}`);
        for (const bot of ['lawyer', 'finance', 'marketing']) await request(`/${id}/agents`, { agent: `bot:${bot}` });
        await request(`/${id}/messages`, { body: '@bot:lawyer @bot:finance @bot:marketing review the rent contract' });
        await router.idle();
        const page = await request(`/${id}/messages`);
        const messages = page.messages as RoomMessageView[];
        const work = [...roomWorks(messages, []).values()][0];
        assert.ok(work, 'expected one card for the line that called three bots');
        const open = openAnswer(work);
        assert.ok(open, 'expected one answer standing open');
        assert.equal(open!.fromKind, 'server', `expected the combined answer open, observed ${open!.from}`);
        assert.equal((open!.joins ?? []).length, 3, `expected the open answer to join the three bots, observed ${open!.joins?.length}`);
        const folded = work.parts.filter(p => p.answer && p.answer.id !== open!.id);
        assert.equal(folded.length, 3, `expected the three bots' own answers folded, observed ${folded.length}`);
        for (const part of folded) assert.equal(part.answer!.from.startsWith('bot:'), true, `expected a bot's own answer folded, observed ${part.answer!.from}`);
        ctx.recorder.event('folded-answers-open-with-one-press', { open: open!.id, folded: folded.map(p => p.agent) });
        return { ok: true } as const;
      } finally { router.dispose(); }
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    }
  },
}];
