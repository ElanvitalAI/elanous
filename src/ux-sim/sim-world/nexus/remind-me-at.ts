import { join } from 'node:path';
import { remindMe } from '../../../domains/remind-me.js';
import { createEventRulesApi, handsHere } from '../../../nexus/api/event-rules.js';
import type { EventRuleHands } from '../../../event-rules/run.js';
import { _setNoticeDoorForTest, NoticeDoor } from '../../../notices/notice-door.js';
import { NoticeLedger } from '../../../notices/notice-ledger.js';
import { noticePolicy } from '../../../notices/notice-policy.js';
import type { PushPayload } from '../../../web-push/sender.js';
import type { PushSubscriptionRecord } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Ring = { name: string; target: string; due: string; heard: string };
const iso = (ms: number) => new Date(ms).toISOString();
function check(label: string, observed: unknown, expected: unknown): void {
  if (JSON.stringify(observed) !== JSON.stringify(expected)) throw new Error(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REMIND-ME-AT',
  title: 'Reminders follow the phone across a week and a clock change',
  async run(ctx) {
    let now = Date.parse('2027-01-03T12:00:00+09:00'), zone = 'Asia/Seoul';
    const rings: Ring[] = [];
    const hands = { notify(rule, event) { rings.push({ name: rule.name, target: rule.target, due: iso(event.at), heard: iso(now) }); } } as EventRuleHands;
    const makeApi = () => createEventRulesApi({ dir: join(ctx.universeRoot, 'rules'), root: ctx.universeRoot, now: () => now, phoneZone: () => zone, hands });
    let api = makeApi();
    const add = async (args: Record<string, unknown>) => {
      const answer = await remindMe({ action: 'create', ...args }, { door: api, zone, phones: 1 }, new Date(now)) as { id?: string; error?: string; undo?: boolean };
      if (!answer.id || answer.undo !== true) throw new Error(`creation: expected confirmation and undo, observed ${JSON.stringify(answer)}`);
    };
    const waitFor = async (count: number) => {
      // source: 내부 문서 `SIMKIT` — allow the real graph runner to finish against fake devices.
      const deadline = Date.now() + 10000;
      while (rings.length < count && Date.now() < deadline) {
        // wait-reason: graph execution and its notification are asynchronous.
        await Bun.sleep(10);
      }
      check('notification count', rings.length, count);
    };
    try {
      await add({ name: 'once', time: '09:00', in_days: 1 });
      await add({ name: 'weekdays', time: '09:00', days: [1, 2, 3, 4, 5] });
      now = Date.parse('2027-01-04T09:00:00+09:00'); api.wake(); await waitFor(2);
      zone = 'Australia/Sydney';
      now = Date.parse('2027-01-05T09:00:00+11:00'); api.wake(); await waitFor(3);
      api.stop();
      now = Date.parse('2027-01-06T09:10:00+11:00'); api = makeApi(); await waitFor(4);
      const lateList = await (await api.owner(new Request('http://localhost/v1/event-rules'))).json() as { records: { at: number; why: string }[] };
      check('late reminder disclosure data', lateList.records.filter(record => record.why === 'reminder-late').map(record => iso(record.at)), ['2027-01-05T22:00:00.000Z']);
      now = Date.parse('2027-01-07T09:00:00+11:00'); api.wake(); await waitFor(5);
      now = Date.parse('2027-01-08T09:00:00+11:00'); api.wake(); await waitFor(6);
      now = Date.parse('2027-01-09T09:00:00+11:00'); api.wake();
      now = Date.parse('2027-01-10T09:00:00+11:00'); api.wake();
      const list = await (await api.owner(new Request('http://localhost/v1/event-rules'))).json() as { records: unknown[]; rules: { name: string }[] };
      check('weekend and one-off record count', list.records.length, 6);
      check('completed one-off removed', list.rules.map(rule => rule.name), ['weekdays']);
      check('week across flight and late restart', [...rings].sort((a, b) => a.due.localeCompare(b.due) || a.name.localeCompare(b.name)), [
        { name: 'once', target: 'phone', due: '2027-01-04T00:00:00.000Z', heard: '2027-01-04T00:00:00.000Z' },
        { name: 'weekdays', target: 'phone', due: '2027-01-04T00:00:00.000Z', heard: '2027-01-04T00:00:00.000Z' },
        { name: 'weekdays', target: 'phone', due: '2027-01-04T22:00:00.000Z', heard: '2027-01-04T22:00:00.000Z' },
        { name: 'weekdays', target: 'phone', due: '2027-01-05T22:00:00.000Z', heard: '2027-01-05T22:10:00.000Z' },
        { name: 'weekdays', target: 'phone', due: '2027-01-06T22:00:00.000Z', heard: '2027-01-06T22:00:00.000Z' },
        { name: 'weekdays', target: 'phone', due: '2027-01-07T22:00:00.000Z', heard: '2027-01-07T22:00:00.000Z' },
      ]);
      api.stop(); rings.length = 0;
      now = Date.parse('2027-03-27T09:00:00+11:00');
      api = createEventRulesApi({ dir: join(ctx.universeRoot, 'dst-rules'), root: join(ctx.universeRoot, 'dst'), now: () => now, phoneZone: () => zone, hands });
      await add({ name: 'sunday', time: '09:00', days: [0] });
      now = Date.parse('2027-03-28T09:00:00+11:00'); api.wake(); await waitFor(1);
      now = Date.parse('2027-04-04T09:00:00+10:00'); api.wake(); await waitFor(2);
      check('Sydney daylight saving change', rings, [
        { name: 'sunday', target: 'phone', due: '2027-03-27T22:00:00.000Z', heard: '2027-03-27T22:00:00.000Z' },
        { name: 'sunday', target: 'phone', due: '2027-04-03T23:00:00.000Z', heard: '2027-04-03T23:00:00.000Z' },
      ]);
      api.stop();
      now = Date.parse('2027-01-03T12:00:00+09:00'); zone = 'Asia/Seoul';
      const pushes: { recipients: string[]; payload: PushPayload }[] = [];
      const phones = [{ id: 'target-phone', label: 'target-phone', kind: 'phone', subscription: { endpoint: 'https://push.example.test/phone', keys: { p256dh: '', auth: '' } } }] as PushSubscriptionRecord[];
      const door = new NoticeDoor(new NoticeLedger(join(ctx.universeRoot, 'notice.db')), { now: () => now, subscriptions: () => phones, push: async (recipients, payload) => { pushes.push({ recipients: recipients.map(phone => phone.id), payload }); return { delivered: 1, errors: [] }; } });
      door.ledger.saveSettings({ computer: true, phone: true, quiet: { ...noticePolicy().quiet, on: false } });
      _setNoticeDoorForTest(door);
      try {
        api = createEventRulesApi({ dir: join(ctx.universeRoot, 'phone-rules'), root: join(ctx.universeRoot, 'phone-runs'), now: () => now, phoneZone: () => zone, hands: handsHere(ctx.universeRoot, () => { throw new Error('unexpected AI turn'); }) });
        await add({ name: 'private passport reminder', time: '09:00', in_days: 1 });
        now = Date.parse('2027-01-04T09:00:00+09:00'); api.wake();
        // source: 내부 문서 `SIMKIT` — graph execution completes asynchronously before the notice door can settle.
        const deadline = Date.now() + 10000;
        while (!door.list().length && Date.now() < deadline) {
          // wait-reason: the actual event-rule graph must reach the notice door.
          await Bun.sleep(10);
        }
        check('phone notice queued', door.list().length, 1);
        now += noticePolicy().road.settle_ms;
        await door.tick(); await door.tick();
        check('phone receives exactly one push', pushes.length, 1);
        check('phone recipient', pushes[0]!.recipients, ['target-phone']);
        check('phone notice kind', pushes[0]!.payload.kind, 'event_rule_told');
        check('locked-screen title', [pushes[0]!.payload.title, pushes[0]!.payload.body], ['새 소식이 있어요', '눌러서 확인하세요.']);
        check('private text absent from push', JSON.stringify(pushes).includes('private passport reminder'), false);
        check('notice opens the rule page', pushes[0]!.payload.url?.startsWith('/app/automations/?rule='), true);
      } finally { api.stop(); _setNoticeDoorForTest(undefined); door.ledger.close(); }
      ctx.recorder.event('reminders', { week: 6, daylightSaving: 2, phonePush: 1 });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally { api.stop(); }
  },
}];
