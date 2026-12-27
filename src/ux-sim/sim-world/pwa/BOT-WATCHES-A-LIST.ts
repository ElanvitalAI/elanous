import { join } from 'node:path';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function run(ctx: SimWorldScenarioContext) {
  try {
    const [{ createWatch, wakeWatch, stopWatch }, { ChatClock, chatClockPolicy }, { openSchedulesDb }, { recallBotNotes }] = await Promise.all([
      import('../../../bot-watch/run.js'), import('../../../domains/chat-clock.js'), import('../../../domains/schedule-registry.js'), import('../../../bot-memory/recall.js'),
    ]);
    const root = join(ctx.universeRoot, `watch-${ctx.seed}`);
    let reading: string | Error = 'alpha\nbeta';
    const cards: Array<{ changes?: string[]; removed?: string[]; unreadable?: string[] }> = [];
    const cardCount = () => cards.length;
    const deps = {
      root,
      read: async (_item: string) => { if (reading instanceof Error) throw reading; return reading; },
      card: async (card: { changes?: string[]; removed?: string[]; unreadable?: string[] }) => { cards.push(card); },
    };
    const watch = await createWatch({ bot: 'watcher', cron: '0 9 * * *', timezone: 'UTC', list: ['https://example.org/list'], sessionId: 'chat' }, deps);
    const openDb = () => openSchedulesDb(join(root, 'schedules.db'));
    const db = openDb();
    try {
      if ((db.query('SELECT count(*) AS count FROM schedule_registry').get() as { count: number }).count !== 1) throw new Error('not one schedule row');
      db.run('UPDATE chat_clock SET since=? WHERE id=?', ['2029-12-31T00:00:00.000Z', watch.id]);
    } finally { db.close(); }
    let now = new Date('2030-01-01T09:00:00Z');
    const clockDeps = { openDb, policy: chatClockPolicy(), now: () => now, hasConversation: () => true,
      turn: async () => { throw new Error('watch must not call an agent or its tools'); },
      watch: async (job: { id: string }, due: string) => wakeWatch(job.id, due, { ...deps, claimed: true }) };
    const clock = new ChatClock(clockDeps), otherClock = new ChatClock(clockDeps);
    await clock.check();
    if (cardCount() !== 0) throw new Error('baseline produced a card');
    const note = (await recallBotNotes(root, 'watcher', { kind: 'automation' })).notes[0];
    if (note?.source !== 'automation') throw new Error('reading was not saved as a bot automation note');
    now = new Date('2030-01-02T09:00:00Z');
    await clock.check();
    if (cardCount() !== 0) throw new Error('unchanged list produced a card');
    reading = 'alpha\nbeta\ngamma';
    now = new Date('2030-01-03T09:00:00Z');
    await Promise.all([clock.check(), otherClock.check()]);
    if (cardCount() !== 1 || JSON.stringify(cards[0]) !== JSON.stringify({ changes: ['gamma'] })) throw new Error('changed list or duplicate wake');
    reading = new Error('unreadable');
    now = new Date('2030-01-04T09:00:00Z');
    await clock.check();
    if (cardCount() !== 2 || !cards[1]?.unreadable?.includes('https://example.org/list')) throw new Error('unreadable place not reported');
    await stopWatch(watch.id, deps);
    reading = 'alpha';
    now = new Date('2030-01-05T09:00:00Z');
    if (await clock.check() !== 0 || cardCount() !== 2) throw new Error('stopped watch woke');
    let refused = false;
    try { await createWatch({ bot: 'shares', cron: '0 9 * * *', list: ['shares'], tools: ['order'] }, deps); }
    catch (error) { refused = /report|order/i.test(String(error)); }
    if (!refused) throw new Error('order tool was not refused with a reason');
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, reason: 'watch contract', diff: String(error) };
  }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'BOT-WATCHES-A-LIST', title: 'A watch reports only changes', run }];
