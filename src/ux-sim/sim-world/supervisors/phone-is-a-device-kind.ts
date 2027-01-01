// PHONE-IS-A-DEVICE-KIND — the device door accepts a personal phone.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import type { DeviceKind } from '../../../device-door/wire.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PHONE-IS-A-DEVICE-KIND', title: 'A phone enters the device door',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'phone-door'), devices = createDeviceList(root);
    const asks = [{ key: 'guest-question', title: 'May we show this?', reversible: true, can: ['yes', 'no'] as const, as: 'first' }], answers: boolean[] = [];
    const door = createDeviceDoor({ keys: await doorKeys(root), devices, lookMs: 25, sources: { work: async () => [], asks: async () => asks, start: async () => 'work', answer: async (_ask, yes) => { answers.push(yes); asks.splice(0); return 'done'; } } }); // wait-reason: receive rights changes promptly in the scene
    let stop = () => {};
    try {
      const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'phone' as DeviceKind, name: 'Phone', news: m => news.push(m) }); stop = line.stop;
      const wait = async <T>(get: () => T | undefined, what: string): Promise<T> => { for (let n = 0; n < 300; n++) { const x = get(); if (x) return x; await Bun.sleep(10); } throw new Error(`expected ${what}, observed ${JSON.stringify(news)}`); }; // wait-reason: asynchronous socket handshake
      const digits = await wait(() => news.find(m => m.k === 'digits'), 'phone pairing digits');
      const accepted = door.accept(digits.digits); assert.equal(accepted.ok, true, `expected phone accepted, observed ${JSON.stringify(accepted)}`);
      await wait(() => news.find(m => m.k === 'welcome'), 'phone welcome');
      assert.deepEqual(devices.list().map(d => ({ kind: d.kind, name: d.name, may: d.may, shared: d.shared, titles: d.titles, answers: d.answers })), [{ kind: 'phone', name: 'Phone', may: ['see', 'say'], shared: false, titles: true, answers: true }]);
      if (!accepted.ok) throw new Error('phone was not accepted');
      const question = await wait(() => news.flatMap(m => m.k === 'work' ? m.list : []).find(w => w.i === 'guest-question'), 'question');
      assert.ok(question.stamp, 'expected question stamp');
      const deniedId = line.rule(question.i, question.stamp, true);
      const denied = await wait(() => news.find((m): m is Extract<LineNews, { readonly k: 'ok' | 'no' }> => m.k === 'no' && m.id === deniedId), 'decision refusal');
      assert.equal(denied.why, 'right'); assert.deepEqual(answers, []);
      assert.equal(devices.set(accepted.id, { may: ['see', 'say', 'decide'] }), true);
      const answerId = line.rule(question.i, question.stamp, true);
      const answer = await wait(() => news.find(m => (m.k === 'ok' || m.k === 'no') && m.id === answerId), 'decision result');
      assert.equal(answer.k, 'ok', `expected accepted decision, observed ${JSON.stringify(answer)}`);
      assert.deepEqual(answers, [true]);
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
    finally { stop(); door.close(); }
  },
}];
