// ROOMS-BOT-TOOLS — a bot in the person's own room uses the tools of the chat. The person's own sentence changes the shared drawing and one press
// takes it back; everything else is asked first, on a card only the owner answers. Real page, real program, real files; only the brain is scripted.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { onTheRoomsPage } from './support/room-page.js';
import { startRoomBrain, type BrainAsk, type BrainWords } from './support/room-brain.js';

const SECRET = 'marker-of-the-command-7319';
interface Layer { id: string; style?: { font?: string } }
interface Board { id: string; title: string; frames: { id: string; layers: Layer[] }[] }
const bigger = (size: number): BrainWords => ({ say: JSON.stringify({ say: 'The title is bigger.', ops: [{ op: 'set-layer', frame: 'cover', layer: 'title', style: { font: `Pretendard Bold ${size}` } }] }) });

/** Every file below a folder that holds these words. */
function filesWith(folder: string, words: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((name) => {
    const at = join(folder, name);
    try { return statSync(at).isFile() && readFileSync(at, 'utf8').includes(words); } catch { return false; } // a file that went away meanwhile
  });
}

async function play(root: string): Promise<Record<string, unknown>> {
  const drawings = join(root, 'drawings'), made = join(root, 'made-by-the-bot');
  let secondHand: (() => Promise<void>) | undefined, otherCover = '';
  const wishes: string[] = [];
  const bot = (ask: BrainAsk): BrainWords => {
    const last = ask.results.at(-1) ?? '';
    if (ask.line.includes('Make the title of this cover bigger')) return last ? { say: 'The title is bigger now. @Juno make the cover red' } : { tool: 'design_change', args: {}, say: 'I will look at it.' };
    if (ask.line.includes('Which one is calmer')) return last ? { say: last.includes('not-approved') ? 'I left it as it was.' : 'It is changed.' } : { tool: 'design_change', args: { drawing: otherCover } };
    if (ask.line.includes('Make a note file')) return last ? { say: last.includes('approval-denied') ? 'You said no, so there is no file.' : 'The file is there.' } : { tool: 'Bash', args: { command: `echo ${SECRET} > ${made}` } };
    if (ask.line.includes('Winter cover: bigger title')) return last ? { say: 'Both are kept.' } : { tool: 'design_change', args: {} };
    return { say: 'Yes.' };
  };
  const brain = startRoomBrain(async (ask) => {
    if (!ask.system.includes('You are the designer of a drawing board')) return bot(ask);
    wishes.push(ask.said.split('The person says: ').at(-1)!);
    await secondHand?.(); // somebody works on it while the brain thinks
    return bigger(64);
  });
  mkdirSync(drawings, { recursive: true });
  assert.equal(Bun.spawnSync(['git', 'init', '-q', drawings]).exitCode, 0, 'the folder of the drawings');
  try {
    return await onTheRoomsPage(root, brain.baseUrl, [['sea', 'Sea', 'You are Sea.'], ['juno', 'Juno', 'You are Juno.']], async ({ document, all, text, until, press, button, write, say, call }) => {
      const cover = async (title: string): Promise<string> => {
        const { board } = await call<{ board: { id: string } }>('/v1/design/boards', { title });
        await call(`/v1/design/boards/${board.id}`, { action: 'canvas-ops', ops: [{ op: 'add-frame', id: 'cover', title: 'Cover', width: 400, height: 600, fill: '#FFFFFF', layers: [{ id: 'title', name: 'Title', kind: 'text', text: 'Spring', at: { x: 24, y: 40, w: 340, h: 90 }, style: { font: 'Pretendard Bold 32', color: '#111111' } }] }] });
        return board.id;
      };
      const board = async (id: string): Promise<Board> => (await call<{ board: Board }>(`/v1/design/boards/${id}`)).board;
      const font = async (id: string): Promise<string | undefined> => (await board(id)).frames[0]!.layers.find((l) => l.id === 'title')!.style?.font;
      const share = async (id: string, title: string): Promise<void> => { await call(`/v1/rooms/${room}/messages`, { body: 'For the talk', shared: [{ kind: 'design', title, href: `/design/studio?board=${id}` }] }); };
      const cards = (): HTMLElement[] => all('[data-el="drawing-changed"]');
      const openAsk = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-el=room-ask][data-open]');

      await press(await until(() => button('Create a room'), 'the first room'));
      await write(await until(() => document.querySelector<HTMLInputElement>('[aria-label="Room name"]'), 'the name of the room'), 'Spring show');
      await press(button('Create room')!);
      for (const name of ['Sea', 'Juno']) await press(await until(() => { const r = all('[data-el=room-invite-row]').find((x) => x.textContent!.includes(name)); return r && button('Invite', r); }, `${name} to invite`));
      await until(() => document.querySelector('[data-el=room-goes-to]'), 'the bots are in the room');
      await press(button('Close')!);
      const room = (await call<{ rooms: { id: string }[] }>('/v1/rooms')).rooms[0]!.id;
      const spring = await cover('Spring cover');
      otherCover = await cover('Autumn cover');
      const winter = await cover('Winter cover');

      // 1. One shared drawing and the person's own sentence: changed at once, shown, and taken back by one press.
      await share(spring, 'Spring cover');
      await say('@Sea Make the title of this cover bigger');
      const first = await until(() => cards()[0], 'the changed drawing stands under the answer');
      assert.equal(all('[data-el=room-ask]').length, 0, 'the sentence was the yes: no question');
      assert.equal(await font(spring), 'Pretendard Bold 64', 'the drawing itself is changed');
      assert.equal(wishes[0]!.replace('@Sea', '').trim(), 'Make the title of this cover bigger', 'the drawing brain got the person\'s own words and nothing else');
      await until(() => first.querySelector('[data-el="drawing-changed.picture"]'), 'with its picture as it is now');
      await press(await until(() => button('Undo', first), 'a way back'));
      await until(() => first.textContent!.includes('as it was before'), 'the card says it is taken back');
      assert.equal(await font(spring), 'Pretendard Bold 32', 'and it is');

      // 2. The bot's own words named another bot and told it to change the drawing: nothing starts.
      await Bun.sleep(1_500);
      assert.equal(all('[data-testid=room-message][data-from="bot:juno"]').length, 0, 'a bot does not start another bot');
      assert.equal(wishes.length, 1, 'and nothing was drawn');

      // 3. A drawing nobody named or shared: asked first. No = nothing happens.
      await say('@Sea Which one is calmer?');
      const ask = await until(openAsk, 'a question before it');
      assert.ok(ask.textContent!.includes('Autumn cover'), `it says which drawing: ${ask.textContent}`);
      assert.ok(!all('[data-el=room-ask] button').some((b) => /always/i.test(b.textContent!)), 'there is no «always» in a room');
      await press(button('Reject', ask)!);
      await until(() => text().includes('I left it as it was.'), 'the bot says so');
      assert.equal(await font(otherCover), 'Pretendard Bold 32', 'the drawing is untouched');

      // 4. A command: not before the press, once after it. What it was is shown while it waits and kept in no room.
      await say('@Sea Make a note file');
      const run = await until(openAsk, 'the command is asked first');
      assert.ok(run.textContent!.includes(SECRET), 'the owner sees what would be done');
      await Bun.sleep(600);
      assert.ok(!existsSync(made), 'nothing ran before the press');
      assert.deepEqual(filesWith(join(root, 'universe', 'rooms'), SECRET), [], 'the room does not keep what would be done');
      const { messages } = await call<{ messages: { id: string; card?: { decisionRef?: string } }[] }>(`/v1/rooms/${room}/messages`);
      const over = messages.find((m) => m.card)!;
      await assert.rejects(call(`/v1/rooms/${room}/cards/${over.id}`, { choice: 'yes' }), 'an answered question takes no second press');
      await press(button('Allow once', run)!);
      await until(() => text().includes('The file is there.'), 'the bot goes on after the press');
      assert.ok(readFileSync(made, 'utf8').includes(SECRET), 'and it was done');
      assert.equal(openAsk(), null, 'no question is left open');
      assert.deepEqual(filesWith(join(root, 'universe'), SECRET), [], 'and what was done stands in no room, no note and no log');

      // 5. Somebody moves the same thing while the brain thinks: both versions stay.
      secondHand = async () => { secondHand = undefined; await call(`/v1/design/boards/${winter}`, { action: 'canvas-ops', ops: [{ op: 'set-layer', frame: 'cover', layer: 'title', at: { y: 200 } }] }); };
      await say('@Sea Winter cover: bigger title');
      await until(() => cards().find((c) => c.textContent!.includes('both versions are kept')), 'the card says that both are kept');
      const { boards } = await call<{ boards: { id: string; title: string }[] }>('/v1/design/boards');
      const copy = boards.find((b) => b.title === 'Winter cover (2)');
      assert.ok(copy, 'the bot\'s version is a document of its own');
      assert.deepEqual([await font(winter), await font(copy.id)], ['Pretendard Bold 32', 'Pretendard Bold 64'], 'the person\'s hand stays in the document');

      // 6. The room is the only record: the turns are in no chat list and in no file.
      assert.ok(!JSON.stringify(await call('/v1/sessions/store')).includes('room-turn-'), 'a turn of a room is not a chat');
      const toolTurns = brain.asks.filter((a) => a.tools.includes('design_change'));
      assert.ok(toolTurns.length > 0 && toolTurns.every((a) => !a.tools.includes('AskUserQuestion') && !a.tools.includes('propose_schedule') && !a.tools.some((t) => t.startsWith('mcp__'))), 'no tool that has no place in a room');
      return { turns: brain.asks.length };
    }, undefined, { harness: { defaultRepo: drawings } });
  } finally { brain.stop(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROOMS-BOT-TOOLS',
  title: 'A bot in the own room uses the tools of the chat, with the same questions',
  async run(ctx) {
    try { ctx.recorder.event('rooms.bot-tools', await play(ctx.universeRoot)); return { ok: true }; } catch (error) {
      return simWorldFailure(String(error).replace(/\s+/gu, ' ').slice(0, 1_500), String(error));
    }
  },
}];
