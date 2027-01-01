// Three named bots through the real room ledger, router and responder, read as the page reads them; only the brain is made up.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { RoomMessageView } from '../../../../apps/pwa/src/lib/rooms-client.js';
import { openAnswer, roomWorks, sharedLines, talkLines, withoutCardWork } from '../../../../apps/pwa/src/lib/rooms-view.js';
import { createRoomLedger } from '../../../rooms/room-ledger.js';
import { createRoomRouter } from '../../../rooms/room-mention-route.js';
import { personaRoomResponder } from '../../../rooms/room-persona-responder.js';
import { readRoomsPolicy } from '../../../rooms/room-policy.js';
import type { PersonaProfile } from '../../../persona/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const BOTS = ['alpha', 'beta', 'gamma'] as const;
type Bot = (typeof BOTS)[number];
const SAYS: Readonly<Record<Bot, string>> = { alpha: 'Prefer a fast launch.', beta: 'Prefer a cautious launch.', gamma: 'Test with a small group first.' };
const PLACES = [
  { name: 'private', space: 'personal:owner' as const, person: { kind: 'human' as const, address: 'human:owner' as const, spaces: ['personal:owner' as const] } },
  { name: 'company', space: 'org:acme' as const, person: { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const] } },
];
const CASES: readonly { name: string; fail: readonly Bot[]; open: Bot; folded: readonly Bot[]; combined: boolean }[] = [
  { name: 'three good', fail: [], open: 'gamma', folded: ['alpha', 'beta'], combined: true },
  { name: 'middle fails', fail: ['beta'], open: 'gamma', folded: ['alpha'], combined: true },
  { name: 'first two fail', fail: ['alpha', 'beta'], open: 'gamma', folded: [], combined: false },
  { name: 'last fails', fail: ['gamma'], open: 'beta', folded: ['alpha'], combined: false },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-A-ROOM-GIVES-ONE-ANSWER-REST-C1',
  title: 'Three bots give one answer in the room, and no finished answer is lost',
  async run(ctx) {
    const policy = readRoomsPolicy();
    const profile = (id: string): PersonaProfile => ({ personaId: id, displayName: `Name ${id}`, brand: 'auto', systemPrompt: `Persona ${id}`, bot: { memory: false, connections: [], automations: [], callableBy: 'room' } });
    let where = '';
    try {
      for (const place of PLACES) for (const one of CASES) {
        where = `${place.name} room, ${one.name}`;
        const ledger = createRoomLedger({ dir: join(ctx.universeRoot, where.replace(/\W+/g, '-')), policy }), prompts: string[] = [];
        const router = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({
          load: async (id) => profile(id),
          complete: async (system, prompt) => {
            prompts.push(prompt);
            const bot = BOTS.find((b) => system.includes(`Persona ${b}`))!;
            if (one.fail.includes(bot)) throw new Error('the brain is away');
            return prompt.includes('one consolidated answer') ? `Together: ${BOTS.filter((b) => b === bot || prompt.includes(SAYS[b])).map((b) => `${b}: ${SAYS[b]}`).join(' ')}` : SAYS[bot];
          },
        }) });
        try {
          const room = ledger.createRoom(place.person, { space: place.space, title: 'Launch' });
          assert.ok(room.ok);
          for (const bot of BOTS) assert.ok(ledger.invite(place.person, room.value.id, `bot:${bot}`).ok);
          assert.ok(ledger.post(place.person, room.value.id, { body: '@bot:alpha @bot:beta @bot:gamma compare launch options' }).ok);
          await router.idle();
          const page = ledger.read(place.person, room.value.id);
          assert.ok(page.ok);
          const messages = page.value.messages as unknown as RoomMessageView[], good = BOTS.filter((b) => !one.fail.includes(b));
          // The record: one line for each finished answer, and nobody who answered is called failed.
          const answers = messages.filter((m) => m.kind === 'answer'), failed = messages.filter((m) => m.fromKind === 'server' && m.body.includes('did not answer'));
          assert.deepEqual(answers.map((m) => m.from), good.map((b) => `bot:${b}`), 'each finished answer stays in the record');
          for (const bot of good) if (!(one.combined && bot === 'gamma')) assert.equal(answers.find((m) => m.from === `bot:${bot}`)!.body, SAYS[bot], `${bot} is kept as it was said`);
          assert.deepEqual(failed.map((m) => m.body.split(' ')[0]), one.fail.map((b) => `bot:${b}`), 'only the ones that failed are named so');
          assert.equal(prompts.length, 3, 'every bot is asked once');
          // The card and the talk.
          const works = roomWorks(messages, router.live(room.value.id)), work = [...works.values()][0]!;
          assert.deepEqual(work.parts.map((p) => p.state), BOTS.map((b) => one.fail.includes(b) ? 'failed' : 'done'), 'the card says of each what is true');
          const open = openAnswer(work)!;
          assert.equal(open.from, `bot:${one.open}`);
          assert.deepEqual(work.parts.filter((p) => p.answer && p.answer.id !== open.id).map((p) => p.agent), one.folded.map((b) => `bot:${b}`), 'the others open with one press');
          const talk = place.name === 'private' ? talkLines(messages, works) : sharedLines(messages, works);
          assert.deepEqual(talk.filter((m) => m.kind === 'answer').map((m) => m.id), [open.id], 'one answer stands open in the talk');
          assert.equal(withoutCardWork(messages, works).some((m) => m.kind === 'answer'), false, 'what the card holds is not counted as replies once more');
          // What the last bot was asked for.
          const last = prompts[2]!;
          assert.equal(last.includes('one consolidated answer'), one.fail.length < 2, 'with nothing to combine it answers for itself');
          if (one.combined) {
            assert.equal(open.body, `Together: ${good.map((b) => `${b}: ${SAYS[b]}`).join(' ')}`, 'the combined answer has every finished one');
            assert.ok(last.includes('where they differ'));
            assert.equal(last.includes('These gave no answer this time: Name beta.'), one.fail.length === 1, 'the missing one is named to the last bot');
          } else assert.equal(open.body, SAYS[one.open], 'a single answer is shown as it is');
          // One bot alone is called as before.
          if (!one.fail.length) {
            assert.ok(ledger.post(place.person, room.value.id, { body: '@bot:alpha answer separately' }).ok);
            await router.idle();
            assert.deepEqual(prompts.slice(3).map((p) => p.includes('one consolidated answer')), [false], 'a single bot is asked once and not to combine');
          }
          ctx.recorder.event('rooms.three-bots', { room: place.name, case: one.name, answers: answers.length, open: open.from });
        } finally { router.dispose(); }
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`${where}: ${error instanceof Error ? error.message : String(error)}`, String(error));
    }
  },
}];
