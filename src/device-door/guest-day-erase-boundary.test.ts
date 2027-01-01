import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guestsOff, guestsOn } from './guest-day.js';
import { ExecRequestStore } from '../exec-requests/store.js';
import { eraseGuestRequests, guestRequests, guestRequestReport } from './erase-guests.js';

test('a closed guest day retains its start and end for a bounded erase', () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-day-boundary-'));
  try {
    const started = new Date('2026-12-01T12:00:00.000Z');
    guestsOn(root, 'evening', started);
    const before = Date.now();
    guestsOff(root);
    const after = Date.now();
    const [day] = JSON.parse(readFileSync(join(root, 'device-door', 'guest-day-intervals.json'), 'utf8'));
    expect(day.since).toBe(started.toISOString());
    expect(Date.parse(day.until)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(day.until)).toBeLessThanOrEqual(after);
    const secondStart = new Date('2026-12-02T12:00:00.000Z');
    guestsOn(root, 'another evening', secondStart);
    guestsOff(root);
    const history = join(root, 'device-door', 'guest-day-intervals.json');
    const days = JSON.parse(readFileSync(history, 'utf8'));
    expect(days.map((entry: { since: string }) => entry.since)).toEqual([started.toISOString(), secondStart.toISOString()]);
    writeFileSync(history, '{}');
    guestsOn(root, 'third evening');
    expect(() => guestsOff(root)).toThrow('Guest-day intervals are unreadable');
    expect(readFileSync(history, 'utf8')).toBe('{}');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('guest request counts survive erasure without including guest words', () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-report-'));
  try {
    guestsOn(root, 'evening', new Date('2000-01-01T00:00:00.000Z'));
    const store = new ExecRequestStore(root);
    for (let n = 0; n < 30; n++) {
      const wish = store.create(`private-wish-${n}`, undefined, 'device');
      wish.status = n < 24 ? 'done' : 'failed';
      wish.summary = `private-result-${n}`;
      store.save(wish);
    }
    const owner = store.create('owner', undefined, 'phone'); owner.status = 'done'; store.save(owner);
    guestsOff(root);
    expect(guestRequestReport(root)).toEqual({ completed: 24, failed: 6, refused: 0, waitingMs: 0, observedOutageMs: 0 });
    expect(eraseGuestRequests(root)).toBe(30);
    expect(guestRequestReport(root)).toEqual({ completed: 24, failed: 6, refused: 0, waitingMs: 0, observedOutageMs: 0 });
    expect(eraseGuestRequests(root)).toBe(0);
    expect(JSON.stringify(guestRequestReport(root))).not.toContain('private-');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('report deduplicates an interrupted erase and rejects unreadable counts', () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-report-cut-'));
  try {
    guestsOn(root, 'evening', new Date('2000-01-01T00:00:00.000Z'));
    const store = new ExecRequestStore(root);
    const wish = store.create('private input', undefined, 'device');
    wish.status = 'done'; store.save(wish);
    guestsOff(root);
    const counts = join(root, 'device-door', 'guest-request-counts.json');
    writeFileSync(counts, JSON.stringify({ [wish.id]: 'done' }));
    expect(guestRequestReport(root)).toEqual({ completed: 1, failed: 0, refused: 0, waitingMs: 0, observedOutageMs: 0 });
    expect(eraseGuestRequests(root)).toBe(1);
    expect(guestRequestReport(root)).toEqual({ completed: 1, failed: 0, refused: 0, waitingMs: 0, observedOutageMs: 0 });
    guestsOn(root, 'another evening', new Date('2001-01-01T00:00:00.000Z'));
    const another = store.create('must remain', undefined, 'device');
    another.status = 'done'; store.save(another);
    guestsOff(root);
    writeFileSync(counts, '{broken');
    expect(() => guestRequestReport(root)).toThrow();
    expect(() => eraseGuestRequests(root)).toThrow();
    expect(store.get(another.id)?.text).toBe('must remain');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('closing a guest day bounds erasure to its finished device requests', () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-day-erase-integration-'));
  try {
    guestsOn(root, 'Guest visit', new Date('2000-01-01T00:00:00.000Z'));
    const store = new ExecRequestStore(root);
    const guest = store.create('guest request', undefined, 'device');
    guest.status = 'done'; store.save(guest);
    const owner = store.create('owner request', undefined, 'phone');
    owner.status = 'done'; store.save(owner);
    expect(() => eraseGuestRequests(root)).toThrow();
    expect(store.get(guest.id)?.text).toBe('guest request');
    guestsOff(root);
    expect(guestRequests(root).map(request => request.id)).toEqual([guest.id]);
    expect(eraseGuestRequests(root)).toBe(1);
    expect(store.get(guest.id)).toBeNull();
    expect(store.get(owner.id)?.text).toBe('owner request');
    expect(eraseGuestRequests(root)).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
