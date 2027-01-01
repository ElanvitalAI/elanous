import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createDevicePauseStore } from '../../../device-door/pause.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import type { RawAsk, RawWork } from '../../../device-door/what-it-sees.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-DAY-PAUSE-ALL-SCREENS',
  title: 'The host pauses every connected screen, rejects a device sentence, then restores the current work',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-day-pause'); mkdirSync(root, { recursive: true });
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => {
        for (let n = 0; n < 600; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); }
        throw new Error(`not within six seconds: ${what}`);
      };
      const started: string[] = [], workId = 'painting-1';
      // Made up outside state: the real door and encrypted device lines are exercised; no work is started while calm.
      let work: RawWork[] = [{ id: workId, text: 'Paint the welcome wall', status: 'running', start: 1, summary: '', seats: [{ name: 'brush', title: 'Painting', status: 'running' }] }];
      const sources = {
        work: async (): Promise<readonly RawWork[]> => work,
        asks: async (): Promise<readonly RawAsk[]> => [],
        start: async (): Promise<string> => { const id = `started-${started.length + 1}`; started.push(id); return id; },
        answer: async (): Promise<'done'> => 'done',
      };
      const devices = createDeviceList(root), pause = createDevicePauseStore(root);
      const door = createDeviceDoor({ keys: await doorKeys(root), devices, pause, sources, lookMs: 15 }); undo.push(() => door.close());
      const port = door.listen('127.0.0.1', 0), feeds: LineNews[][] = [[], [], []], lines = feeds.map((news, n) => {
        const line = deviceLine({ address: `127.0.0.1:${port}`, kind: 'lg', name: `screen-${n + 1}`, news: (m) => news.push(m) }); undo.push(line.stop); return line;
      });
      for (const [n, news] of feeds.entries()) {
        const digits = await wait(() => news.find((m) => m.k === 'digits'), `screen ${n + 1} digits`);
        assert.equal(door.accept(digits.digits, { may: ['see', 'say'], titles: true, answers: true }).ok, true);
        await wait(() => news.some((m) => m.k === 'welcome'), `screen ${n + 1} welcome`);
      }
      const calm = door.pause('The room is quiet.');
      assert.equal(calm.line, 'The room is quiet.');
      for (const news of feeds) {
        const last = await wait(() => news.find((m) => m.k === 'pause'), 'screen calm line');
        assert.equal(last.text, 'The room is quiet.', `expected calm text, saw ${JSON.stringify(last)}`);
        assert.equal(JSON.stringify(last).includes('painting'), false);
      }

      const before = feeds[0].length, refusedId = lines[0].say('start another painting');
      const refused = await wait(() => feeds[0].slice(before).find((m) => (m.k === 'no' || m.k === 'ok') && m.id === refusedId), 'calm answer');
      assert.equal(refused.k, 'no'); assert.equal(refused.text, 'The room is quiet.'); assert.deepEqual(started, []);

      // Work finishes out of sight while the door is paused; go must fetch it rather than replaying the old snapshot.
      work = [{ ...work[0]!, status: 'done', at: 2, summary: 'The wall is painted.', seats: [{ name: 'brush', title: 'Painting', status: 'done', made: 'The wall is painted.' }] }];
      const offsets = feeds.map((news) => news.length);
      door.resume();
      for (const [index, news] of feeds.entries()) {
        const restored = await wait(() => news.slice(offsets[index]).find((m) => m.k === 'work'), 'restored work');
        assert.equal(restored.list.find((item) => item.i === workId)?.s, 'done');
        assert.equal(restored.list.find((item) => item.i === workId)?.result?.text, 'The wall is painted.');
      }

      // E1: a line that joins after pause receives calm before any work snapshot.
      const lateNews: LineNews[] = [], late = deviceLine({ address: `127.0.0.1:${port}`, kind: 'lg', name: 'late-screen', news: (m) => lateNews.push(m) }); undo.push(late.stop);
      door.pause('Please wait.');
      const lateDigits = await wait(() => lateNews.find((m) => m.k === 'digits'), 'late screen digits');
      assert.equal(door.accept(lateDigits.digits, { may: ['see', 'say'], titles: true, answers: true }).ok, true);
      await wait(() => lateNews.some((m) => m.k === 'pause'), 'late calm line');
      assert.equal(lateNews.find((m) => m.k === 'pause')?.text, 'Please wait.');
      assert.equal(lateNews.some((m) => m.k === 'work'), false, 'expected no work before the late screen calm line');

      // E2: a newly constructed door reads the persisted state, as on restart.
      const restarted = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), pause: createDevicePauseStore(root), sources });
      undo.push(() => restarted.close());
      assert.deepEqual(restarted.pauseState(), { paused: true, line: 'Please wait.' });

      // A device that missed go while offline learns the current state before work on reconnect.
      const kept = lateNews.find((m) => m.k === 'keep');
      assert.ok(kept, 'expected the late screen to keep its device key');
      late.stop(); door.resume();
      const returnedNews: LineNews[] = [];
      const returned = deviceLine({ address: `127.0.0.1:${port}`, kind: 'lg', name: 'late-screen', kept: kept.kept, news: (m) => returnedNews.push(m) }); undo.push(returned.stop);
      await wait(() => returnedNews.some((m) => m.k === 'work'), 'returning screen current work');
      const resumeAt = returnedNews.findIndex((m) => m.k === 'resume'), workAt = returnedNews.findIndex((m) => m.k === 'work');
      assert.ok(resumeAt >= 0 && resumeAt < workAt, `expected resume before work after reconnect, saw ${JSON.stringify(returnedNews)}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); }
  },
}];
