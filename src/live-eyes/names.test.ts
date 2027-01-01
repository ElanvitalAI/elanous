import { expect, test } from 'bun:test';
import { liveNames } from './names.js';
import { createLiveEyes, type LiveEyesPolicy } from './session.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('a session receives the filtered vocabulary through its real start function', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-names-'));
  const policy: LiveEyesPolicy = { model: 'fake', voice: { ko: 'ko', other: 'en' }, sessions_url: 'https://example.test', watch_url: 'wss://example.test/{id}', keys: ['KEY'], usd_per_minute: { voice: 0, seeing: 0, standby: 0 }, day_limit_usd: 1, frame_every_ms: 1000, quiet_end_s: 60, page_gone_s: 60, watch_must_open_s: 5, note_every_s: 60 };
  let sent = '';
  const eyes = createLiveEyes({ root, policy, keyOf: async () => 'fake', post: async (_url, init) => { sent = init.body; return Response.json({ session: { id: 'one' }, transport: { sdp: 'answer' } }); }, attach: () => ({ send() {}, close() {} }), everySecond: () => () => {} });
  try {
    expect((await eyes.start('v=0', false, ['릴리스', 'a@example.com'])).ok).toBe(true);
    const body = JSON.parse(sent) as { session: { instructions: string } };
    expect(body.session.instructions).toContain('["릴리스"]');
    expect(body.session.instructions).not.toContain('a@example.com');
  } finally { eyes.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test('filters structured private data, deduplicates names and keeps newest first', () => {
  expect(liveNames(['릴리스', 'RELEASE', 'release', 'person@example.com', '+1 555 123 4567', 'sk-abcdef123456', 'api key', '', 'Blue Sky']))
    .toEqual(['릴리스', 'RELEASE', 'Blue Sky']);
});

test('does not turn invalid input into names and caps a recent-first list', () => {
  expect(liveNames(null)).toEqual([]);
  const names = Array.from({ length: 200 }, (_, i) => String.fromCodePoint(0xAC00 + i));
  const result = liveNames(names);
  expect(result).toHaveLength(100);
  expect(result[0]).toBe('가');
  expect(result[99]).toBe('걣');
});
