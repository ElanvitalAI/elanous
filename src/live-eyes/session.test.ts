import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLiveEyes, type LiveEyesPolicy } from './session.js';
import { createMemberCreditLedger } from './credits.js';

const policy: LiveEyesPolicy = {
  model: 'test', voice: { ko: 'ko', other: 'en' }, sessions_url: 'https://example.invalid', watch_url: 'wss://example.invalid/{id}',
  keys: ['test'], usd_per_minute: { voice: 0.05, seeing: 0.01, standby: 0.01 }, day_limit_usd: 1,
  frame_every_ms: 1000, quiet_end_s: 1000, page_gone_s: 1000, watch_must_open_s: 1000, note_every_s: 1000,
};

test('a member without a credit account cannot open an unfunded talk', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-eyes-no-account-'));
  let posts = 0;
  const eyes = createLiveEyes({
    root, policy, keyOf: async () => 'key',
    post: async () => { posts++; return Response.json({ session: { id: 'service' }, transport: { sdp: 'answer' } }); },
    attach: () => ({ send() {}, close() {} }), everySecond: () => () => {},
  });
  try {
    expect(await eyes.start('v=0 offer', false, undefined, 'member')).toEqual({ ok: false, why: 'credits-exhausted' });
    expect(posts).toBe(0);
  } finally { eyes.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test('initial reservation errors refuse before opening the service', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-eyes-credit-start-'));
  const ledger = createMemberCreditLedger({ member: 0.12 });
  let posts = 0;
  const eyes = createLiveEyes({
    root, policy, credits: { ...ledger, reserveMinute() { throw new Error('ledger unavailable'); } },
    keyOf: async () => 'key', post: async () => { posts++; return new Response(); },
    attach: () => ({ send() {}, close() {} }),
  });
  try {
    expect(await eyes.start('v=0 offer', false, undefined, 'member')).toEqual({ ok: false, why: 'credits-exhausted' });
    expect(posts).toBe(0);
    expect(ledger.balanceOf('member')).toBe(0.12);
  } finally { eyes.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test('interrupted settlement closes the service and can be retried', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-eyes-settle-'));
  const ledger = createMemberCreditLedger({ member: 0.12 });
  let at = 0, settleCalls = 0, closes = 0;
  const eyes = createLiveEyes({
    root, policy, now: () => at,
    credits: { ...ledger, settleTalk(member, talk, used) {
      if (++settleCalls === 1) throw new Error('settlement unavailable');
      return ledger.settleTalk(member, talk, used);
    } },
    keyOf: async () => 'key',
    post: async () => Response.json({ session: { id: 'service' }, transport: { sdp: 'answer' } }),
    attach: (_url, _key, events) => { events.open(); return { send(event) { if (event.type === 'session.close') closes++; }, close() {} }; },
    everySecond: () => () => {},
  });
  try {
    const start = await eyes.start('v=0 offer', false, undefined, 'member');
    if (!start.ok) throw new Error('expected funded talk');
    at = 10000;
    expect(eyes.stop(start.id)).toMatchObject({ on: false, why: 'person' });
    expect(closes).toBe(1);
    expect(eyes.stop(start.id)).toMatchObject({ on: false, why: 'person' });
    expect(ledger.balanceOf('member')).toBe(0.11);
    expect(ledger.heldOf('member')).toBe(0);
  } finally { eyes.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test('reservation errors close a funded talk without debt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-eyes-credit-'));
  const ledger = createMemberCreditLedger({ member: 0.12 });
  let at = 0, tick = () => {}, closes = 0;
  const eyes = createLiveEyes({
    root, policy, now: () => at,
    credits: { ...ledger, reserveMinute(member, talk, minute, amount) {
      if (minute === 1) throw new Error('ledger unavailable');
      return ledger.reserveMinute(member, talk, minute, amount);
    } },
    keyOf: async () => 'key',
    post: async () => Response.json({ session: { id: 'service' }, transport: { sdp: 'answer' } }),
    attach: (_url, _key, events) => { events.open(); return { send(event) { if (event.type === 'session.close') closes++; }, close() {} }; },
    everySecond: (run) => { tick = run; return () => {}; },
  });
  try {
    const start = await eyes.start('v=0 offer', false, undefined, 'member');
    expect(start.ok).toBe(true);
    if (!start.ok) throw new Error('expected funded talk');
    at = 60000;
    tick();
    expect(eyes.beat(start.id)).toMatchObject({ on: false, why: 'credits-exhausted' });
    expect(closes).toBe(1);
    expect(ledger.balanceOf('member')).toBe(0.06);
    expect(ledger.heldOf('member')).toBe(0);
  } finally { eyes.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test('a warning waits for the watch and retries a failed send', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-eyes-warning-'));
  // source: graphs/policies/live-eyes.yaml — synthetic rate and cap for a two-minute talk.
  const warningPolicy = { ...policy, usd_per_minute: { voice: 1, seeing: 0, standby: 0 }, day_limit_usd: 2 };
  let clock = 0;
  let tick = () => {};
  let open = () => {};
  let sends: unknown[] = [];
  const eyes = createLiveEyes({ root, policy: warningPolicy, now: () => clock, keyOf: async () => 'key',
    post: async () => Response.json({ session: { id: 'service' }, transport: { sdp: 'answer' } }),
    attach: (_url, _key, events) => { open = events.open; return { send(event) { if (event.type === 'response.create') { sends.push(event); if (sends.length === 1) throw new Error('disconnected'); } }, close() {} }; },
    everySecond: (run) => { tick = run; return () => {}; },
  });
  try {
    expect((await eyes.start('offer', false)).ok).toBe(true);
    clock = 60000;
    tick();
    expect(sends.length).toBe(0);
    open();
    tick();
    expect(sends.length).toBe(1);
    tick();
    expect(sends.length).toBe(2);
    tick();
    expect(sends.length).toBe(2);
  } finally { eyes.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test('zero daily limit refuses even when the configured rate is zero', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-eyes-zero-limit-'));
  // source: graphs/policies/live-eyes.yaml — exercise the zero boundary for both cap and rates.
  const zeroPolicy = { ...policy, day_limit_usd: 0, usd_per_minute: { voice: 0, seeing: 0, standby: 0 } };
  let posted = false;
  const eyes = createLiveEyes({ root, policy: zeroPolicy, keyOf: async () => 'key',
    post: async () => { posted = true; return new Response(); },
    attach: () => ({ send() {}, close() {} }), everySecond: () => () => {},
  });
  try {
    expect(await eyes.start('v=0 offer', false)).toEqual({ ok: false, why: 'day-limit' });
    expect(posted).toBe(false);
  } finally { eyes.shutdown(); rmSync(root, { recursive: true, force: true }); }
});
