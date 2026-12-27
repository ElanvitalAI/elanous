import { join } from 'node:path';
import { recallBotNotes, saveBotNote } from '../../../bot-memory/recall.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function run(ctx: SimWorldScenarioContext) {
  const root = join(ctx.universeRoot, `memory-${ctx.seed}`);
  await saveBotNote(root, 'room-bot', { id: 'room-note', text: 'room context', source: 'room:team' });
  await saveBotNote(root, 'room-bot', { id: 'private-note', text: 'private context', source: 'chat' });
  await saveBotNote(root, 'room-bot', { id: 'connection-note', text: 'calendar context', source: 'connection:calendar' });
  await saveBotNote(root, 'other-bot', { id: 'other-bot-note', text: 'other bot context', source: 'chat' });

  // This is the real room recall entry point; only the filesystem is the fake outside device.
  const room = await recallBotNotes(root, 'room-bot', { kind: 'room', roomId: 'team' });
  const loaded = room.notes.map(note => note.id).sort();
  const exclusions = room.exclusions.map(item => `${item.id}:${item.reason}`).sort();
  ctx.recorder.event('room-memory-recall', { loaded, exclusions });

  // C1a: private-chat and connection notes do not enter the room context.
  if (loaded.join(',') !== 'room-note') return { ok: false as const, reason: 'room loaded a private or connection note', diff: loaded.join(',') };
  // C1b: every excluded note has its exclusion reason recorded.
  if (exclusions.join(',') !== 'connection-note:private,private-note:private') {
    return { ok: false as const, reason: 'room exclusion reasons were not recorded', diff: exclusions.join(',') };
  }
  // E1: the existing bot-scoped boundary remains intact.
  const other = await recallBotNotes(root, 'other-bot', { kind: 'chat' });
  if (other.notes.map(note => note.id).join(',') !== 'other-bot-note') return { ok: false as const, reason: 'bot memory crossed bot boundary', diff: other.notes.map(note => note.id).join(',') };
  return { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOT-MEMORY-STAYS-WITH-ITS-BOT-REST-C2',
  title: 'Room context excludes private and connection bot notes with reasons',
  run,
}];
