import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guestsOff, guestsOn } from './guest-day.js';
import { guestRequestReport } from './erase-guests.js';
import { createWishWait, WISH_WAIT_LIMIT_MS } from './wish-wait.js';
import { INTERNET_AWAY } from '../exec-requests/ask-model.js';

test('internet waits survive a restart, overlap once, and remain unknown while open', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-waits-'));
  try {
    guestsOn(root, 'Evening', new Date('2000-01-01T00:00:00Z'));
    const base = Date.now(), first = createWishWait(root);
    const work = ['a', 'b'].map(id => ({ id, text: 'private', status: 'failed' as const, why: INTERNET_AWAY, start: base, summary: '', seats: [] }));
    for (const w of work) first.record({ id: w.id, device: 'screen', sayId: w.id, text: w.text, createdAt: base });
    const sync = (n: number, now: number, away: boolean) => createWishWait(root).sync({ work: [work[n]!], now, isAway: async () => away, start: async () => 'retry' });
    await sync(0, base, true);
    await sync(1, base + 30_000, true);
    guestsOff(root);
    expect(() => guestRequestReport(root)).toThrow('Guest internet waits are still running.');
    await sync(0, base + 60_000, false);
    await sync(0, base + 60_000, false);
    await sync(1, base + 90_000, false);
    expect(guestRequestReport(root)).toEqual({ completed: 0, failed: 0, refused: 0, waitingMs: 120000, observedOutageMs: 90000 });
    rmSync(join(root, 'device-door', 'guest-wait-totals.json'));
    expect(guestRequestReport(root).waitingMs).toBeNull(); // an older, uninstrumented day is not zero
    writeFileSync(join(root, 'device-door', 'guest-wait-totals.json'), 'broken');
    expect(() => guestRequestReport(root)).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('timeout closes the observed wait at its actual limit rather than the next poll', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-timeout-'));
  try {
    guestsOn(root, 'Evening', new Date('2000-01-01T00:00:00Z'));
    const base = Date.now(), waits = createWishWait(root);
    waits.record({ id: 'a', device: 'screen', sayId: 'a', text: 'private', createdAt: base });
    const work = [{ id: 'a', text: 'private', status: 'failed' as const, why: INTERNET_AWAY, start: base, summary: '', seats: [] }];
    const sync = (now: number) => waits.sync({ work, now, isAway: async () => true, start: async () => { throw new Error('must not retry'); } });
    await sync(base);
    await sync(base + WISH_WAIT_LIMIT_MS + 5000);
    guestsOff(root);
    expect(guestRequestReport(root)).toMatchObject({ waitingMs: 600000, observedOutageMs: 600000 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
