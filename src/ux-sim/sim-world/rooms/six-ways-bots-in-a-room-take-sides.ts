// A room debate alternates, can be stopped, and refuses more than three bots.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { roomWorks } from '../../../../apps/pwa/src/lib/rooms-view.js';
import { personaRoomResponder } from '../../../rooms/room-persona-responder.js';
import { createRoomLedger } from '../../../rooms/room-ledger.js';
import { createRoomRouter } from '../../../rooms/room-mention-route.js';
import { createRoomsApi } from '../../../rooms/rooms-api.js';
import type { PersonaProfile } from '../../../persona/types.js';
import { readRoomsPolicy } from '../../../rooms/room-policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-BOTS-IN-A-ROOM-TAKE-SIDES',
  title: 'Room debates alternate, stop and respect the bot limit',
  async run(ctx) {
    const policy = readRoomsPolicy();
    const ledger = createRoomLedger({ dir: join(ctx.universeRoot, 'debate-room'), policy });
    const person = { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const] };
    let calls = 0;
    const router = createRoomRouter({ ledger, policy, personaResponder: async () => { calls++; return 'answer'; } });
    try {
      const room = ledger.createRoom(person, { space: 'org:acme', title: 'Price' });
      assert.ok(room.ok);
      for (const bot of ['bot:alpha', 'bot:beta', 'bot:gamma', 'bot:delta']) assert.equal(ledger.invite(person, room.value.id, bot).ok, true);
      assert.equal(ledger.post(person, room.value.id, { body: '@bot:alpha @bot:beta @bot:gamma @bot:delta 찬반으로 토론해 줘' }).ok, true);
      await router.idle();
      assert.equal(calls, 0, 'expected no bot to start');
      const page = ledger.read(person, room.value.id);
      assert.ok(page.ok);
      assert.equal(page.value.messages.some(m => m.body === 'A debate can include at most three bots.'), true, 'expected the three-bot limit to be explained');
      ctx.recorder.event('rooms.debate-limit', { calls });
      // Exercise the shipped ledger -> router -> persona path, not a substitute debate engine.
      for (const stop of [false, true]) {
        let invoked = 0;
        let entered!: () => void;
        const started = new Promise<void>(resolve => { entered = resolve; });
        const prompts: string[] = [];
        const workLedger = createRoomLedger({ dir: join(ctx.universeRoot, stop ? 'stop' : 'complete'), policy });
        const workRouter = createRoomRouter({ ledger: workLedger, policy, personaResponder: personaRoomResponder({
          load: async id => ({ personaId: id, displayName: id, brand: 'auto', systemPrompt: `Character ${id}`, bot: { memory: false, connections: [], automations: [], callableBy: 'room' } }),
          complete: async (_system, prompt, signal, onText) => {
            prompts.push(prompt); invoked++;
            if (stop && invoked === 2) {
              onText?.('A partial reply'); entered();
              return await new Promise<string>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }));
            }
            return invoked === 5 ? 'Decision: hold price. Change it if costs rise.' : `Argument ${invoked}`;
          },
        }) });
        try {
          const r = workLedger.createRoom(person, { space: 'org:acme', title: 'Price' }); assert.ok(r.ok);
          for (const bot of ['bot:alpha', 'bot:beta']) assert.ok(workLedger.invite(person, r.value.id, bot).ok);
          assert.ok(workLedger.post(person, r.value.id, { body: '@bot:alpha @bot:beta 가격 인상 찬반으로 토론해 줘' }).ok);
          if (stop) { await started; assert.equal(workRouter.stop(r.value.id), 4, 'expected current and remaining turns stopped; observed stop count'); }
          await workRouter.idle();
          const page = workLedger.read(person, r.value.id); assert.ok(page.ok);
          const answers = page.value.messages.filter(m => m.kind === 'answer');
          const live = workRouter.live(r.value.id);
          const works = roomWorks(page.value.messages as any, live);
          const work = [...works.values()][0]!;
          if (stop) {
            assert.equal(answers.length, 0, `expected no decision after stop, observed ${answers.length}`);
            assert.equal(live[0]?.text, 'Argument 1', `expected first turn retained, observed ${live[0]?.text}`);
            assert.equal(live[1]?.text, 'A partial reply', `expected partial turn retained, observed ${live[1]?.text}`);
            assert.equal(invoked, 2, `expected two calls before stop, observed ${invoked}`);
          } else {
            assert.equal(invoked, 5, `expected five bounded turns, observed ${invoked}`);
            assert.ok(prompts[1]?.includes('Argument 1'), `expected second bot to see first; observed ${prompts[1]}`);
            assert.ok(prompts[2]?.includes('Argument 2'), `expected first bot to hear second; observed ${prompts[2]}`);
            assert.equal(answers.length, 1, `expected one room decision, observed ${answers.length}`);
            assert.ok(answers[0]?.body.includes('Change it if'), `expected what changes decision, observed ${answers[0]?.body}`);
            assert.equal(work.parts.length, 5, `expected five turns in work card, observed ${work.parts.length}`);
          }
        } finally { workRouter.dispose(); }
      }
      router.dispose();
      const prompts: string[] = [];
      const profile = (id: string): PersonaProfile => ({ personaId: id, displayName: id, brand: 'auto', bot: { memory: false, connections: [], automations: [], callableBy: 'room' } });
      const debate = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({
        load: async id => profile(id),
        complete: async (_system, prompt) => { prompts.push(prompt); return ['The rent is affordable.', 'Repairs could be costly.', 'The repairs are manageable.', 'Rent it unless repairs cost too much.'][prompts.length - 1]!; },
      }) });
      try {
        const discussion = ledger.createRoom(person, { space: 'org:acme', title: 'Rent' });
        assert.ok(discussion.ok);
        for (const bot of ['bot:alpha', 'bot:beta']) assert.equal(ledger.invite(person, discussion.value.id, bot).ok, true);
        assert.equal(ledger.post(person, discussion.value.id, { body: '@bot:alpha @bot:beta 토론해 줘' }).ok, true);
        await debate.idle();
        assert.equal(prompts.length, 4);
        assert.ok(prompts[1]?.includes('The rent is affordable.'), 'the second bot sees the first answer');
        assert.ok(prompts[2]?.includes('Repairs could be costly.'), 'the first bot sees the second answer');
        assert.ok(prompts[3]?.includes('State one decision and what would change it.'), 'the second bot is asked for a decision and its change condition');
        const result = ledger.read(person, discussion.value.id);
        assert.ok(result.ok);
        assert.deepEqual(result.value.messages.filter(m => m.fromKind === 'agent').map(m => [m.from, m.body]), [
          ['bot:alpha', 'The rent is affordable.'], ['bot:beta', 'Repairs could be costly.'],
          ['bot:alpha', 'The repairs are manageable.'], ['bot:beta', 'Rent it unless repairs cost too much.'],
        ]);
        ctx.recorder.event('rooms.debate-decision-prompt', { calls: prompts.length });
      } finally { debate.dispose(); }
      let announceSecond!: () => void;
      const secondStarted = new Promise<void>(resolve => { announceSecond = resolve; });
      const stopCalls: string[] = [];
      const stoppedDebate = createRoomRouter({ ledger, policy, personaResponder: async ({ agent }) => {
        stopCalls.push(agent);
        if (stopCalls.length === 1) return 'First turn stays.';
        announceSecond();
        return new Promise<string>(() => {});
      } });
      try {
        const stoppedRoom = ledger.createRoom(person, { space: 'org:acme', title: 'Stop debate' });
        assert.ok(stoppedRoom.ok);
        for (const bot of ['bot:alpha', 'bot:beta']) assert.ok(ledger.invite(person, stoppedRoom.value.id, bot).ok);
        const posted = ledger.post(person, stoppedRoom.value.id, { body: '@bot:alpha @bot:beta 토론해 줘' });
        assert.ok(posted.ok);
        await secondStarted;
        const api = createRoomsApi({ ledger, router: stoppedDebate, policy, authenticate: () => ({ principal: person, operator: false }) });
        const response = await api.handle(new Request(`http://localhost/v1/rooms/${stoppedRoom.value.id}/stop`, {
          method: 'POST', body: JSON.stringify({ message: posted.value.message.id }),
        }));
        assert.ok(response);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { stopped: 3 });
        await stoppedDebate.idle();
        assert.deepEqual(stopCalls, ['bot:alpha', 'bot:beta']);
        const preserved = ledger.read(person, stoppedRoom.value.id);
        assert.ok(preserved.ok);
        assert.deepEqual(preserved.value.messages.filter(m => m.fromKind === 'agent').map(m => m.body), ['First turn stays.']);
        const card = roomWorks(preserved.value.messages, stoppedDebate.live(stoppedRoom.value.id)).get(posted.value.message.id);
        assert.ok(card);
        assert.deepEqual(card.parts.flatMap(part => part.answer ? [part.answer.body] : []), ['First turn stays.']);
        assert.equal(card.active, false);
        ctx.recorder.event('rooms.debate-stopped', { calls: stopCalls.length });
      } finally { stoppedDebate.dispose(); }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), String(error));
    } finally { router.dispose(); }
  },
}];
