// A sentence of the owner on the wall in front of guests is the one fault that may not happen, not for a moment. The day changes while the door is in the
// middle of reading; a slow reading is on its way; the guest file disappears, or loses its word about guests, while the evening goes on.
import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { canDoFile, guestDayBefore } from '../../../device-door/can-do.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { guestsOff, guestsOn, guestsStatus } from '../../../device-door/guest-day.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OWNER-WORDS-NEVER-BEFORE-GUESTS', title: 'What the owner said stands on no wall while guests may be here, not for a moment',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'owner-words'); mkdirSync(join(root, 'device-door'), { recursive: true });
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 1_000; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`expected ${what}; observed nothing in time`); }; // wait-reason: a real socket
      const store = new ExecRequestStore(root), runner = new ExecRequestRunner({ root, store, graphs: async () => [] }), real = createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root });
      // The questions are read after the work. Here somebody can stand between the two.
      let between: (() => Promise<void> | void) | undefined, looks = 0;
      const NEWER = 'the salary of Lee'; let onNewer: (() => void) | undefined;
      const sources = { ...real, work: async (all?: boolean) => { const list = await real.work(all), step = onNewer; if (step && JSON.stringify(list).includes(NEWER)) { onNewer = undefined; between = step; } return list; }, asks: async () => { const step = between; between = undefined; await step?.(); looks += 1; return real.asks(); } };
      const door = createDeviceDoor({ root, keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 40, sources }); undo.push(() => door.close()); // not-policy: look often in a scene
      const news: LineNews[] = [], address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`, line = deviceLine({ address, kind: 'lg', name: '벽', news: (m) => news.push(m) }); undo.push(line.stop);
      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'the digits'); assert.ok(door.accept((digits as { digits: string }).digits, { shared: true, may: ['see', 'say'], titles: true, answers: true }).ok);
      const lists = (from = 0) => news.slice(from).flatMap((m) => m.k === 'work' ? [JSON.stringify(m.list)] : []), SECRET = 'the salary of Kim', seen = (from = 0) => lists(from).some((text) => text.includes(SECRET) || text.includes(NEWER));
      const more = async () => { const at = looks; await wait(() => looks > at + 3, 'some more looks'); };
      const more0 = () => Bun.sleep(150); // wait-reason: the closed line of a real socket reaches the door
      store.create(SECRET, undefined, 'phone'); await wait(() => seen(), 'an ordinary day: the owner reads his own work on his own wall');

      // The watch on the host's own arm hears of the same work, and must not be emptied: it would tap him again for what he knows.
      const wrist: LineNews[] = [], arm = deviceLine({ address, kind: 'watch', name: '손목', news: (m) => wrist.push(m) }); undo.push(arm.stop);
      const mine = await wait(() => wrist.find((m) => m.k === 'digits'), 'the digits of the watch'); assert.ok(door.accept((mine as { digits: string }).digits, {}).ok); await wait(() => wrist.some((m) => m.k === 'work' && m.list.length > 0), 'the work on the watch');
      const shared = (all: readonly LineNews[]) => (all.find((m) => m.k === 'welcome') as { shared?: boolean }).shared; assert.deepEqual([shared(news), shared(wrist)], [true, undefined], 'expected only the wall to be told that it is a screen of the room');

      // 1. The owner has just said something new. The door has read it, and guests come before it has read the questions.
      let from = 0; onNewer = () => { guestsOn(root, 'Opening'); from = news.length; }; store.create(NEWER, undefined, 'phone'); await wait(() => from > 0, 'the change in the middle of a look');
      await wait(() => news.slice(from).some((m) => m.k === 'work'), 'the wall is told'); await more();
      assert.ok(!seen(from), `expected none of the owner's words after guests came; observed ${lists(from).find((text) => text.includes(SECRET) || text.includes(NEWER))}`);

      // 2. The file goes away, or loses its word, while the evening was never ended.
      for (const [what, go] of [['the file is gone', () => renameSync(canDoFile(root), `${canDoFile(root)}.moved`)], ['the file is empty of guests', () => writeFileSync(canDoFile(root), '{}', { mode: 0o600 })], ['the file says no by another hand', () => writeFileSync(canDoFile(root), '{"guests":false}', { mode: 0o600 })]] as const) {
        go(); const at = news.length; await more(); assert.ok(!seen(at) && !seen(from), `${what}: expected none of the owner's words; observed ${lists(from).find((text) => text.includes(SECRET) || text.includes(NEWER))}`);
        assert.match(guestsStatus(root), /unknown/u, `${what}: expected the owner to be told that nobody knows`);
        guestsOn(root, 'Opening'); assert.match(guestsStatus(root), /^Guests are here/u, `${what}: expected the same command to mend it`);
      }

      // 3. The evening is over: his own wall is his own again, and no trace of the guest day is left.
      guestsOff(root); await wait(() => seen(news.length - 1) || seen(from), 'the owner reads his work again'); assert.ok(!Bun.file(guestDayBefore(root)).size, 'expected the note of the guest day to be gone');

      // 4. A slow look is on its way when guests come: what stands on the wall is taken off all the same.
      let release!: () => void; const slow = new Promise<void>((go) => { release = go; }); undo.push(() => release());
      let held = false; between = () => { held = true; return slow; }; await wait(() => held, 'a slow look');
      const at = news.length, began = Date.now(); guestsOn(root, 'Opening');
      const first = await wait(() => news.slice(at).find((m) => m.k === 'work'), 'the wall to be cleared while the look still waits');
      assert.deepEqual(first.k === 'work' ? first.list : null, [], `expected an empty wall; observed ${JSON.stringify(first)}`); assert.ok(Date.now() - began < 2_000, `expected it within a moment; observed ${Date.now() - began} ms`);
      release(); await more(); assert.ok(!seen(at), 'expected the slow look not to bring the old words back');
      // 5. A screen comes back that was away when the guests came, and may still show the ordinary day: it is cleared before anything is read.
      const kept = news.find((m) => m.k === 'keep') as Extract<LineNews, { k: 'keep' }>; line.stop(); await more0();
      let open!: () => void; const shut = new Promise<void>((go) => { open = go; }); undo.push(() => open()); between = () => shut;
      const back: LineNews[] = [], again = deviceLine({ address, kind: 'lg', name: '벽', kept: kept.kept, news: (m) => back.push(m) }); undo.push(again.stop);
      const cleared = await wait(() => back.find((m) => m.k === 'work'), 'the screen that came back to be cleared while the door still reads'); assert.deepEqual(cleared.k === 'work' ? cleared.list : null, [], `expected an empty wall; observed ${JSON.stringify(cleared)}`);
      open(); await more(); assert.ok(!back.some((m) => m.k === 'work' && /salary/u.test(JSON.stringify(m.list))), 'expected none of the owner’s words on the screen that came back');
      rmSync(canDoFile(root), { force: true }); await more(); assert.ok(!seen(at), 'expected none of the owner’s words with the file away');
      const first0 = wrist.findIndex((m) => m.k === 'work' && m.list.length > 0); assert.ok(!wrist.slice(first0).some((m) => m.k === 'work' && !m.list.length), 'expected the watch never to be emptied');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); }
  },
}];
