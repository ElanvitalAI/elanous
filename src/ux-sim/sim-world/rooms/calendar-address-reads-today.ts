import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { editBotNote, saveBotNote } from '../../../bot-memory/recall.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CALENDAR-ADDRESS-READS-TODAY', title: 'Connection notes refuse calendar addresses',
  async run(ctx) {
    const root = join(ctx.universeRoot, `calendar-${ctx.seed}`);
    try {
      let rejected = false;
      try { await saveBotNote(root, 'assistant', { id: 'calendar', source: 'connection:calendar', text: 'https://calendar.example/feed.ics' }); } catch (e) { rejected = e instanceof Error && e.message === 'Address refused'; }
      if (!rejected) throw new Error('calendar address was accepted in a connection note');
      await saveBotNote(root, 'assistant', { id: 'meeting', source: 'connection:calendar', text: 'Meeting at noon' });
      rejected = false;
      try { await editBotNote(root, 'assistant', 'meeting', { text: 'https://calendar.example/feed.ics' }); } catch (e) { rejected = e instanceof Error && e.message === 'Address refused'; }
      if (!rejected) throw new Error('calendar address was accepted in an edited connection note');
      const saved = JSON.parse(readFileSync(join(root, 'bots', 'assistant', 'meeting.json'), 'utf8'));
      if (saved.text !== 'Meeting at noon') throw new Error('failed edit changed the note');
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'connection note address protection', diff: String(e) }; }
  },
}];
