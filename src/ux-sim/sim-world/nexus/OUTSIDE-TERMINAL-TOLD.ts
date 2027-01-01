// OUTSIDE-TERMINAL-TOLD — a terminal opened from outside reaches its person's phone, also when somebody sits at the computer, and also when it was
// opened and closed in the night. Real: the notice door, its ledger and its table. Played: the clock, the phone and the page at the computer.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { trialDoor } from '../../../notices/trial-door.js';
import { _setNoticeDoorForTest } from '../../../notices/notice-door.js';
import { noticePolicy } from '../../../notices/notice-policy.js';
import { noticePushPolicy } from '../../../notices/notice-push-policy.js';
import { outsideOpened } from '../../../outside-terminal/tell.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL = 'OUTSIDE-TERMINAL-TOLD', NOON = Date.parse('2026-12-28T03:00:00Z'), MIDNIGHT = Date.parse('2026-12-28T15:00:00Z'), MIN = 60_000; // 12:00 and 00:00 in Seoul
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A terminal opened from outside is told on the phone of its owner, by day at once and after a quiet night in the morning',
  async run(ctx) {
    let phones: { label: string }[] = [{ label: 'phone' }], trial: ReturnType<typeof trialDoor> | undefined;
    const start = (at: number) => { trial?.close(); trial = trialDoor(mkdtempSync(join(ctx.universeRoot, 'told-')), { subscriptions: () => phones, start: at }); _setNoticeDoorForTest(trial.door); return trial; };
    const atDesk = (door: ReturnType<typeof trialDoor>['door'], places: string[] = []) => door.beat({ page: 'p', device: 'desk', kind: 'computer', front: true, idleMs: 0, places, can: true, zone: 'Asia/Seoul' });
    const tags = () => trial!.sent.map((one) => one.payload.tag);
    try {
      // Somebody works at the computer: the phone is called all the same. The words on the locked phone name no computer.
      let t = start(NOON); atDesk(t.door); outsideOpened({ id: 'a', computer: 'Windows · Chrome' }); await t.pass(5_000);
      assert.deepEqual(tags(), ['outside-a']); assert.equal(atDesk(t.door).show.length, 0);
      const push = t.sent[0]!.payload; assert.equal(push.url, '/app/outside/'); assert.ok(!JSON.stringify(push).includes('Windows')); assert.equal(push.title, '밖에서 터미널이 열렸어요');
      assert.equal(t.door.list()[0]!.name, 'Windows · Chrome'); assert.equal(t.door.lines().length, 1);
      // Every opening is its own news, however many there are; reading the page is what puts it away, at the phone.
      for (let n = 0; n < noticePolicy().limits.soon_per_hour + 2; n++) outsideOpened({ id: `b${n}`, computer: 'Mac · Safari' });
      await t.pass(5_000); assert.equal(new Set(tags()).size, noticePolicy().limits.soon_per_hour + 3);
      const hand = (places: string[]) => t.door.beat({ page: 'q', device: 'hand', kind: 'phone', front: true, idleMs: 0, places, can: true, zone: 'Asia/Seoul' });
      hand(['outside-terminal']); assert.equal(t.door.lines().length, 0); hand([]);

      // Midnight: no sound, also with somebody at the computer. In the morning the phone hears it, although the line ended long ago.
      t = start(MIDNIGHT); t.door.ledger.saveSettings({ ...t.door.ledger.settings(), quiet: noticePolicy().quiet }); t.door.phoneIn('Asia/Seoul'); atDesk(t.door); outsideOpened({ id: 'n', computer: 'Windows · Edge' }); await t.pass(5 * 60 * MIN); assert.deepEqual(tags(), []);
      await t.pass(3 * 60 * MIN + 2 * MIN); assert.deepEqual(tags(), ['outside-n']);

      // No phone: whoever is at the computer sees it, and the list keeps it.
      phones = []; t = start(NOON); atDesk(t.door); outsideOpened({ id: 'c', computer: '' }); await t.pass(5_000); assert.deepEqual(atDesk(t.door).show.map((one) => one.key), ['outside-c']); assert.equal(t.door.list().length, 1);
      // A door that is broken does not stop the terminal.
      _setNoticeDoorForTest({ phonesHere() { throw new Error('no'); }, happened() { throw new Error('no'); } } as never); outsideOpened({ id: 'd', computer: 'x' });
      assert.ok(noticePushPolicy.headquarters.kinds.includes('outside_opened'), 'a headquarters would keep it from its owner');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), CELL); }
    finally { _setNoticeDoorForTest(undefined); trial?.close(); }
  },
}];
