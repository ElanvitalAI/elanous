// Through real sockets: a tablet asks, one person's own device answers, and only that tablet hears the yes.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateDaemonKeyPair } from '../relay/channel.js';
import { createDeviceList } from './device-list.js';
import { createDeviceDoor } from './door.js';
import * as listed from './door-rules-list.js';
import { doorRules } from './door-rules.js';
import { padSetup } from './pad-setup.js';
import type { WorkItem } from './wire.js';

const undo: (() => void)[] = [];
afterEach(() => { for (const f of undo.splice(0).reverse()) f(); });

async function evening() {
  const dir = mkdtempSync(join(tmpdir(), 'pad-setup-')); undo.push(() => rmSync(dir, { recursive: true, force: true }));
  const devices = createDeviceList(dir), all = { titles: true, answers: true }, add = (name: string, kind: Parameters<typeof devices.add>[1], more: Record<string, unknown>) => devices.get(devices.add(name, kind, { ...all, ...more } as never)!.id)!;
  const pad = add('입구', 'ipad', { may: ['see', 'say'], shared: true }), other = add('창가', 'ipad', { may: ['see', 'say'], shared: true }), wrist = add('손목', 'watch', { may: ['see', 'decide'], shared: false }), wall = add('큰 화면', 'lg', { may: ['see', 'decide'], shared: true });
  let now = 1_000_000, here = [pad, other, wrist, wall]; const heard: [string, unknown][] = [];
  const rules = doorRules({ sources: {} as never, now: () => now, here: () => here, tell: (id, m) => { if (!here.some((d) => d.id === id)) return false; heard.push([id, m]); return true; }, tellAll: () => {}, look: () => {} }, { padSetup }); let n = 0;
  return { pad, other, wrist, wall, heard, later: (ms: number) => { now += ms; }, leave: (id: string) => { here = here.filter((d) => d.id !== id); },
    ask: (d = pad) => rules.did(`a${n++}`, 'setup', { k: 'setup' }, d), seen: (d: typeof pad): WorkItem[] => [...rules.sees([], d)!],
    answer: (d: typeof pad, q: WorkItem, a: string, stamp = q.stamp) => rules.decision(`r${n++}`, { k: 'rule', i: q.i, stamp, a }, d) };
}

test('the yes of a deciding device opens that tablet once; no other screen sees or answers the question', async () => {
  const e = await evening(); expect(await e.ask()).toEqual({ ok: true });
  const [q] = e.seen(e.wrist); expect(q).toMatchObject({ s: 'ask', ask: '«입구» 의 설정을 열까요?', can: ['yes', 'no'] });
  for (const d of [e.pad, e.other, e.wall]) { expect(e.seen(d)).toEqual([]); expect(await e.answer(d, q!, 'yes')).toMatchObject({ why: 'right' }); }
  expect(await e.answer(e.wrist, q!, 'yes', 'older')).toMatchObject({ why: 'changed' }); expect(e.heard).toEqual([]);
  expect(await e.answer(e.wrist, q!, 'yes')).toEqual({ ok: true }); expect(e.heard).toEqual([[e.pad.id, { k: 'setup' }]]);
  expect(e.seen(e.wrist)).toEqual([]); expect(await e.answer(e.wrist, q!, 'yes')).toMatchObject({ why: 'gone' }); expect(e.heard).toHaveLength(1);
});

test('no, no answer, nobody to ask, and a tablet that left: the set-up stays closed', async () => {
  const e = await evening(); await e.ask(); expect(await e.ask()).toMatchObject({ why: 'wait' });
  expect(await e.answer(e.wrist, e.seen(e.wrist)[0]!, 'no')).toEqual({ ok: true }); e.later(59_000); expect(await e.ask()).toMatchObject({ why: 'wait' });
  e.later(1_001); expect(await e.ask()).toEqual({ ok: true }); const late = e.seen(e.wrist)[0]!; e.later(20_000);
  expect(e.seen(e.wrist)).toEqual([]); expect(await e.answer(e.wrist, late, 'yes')).toMatchObject({ why: 'gone' });
  await e.ask(); const gone = e.seen(e.wrist)[0]!; e.leave(e.pad.id); expect(e.seen(e.wrist)).toEqual([]); expect(await e.answer(e.wrist, gone, 'yes')).toMatchObject({ why: 'gone' });
  e.leave(e.wrist.id); expect(await e.ask(e.other)).toMatchObject({ why: 'nobody' }); expect(e.heard).toEqual([]);
});

test('the shipped door has the rule', async () => {
  expect(listed.padSetup).toBe(padSetup);
  const dir = mkdtempSync(join(tmpdir(), 'pad-setup-')); undo.push(() => rmSync(dir, { recursive: true, force: true }));
  expect(createDeviceDoor({ keys: await generateDaemonKeyPair(), devices: createDeviceList(dir), sources: { work: async () => [], asks: async () => [], start: async () => 'x', answer: async () => 'done' } }).isOpen()).toBe(false);
});
