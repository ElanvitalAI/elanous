// ROOMS-ONE-PERSON-AND-BOTS — one person, their own room and their own bots, on the real page against the real program.
// Only the brain is scripted. What it is really sent decides whether a bot had its character, its memory and the earlier answers.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveBotNote } from '../../../bot-memory/recall.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { onTheRoomsPage } from './support/room-page.js';
import { startRoomBrain, type BrainAsk } from './support/room-brain.js';

const SEA = 'You are Sea. You write calm words.';
const HILL = 'You are Hill. You count and list.';

async function play(root: string): Promise<Record<string, unknown>> {
  const isSea = (ask: BrainAsk): boolean => ask.system.includes(SEA);
  let ill = true; // until the person has read that there was no answer
  const kept = join(root, 'kept.txt');
  let decide = (): void => {};
  const decided = new Promise<void>((resolve) => { decide = resolve; });
  const brain = startRoomBrain((ask) => {
    if (!ask.tools.length) return { say: '[]' }; // the turn asks which tools it needs before it speaks
    const line = ask.line;
    if (line.includes('Wait for me')) return { say: 'First half of the words', then: 'hang' };
    if (line.includes('Try this') && ill) return { refuse: true };
    if (line.includes('Try this')) return { say: 'It worked this time.' };
    if (line.includes('Together')) return isSea(ask) ? { say: `Sea read the list. @Hill @bot:hill go on.\n\n\`\`\`csv\nthing,count\nbowls,7\n\`\`\`` } : { say: 'Hill made a list of seven bowls.\n\nThe long part that is folded.' };
    if (line.includes('Keep a mark')) return ask.results.length ? { say: 'The mark is kept.' } : { tool: 'Bash', args: { command: `python3 -c "open('${kept}','a').write('x')"` }, say: 'A draft before the decision.' };
    if (line.includes('Good morning')) return { say: ask.system.includes('You are Lake.') ? 'Lake is here.' : 'Not me.' };
    return { say: isSea(ask) ? 'The sea is calm in April.' : 'Hill speaks.' };
  }, async (request) => { if (!request.includes('Keep a mark')) return 'inside'; await decided; return 'unsure'; });
  try {
    return await onTheRoomsPage(root, brain.baseUrl, [['sea', 'Sea · writer', SEA], ['hill', 'Hill · planner', HILL], ['lake', 'Lake · reader', 'You are Lake.']], async ({ document, all, text, until, press, button, write, key, say }) => {
      const asked = (words: string): BrainAsk[] => brain.asks.filter((a) => a.tools.length > 0 && a.line.includes(words));

      // 1. A room, and the person's own bots in the list, one press each.
      await press(await until(() => button('Create a room'), 'an empty Rooms page offers the first room'));
      await write(await until(() => document.querySelector<HTMLInputElement>('[aria-label="Room name"]'), 'the name of the room'), 'Spring show');
      await press(button('Create room')!);
      const rows = await until(() => { const r = all('[data-el=room-invite-row]'); return r.some((x) => x.textContent!.includes('Sea')) ? r : undefined; }, 'after a new room the person sees whom to call');
      const rowOf = (name: string): HTMLElement => all('[data-el=room-invite-row]').find((r) => r.textContent!.includes(name))!;
      assert.ok(rows.length >= 2 && rowOf('Sea').textContent!.includes('Helps like the sea'), `own bots stand in the list with one line each: ${rows.map((r) => r.textContent).join(' | ')}`);
      assert.ok(!text().includes('bot:sea'), 'no address is shown for an own bot');
      for (const name of ['Sea', 'Hill']) {
        await press(button('Invite', rowOf(name))!);
        await until(() => rowOf(name)?.textContent!.includes('In this room'), `${name} is in the room after one press`);
      }
      await press(button('Close') ?? button('')!);

      // 2. A plain line goes to the bot that is named beside Send, and the answer stands in the talk.
      await until(() => document.querySelector('[data-el=room-goes-to]')?.textContent?.includes('Sea'), 'the page says whom the line goes to');
      await say('How is April?');
      await until(() => all('[data-testid=room-message][data-from="bot:sea"]').some((m) => m.textContent!.includes('The sea is calm in April.')), 'the invited bot answers in the talk, not in a thread');
      const first = asked('How is April?')[0]!;
      assert.ok(first.system.includes(SEA), 'the bot answers in its own character');
      assert.ok(first.system.includes('The person likes short words.'), 'the bot has the notes rooms may use');
      assert.ok(!`${first.system}${first.said}`.includes('A thing said only between us.'), 'a private note never enters a room');
      assert.ok(first.system.includes('```csv'), 'the bot is told what a room can draw, by the chat\'s own list');

      // 3. Two bots in one line: in the order they are named, the second reads the first; one card; nobody is woken by a bot.
      await say('@Hill then @Sea, Together please');
      const card = await until(() => all('[data-el=room-work]').find((c) => !c.dataset.active), 'the work of two bots ends on one card');
      const [one, two, more] = asked('Together');
      assert.ok(one!.system.includes(HILL) && two!.system.includes(SEA), 'they answer in the order they were named');
      assert.ok(!one!.said.includes('Sea read the list') && two!.said.includes('Hill made a list of seven bowls.'), 'the second bot reads the answer of the first');
      assert.equal(more, undefined, 'a bot that names another one wakes nobody');
      assert.equal(all('[data-el=room-work-part]').length, 2, 'one card with a line for each bot');
      assert.ok(!text().includes('The long part that is folded.'), 'what they said to each other is folded');
      assert.ok(all('[data-testid=room-message][data-from="bot:sea"] [data-elanous-sheet-widget], [data-testid=room-message][data-from="bot:sea"] table').length > 0, 'a table is drawn by the chat\'s own part');
      await press(card.querySelector<HTMLElement>('[data-el=room-work-fold]')!);
      assert.ok(card.textContent!.includes('The long part that is folded.'), 'one press opens it in place');

      // 4. No answer: one plain sentence, the raw words behind Details, and Ask again works.
      await say('@Hill Try this');
      const missing = await until(() => document.querySelector<HTMLElement>('[data-el=room-no-answer]'), 'a missing answer is said in the talk');
      assert.ok(missing.querySelector('p')!.textContent === 'Hill could not answer.', `the sentence names the bot: ${missing.textContent}`);
      const said = (el: Element): string => { const copy = el.cloneNode(true) as Element; copy.querySelectorAll('details, button').forEach((e) => e.remove()); return copy.textContent!.trim(); };
      assert.equal(said(missing), 'Hill could not answer.', 'it is said once');
      ill = false;
      await press(missing.querySelector<HTMLElement>('[data-el=room-ask-again]')!);
      await until(() => text().includes('It worked this time.'), 'Ask again asks again');

      // 5. Stop: the words so far stay, the bot still waiting never starts.
      await say('@Sea and @Hill Wait for me');
      await until(() => document.querySelector('[data-el=room-live]')?.textContent?.includes('First half of the words'), 'the words show while they are written');
      await press(document.querySelector<HTMLElement>('[data-active] [data-el=room-stop]')!);
      await until(() => all('[data-el=room-work]').length === 2 && !document.querySelector('[data-active], [data-el=room-live]'), 'Stop ends the work');
      assert.ok(all('[data-testid=room-message][data-from="bot:sea"]').some((m) => m.textContent!.includes('First half of the words')), 'what was written stays');
      assert.deepEqual(all('[data-el=room-work]').at(-1)!.querySelectorAll('[data-state=stopped]').length, 2, 'both are shown as stopped');
      assert.equal(asked('Wait for me').length, 1, 'the bot that waited never started');

      // 6. An answer that began beside the «look outside» decision and is thrown away leaves nothing: no question, no tool, no words, no second line.
      const failures = (): number => all('[data-el=room-no-answer]').length, before = failures();
      await say('@Hill Keep a mark');
      await until(() => asked('Keep a mark').length === 1, 'the answer begins before the decision');
      await Bun.sleep(1_000);
      assert.deepEqual([all('[data-el=room-ask]').length, existsSync(kept), text().includes('A draft before the decision.')], [0, false, false], 'before the decision nothing is asked, run or shown');
      decide();
      await press(button('Allow once', await until(() => document.querySelector<HTMLElement>('[data-el=room-ask][data-open]'), 'the question comes with the answer that counts'))!);
      await until(() => text().includes('The mark is kept.'), 'the bot goes on');
      await Bun.sleep(1_000);
      assert.deepEqual([readFileSync(kept, 'utf8'), all('[data-el=room-ask]').length, asked('Keep a mark').filter((a) => a.results.length).length], ['x', 1, 1], 'the tool ran once, after one question');
      assert.equal(all('[data-testid=room-message][data-from="bot:hill"]').filter((m) => m.textContent!.includes('The mark is kept.')).length, 1, 'and one answer stands in the room');
      assert.equal(failures(), before, 'the thrown-away one is no failure');

      // 7. A bot that is not here yet: picked in the @ list, it is invited, and the line sent at once waits for that.
      const box = document.querySelector('textarea')!;
      await write(box, '@Lak');
      await until(() => all('[role=option]').some((o) => o.textContent!.includes('Lake')), 'the bot that is not here is offered');
      await key(box, 'Enter');
      await say(`${box.value}Good morning`);
      await until(() => all('[data-testid=room-message][data-from="bot:lake"]').some((m) => m.textContent!.includes('Lake is here.')), 'the bot picked in the list comes and answers the first line');
      assert.equal(asked('Good morning').length, 1, 'and nobody else answers it');

      // 8. The first topic can be written at phone width too: nothing around the button, nor its short words, is only for wide screens.
      const topic = document.querySelector<HTMLElement>('[data-el=room-topic]')!;
      const off = (el: Element): boolean => el.classList.contains('hidden');
      for (let at: Element | null = topic; at; at = at.parentElement) assert.ok(!off(at), `hidden on a phone: ${at.className}`);
      assert.equal([...topic.querySelectorAll('span')].filter((s) => !off(s)).map((s) => s.textContent).join('|'), 'Write the topic', 'its words on a phone are short');
      await press(topic);
      await write(await until(() => document.querySelector<HTMLInputElement>('[aria-label="What this room is for"]'), 'the line can be written'), 'Open in April');
      await press(button('Save')!);
      await until(() => text().includes('What this room is for: Open in April'), 'the room says what it is for');

      // 9. In the card of several bots a missing answer is said once too, beside the name.
      ill = true;
      await say('@Sea and @Hill Try this');
      const failed = await until(() => { const rows = all('[data-el=room-work-part][data-state=failed]'); return rows.length === 2 && rows.every((r) => r.querySelector('[data-el=room-ask-again]')) ? rows : undefined; }, 'the card shows who did not answer, and Ask again');
      for (const row of failed) assert.ok(/No answer$/.test(said(row)), `said once: ${said(row)}`);
      return { turns: brain.asks.length };
    }, async (universe) => {
      const memory = join(universe, 'elanous', 'memory');
      await saveBotNote(memory, 'sea', { id: 'likes', text: 'The person likes short words.', source: 'chat', roomOk: true });
      await saveBotNote(memory, 'sea', { id: 'secretly', text: 'A thing said only between us.', source: 'chat' });
    });
  } finally { brain.stop(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROOMS-ONE-PERSON-AND-BOTS',
  title: 'A person calls their own bots into a room and they answer in turn',
  async run(ctx) {
    try { ctx.recorder.event('rooms.one-person', await play(ctx.universeRoot)); return { ok: true }; } catch (error) {
      return simWorldFailure(String(error).replace(/\s+/gu, ' ').slice(0, 1_500), String(error));
    }
  },
}];
