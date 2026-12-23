import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatWatch } from './chat-watch.js';

test('chat watch explains missing measurements and manages a durable promise', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'chat-watch-'));
  try {
    const deps = { stateDir, now: () => new Date('2026-12-07T03:00:00Z') };
    expect(chatWatch({ verb: 'add' }, 'chat-one', deps)).toEqual({ error: 'There is nothing to measure yet. Please give me a URL to watch.' });
    expect(chatWatch({ verb: 'add', target: 'https://example.invalid/status', every: 1, until: '2026-12-07T04:00:00Z' }, 'chat-one', deps)).toEqual({
      card: { target: 'https://example.invalid/status', interval: '5 minutes', end: '2026-12-07T04:00:00.000Z', id: expect.any(String) },
      message: "I'll keep checking every 5 min and tell you when it changes.",
    });
    expect(chatWatch({ verb: 'list' }, 'chat-one', deps)).toMatchObject({ watches: [{ target: { url: 'https://example.invalid/status' }, every: 5, status: 'active' }] });
    expect(chatWatch({ verb: 'stop', target: 'https://example.invalid/status' }, 'chat-one', deps)).toEqual({ message: 'Watch stopped.' });
    expect(chatWatch({ verb: 'list' }, 'chat-other', deps)).toEqual({ watches: [] });
  } finally { rmSync(stateDir, { recursive: true, force: true }); }
});
