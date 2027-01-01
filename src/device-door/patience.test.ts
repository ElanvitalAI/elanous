import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guestPatience, guestTimeoutRecorded } from './patience.js';
import type { Device, DeviceList } from './device-list.js';
import type { DoorSources } from './door.js';
import type { RawAsk, RawWork } from './what-it-sees.js';

const device = (id: string, more: Partial<Device> = {}): Device => ({ id, hash: id, name: id, kind: 'ipad', createdAt: '2020-01-01T00:00:00.000Z', lastSeen: '2020-01-01T00:00:00.000Z', shared: false, titles: true, answers: true, may: ['see', 'decide'], ...more });
const guest = device('guest', { shared: true, may: ['see', 'say'], says: [['one', 'drink']] });
const first = device('first'), second = device('second'), remote = device('headquarters', { outside: true });
const question = (key: string, work = 'drink'): RawAsk => ({ key, work, title: 'May I?', reversible: true, can: ['yes', 'no'], as: 'ask@2020-01-01T00:00:00.000Z' });
const work = (id: string): RawWork => ({ id, text: id, status: 'running', start: 0, summary: '', seats: [] });
const devices = { list: () => [guest, first, second, remote], get: (id: string) => [guest, first, second, remote].find(d => d.id === id) ?? null } as unknown as DeviceList;
const start = Date.parse('2020-01-01T00:00:00.000Z');

test('durable rejection belongs to this run and unreadable decisions are not absence', () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-timeout-'));
  try {
    const dir = join(root, 'graph-runs', 'drink'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'earlier.json.1.decision.json'), JSON.stringify({ decision: 'rejected', decidedBy: 'device:guest-timeout' }));
    expect(guestTimeoutRecorded(root, [{ graphId: 'drink', runId: 'current' }])).toBe(false);
    writeFileSync(join(dir, 'current.json.1.decision.json'), '{broken');
    expect(() => guestTimeoutRecorded(root, [{ graphId: 'drink', runId: 'current' }])).toThrow();
    writeFileSync(join(dir, 'current.json.1.decision.json'), JSON.stringify({ decision: 'approved', decidedBy: 'device:guest-timeout' }));
    expect(guestTimeoutRecorded(root, [{ graphId: 'drink', runId: 'current' }])).toBe(false);
    writeFileSync(join(dir, 'current.json.1.decision.json'), JSON.stringify({ decision: 'rejected', decidedBy: 'device:guest-timeout' }));
    expect(guestTimeoutRecorded(root, [{ graphId: 'drink', runId: 'current' }])).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('reminders use eligible local people, once per deadline, and never owner work', async () => {
  const p = guestPatience(), calls: string[] = [];
  const sources = { invite: () => ['drink'], answer: async (a: RawAsk) => { calls.push(a.key); return 'done'; } } as unknown as DoorSources;
  const input = { asks: [question('guest'), question('owner', 'own')], work: [work('drink'), work('own')], connected: [remote, first, second], devices, sources, now: start };
  expect([...(await p({ ...input, now: start + 44_999 })).remind]).toEqual([]);
  expect([...(await p({ ...input, now: start + 45_000 })).remind]).toEqual(['first']);
  expect([...(await p({ ...input, now: start + 45_000 })).remind]).toEqual([]);
  expect([...(await p({ ...input, now: start + 119_999 })).remind]).toEqual([]);
  expect([...(await p({ ...input, now: start + 120_000 })).remind]).toEqual(['second']);
  const result = await p({ ...input, now: start + 300_000 });
  expect(calls).toEqual(['guest']);
  expect(result.asks.map(a => a.key)).toEqual(['owner']);
  expect(result.work.find(w => w.id === 'drink')?.why).toBe('The helpers are busy right now. Please try again later.');
  expect(result.work.find(w => w.id === 'own')?.status).toBe('running');
});

test('a hung decision is unknown and does not prevent another refusal', async () => {
  const attempts: string[] = [];
  const sources = { invite: () => ['drink'], answer: async (a: RawAsk) => { attempts.push(a.key); if (a.key === 'hung') return await new Promise<never>(() => {}); return 'done'; } } as unknown as DoorSources;
  const result = await guestPatience()({ asks: [question('hung'), question('other')], work: [work('drink')], connected: [], devices, sources, now: start + 300_000 });
  expect(attempts).toEqual(['hung', 'other']);
  expect(result.asks.map(a => a.key)).toEqual(['hung']);
}, 5_000); // wait-reason: exercise the real bounded wait for an unanswered operation

test('one failed refusal does not hide it or stop other questions; a human answer does not become a timeout', async () => {
  const p = guestPatience(), attempts: string[] = [];
  const sources = { invite: () => ['drink'], answer: async (a: RawAsk) => { attempts.push(a.key); if (a.key === 'broken') throw new Error('unreadable'); return a.key === 'answered' ? 'gone' : 'done'; } } as unknown as DoorSources;
  const input = { asks: [question('broken'), question('answered'), question('other')], work: [work('drink')], connected: [first, second], devices, sources, now: start + 300_000 };
  const result = await p(input);
  expect(attempts).toEqual(['broken', 'answered', 'other']);
  expect(result.asks.map(a => a.key)).toEqual(['broken', 'answered']);
  expect(result.work[0]?.why).toBe('The helpers are busy right now. Please try again later.');
  const absent = await guestPatience()({ ...input, sources: { ...sources, invite: () => undefined } });
  expect(absent.asks).toHaveLength(3);
});
