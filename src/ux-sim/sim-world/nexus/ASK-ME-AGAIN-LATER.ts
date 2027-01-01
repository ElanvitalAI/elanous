import assert from 'node:assert/strict';
import { withTrialDoor } from '../../../notices/trial-door.js';

// REQ-505: the person uses the shipped notices route; only the clock and phone are played.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { _setNoticeDoorForTest, NoticeDoor } from '../../../notices/notice-door.js';
import { NoticeLedger } from '../../../notices/notice-ledger.js';
import { handleNotices } from '../../../notices/notices-api.js';
import type { PushPayload } from '../../../web-push/sender.js';
import type { PushSubscriptionRecord } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const prScenarios: readonly SimWorldScenario[] = [{
  id: 'ASK-ME-AGAIN-LATER',
  title: 'Two waiting questions are put off; one ends before evening',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'ask-me-again-later');
    mkdirSync(dir, { recursive: true });
    const ledger = new NoticeLedger(join(dir, 'delivery.db'));
    let now = Date.parse('2026-12-28T06:00:00Z'); // 15:00 in Seoul
    const four = Date.parse('2026-12-28T07:00:00Z'); // 16:00 in Seoul
    const six = Date.parse('2026-12-28T09:00:00Z'); // 18:00 in Seoul
    const eight = Date.parse('2026-12-28T11:00:00Z'); // 20:00 in Seoul
    const sent: PushPayload[] = [];
    const phones: PushSubscriptionRecord[] = [{ id: 'phone', kind: 'phone', label: 'phone', createdAt: now,
      subscription: { endpoint: `iphone:${'a'.repeat(32)}`, keys: { p256dh: '', auth: '' } } }];
    const door = new NoticeDoor(ledger, { now: () => now, subscriptions: () => phones, push: async (_records, payload) => {
      sent.push(payload); return { attempted: 1, delivered: 1, quiet: 0, removed: 0, errors: [] };
    } });
    _setNoticeDoorForTest(door);
    ledger.saveSettings({ computer: true, phone: true, phoneZone: 'Asia/Seoul', quiet: { on: false, from: '23:00', to: '08:00' } });
    const auth = { bearerToken: 'owner-key' };
    const request = (path: string, body?: object) => handleNotices(new Request(`https://home.example/v1/notices${path}`, {
      method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer owner-key' }, ...(body ? { body: JSON.stringify(body) } : {}),
    }), auth);
    const count = (key: string) => sent.filter(push => push.tag === key).length;
    const state = async () => await (await request('')).json() as { waiting: number; items: { key: string; waits: boolean }[] };
    try {
      let answers = 0;
      for (const [key, deadline] of [['evening', undefined], ['ends', six]] as const) {
        door.happened({ key, kind: 'approval', place: `chat:${key}`, url: '/app/chat/', name: 'private question', deadline, answer: () => { answers++; } });
      }
      let response = await request('/later', { key: 'ends', until: eight });
      if (response.status !== 409) return simWorldFailure('20:00 after the 18:00 deadline is rejected (409)', `status ${response.status}`);
      response = await request('/later', { key: 'ends', until: four });
      if (response.status !== 200) return simWorldFailure('the earlier 16:00 reminder is accepted (200)', `status ${response.status}`);
      response = await request('/later', { key: 'evening', until: eight });
      if (response.status !== 200) return simWorldFailure('the 20:00 reminder is accepted (200)', `status ${response.status}`);
      let shown = await state();
      if (shown.waiting !== 0 || !['ends', 'evening'].every(key => shown.items.some(item => item.key === key && item.waits)))
        return simWorldFailure('both deferred questions remain in the list but leave the number', JSON.stringify(shown));
      now = four - 1; await door.tick();
      if (sent.length !== 0) return simWorldFailure('no reminder before 16:00', `saw ${sent.length} pushes`);
      now = four; await door.tick();
      if (count('ends') !== 1 || count('evening') !== 0) return simWorldFailure('only the earlier question rings at 16:00', `ends=${count('ends')}, evening=${count('evening')}`);
      now = eight - 1; await door.tick();
      if (count('evening') !== 0) return simWorldFailure('the evening question remains silent before 20:00', `saw ${count('evening')} pushes`);
      now = eight; await door.tick();
      if (count('evening') !== 1) return simWorldFailure('the evening question rings once at 20:00', `saw ${count('evening')} pushes`);
      now += 60_000; await door.tick();
      shown = await state();
      if (count('evening') !== 1 || !shown.items.some(item => item.key === 'evening' && item.waits) || answers !== 0)
        return simWorldFailure('the evening question rings only once and still waits unanswered', `pushes=${count('evening')}, waiting=${shown.items.some(item => item.key === 'evening' && item.waits)}, answers=${answers}`);
      ctx.recorder.event('later-verified', { questions: 2, deadlineRejected: true, eveningRings: 1 });
      return { ok: true };
    } finally { _setNoticeDoorForTest(undefined); ledger.close(); }
  },
}];

const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'ASK-ME-AGAIN-LATER',
  title: 'A question returns at eight without passing its expiry',
  async run(ctx) {
    try {
      return await withTrialDoor(ctx.universeRoot, async ({ door, sent, pass }) => {
        const now = Date.parse('2026-12-28T07:00:00Z'); // 16:00 in Seoul
        const six = Date.parse('2026-12-28T09:00:00Z'); // 18:00 in Seoul
        const eight = Date.parse('2026-12-28T11:00:00Z'); // 20:00 in Seoul
        const auth = { bearerToken: 'scene-owner' };
        const headers = { authorization: 'Bearer scene-owner' };
        const request = (key: string, until: number) => handleNotices(new Request('https://home.example.ts.net/v1/notices/later', { method: 'POST', headers, body: JSON.stringify({ key, until }) }), auth);
        let answers = 0;
        door.happened({ key: 'evening', kind: 'approval', place: 'chat:one', url: '/app/chat/', name: 'private one', answer: () => { answers++; } });
        door.happened({ key: 'expiring', kind: 'approval', place: 'chat:two', url: '/app/chat/', name: 'private two', deadline: six });
        assert.equal((await request('evening', eight)).status, 200, '20:00 snooze should be accepted');
        assert.equal((await request('expiring', eight)).status, 409, '20:00 snooze should be refused for 18:00 expiry');
        assert.equal(door.waiting(), 1, 'only the expiring question counts while the other is snoozed');
        assert.equal(door.list().find(row => row.key === 'evening')?.over, false, 'snoozed question remains listed and unanswered');
        door.over('expiring');
        await pass(eight - now - 1);
        assert.equal(sent.length, 0, 'expected silence before 20:00');
        await pass(1);
        assert.equal(sent.length, 1, 'expected one call at 20:00');
        assert.equal(sent[0]?.payload.tag, 'evening', 'expected the snoozed question to return');
        assert.equal(JSON.stringify(sent).includes('private one'), false, 'locked-screen push must not disclose question content');
        await pass(60_000);
        assert.equal(sent.length, 1, 'expected no second call');
        assert.equal(door.waiting(), 1, 'returned question is still waiting');
        assert.equal(answers, 0, 'snoozing is not an answer');
        ctx.recorder.event('later-return', { count: sent.length, waiting: door.waiting(), refusedPastExpiry: true });
        return { ok: true } as const;
      }, { start: Date.parse('2026-12-28T07:00:00Z') });
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ASK-ME-AGAIN-LATER',
  title: 'Both reminder journeys respect expiry',
  async run(ctx) {
    const first = await prScenarios[0]!.run(ctx);
    return first.ok ? mainScenarios[0]!.run(ctx) : first;
  },
}];
