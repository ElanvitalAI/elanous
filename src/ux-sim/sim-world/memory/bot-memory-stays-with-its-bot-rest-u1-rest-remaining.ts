import { join } from 'node:path';
import { recallBotNotes, saveBotNote } from '../../../bot-memory/recall.js';
import { simWorldScenarios as original } from './bot-memory-stays-with-its-bot.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOT-MEMORY-STAYS-WITH-ITS-BOT-REST-U1-REST-REMAINING',
  title: 'Two bots keep private, room and calendar notes isolated',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'two-bots');
      for (const bot of ['alice', 'bob']) {
        await saveBotNote(root, bot, { id: `${bot}-chat`, text: `${bot} private chat`, source: 'chat' });
        await saveBotNote(root, bot, { id: `${bot}-room`, text: `${bot} room note`, source: 'room:team' });
        await saveBotNote(root, bot, { id: `${bot}-calendar`, text: `${bot} calendar note`, source: 'connection:calendar' });
        await saveBotNote(root, bot, { id: `${bot}-shared`, text: `${bot} shared calendar note`, source: 'connection:calendar', roomOk: true });
      }
      const ids = async (bot: string, turn: Parameters<typeof recallBotNotes>[2]) => (await recallBotNotes(root, bot, turn)).notes.map(n => n.id).sort().join(',');
      const checks: [string, string][] = [
        [await ids('alice', { kind: 'chat' }), 'alice-calendar,alice-chat,alice-room,alice-shared'],
        [await ids('bob', { kind: 'chat' }), 'bob-calendar,bob-chat,bob-room,bob-shared'],
        [await ids('alice', { kind: 'room', roomId: 'team' }), 'alice-room,alice-shared'],
        [await ids('bob', { kind: 'room', roomId: 'team' }), 'bob-room,bob-shared'],
        [await ids('alice', { kind: 'room', roomId: 'other' }), 'alice-shared'],
        [await ids('bob', { kind: 'room', roomId: 'other' }), 'bob-shared'],
        [await ids('alice', { kind: 'automation' }), 'alice-calendar,alice-chat,alice-room,alice-shared'],
        [await ids('bob', { kind: 'automation' }), 'bob-calendar,bob-chat,bob-room,bob-shared'],
      ];
      for (const [actual, expected] of checks) if (actual !== expected) throw new Error(`visibility: expected ${expected}; got ${actual}`);
      // E1: keep the earlier contract exercised, in a separate universe directory.
      const previous = await original[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'previous') });
      if (!previous.ok) throw new Error(`earlier contract: ${JSON.stringify(previous)}`);
      return { ok: true as const };
    } catch (error) {
      return { ok: false as const, reason: 'bot memory visibility', diff: String(error) };
    }
  },
}];
