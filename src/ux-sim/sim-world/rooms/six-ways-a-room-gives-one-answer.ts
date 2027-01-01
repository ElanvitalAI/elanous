import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRoomLedger } from '../../../rooms/room-ledger.js';
import { createRoomRouter } from '../../../rooms/room-mention-route.js';
import { createRoomsApi } from '../../../rooms/rooms-api.js';
import { readRoomsPolicy } from '../../../rooms/room-policy.js';
import { roomWorks, openAnswer } from '../../../../apps/pwa/src/lib/rooms-view.js';
import type { RoomMessageView } from '../../../../apps/pwa/src/lib/rooms-client.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-A-ROOM-GIVES-ONE-ANSWER', title: 'Three rent perspectives, one answer',
  async run(ctx) {
    let where = '';
    try {
      for (const mode of ['success', 'failure', 'stop', 'single', 'last-fails'] as const) {
        where = mode;
        const policy = readRoomsPolicy();
        const person = { kind: 'human' as const, address: 'human:owner' as const, spaces: ['personal:owner' as const] };
        const ledger = createRoomLedger({ dir: join(ctx.universeRoot, mode), policy });
        let calls = 0, synthCalls = 0;
        let entered!: () => void;
        const started = new Promise<void>(resolve => { entered = resolve; });
        const router = createRoomRouter({ ledger, policy, personaResponder: async input => { calls++; if (mode === 'last-fails' && input.agent === 'bot:marketing') throw Error('offline'); return ({ 'bot:lawyer': 'Deposit may be at risk.', 'bot:finance': 'Budget for the deposit.', 'bot:marketing': 'Promote the property quickly.' } as Record<string, string>)[input.agent]!; },
          synthesize: async (_prompt, signal, byOwner) => {
            synthCalls++;
            if (!byOwner) throw Error('expected the room to say that the owner asked');
            if (mode === 'failure') throw Error('unavailable');
            if (mode === 'stop') { entered(); await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })); return 'late'; }
            return mode === 'last-fails' ? 'bot:lawyer warns about the deposit; bot:finance budgets for it. They differ on risk. Open: marketing did not answer and the contract has not been examined.' : 'bot:lawyer warns about the deposit; bot:finance budgets for it; bot:marketing wants speed. They differ on risk and timing. Open: the actual contract has not been examined.';
          } });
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
          await request(`/${id}/messages`, { body: mode === 'single' ? '@bot:lawyer review rent' : '@bot:lawyer @bot:finance @bot:marketing review the rent contract' });
          if (mode === 'stop') { await started; await request(`/${id}/stop`, {}); }
          await router.idle();
          const page = await request(`/${id}/messages`);
          const messages = page.messages as RoomMessageView[];
          const combined = messages.filter(m => m.joins?.length);
          assert.equal(calls, mode === 'single' ? 1 : 3, `expected one call per named bot, observed ${calls}`);
          assert.equal(synthCalls, mode === 'single' ? 0 : 1, `expected synthesis once except single bot, observed ${synthCalls}`);
          assert.equal(combined.length, mode === 'success' || mode === 'last-fails' ? 1 : 0, `expected only successful synthesis posted, observed ${combined.length}`);
          if (mode === 'success' || mode === 'last-fails') {
            const work = [...roomWorks(messages, []).values()][0]!;
            assert.equal(openAnswer(work)?.id, combined[0]!.id, `expected combined answer open, observed ${openAnswer(work)?.id}`);
            assert.equal(combined[0]!.joins!.length, mode === 'success' ? 3 : 2, `expected joined ids for each successful bot, observed ${combined[0]!.joins!.length}`);
            assert.equal(work.parts.filter(p => p.answer && p.answer.id !== openAnswer(work)?.id).length, mode === 'success' ? 3 : 2, 'expected all successful bot answers folded');
            for (const text of ['lawyer', 'finance', 'marketing', 'differ', 'Open']) assert.ok(combined[0]!.body.includes(text), `expected ${text}, observed ${combined[0]!.body}`);
          } else if (mode !== 'single') {
            const work = [...roomWorks(messages, []).values()][0]!;
            assert.equal(openAnswer(work)?.from, 'bot:marketing', `expected last bot after ${mode}, observed ${openAnswer(work)?.from}`);
          }
          ctx.recorder.event('rooms.one-answer', { mode, calls, synthCalls, combined: combined.length });
        } finally { router.dispose(); }
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(`${where}: expected room behavior, observed ${error instanceof Error ? error.message : String(error)}`, String(error)); }
  },
}];
