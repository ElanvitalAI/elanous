// ROOMS-SENTENCE-BECOMES-AUTOMATION — «every Monday at 9» becomes the chat's own card in the room. Nothing is set before the press; it is
// changed and stopped on the card; when it is due the real clock runs it in that room, by that bot. Only the brain is scripted.
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { onTheRoomsPage } from './support/room-page.js';
import { startRoomBrain } from './support/room-brain.js';

const block = (rule: string, title = 'Monday check'): string => `\`\`\`elanous-schedule\n${JSON.stringify({ title, text: 'Ask how far the show is.', rule })}\n\`\`\``;

async function play(root: string): Promise<Record<string, unknown>> {
  const brain = startRoomBrain((ask) => {
    if (ask.tools.length === 0) return { say: '[]' };
    if (ask.system.includes('This is work the person set to repeat')) return { say: 'It is Monday. How far is the show?' };
    const line = ask.line;
    if (line.includes('weekday')) return { say: `I tried.\n${block('0 9 * * 1-5', 'Weekdays')}` };
    return { say: `Ready to be set.\n${block('0 9 * * 1')}` };
    // For the run nobody waits, so not even a draft begins beside the decision: whatever the decision says, the bot is asked once.
  }, (request) => (request.includes('Ask how far the show is.') ? 'unsure' : 'inside'));
  const rows = (): { id: string; enabled: number; cron: string; session_id: string | null; last_status: string | null }[] => {
    if (!existsSync(schedules(root))) return [];
    const db = new Database(schedules(root), { readonly: true });
    db.run('PRAGMA busy_timeout = 5000');
    try { return db.query('SELECT r.id, r.enabled, r.cron, r.last_status, c.session_id FROM schedule_registry r JOIN chat_clock c ON c.id = r.id').all() as ReturnType<typeof rows>; } catch (error) { if (/no such table/.test(String(error))) return []; throw error; } finally { db.close(); }
  };
  try {
    return await onTheRoomsPage(root, brain.baseUrl, [['sea', 'Sea · coach', 'You are Sea.']], async ({ document, all, text, until, press, button, write, say, onAnotherDevice }) => {
      await press(await until(() => button('Create a room'), 'the first room'));
      await write(await until(() => document.querySelector<HTMLInputElement>('[aria-label="Room name"]'), 'the name of the room'), 'Spring show');
      await press(button('Create room')!);
      await press(await until(() => { const r = all('[data-el=room-invite-row]').find((x) => x.textContent!.includes('Sea')); return r && button('Invite', r); }, 'the bot to invite'));
      await until(() => document.querySelector('[data-el=room-goes-to]')?.textContent?.includes('Sea'), 'the bot is in the room');
      await press(button('Close')!);

      // 1. The sentence becomes a card; nothing is set.
      await say('Every Monday at 9 ask me how far it is');
      const card = await until(() => document.querySelector<HTMLElement>('[data-el=room-schedule] [data-elanous-schedule-card]'), 'the sentence becomes a card in the room');
      assert.ok(card.textContent!.includes('Monday check') && card.dataset.status === 'proposed', `the card says what and when, and waits: ${card.textContent}`);
      assert.ok(!text().includes('elanous-schedule'), 'the block itself is never shown');
      assert.deepEqual(rows(), [], 'nothing is set before the press');
      assert.equal(document.querySelector('[data-el=room-automations]'), null, 'and the room says none is on');

      // 2. Set · another time · stop · start again: the same ledger as every Automation.
      await press(button('Set', card)!);
      await until(() => card.dataset.status === 'scheduled', 'one press sets it');
      await until(() => document.querySelector('[data-el=room-automations]')?.textContent?.includes('1 on'), 'the room shows that one is on');
      assert.deepEqual(rows().map((r) => [r.enabled, r.cron, /^room:rm-[\w]+:bot:sea$/.test(r.session_id ?? '')]), [[1, '0 9 * * 1', true]]);
      await press(button('Edit time', card)!);
      await write(await until(() => card.querySelector<HTMLInputElement>('input[type=time]'), 'the time can be changed'), '10:30');
      await press(button('Save this time', card)!);
      await until(() => rows().length === 1 && rows()[0]!.cron === '30 10 * * 1', 'the new time replaces the old one');
      await press(await until(() => button('Stop', card), 'it can be stopped'));
      await until(() => card.dataset.status === 'stopped' && rows()[0]!.enabled === 0, 'Stop stops it');
      await until(() => !document.querySelector('[data-el=room-automations]'), 'the room shows that none is on');
      await press(button('Start again', card)!);
      await until(() => card.dataset.status === 'scheduled' && rows()[0]!.enabled === 1, 'and it starts again');

      // The same room on another device: the changed time and Stop are there, never a second «Set».
      await onAnotherDevice();
      const there = await until(() => { const c = document.querySelector<HTMLElement>('[data-elanous-schedule-card]'); return c?.dataset.status === 'scheduled' && c.textContent!.includes('10:30') ? c : null; }, 'another device shows the changed Automation as set');
      assert.ok(button('Stop', there) && !button('Set', there), 'it can be stopped there and not set twice');

      // 3. A time the clock cannot keep: one plain sentence, no card.
      await say('Every weekday at 9 ask me');
      await until(() => document.querySelector('[data-el=room-schedule-refused]'), 'a time that cannot be kept is said');
      assert.equal(all('[data-elanous-schedule-card]').length, 1, 'and gives no card');

      // 4. It is due: the clock of the running program does it in this room. (The scene only moves its start eight days back.)
      const db = new Database(schedules(root));
      try { db.run('UPDATE chat_clock SET since = ?', [new Date(Date.now() - 8 * 86_400_000).toISOString()]); } finally { db.close(); }
      await until(() => document.querySelector('[data-el=room-automation-line]')?.textContent?.includes('Automation: Monday check'), 'the room says which Automation started', 60_000);
      await until(() => all('[data-testid=room-message][data-from="bot:sea"]').some((m) => m.textContent!.includes('It is Monday. How far is the show?')), 'its bot does the work in the talk');
      await until(() => rows()[0]!.last_status === 'ok', 'the ledger has the run');
      const runs = brain.asks.filter((a) => a.system.includes('This is work the person set to repeat'));
      assert.equal(runs.length, 1, 'it ran once');
      assert.ok(!runs[0]!.system.includes('elanous-schedule'), 'a run does not make another Automation');
      return { turns: brain.asks.length };
    });
  } finally { brain.stop(); }
}

const schedules = (root: string): string => join(root, 'universe', 'schedules.db');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROOMS-SENTENCE-BECOMES-AUTOMATION',
  title: 'A sentence in a room becomes an Automation that runs there',
  async run(ctx) {
    try { ctx.recorder.event('rooms.automation', await play(ctx.universeRoot)); return { ok: true }; } catch (error) {
      return simWorldFailure(String(error).replace(/\s+/gu, ' ').slice(0, 1_500), String(error));
    }
  },
}];
