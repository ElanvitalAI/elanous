import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { recallBotNotes, saveBotNote } from '../../../bot-memory/recall.js';
import { simWorldScenarios as original } from './bot-memory-stays-with-its-bot.js';
import type { SimWorldScenario } from '../types.js';

const ids = (result: Awaited<ReturnType<typeof recallBotNotes>>) => result.notes.map(note => note.id).sort();

async function run(ctx: Parameters<NonNullable<SimWorldScenario['run']>>[0]) {
  const root = mkdtempSync(join(ctx.universeRoot, `memory-${ctx.seed}-`));
  try {
    for (const bot of ['alpha', 'beta']) {
      await saveBotNote(root, bot, { id: `${bot}-chat`, text: `${bot} private chat`, source: 'chat' });
      await saveBotNote(root, bot, { id: `${bot}-room`, text: `${bot} room note`, source: 'room:r1' });
      await saveBotNote(root, bot, { id: `${bot}-calendar`, text: `${bot} calendar event`, source: 'connection:calendar', endsAt: '2099-01-01T00:00:00.000Z' });
    }

    const chatAlpha = await recallBotNotes(root, 'alpha', { kind: 'chat' });
    const roomAlpha = await recallBotNotes(root, 'alpha', { kind: 'room', roomId: 'r1' });
    if (ids(chatAlpha).join(',') !== 'alpha-calendar,alpha-chat,alpha-room') throw new Error('alpha private chat leaked or lost a source');
    const automationAlpha = await recallBotNotes(root, 'alpha', { kind: 'automation' });
    const chatBeta = await recallBotNotes(root, 'beta', { kind: 'chat' });
    const roomBeta = await recallBotNotes(root, 'beta', { kind: 'room', roomId: 'r1' });
    const automationBeta = await recallBotNotes(root, 'beta', { kind: 'automation' });
    const otherRoomAlpha = await recallBotNotes(root, 'alpha', { kind: 'room', roomId: 'other' });
    const otherRoomBeta = await recallBotNotes(root, 'beta', { kind: 'room', roomId: 'other' });

    // C1: 1:1 and automation carry only that bot's notes, while a room carries only its authorized room note.
    if (ids(automationAlpha).join(',') !== 'alpha-calendar,alpha-chat,alpha-room') throw new Error('alpha calendar automation visibility');
    if (ids(roomAlpha).join(',') !== 'alpha-room' || roomAlpha.omitted.reasons.private !== 2) throw new Error('alpha room visibility');
    if (ids(chatBeta).join(',') !== 'beta-calendar,beta-chat,beta-room') throw new Error('beta private chat leaked or lost a source');
    if (ids(roomBeta).join(',') !== 'beta-room' || roomBeta.omitted.reasons.private !== 2) throw new Error('beta room visibility');
    if (ids(automationBeta).join(',') !== 'beta-calendar,beta-chat,beta-room') throw new Error('beta automation visibility');
    if (ids(otherRoomAlpha).length || ids(otherRoomBeta).length) throw new Error('notes visible in an unauthorized room');
    if (ids(chatAlpha).some(id => id.startsWith('beta-')) || ids(chatBeta).some(id => id.startsWith('alpha-'))) throw new Error('bot memory crossed boundaries');

    // E1: exercise the previously delivered contract in its own universe.
    const previous = await original[0]!.run({ ...ctx, universeRoot: root });
    if (!previous.ok) throw new Error(`earlier bot memory contract: ${JSON.stringify(previous)}`);

    ctx.recorder.event('bot-memory.visibility', {
      chatAlpha: ids(chatAlpha), roomAlpha: ids(roomAlpha), automationAlpha: ids(automationAlpha),
      chatBeta: ids(chatBeta), roomBeta: ids(roomBeta),
    });
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, reason: 'bot memory visibility contract', diff: String(error) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOT-MEMORY-STAYS-WITH-ITS-BOT-REST-U1',
  title: 'Two bots keep private chat, room, and calendar notes visible only at authorized destinations',
  run,
}];
