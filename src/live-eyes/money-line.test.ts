import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { guestsNow } from '../device-door/can-do.js';
import { readRows, spentOn, writeRow } from './money.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLiveEyes, type LiveEyesPolicy, type WatchEvents } from './session.js';
import { handleLiveEyes } from '../nexus/api/live-eyes.js';

const policy: LiveEyesPolicy = {
  model: 'test', voice: { ko: 'test', other: 'test' }, sessions_url: 'https://example.invalid', watch_url: 'wss://example.invalid/{id}',
  keys: ['TEST'], usd_per_minute: { voice: 0.05, seeing: 0.02, standby: 0.02 }, day_limit_usd: 2,
  frame_every_ms: 1000, quiet_end_s: 1000, page_gone_s: 1000, watch_must_open_s: 1000, note_every_s: 1000,
};

test('the owner can save a daily limit through the real API and it survives a new daemon', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-money-'));
  try {
    mkdirSync(join(root, 'device-door'), { recursive: true });
    writeFileSync(join(root, 'device-door', 'can-do.json'), '{"guests":false}', { mode: 0o600 });
    let now = 0;
    let tick = () => {};
    let closed = 0;
    const make = () => createLiveEyes({ root, policy, now: () => now, keyOf: async () => 'test',
      post: async () => Response.json({ session: { id: 'test' }, transport: { sdp: 'v=0 answer' } }),
      attach: () => ({ send: () => { closed++; }, close() {} }),
      everySecond: (run) => { tick = run; return () => {}; },
    });
    const eyes = make();
    const request = (body: object) => new Request('http://localhost/v1/live-eyes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    // source: #63107 synthetic daily limit verifies persistence and enforcement, not a product default.
    expect((await (await handleLiveEyes(request({ do: 'set-limit', limit: 0.10 }), eyes)).json()).limit).toBe(0.10);
    expect((await (await handleLiveEyes(new Request('http://localhost/v1/live-eyes'), make())).json()).limit).toBe(0.10);
    expect((await handleLiveEyes(request({ do: 'set-limit', limit: -1 }), eyes)).status).toBe(400);
    const started = await (await handleLiveEyes(request({ do: 'start', sdp: 'v=0 offer' }), eyes)).json() as { id: string; ok: boolean };
    expect(started.ok).toBe(true);
    now = 90_000;
    tick();
    expect(closed).toBe(1);
    expect((await eyes.start('v=0 offer', false))).toEqual({ ok: false, why: 'day-limit' });
    // source: #63107 synthetic raised limit verifies that a new talk can start.
    await handleLiveEyes(request({ do: 'set-limit', limit: 0.20 }), eyes);
    expect((await eyes.start('v=0 offer', false)).ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('checkpoints replace one talk without losing legacy or other talks', () => {
  const root = mkdtempSync(join(tmpdir(), 'live-money-'));
  try {
    mkdirSync(join(root, 'live-eyes'));
    const row = { kind: 'live-eyes.talk@1' as const, id: 'old', step: 'end' as const, at: '2030-01-01T12:00:00Z', seconds: 60, usd: 0.05, counted: 'reported' as const };
    writeFileSync(join(root, 'live-eyes', 'talks.jsonl'), `${JSON.stringify(row)}\n`);
    writeRow(root, { ...row, id: 'new', step: 'begin', usd: 0 });
    writeRow(root, { ...row, id: 'new', usd: 0.10 });
    expect(readRows(root)).toHaveLength(2);
    expect(spentOn(readRows(root), new Date('2030-01-01T15:00:00Z'))).toBeCloseTo(0.15);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('guest fixture stays trusted under a group-writable umask without trusting writable files', () => {
  const root = mkdtempSync(join(tmpdir(), 'live-money-'));
  const previous = process.umask(0o002);
  try {
    mkdirSync(join(root, 'device-door'));
    const file = join(root, 'device-door', 'can-do.json');
    writeFileSync(file, '{"guests":false}', { mode: 0o600 });
    expect(guestsNow(root)).toBe('none');
    if (process.platform !== 'win32') {
      chmodSync(file, 0o664);
      expect(guestsNow(root)).toBe('unknown');
    }
  } finally { process.umask(previous); rmSync(root, { recursive: true, force: true }); }
});

test('a broken ledger does not become zero spending', () => {
  const root = mkdtempSync(join(tmpdir(), 'live-money-'));
  try {
    mkdirSync(join(root, 'live-eyes'));
    writeFileSync(join(root, 'live-eyes', 'talks.jsonl'), '{broken\n');
    expect(() => readRows(root)).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('empty usage does not erase the clock charge', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-money-'));
  try {
    mkdirSync(join(root, 'device-door'), { recursive: true });
    writeFileSync(join(root, 'device-door', 'can-do.json'), '{"guests":false}', { mode: 0o600 });
    let now = 0;
    let events: WatchEvents | undefined;
    const eyes = createLiveEyes({ root, policy: { ...policy, day_limit_usd: 0.1 }, now: () => now, keyOf: async () => 'test',
      post: async () => Response.json({ session: { id: 'test' }, transport: { sdp: 'v=0 answer' } }),
      attach: (_url, _key, watch) => { events = watch; return { send() {}, close() {} }; },
      everySecond: () => () => {},
    });
    const started = await eyes.start('v=0 offer', false);
    expect(started.ok).toBe(true);
    if (!started.ok) throw new Error('expected start');
    now = 60_000;
    expect(eyes.beat(started.id).usd).toBeCloseTo(0.07);
    expect(eyes.beat(started.id).limitWarning).toBe(true);
    events!.event({ type: 'session.usage.updated', usage: {} });
    expect(eyes.beat(started.id).usd).toBeCloseTo(0.07);
    eyes.stop(started.id);
    events!.event({ type: 'session.closed', usage: { seconds: 120, active_seconds: 120 } });
    expect(spentOn(readRows(root), new Date(now))).toBeCloseTo(0.10);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
